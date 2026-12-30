// Desktop mode: the local server keeps conversations, runs and files on this
// machine, and forwards everything that belongs to the account — identity,
// usage, groups and administration — with the desktop bearer token. The
// window never sees that token; it only talks to the local server.
const CLOUD_ROUTES = [
  /^\/api\/auth\/me$/,
  /^\/api\/auth\/invite-requests$/,
  /^\/api\/account(?:\/(?:usage|ledger))?$/,
  /^\/api\/admin\/(?:users|invites|invite-requests|analytics|lab-groups)(?:\/|$)/,
  // Interest groups are shared by everyone in them, so they exist only in the cloud.
  /^\/api\/groups(?:\/|$)/,
]
const FORWARDED_HEADERS = ['content-type', 'accept', 'accept-language', 'if-none-match']

export function createCloudProxy({ url, token, fetchImpl = globalThis.fetch }) {
  const base = new URL(url)
  return {
    /** Forwards account routes to the cloud; returns false for local routes. */
    async route(req, res, pathname, search) {
      if (!CLOUD_ROUTES.some(pattern => pattern.test(pathname))) return false
      const headers = { Authorization: `Bearer ${token()}` }
      for (const name of FORWARDED_HEADERS) if (req.headers[name]) headers[name] = req.headers[name]
      let body
      if (!['GET', 'HEAD'].includes(req.method)) {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        body = Buffer.concat(chunks)
      }
      // A group's event stream stays open as long as its page does, so the 60-second
      // limit covers the wait for the response; a closed window ends the upstream request.
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 60_000)
      res.once('close', () => controller.abort())
      let response
      try {
        response = await fetchImpl(new URL(`${pathname}${search}`, base), { method: req.method, headers, body, signal: controller.signal })
      } catch {
        clearTimeout(timer)
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 'CLOUD_UNREACHABLE', message: 'NeoHub could not be reached. Check your connection.' } }))
        return true
      }
      const type = response.headers.get('content-type') || 'application/json'
      const streaming = /^text\/event-stream/i.test(type)
      if (streaming) clearTimeout(timer)
      res.writeHead(response.status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...(streaming ? { 'X-Accel-Buffering': 'no' } : {}) })
      try {
        if (response.body && req.method !== 'HEAD') for await (const chunk of response.body) res.write(chunk)
      } catch { /* the window or the cloud went away mid-response */ } finally { clearTimeout(timer) }
      res.end()
      return true
    },
  }
}
