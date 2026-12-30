/**
 * Small, dependency-free client for an OpenAI-compatible chat completions API.
 *
 * The browser talks to `/api/chat/completions` by default. In development the
 * Vite middleware in `vite.config.js` forwards that request to ModelCross and
 * keeps MODEL_CROSS_KEY on the server. The browser client deliberately has no
 * API-key or direct-provider URL fallback: VITE_* values are public bundle
 * configuration and must never be used for credentials.
 */

export const DEFAULT_ENDPOINT = '/api/chat/completions'

/**
 * Turn either a ModelCross base URL or a complete endpoint into a chat
 * completions endpoint. Relative `/api/chat/completions` is intentionally
 * left untouched so it can be handled by the same-origin proxy.
 */
export function resolveChatCompletionsEndpoint(value = DEFAULT_ENDPOINT) {
  const raw = String(value || DEFAULT_ENDPOINT).trim()
  if (!raw) return DEFAULT_ENDPOINT

  const isRelative = raw.startsWith('/')
  if (isRelative) {
    const path = raw.replace(/\/+$/, '')
    if (/\/chat\/completions$/.test(path)) return path
    if (/\/(?:api|v1)$/.test(path)) return `${path}/chat/completions`
    return path
  }

  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    // Let fetch report malformed custom URLs while keeping a useful default.
    return raw
  }

  const path = parsed.pathname.replace(/\/+$/, '')
  if (/\/chat\/completions$/.test(path)) return parsed.toString()
  parsed.pathname = /\/(?:api|v1)$/.test(path)
    ? `${path}/chat/completions`
    : `${path}/v1/chat/completions`
  return parsed.toString()
}

/**
 * Parse complete Server-Sent Events from a string. Events without a `data:`
 * field (comments, event names, retry hints) are ignored. The function also
 * accepts the final event without a terminating blank line, which is useful
 * when a non-streaming response is fed into the parser in tests.
 */
export function parseSseEvents(input) {
  const text = String(input || '')
  const blocks = text.split(/\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r\n|\r\r/)
  return blocks
    .map(parseSseDataBlock)
    .filter((event) => event !== null)
}

function parseSseDataBlock(block) {
  const data = String(block || '')
    .split(/\r\n|\n|\r/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
  return data.length ? data.join('\n') : null
}

function consumeSseBuffer(buffer, flush = false) {
  const events = []
  let start = 0
  // Do not express this as `(?:\r\n|\n|\r){2}`: the regex engine may
  // backtrack and treat one CRLF as two one-byte line endings.
  const boundary = /\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r\n|\r\r/g
  let match
  while ((match = boundary.exec(buffer))) {
    const block = buffer.slice(start, match.index)
    const event = parseSseDataBlock(block)
    if (event !== null) events.push(event)
    start = match.index + match[0].length
  }

  const remainder = buffer.slice(start)
  if (flush && remainder) {
    const event = parseSseDataBlock(remainder)
    if (event !== null) events.push(event)
    return { events, remainder: '' }
  }
  return { events, remainder }
}

export class ModelClientError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message)
    this.name = 'ModelClientError'
    this.status = status
    this.code = code
    this.details = details
  }
}

function contentFromDelta(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((part) => {
      if (typeof part === 'string') return part
      if (!part || typeof part !== 'object') return ''
      return part.text || part.content || ''
    })
    .join('')
}

function extractContent(payload) {
  const choice = payload?.choices?.[0]
  return contentFromDelta(choice?.delta?.content ?? choice?.message?.content)
}

function extractError(payload) {
  if (!payload || typeof payload !== 'object') return null
  const value = payload.error
  if (!value) return null
  if (typeof value === 'string') return value
  return value.message || value.detail || 'Model provider returned an error'
}

async function responseError(response) {
  let details
  const text = await response.text().catch(() => '')
  try {
    details = text ? JSON.parse(text) : undefined
  } catch {
    details = text || undefined
  }
  const message = extractError(details) || (typeof details === 'string' ? details : '') || `Model request failed (${response.status})`
  return new ModelClientError(message, {
    status: response.status,
    code: details?.error?.code || details?.code || 'HTTP_ERROR',
    details,
  })
}

