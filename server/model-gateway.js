import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { httpError, json, readJson, isLoopback, writeChunk } from './http.js'
import { relayModelStream } from './model-stream.js'
import { toResponsesRequest, responsesToChatResponse } from './model-responses.js'

export function providerEndpoint(baseUrl, resource) {
  const url = new URL(baseUrl)
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Unsupported provider protocol')
  let path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|models)$/, '')
  url.pathname = /\/v1$/.test(path) ? `${path}/${resource}` : `${path}/v1/${resource}`
  url.search = ''; url.hash = ''
  return url.toString()
}

export function estimateModelInput(body) {
  let images = 0, imageBytes = 0
  // Base64 is transport encoding, not language-model text. Reserve a bounded,
  // conservative image estimate; actual provider usage replaces it afterward.
  const encoded = JSON.stringify(body, (key, value) => {
    if (key !== 'image_url' || !value || typeof value !== 'object') return value
    const url = value.url
    if (typeof url !== 'string' || !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(url)) throw httpError(400, 'INVALID_IMAGE_INPUT', 'Image inputs must contain a supported inline image')
    const base64 = url.slice(url.indexOf(',') + 1)
    const size = Math.floor(base64.length * 3 / 4)
    if (!base64.length || /[^A-Za-z0-9+/=]/.test(base64) || size > 8 * 1024 * 1024 || (imageBytes += size) > 12 * 1024 * 1024 || ++images > 24) throw httpError(413, 'IMAGE_INPUT_TOO_LARGE', 'Model image input exceeds the per-request limit')
    return { url: '[image]', detail: value.detail }
  })
  // JSON bytes are transport bytes, not model tokens. Charging one token for
  // every byte made long Skill/tool schemas look 4–5x larger than their
  // provider usage and left no room for a bounded recovery request. Keep a
  // conservative approximation: ASCII JSON averages four characters/token;
  // non-ASCII text is charged at one token/code point. Image content keeps its
  // bounded vision allowance above rather than charging its base64 bytes.
  let ascii = 0, nonAscii = 0
  for (const character of encoded) {
    if (character.codePointAt(0) <= 0x7f) ascii += 1
    else nonAscii += 1
  }
  return Math.ceil(ascii / 4 + nonAscii + body.messages.length * 32 + 512 + images * 8192)
}

/** Models the platform offers by default; FANTASY_MODELS overrides, `*` offers the whole catalog. */
export const DEFAULT_ALLOWED_MODELS = ['gpt-6.1-sol', 'gpt-5.6-sol']

