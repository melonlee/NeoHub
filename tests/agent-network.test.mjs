import test from 'node:test'
import assert from 'node:assert/strict'
import { request, createServer } from 'node:http'
import { connect } from 'node:net'
import { createPublicNetworkProxy, isPublicAddress, isPublicWebUrl } from '../server/agent/network-proxy.js'

test('public network policy rejects local, private, reserved and credential-bearing targets', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.4.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1', '2002:7f00:1::']) assert.equal(isPublicAddress(address), false, address)
  for (const address of ['1.1.1.1', '8.8.8.8', '104.20.23.154', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address)
  for (const url of ['file:///etc/passwd', 'ftp://example.com', 'https://user:password@example.com', 'http://localhost', 'http://127.1', 'http://2130706433', 'http://[::1]', 'http://169.254.169.254/latest/meta-data', 'http://service.local']) assert.equal(isPublicWebUrl(url), false, url)
  assert.equal(isPublicWebUrl('https://example.com/docs'), true)
})

function proxyRequest(proxy, url, authorization = proxy.authorization) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: proxy.port, path: url, headers: { 'Proxy-Authorization': authorization } }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk }); res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject); req.end()
  })
}

test('egress proxy authenticates each request and blocks DNS aliases to the local platform', async t => {
  const platform = createServer((_req, res) => res.end('private platform response'))
  await new Promise(resolve => platform.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => platform.close(resolve)))
  const proxy = await createPublicNetworkProxy({ lookup: async () => [{ address: '127.0.0.1', family: 4 }] }); t.after(() => proxy.close())
  const target = `http://public-looking.example:${platform.address().port}/`
  assert.equal((await proxyRequest(proxy, target, 'Basic invalid')).status, 407)
  const result = await proxyRequest(proxy, target)
  assert.equal(result.status, 403)
  assert.doesNotMatch(result.body, /private platform response/)
  assert.equal((await proxyRequest(proxy, `http://127.0.0.1:${platform.address().port}`)).status, 403)
})

test('CONNECT rejects private destinations and proxy shutdown closes active clients', async t => {
  const proxy = await createPublicNetworkProxy({ lookup: async () => [{ address: '169.254.169.254', family: 4 }] }); t.after(() => proxy.close())
  const socket = connect(proxy.port, '127.0.0.1')
  const response = await new Promise((resolve, reject) => {
    socket.on('error', reject); socket.once('data', data => resolve(data.toString()))
    socket.write(`CONNECT metadata.example:443 HTTP/1.1\r\nHost: metadata.example:443\r\nProxy-Authorization: ${proxy.authorization}\r\n\r\n`)
  })
  assert.match(response, /^HTTP\/1\.1 403/)
  const idle = connect(proxy.port, '127.0.0.1'); idle.on('error', () => {}); await new Promise(resolve => idle.once('connect', resolve))
  const closed = new Promise(resolve => idle.once('close', resolve))
  await proxy.close(); await closed; socket.destroy()
})