function emitStatus(onStatus, phase, extra = {}) {
  if (typeof onStatus === 'function') onStatus({ phase, ...extra })
}

/**
 * Stream a chat completion and call `onDelta` for every text fragment.
 *
 * Resolves to `{ content, finishReason, usage, model }`. Abort by passing an
 * AbortSignal; an AbortError is rethrown so callers can distinguish it from a
 * provider failure.
 */
export async function streamChatCompletion({
  messages,
  model,
  endpoint = DEFAULT_ENDPOINT,
  signal,
  temperature,
  maxTokens,
  body: extraBody = {},
  headers: extraHeaders = {},
  onDelta,
  onStatus,
  onError,
} = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError('streamChatCompletion requires a non-empty messages array')
  }

  const requestBody = {
    ...extraBody,
    messages,
    stream: true,
  }
  if (model !== undefined && model !== null && String(model).trim()) requestBody.model = model
  if (temperature !== undefined) requestBody.temperature = temperature
  if (maxTokens !== undefined) requestBody.max_tokens = maxTokens

  const headers = {
    Accept: 'text/event-stream, application/json',
    'Content-Type': 'application/json',
    ...extraHeaders,
  }
  // Authorization belongs to the server-side proxy. Strip a caller-supplied
  // value as a last line of defence against accidentally shipping a key.
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'authorization') delete headers[key]
  }

  const url = resolveChatCompletionsEndpoint(endpoint)
  emitStatus(onStatus, 'connecting', { url })

  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') emitStatus(onStatus, 'aborted')
    else emitStatus(onStatus, 'error', { error })
    if (error?.name !== 'AbortError') onError?.(error)
    throw error
  }

  if (!response.ok) {
    const error = await responseError(response)
    emitStatus(onStatus, 'error', { error })
    onError?.(error)
    throw error
  }

  let content = ''
  let finishReason
  let usage
  let responseModel
  let buffer = ''
  let streamFinished = false
  let sawDone = false

  const processEvent = (eventData) => {
    if (!eventData) return false
    if (eventData.trim() === '[DONE]') {
      sawDone = true
      return true
    }
    let payload
    try {
      payload = JSON.parse(eventData)
    } catch (error) {
      throw new ModelClientError('Invalid SSE data from model provider', {
        code: 'INVALID_SSE_JSON',
        details: eventData,
      })
    }
    const providerError = extractError(payload)
    if (providerError) {
      throw new ModelClientError(providerError, {
        code: payload.error?.code || 'PROVIDER_ERROR',
        details: payload,
      })
    }

    responseModel ||= payload.model
    usage ||= payload.usage
    const choice = payload.choices?.[0]
    finishReason ||= choice?.finish_reason || undefined
    const delta = extractContent(payload)
    if (delta) {
      content += delta
      onDelta?.(delta, { content, payload })
      emitStatus(onStatus, 'streaming', { delta, content })
    }
    return false
  }

  try {
    // Some compatible gateways return JSON when streaming is unavailable. It
    // is still useful to treat that response as one final completion.
    const contentType = response.headers?.get?.('content-type') || ''
    if (!response.body || !contentType.toLowerCase().includes('text/event-stream')) {
      const payload = await response.json()
      const providerError = extractError(payload)
      if (providerError) throw new ModelClientError(providerError, { code: 'PROVIDER_ERROR', details: payload })
      responseModel = payload.model
      usage = payload.usage
      finishReason = payload.choices?.[0]?.finish_reason
      const delta = extractContent(payload)
      if (delta) {
        content = delta
        onDelta?.(delta, { content, payload })
      }
    } else {
      const reader = response.body.getReader()
      try {
        const decoder = new TextDecoder()
        let done = false
        while (!done && !sawDone) {
          const chunk = await reader.read()
          done = chunk.done
          streamFinished = done
          buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !done })
          const consumed = consumeSseBuffer(buffer, done)
          buffer = consumed.remainder
          for (const eventData of consumed.events) {
            if (processEvent(eventData)) {
              try { await reader.cancel() } catch { /* stream already closed */ }
              streamFinished = true
              break
            }
          }
        }
        if (!sawDone && !finishReason) {
          throw new ModelClientError('Model stream ended before completion', {
            code: 'STREAM_INTERRUPTED',
          })
        }
      } finally {
        if (!streamFinished && !sawDone) {
          try { await reader.cancel() } catch { /* stream already closed */ }
        }
        try { reader.releaseLock() } catch { /* reader already released */ }
      }
    }
  } catch (error) {
    if (error?.name === 'AbortError') emitStatus(onStatus, 'aborted')
    else {
      emitStatus(onStatus, 'error', { error })
      onError?.(error)
    }
    throw error
  }

  const result = {
    content,
    finishReason,
    usage,
    model: responseModel || model,
  }
  emitStatus(onStatus, 'done', result)
  return result
}