export function createModelProvider({ apiKey, baseUrl, model = '', timeoutMs = 120_000, reasoningEffort, apiFormat = 'chat-completions', allowedModels = null, fetchImpl = globalThis.fetch }) {
  let cached
  let cachedAt = 0
  async function models() {
    if (cached && Date.now() - cachedAt < 60_000) return cached
    if (!apiKey) throw httpError(503, 'MODEL_CROSS_KEY_MISSING', 'Configure MODEL_CROSS_KEY on the server')
    let response, body
    try {
      response = await fetchImpl(providerEndpoint(baseUrl, 'models'), { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) })
      if (response.ok) body = await response.json()
    } catch {
      // Transport and parsing errors can contain private upstream details.
      throw httpError(502, 'MODEL_LIST_FAILED', '暂时拿不到 AI 模型列表，过一会儿再试。')
    }
    if (!response.ok) throw httpError(502, 'MODEL_LIST_FAILED', `Unable to load models (upstream ${response.status})`)
    const entries = new Map()
    for (const item of Array.isArray(body.data) ? body.data : []) {
      const rawId = typeof item === 'string' ? item : item?.id
      if (typeof rawId !== 'string' || !rawId.trim()) continue
      const id = rawId.trim()
      if (entries.has(id)) continue
      const name = typeof item?.name === 'string' ? item.name.trim() : ''
      const providerName = typeof item === 'object' && item
        ? [item.providerName, item.provider?.name, item.provider, item.owned_by].find(value => typeof value === 'string' && value.trim())?.trim()
        : undefined
      // Only presentation strings may leave the server. ModelCross records
      // can also contain credentials, endpoints and internal provider config.
      entries.set(id, { id, ...(name ? { name } : {}), ...(providerName ? { providerName } : {}) })
    }
    // Catalog order also includes internal review models. Prefer a known
    // general-purpose model, while preserving custom catalogs and explicit
    // server configuration (including aliases absent from the catalog).
    // The allowlist both trims the picker and, through resolveModel, rejects
    // requests for any other model. Its order is the picker order.
    if (allowedModels) {
      const allowed = new Map(allowedModels.filter(id => entries.has(id)).map(id => [id, entries.get(id)]))
      entries.clear()
      for (const [id, entry] of allowed) entries.set(id, entry)
    }
    const defaultModel = model
      || ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol'].find(id => entries.has(id))
      || [...entries.keys()].find(id => id !== 'codex-auto-review')
      || null
    cached = { object: 'list', data: [...entries.values()], defaultModel }
    cachedAt = Date.now()
    return cached
  }
  async function resolveModel(requested) {
    const list = await models()
    const selected = (typeof requested === 'string' ? requested.trim() : '') || list.defaultModel
    if (!selected || (!list.data.some((item) => item.id === selected) && selected !== model)) throw httpError(400, 'MODEL_UNAVAILABLE', 'Choose a model available from ModelCross')
    return selected
  }
  async function completion(body, signal) {
    const undispatched = error => {
      Object.defineProperty(error, 'requestDispatched', { value: false })
      return error
    }
    if (!apiKey) throw undispatched(httpError(503, 'MODEL_CROSS_KEY_MISSING', 'Configure MODEL_CROSS_KEY on the server'))
    // Explicit configuration supports controlled compatibility comparisons.
    // Preserve the provider's reasoning default until a value is configured.
    const requestBody = body.model === 'gpt-6.1-sol' && body.reasoning_effort === undefined && reasoningEffort !== undefined
      ? { ...body, reasoning_effort: reasoningEffort }
      : body
    const useResponses = apiFormat === 'responses'
    let payload, endpoint
    try {
      payload = useResponses ? toResponsesRequest(requestBody) : requestBody
      endpoint = providerEndpoint(baseUrl, useResponses ? 'responses' : 'chat/completions')
    } catch (error) {
      // Request conversion and endpoint validation happen before fetch. They
      // cannot have reached the provider and must release the account hold.
      throw undispatched(error)
    }
    // A large tool call can stream for several minutes. Limit inactivity,
    // rather than cutting off a healthy response after a fixed duration.
    const timeout = new AbortController()
    const combined = AbortSignal.any([signal, timeout.signal])
    let timer, closed = false, onAbort, receivedHeaders = false
    const refresh = () => {
      clearTimeout(timer)
      timer = setTimeout(() => timeout.abort(new DOMException('Model response inactivity timeout', 'TimeoutError')), timeoutMs)
      timer.unref?.()
    }
    const cleanup = () => {
      if (closed) return false
      closed = true
      clearTimeout(timer)
      if (onAbort) combined.removeEventListener('abort', onAbort)
      return true
    }
    refresh()
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
        body: JSON.stringify(payload),
        signal: combined,
        // A followed redirect can fail to connect after the first server has
        // already received the request. Keep dispatch accounting unambiguous.
        redirect: 'error',
      })
      receivedHeaders = true
      if (!response.body) { cleanup(); return response }
      refresh()
      const reader = response.body.getReader()
      const stream = new ReadableStream({
        start(controller) {
          onAbort = () => {
            if (!cleanup()) return
            controller.error(combined.reason)
            void reader.cancel(combined.reason).catch(() => {})
          }
          combined.addEventListener('abort', onAbort, { once: true })
          if (combined.aborted) onAbort()
        },
        async pull(controller) {
          try {
            const { value, done } = await reader.read()
            if (closed) return
            if (done) { cleanup(); controller.close(); return }
            if (value.byteLength) refresh()
            controller.enqueue(value)
          } catch (error) { if (cleanup()) controller.error(error) }
        },
        cancel(reason) {
          cleanup()
          // Cancel the reader before aborting fetch, so a consumer's normal
          // early exit is not replaced by the abort error from the source.
          const cancelled = reader.cancel(reason)
          timeout.abort(reason)
          return cancelled
        },
      })
      const wrapped = new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers })
      return useResponses ? responsesToChatResponse(wrapped, { stream: body.stream === true, model: body.model }) : wrapped
    } catch (error) {
      cleanup()
      // These transport errors occur before a connection is established.
      // Header/body timeouts and socket resets may already have reached the
      // model service, so they must retain conservative usage accounting.
      if (!receivedHeaders && error.name === 'TypeError'
        && ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(error.cause?.code)) {
        const failure = httpError(502, 'MODEL_CONNECTION_FAILED', '暂时连不上 AI 服务，过一会儿再试。')
        Object.defineProperty(failure, 'requestDispatched', { value: false })
        Object.defineProperty(failure, 'cause', { value: { code: error.cause.code } })
        throw failure
      }
      throw error
    }
  }
  return { models, resolveModel, completion }
}

