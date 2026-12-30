import { request as httpRequest } from 'node:http'
import { httpError, readJson } from './http.js'
import { MAX_IMAGE_PROMPT, clientImageSize, clientReference } from './image-gen.js'

const MAX_BODY_BYTES = 16 * 1024 * 1024
const CALL_TIMEOUT_MS = 10 * 60_000

/**
 * The desktop client's way into the cloud.
 *
 *   POST /api/client/login                  { email, password } → { token, user }
 *   GET  /api/client/v1/models              the models this account may use
 *   POST /api/client/v1/chat/completions    an OpenAI-compatible model call
 *   POST /api/client/v1/images              draw one picture (画图), counted against the monthly allowance
 *
 * The desktop runs its agent locally but never holds the provider key: every
 * model call comes here with the account's session token (as a bearer
 * token), is checked against the account's allowance, and goes through the
 * same gateway as server-side tasks. One call, one short-lived grant, so the
 * web and the desktop draw on one allowance. Every other API (account, usage,
 * groups) accepts the same bearer token unchanged.
 */
export function createClientApi({ identity, provider, gateway, tokenQuota, imageProvider, imageConfig = {} }) {
  // The bearer token must name a signed-in account; a guest session is not enough.
  function account(req, res) {
    if (!/^Bearer /.test(req.headers.authorization || '')) throw httpError(401, 'UNAUTHENTICATED', '请登录后继续。')
    const session = identity.session(req, res)
    if (session.guest || !session.user?.email) throw httpError(401, 'UNAUTHENTICATED', '请登录后继续。')
    return session
  }

  async function chat(req, res, session) {
    const body = await readJson(req, MAX_BODY_BYTES)
    // Only models on the server's allow-list; the gateway pins every call to the granted model.
    const model = await provider.resolveModel(typeof body.model === 'string' ? body.model : undefined)
    tokenQuota.assertAvailable(session.userId)
    const token = gateway.issue({
      runId: `client-${session.userId}`, model, durationMs: CALL_TIMEOUT_MS,
      onReserve: ({ amount }) => tokenQuota.reserve(session.userId, amount),
      onSettle: (reservation, measured) => tokenQuota.settle(reservation, measured.totalTokens),
      onRelease: (reservation) => tokenQuota.release(reservation),
    })
    const payload = Buffer.from(JSON.stringify({ ...body, model }))
    const target = new URL(`${gateway.url}/chat/completions`)
    await new Promise((resolve) => {
      const upstream = httpRequest({ hostname: target.hostname, port: target.port, path: target.pathname, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, Authorization: `Bearer ${token}`, Accept: req.headers.accept || 'application/json' } }, (response) => {
        const headers = { 'Content-Type': response.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' }
        res.writeHead(response.statusCode || 502, headers)
        response.pipe(res)
        response.once('end', resolve)
        response.once('error', resolve)
      })
      // The client went away: stop the call; the gateway settles what was used.
      res.once('close', () => { if (!res.writableEnded) upstream.destroy() })
      upstream.once('error', () => { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'MODEL_CONNECTION_FAILED', message: 'The model service could not be reached.' } })); resolve() })
      upstream.end(payload)
    })
    await gateway.drain(token)
    gateway.revoke(token)
  }

  // One picture per call: the desktop labels it and keeps it with the conversation.
  async function image(req, res, session, json) {
    const body = await readJson(req, MAX_BODY_BYTES)
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (!prompt || prompt.length > MAX_IMAGE_PROMPT + 200) throw httpError(400, 'IMAGE_PROMPT_REQUIRED', '说说想画什么。')
    if (!['generate', 'edit'].includes(body.mode)) throw httpError(400, 'INVALID_IMAGE_MODE', 'Unknown drawing mode')
    const { size, quality } = clientImageSize(body.size, tokenQuota.images(session.userId).plan)
    const reference = body.mode === 'edit' ? clientReference(body.image) : null
    const hold = tokenQuota.reserveImages(session.userId, 1)
    let drawn = 0
    try {
      const controller = new AbortController()
      res.once('close', () => { if (!res.writableEnded) controller.abort() })
      const result = reference
        ? await imageProvider.edit({ model: imageConfig.editModel, prompt, size, quality, image: reference, signal: controller.signal })
        : await imageProvider.generate({ model: imageConfig.model, prompt, size, quality, signal: controller.signal })
      drawn = 1
      json(res, 200, { data: [{ b64_json: result.bytes.toString('base64') }], usage: result.usage })
    } finally {
      tokenQuota.settleImages(hold, drawn)
    }
  }

  return {
    /** Handles /api/client/*; returns false for other paths. */
    async route(req, res, url, json) {
      if (!url.pathname.startsWith('/api/client/')) return false
      if (url.pathname === '/api/client/login' && req.method === 'POST') { json(res, 200, await identity.loginDevice(req, await readJson(req, 4096))); return true }
      if (url.pathname === '/api/client/v1/models' && req.method === 'GET') { account(req, res); json(res, 200, await provider.models()); return true }
      if (url.pathname === '/api/client/v1/chat/completions' && req.method === 'POST') { await chat(req, res, account(req, res)); return true }
      if (url.pathname === '/api/client/v1/images' && req.method === 'POST') { await image(req, res, account(req, res), json); return true }
      throw httpError(404, 'NOT_FOUND', 'Not found')
    },
  }
}
