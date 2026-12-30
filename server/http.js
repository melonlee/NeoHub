export function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

export function json(res, status, value) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) { res.destroy(); return }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}

export async function readJson(req, limit = 12 * 1024 * 1024) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw httpError(415, 'JSON_REQUIRED', 'Content-Type must be application/json')
  }
  if (Number(req.headers['content-length']) > limit) throw httpError(413, 'REQUEST_TOO_LARGE', 'Request is too large')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw httpError(413, 'REQUEST_TOO_LARGE', 'Request is too large')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch { throw httpError(400, 'INVALID_JSON', 'Request must be a JSON object') }
}

export async function writeChunk(res, chunk) {
  if (res.destroyed || res.writableEnded) throw new Error('Connection closed')
  if (res.write(chunk)) return
  await new Promise((resolve, reject) => {
    const cleanup = () => { res.off('drain', drained); res.off('close', closed); res.off('error', failed) }
    const drained = () => { cleanup(); resolve() }
    const closed = () => { cleanup(); reject(new Error('Connection closed')) }
    const failed = (error) => { cleanup(); reject(error) }
    res.once('drain', drained); res.once('close', closed); res.once('error', failed)
  })
}

export function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

// Local installs accept loopback traffic only. A deployment behind a reverse
// proxy adds its own hostname, which keeps DNS rebinding and unknown virtual
// hosts out while still allowing the published origin.
export function validateLocalRequest(req, allowedOrigins = [], { publicDocument = false, allowedHosts = [] } = {}) {
  const published = allowedHosts.map(value => value.toLowerCase()).filter(Boolean)
  if (!published.length && !isLoopback(req.socket.remoteAddress)) throw httpError(403, 'LOCAL_ONLY', 'This server accepts local connections only')
  let host
  try { host = new URL(`http://${req.headers.host}`).hostname.toLowerCase() } catch { /* rejected below */ }
  const localHosts = ['localhost', '127.0.0.1', '[::1]']
  if (!host || ![...localHosts, ...published].includes(host)) throw httpError(403, 'INVALID_HOST', 'Invalid request host')
  // External links may open a published HTML page. This does not authorize
  // API requests, embedded frames, writes, or local-only installations.
  if (publicDocument && published.includes(host) && req.method === 'GET'
    && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document') return
  if (req.headers.origin) {
    let origin
    try { origin = new URL(req.headers.origin) } catch { /* rejected below */ }
    const ownOrigins = [`http://${req.headers.host}`, `https://${req.headers.host}`]
    if (!origin || !['http:', 'https:'].includes(origin.protocol) || ![...localHosts, ...published].includes(origin.hostname.toLowerCase()) || ![...ownOrigins, ...allowedOrigins].includes(origin.origin)) {
      throw httpError(403, 'INVALID_ORIGIN', 'Cross-origin requests are not allowed')
    }
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') throw httpError(403, 'INVALID_ORIGIN', 'Cross-site requests are not allowed')
}