// A separate loopback listener exposes only model inference. A worker's sandbox
// can reach this listener without gaining access to the platform API or files.
/** Attempts per model request (first try + automatic retries) before output reaches the worker. */
export const MODEL_ATTEMPTS = 3

export async function createModelGateway({ provider, maxCalls = 48, maxTokens = 200_000, maxOutputTokens = 8192, retryDelayMs = 1000 }) {
  for (const value of [maxCalls, maxTokens, maxOutputTokens]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Model budgets must be positive safe integers')
  }
  const grants = new Map()
  // Keep in-flight handlers addressable after their token is revoked, so the
  // application can wait for final accounting before publishing a terminal run.
  const pendingByToken = new Map()
  const server = createServer(async (req, res) => {
    let grant
    let token, pending, finishPending
    let reservation = 0, estimatedInput = 0, usage, calledUpstream = false, settled = false, walletReservation = null
    let settlement, settlementPromise
    const controller = new AbortController()
    const disconnected = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', disconnected)
    const settle = async (completed, { inputOnly = false } = {}) => {
      if (settled || !reservation) return
      if (settlementPromise) return settlementPromise
      settlementPromise = (async () => {
        // Cache the accounting decision. If SQLite is briefly unavailable, the
        // outer error path can retry the same exact debit instead of changing a
        // measured response into a different estimate.
        if (!settlement) {
          const estimated = !completed || !usage
          const measured = completed && usage
            ? usage
            : (inputOnly ? { inputTokens: estimatedInput, outputTokens: 0, totalTokens: estimatedInput }
              : { inputTokens: estimatedInput, outputTokens: reservation - estimatedInput, totalTokens: reservation })
          settlement = { estimated, measured, reason: completed ? 'usage_missing' : (inputOnly ? 'empty_response' : 'request_incomplete') }
        }
        const { estimated, measured } = settlement
        if (walletReservation) {
          // Once the provider call was dispatched, an incomplete/aborted
          // response is still conservatively charged. Releasing that hold would
          // let repeated disconnects bypass the account's weekly quota even
          // though the run budget has already consumed the reservation. Only a
          // request proven to be undispatched may release its account hold.
          try {
            if (calledUpstream) await grant.onSettle?.(walletReservation, measured)
            else await grant.onRelease?.(walletReservation)
          } catch {
            throw httpError(503, 'TOKEN_SETTLEMENT_FAILED', '用量结算暂时失败，预留额度已保留，请稍后重试。')
          }
          walletReservation = null
        }
        grant.reserved -= reservation
        settled = true
        if (!calledUpstream) return
        const charged = measured
        grant.tokens = Math.min(Number.MAX_SAFE_INTEGER, grant.tokens + charged.totalTokens)
        if (estimated) {
          grant.estimatedCalls += 1
          grant.estimatedTokens = Math.min(Number.MAX_SAFE_INTEGER, grant.estimatedTokens + charged.totalTokens)
          const reason = settlement.reason
          grant.estimationReasons[reason] = (grant.estimationReasons[reason] || 0) + 1
        } else {
          grant.exactCalls += 1
          grant.exactTokens = Math.min(Number.MAX_SAFE_INTEGER, grant.exactTokens + charged.totalTokens)
        }
        grant.cumulativeEstimated ||= estimated
        await grant.onUsage?.({ ...charged, estimated, cumulativeEstimated: grant.cumulativeEstimated,
          ...(estimated ? { estimationReason: settlement.reason } : {}),
          modelCalls: grant.calls, cumulativeTokens: grant.tokens, exactCalls: grant.exactCalls,
          estimatedCalls: grant.estimatedCalls, exactTokens: grant.exactTokens, estimatedTokens: grant.estimatedTokens,
          estimationReasons: { ...grant.estimationReasons }, source: 'modelcross' })
      })()
      try { await settlementPromise } catch (error) { settlementPromise = null; throw error }
    }
    try {
      if (!isLoopback(req.socket.remoteAddress) || req.headers.origin) throw httpError(403, 'FORBIDDEN', 'Model gateway access denied')
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') throw httpError(404, 'NOT_FOUND', 'Not found')
      token = (req.headers.authorization || '').replace(/^Bearer /, '')
      grant = grants.get(token)
      if (!grant || grant.expiresAt < Date.now()) throw httpError(401, 'INVALID_RUN_TOKEN', 'Task model access has expired')
      grant.controllers.add(controller)
      const body = await readJson(req, 16 * 1024 * 1024)
      if (!Array.isArray(body.messages) || !body.messages.length) throw httpError(400, 'MESSAGES_REQUIRED', 'messages are required')
      if (grants.get(token) !== grant || grant.expiresAt < Date.now() || controller.signal.aborted) throw httpError(401, 'INVALID_RUN_TOKEN', 'Task model access has expired')
      // Only requests that can reserve/dispatch need accounting drainage. A
      // slow body upload must not delay task termination; it rechecks the
      // revoked grant above before it can ever reserve tokens.
      pending = new Promise(resolve => { finishPending = resolve })
      const requests = pendingByToken.get(token) || new Set()
      requests.add(pending)
      pendingByToken.set(token, requests)
      body.model = grant.model
      const requestedMax = body.max_tokens ?? body.max_completion_tokens
      delete body.max_tokens
      delete body.max_completion_tokens
      if (body.stream) body.stream_options = { ...(body.stream_options && typeof body.stream_options === 'object' && !Array.isArray(body.stream_options) ? body.stream_options : {}), include_usage: true }
      estimatedInput = estimateModelInput(body)
      let useJsonFallback = false
      let fallbackBusyError = null
      // Retry only a model request that has emitted no usable output, up to
      // MODEL_ATTEMPTS in total with a growing delay. Never restart the Agent
      // task or replay a previous tool invocation here; a failure after output
      // reached the worker is recovered at task level (see app.js).
      for (let attempt = 1; attempt <= MODEL_ATTEMPTS; attempt += 1) {
        if (grants.get(token) !== grant || grant.expiresAt < Date.now() || controller.signal.aborted) throw httpError(401, 'INVALID_RUN_TOKEN', 'Task model access has expired')
        const remaining = maxTokens - grant.tokens - grant.reserved
        if (grant.calls >= maxCalls || remaining <= estimatedInput) throw httpError(429, 'RUN_BUDGET_EXCEEDED', 'Task model budget exceeded')
        body.max_tokens = Math.min(Number.isSafeInteger(requestedMax) && requestedMax > 0 ? requestedMax : maxOutputTokens, maxOutputTokens, remaining - estimatedInput)
        reservation = estimatedInput + body.max_tokens
        const nextCall = grant.calls + 1
        const request = { id: `model-call-${nextCall}`, model: grant.model, attempt, call: nextCall, transport: body.stream && !useJsonFallback ? 'streaming' : 'nonstreaming' }
        try { walletReservation = await grant.onReserve?.({ amount: reservation, call: nextCall, request }) }
        catch (error) { reservation = 0; throw error }
        grant.reserved += reservation
        grant.calls = nextCall
        usage = undefined; calledUpstream = false; settled = false; settlement = undefined; settlementPromise = null
        const requestStartedAt = Date.now()
        const completeRequest = async () => {
          await settle(true)
          grant.failure = null
          await grant.onRequest?.('model.request.completed', { ...request, durationMs: Date.now() - requestStartedAt, ...(usage ? { usage } : {}) })
        }
        const recordUsage = (value) => {
          if (!value || typeof value !== 'object') return
          const inputTokens = value.prompt_tokens ?? value.input_tokens
          const outputTokens = value.completion_tokens ?? value.output_tokens
          if (![inputTokens, outputTokens, inputTokens + outputTokens].every((count) => Number.isSafeInteger(count) && count >= 0)) return
          usage = { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }
        }
        try {
          const requestBody = { ...body }
          if (useJsonFallback) { requestBody.stream = false; delete requestBody.stream_options }
          await grant.onRequest?.('model.request.started', { ...request, durationMs: 0 })
          // Event persistence may yield while the task is cancelled or its
          // grant expires. Do not dispatch or charge a request after that.
          if (grants.get(token) !== grant || grant.expiresAt < Date.now() || controller.signal.aborted) throw httpError(401, 'INVALID_RUN_TOKEN', 'Task model access has expired')
          calledUpstream = true
          const upstream = await provider.completion(requestBody, controller.signal)
          if (!upstream.ok) {
            const busy = upstream.status === 429 || upstream.status >= 500
            let requestId = upstream.headers.get('x-request-id') || upstream.headers.get('request-id') || ''
            // Read only a small error body to extract its support request ID.
            // Never relay the provider's raw message (it may contain secrets).
            let text = ''
            if (upstream.body) for await (const chunk of upstream.body) {
              text += Buffer.from(chunk).toString('utf8').slice(0, 4096 - text.length)
              if (text.length >= 4096) break
            }
            if (!requestId) requestId = text.match(/request id:\s*([A-Za-z0-9_-]{8,128})/i)?.[1] || ''
            if (!/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) requestId = ''
            const error = httpError(upstream.status === 429 ? 429 : 502, busy ? 'MODEL_SERVICE_BUSY' : 'MODEL_CROSS_ERROR', busy
              ? `AI 服务暂时繁忙（HTTP ${upstream.status}），过一会儿再试。`
              : `ModelCross rejected the model request (HTTP ${upstream.status})`)
            error.upstream = { status: upstream.status, ...(requestId ? { requestId } : {}) }
            const retryAfter = upstream.headers.get('retry-after')
            if (retryAfter) {
              const seconds = Number(retryAfter)
              const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()
              if (Number.isFinite(wait) && wait > 0) error.retryDelayMs = Math.min(wait, 5000)
            }
            throw error
          }
          if (!body.stream) {
            const payload = await upstream.json()
            if (payload.error) throw httpError(502, 'MODEL_RESPONSE_ERROR', 'AI 服务这次出错了，过一会儿再试。')
            recordUsage(payload.usage)
            // JSON and SSE must satisfy the same completion contract. HTTP 200
            // with an empty assistant must not be mistaken for a finished turn.
            for await (const _ of relayModelStream(new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } }))) { /* validation only */ }
            await completeRequest()
            json(res, 200, payload)
          } else {
            // Delay HTTP 200 until the protocol validator emits usable data.
            // Empty, comment-only, DONE-only and malformed streams cannot be
            // mistaken by CCB for a completed user/tool-result turn.
            for await (const frame of relayModelStream(upstream, {
              onUsage: recordUsage,
              onComplete: completeRequest,
              atomicToolNames: ['WebSearch', 'WebFetch', 'Read', 'Glob', 'Grep', 'Skill'],
            })) {
              if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
              await writeChunk(res, frame)
            }
            res.end()
          }
          break
        } catch (error) {
          // A proven connect/DNS failure consumed a call attempt but no model
          // tokens. Release its reservation before deciding whether to retry.
          if (error.requestDispatched === false) calledUpstream = false
          if ((error.name === 'TimeoutError' || (!error.code && error.name === 'TypeError')) && !controller.signal.aborted) {
            // DOMException.code is a read-only number (23 for TimeoutError).
            // Replace it with our safe protocol error, rather than mutating it.
            error = httpError(502, 'MODEL_CONNECTION_FAILED', '暂时连不上 AI 服务，过一会儿再试。')
          }
          if (useJsonFallback && error.code === 'MODEL_SERVICE_BUSY') fallbackBusyError = error
          const emptyWithoutOutput = error.code === 'MODEL_STREAM_EMPTY'
            && !error.diagnostics?.hasContent && !error.diagnostics?.hasTools
            && !error.diagnostics?.hasReasoning && !error.diagnostics?.forwarded
          const inputOnlyFailure = emptyWithoutOutput || (error.code === 'MODEL_SERVICE_BUSY' && useJsonFallback)
          await settle(false, { inputOnly: inputOnlyFailure })
          // The final streaming probe exists only to recover a transient JSON
          // fallback failure. If that probe is empty too, preserve the
          // provider busy classification instead of reporting an unrelated
          // protocol-empty error to the worker.
          if (attempt === MODEL_ATTEMPTS && !useJsonFallback && fallbackBusyError && error.code === 'MODEL_STREAM_EMPTY') error = fallbackBusyError
          const retry = attempt < MODEL_ATTEMPTS && grant.calls < maxCalls && maxTokens - grant.tokens - grant.reserved > estimatedInput
            && !res.headersSent && !res.destroyed && !controller.signal.aborted && grants.get(token) === grant && grant.expiresAt >= Date.now()
            && ['MODEL_STREAM_EMPTY', 'MODEL_STREAM_INCOMPLETE', 'MODEL_STREAM_TOOL_INVALID', 'MODEL_SERVICE_BUSY', 'MODEL_CONNECTION_FAILED', 'MODEL_RESPONSE_TIMEOUT'].includes(error.code)
          // An empty/broken stream is retried as JSON; if the provider rejects
          // the JSON fallback as busy, the next attempt goes back to streaming.
          if (retry && body.stream && ['MODEL_STREAM_EMPTY', 'MODEL_STREAM_INCOMPLETE'].includes(error.code)) useJsonFallback = true
          else if (useJsonFallback && error.code === 'MODEL_SERVICE_BUSY') useJsonFallback = false
          grant.failure = { code: error.code || 'MODEL_GATEWAY_ERROR', message: error.status ? error.message : 'AI 服务没有回应，过一会儿再试。' }
          const waitMs = error.retryDelayMs ?? retryDelayMs * 2 ** (attempt - 1)
          await grant.onDiagnostic?.({ ...request, ...grant.failure, durationMs: Date.now() - requestStartedAt, willRetry: retry,
            ...(retry ? { retryDelayMs: waitMs, retryMode: useJsonFallback ? 'nonstreaming' : 'same_protocol' } : {}),
            ...(error.upstream ? { upstream: error.upstream } : {}),
            ...(error.diagnostics ? { protocol: error.diagnostics } : {}),
          })
          if (!retry) throw error
          await delay(waitMs, undefined, { signal: controller.signal })
        }
      }
    } catch (error) {
      controller.abort()
      await settle(false).catch(() => { /* Keep failed account holds; never convert a failed debit into free usage. */ })
      if (grant) grant.failure = { code: error.code || 'MODEL_GATEWAY_ERROR', message: error.status ? error.message : 'AI 服务没有回应，过一会儿再试。' }
      if (res.headersSent) res.destroy()
      else json(res, error.status || 502, { error: { code: error.code || 'MODEL_GATEWAY_ERROR', message: error.status ? error.message : 'Model request failed or timed out' } })
    } finally {
      grant?.controllers.delete(controller)
      res.off('close', disconnected)
      if (finishPending) {
        const requests = pendingByToken.get(token)
        requests?.delete(pending)
        if (!requests?.size) pendingByToken.delete(token)
        finishPending()
      }
    }
  })
  server.headersTimeout = 15_000
  server.requestTimeout = 180_000
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    issue({ runId, model, durationMs, onUsage, onDiagnostic, onRequest, onReserve, onSettle, onRelease }) {
      const token = randomBytes(32).toString('base64url')
      grants.set(token, { runId, model, expiresAt: Date.now() + durationMs, calls: 0, tokens: 0, reserved: 0,
        exactCalls: 0, estimatedCalls: 0, exactTokens: 0, estimatedTokens: 0, estimationReasons: {},
        cumulativeEstimated: false, controllers: new Set(), onUsage, onDiagnostic, onRequest, onReserve, onSettle, onRelease, failure: null })
      return token
    },
    failure(token) { return grants.get(token)?.failure || null },
    /** Whether a task's model access is still valid (not revoked or expired). */
    active(token) { const grant = grants.get(token); return Boolean(grant && grant.expiresAt >= Date.now()) },
    /** Forget a recorded failure once the task has recovered from it by resuming. */
    clearFailure(token) { const grant = grants.get(token); if (grant) grant.failure = null },
    revoke(token) {
      const grant = grants.get(token)
      grants.delete(token)
      for (const controller of grant?.controllers || []) controller.abort()
    },
    async drain(token) { await Promise.all(pendingByToken.get(token) || []) },
    async close() {
      for (const grant of grants.values()) for (const controller of grant.controllers) controller.abort()
      grants.clear()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