/**
 * A small set of well-known OpenAI-compatible ids used only when a gateway
 * cannot expose its `/models` endpoint. They keep the selector useful while
 * preserving an empty (gateway default) selection in the shell. The proxy
 * still validates the selected id with the provider when a request is sent.
 */
/**
 * Pick the model a person should see selected.
 * Keep their saved ordinary model when the gateway still lists it. Migrate
 * old automatic internal-review selections unless the server explicitly
 * selects that model. Otherwise use the gateway default, then the first
 * ordinary model. An empty result lets the gateway choose.
 */
export function resolveSelectedModel(current, models, defaultModel) {
  const available = new Set()
  for (const item of Array.isArray(models) ? models : []) {
    const id = String((typeof item === 'string' ? item : item?.id) || '').trim()
    if (id) available.add(id)
  }
  const saved = String(current || '').trim()
  const preferred = String(defaultModel || '').trim()
  if (saved && available.has(saved) && (saved !== 'codex-auto-review' || saved === preferred)) return saved
  if (preferred && available.has(preferred)) return preferred
  return [...available].find(id => id !== 'codex-auto-review') || ''
}

export const FALLBACK_MODEL_OPTIONS = Object.freeze([
  { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
  { id: 'gpt-4o', label: 'GPT-4o' },
  { id: 'claude-3-5-sonnet', label: 'Claude 3.5 Sonnet' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat' },
  { id: 'qwen-plus', label: 'Qwen Plus' },
])

function modelLabel(id) {
  return String(id)
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

/** Keep only public model labels and a string provider display name. */
export function normalizeModelOptions(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const options = []
  for (const item of value) {
    const id = typeof item === 'string' ? item : item?.id || item?.name || item?.model || item?.slug
    const normalizedId = String(id || '').trim()
    if (!normalizedId || seen.has(normalizedId)) continue
    seen.add(normalizedId)
    const label = typeof item === 'object' && item
      ? String(item.label || item.name || normalizedId).trim()
      : modelLabel(normalizedId)
    const providerName = typeof item === 'object' && item
      ? [item.providerName, item.provider?.name, item.provider, item.owned_by].find(value => typeof value === 'string' && value.trim())?.trim()
      : undefined
    options.push({ id: normalizedId, label: label || normalizedId, ...(providerName ? { providerName } : {}) })
  }
  return options
}

/**
 * Fetch the public model list exposed by the same-origin server proxy.
 *
 * `fallbackOnError` is opt-in so existing callers can keep strict error
 * handling. The app uses it for Settings: a temporary `/models` outage should
 * not make the settings surface unusable, and the returned `error` remains
 * available for an honest status message.
 */
export async function fetchAvailableModels({ endpoint = '/api/models', signal, fallbackOnError = false } = {}) {
  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) throw await responseError(response)
    const payload = await response.json()
    const models = normalizeModelOptions(payload?.data)
    return {
      models,
      defaultModel: typeof payload?.defaultModel === 'string' && payload.defaultModel.trim()
        ? payload.defaultModel.trim()
        : payload?.defaultModel === null ? null : resolveSelectedModel('', models) || null,
      source: 'gateway',
      contextWindow: Number.isSafeInteger(payload?.contextWindow) ? payload.contextWindow : null,
    }
  } catch (error) {
    if (!fallbackOnError || error?.name === 'AbortError') throw error
    return {
      models: FALLBACK_MODEL_OPTIONS.map((option) => ({ ...option })),
      defaultModel: null,
      source: 'fallback',
      error,
    }
  }
}

export default streamChatCompletion
