import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP, connect } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'
import { randomBytes, timingSafeEqual } from 'node:crypto'

const privateV4 = new BlockList()
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) privateV4.addSubnet(address, prefix, 'ipv4')
const publicV6 = new BlockList(), privateV6 = new BlockList()
publicV6.addSubnet('2000::', 3, 'ipv6')
for (const [address, prefix] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]]) privateV6.addSubnet(address, prefix, 'ipv6')

export function isPublicAddress(address) {
  const family = isIP(address)
  if (family === 4) return !privateV4.check(address, 'ipv4')
  return family === 6 && publicV6.check(address, 'ipv6') && !privateV6.check(address, 'ipv6')
}

const hostnameOf = url => url.hostname.replace(/^\[|\]$/g, '')
export function isPublicWebUrl(value) {
  try {
    const url = new URL(value), hostname = hostnameOf(url).toLowerCase().replace(/\.$/, '')
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false
    if (isIP(hostname)) return isPublicAddress(hostname)
    return hostname.includes('.') && !/(^|\.)(localhost|local|internal|localdomain|home|lan)$/.test(hostname)
  } catch { return false }
}

const forbidden = () => Object.assign(new Error('Only public Internet destinations are available.'), { status: 403 })

/** Public HTTP(S) egress for one worker. DNS is resolved and pinned by the host,
 * so redirects and DNS rebinding cannot reach loopback, metadata or LAN services.
 * Seatbelt grants the worker only this listener and its model gateway. */
export async function createPublicNetworkProxy({ lookup = dnsLookup } = {}) {
  const password = randomBytes(32).toString('hex')
  const authorization = `Basic ${Buffer.from(`agent:${password}`).toString('base64')}`
  const expected = Buffer.from(authorization), sockets = new Set()
  let closing
  const authenticated = request => {
    const supplied = Buffer.from(String(request.headers['proxy-authorization'] || ''))
    return supplied.length === expected.length && timingSafeEqual(supplied, expected)
  }
  const track = socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); return socket }
  async function destination(value) {
    if (!isPublicWebUrl(value)) throw forbidden()
    const url = new URL(value), hostname = hostnameOf(url)
    const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true, verbatim: true })
    if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw forbidden()
    const resolved = addresses.find(item => item.family === 4) || addresses[0]
    return { url, hostname, ...resolved }
  }
  const server = createServer(async (incoming, response) => {
    if (!authenticated(incoming)) { response.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="agent"' }); response.end('Proxy authentication required.'); return }
    try {
      const target = await destination(incoming.url)
      if (response.destroyed || closing) return
      const headers = { ...incoming.headers, host: target.url.host }
      for (const name of ['proxy-authorization', 'proxy-connection', 'connection', 'keep-alive', 'upgrade']) delete headers[name]
      const outgoing = (target.url.protocol === 'https:' ? httpsRequest : httpRequest)({
        hostname: target.address, family: target.family, servername: target.hostname,
        port: target.url.port || (target.url.protocol === 'https:' ? 443 : 80),
        method: incoming.method, path: target.url.pathname + target.url.search, headers, agent: false,
      }, remote => {
        response.writeHead(remote.statusCode, remote.headers)
        remote.pipe(response)
      })
      outgoing.on('socket', track)
      outgoing.setTimeout(30_000, () => outgoing.destroy(new Error('Network request timed out.')))
      outgoing.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end('Unable to reach this public destination.'); })
      incoming.once('aborted', () => outgoing.destroy())
      response.once('close', () => outgoing.destroy())
      incoming.pipe(outgoing)
    } catch (error) { response.writeHead(error.status || 502); response.end(error.status === 403 ? error.message : 'Unable to resolve this public destination.'); }
  })
  server.on('connection', track)
  server.on('connect', async (request, client, head) => {
    const reject = status => client.end(`HTTP/1.1 ${status} ${status === 407 ? 'Proxy Authentication Required' : 'Forbidden'}\r\nConnection: close\r\n\r\n`)
    if (!authenticated(request)) { reject(407); return }
    try {
      const target = await destination(`https://${request.url}`)
      if (target.url.pathname !== '/' || target.url.search || target.url.hash) throw forbidden()
      if (client.destroyed || closing) return
      const remote = track(connect({ host: target.address, family: target.family, port: Number(target.url.port || 443) }))
      remote.setTimeout(30_000, () => remote.destroy())
      remote.once('connect', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) remote.write(head); remote.pipe(client); client.pipe(remote) })
      remote.on('error', () => client.destroy())
      client.on('error', () => remote.destroy())
      client.once('close', () => remote.destroy())
      remote.once('close', () => client.destroy())
    } catch (error) { reject(error.status || 502) }
  })
  server.on('clientError', (_error, socket) => socket.destroy())
  server.requestTimeout = 30_000
  server.headersTimeout = 10_000
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  return {
    port, authorization, url: `http://agent:${password}@127.0.0.1:${port}`,
    close() {
      if (!closing) {
        closing = new Promise(resolve => server.close(resolve))
        for (const socket of sockets) socket.destroy()
      }
      return closing
    },
  }
}
