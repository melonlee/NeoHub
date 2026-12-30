import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FALLBACK_MODEL_OPTIONS,
  ModelClientError,
  fetchAvailableModels,
  normalizeModelOptions,
  parseSseEvents,
  resolveChatCompletionsEndpoint,
  resolveSelectedModel,
  streamChatCompletion,
} from '../src/lib/modelClient.js'

const encoder = new TextEncoder()

function sseResponse(chunks, { status = 200, contentType = 'text/event-stream' } = {}) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  }), { status, headers: { 'content-type': contentType } })
}

function completionMessages() {
  return [{ role: 'user', content: 'hello' }]
}

test('parses CRLF SSE blocks without splitting a single line ending', () => {
  assert.deepEqual(parseSseEvents('data: {"x":1}\r\ndata: {"y":2}\r\n\r\ndata: [DONE]\r\n\r\n'), [
    '{"x":1}\n{"y":2}',
    '[DONE]',
  ])
})

test('emits UTF-8 text split across network chunks and resolves on DONE', async () => {
  const text = '你好，世界'
  const bytes = encoder.encode(`data: {"choices":[{"delta":{"content":"${text}"}}]}\n\ndata: [DONE]\n\n`)
  const splitAt = bytes.findIndex((value, index) => index > 8 && (value & 0xc0) === 0x80)
  const chunks = [bytes.slice(0, splitAt), bytes.slice(splitAt)]
  globalThis.fetch = async () => sseResponse(chunks)
  const deltas = []
  const result = await streamChatCompletion({ messages: completionMessages(), onDelta: (delta) => deltas.push(delta) })
  assert.equal(result.content, text)
  assert.deepEqual(deltas, [text])
})

test('accepts an empty completion when the provider sends DONE', async () => {
  globalThis.fetch = async () => sseResponse(['data: [DONE]\n\n'])
  const result = await streamChatCompletion({ messages: completionMessages() })
  assert.equal(result.content, '')
})

test('rejects an interrupted stream without DONE or finish_reason', async () => {
  globalThis.fetch = async () => sseResponse(['data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'])
  await assert.rejects(
    () => streamChatCompletion({ messages: completionMessages() }),
    (error) => error instanceof ModelClientError && error.code === 'STREAM_INTERRUPTED',
  )
})

test('accepts EOF when a choice includes finish_reason', async () => {
  globalThis.fetch = async () => sseResponse([
    'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
    'data: {"choices":[{"finish_reason":"stop"}]}\n\n',
  ])
  const result = await streamChatCompletion({ messages: completionMessages() })
  assert.equal(result.content, 'ok')
  assert.equal(result.finishReason, 'stop')
})

test('surfaces HTTP and provider SSE errors without leaking secrets', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'bad_key', message: 'Invalid token' } }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  })
  await assert.rejects(
    () => streamChatCompletion({ messages: completionMessages() }),
    (error) => error instanceof ModelClientError && error.status === 401 && error.message === 'Invalid token',
  )

  globalThis.fetch = async () => sseResponse(['data: {"error":{"message":"provider down"}}\n\n'])
  await assert.rejects(
    () => streamChatCompletion({ messages: completionMessages() }),
    (error) => error instanceof ModelClientError && error.message === 'provider down',
  )
})

test('rethrows AbortError and reports aborted status', async () => {
  const controller = new AbortController()
  const statuses = []
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.signal, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    throw new DOMException('aborted', 'AbortError')
  }
  const pending = streamChatCompletion({ messages: completionMessages(), signal: controller.signal, onStatus: (status) => statuses.push(status.phase) })
  controller.abort()
  await assert.rejects(() => pending, (error) => error.name === 'AbortError')
  assert.deepEqual(statuses, ['connecting', 'aborted'])
})

test('uses same-origin proxy and does not attach a browser API key', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/chat/completions')
    assert.equal('authorization' in Object.fromEntries(Object.entries(options.headers).map(([key, value]) => [key.toLowerCase(), value])), false)
    const body = JSON.parse(options.body)
    assert.equal(body.stream, true)
    assert.equal('model' in body, false)
    return sseResponse(['data: [DONE]\n\n'])
  }
  await streamChatCompletion({ messages: completionMessages() })
  assert.equal(resolveChatCompletionsEndpoint(), '/api/chat/completions')
})

test('sends an explicitly selected model through the same-origin proxy', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/chat/completions')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'gateway-model')
    return sseResponse(['data: [DONE]\n\n'])
  }
  const result = await streamChatCompletion({ messages: completionMessages(), model: 'gateway-model' })
  assert.equal(result.model, 'gateway-model')
})

test('normalizes and de-duplicates models, keeping only the provider display name', () => {
  assert.deepEqual(normalizeModelOptions([
    { id: ' gpt-4o-mini ', name: 'GPT-4o mini', owned_by: 'provider' },
    { id: 'gpt-4o-mini', name: 'duplicate' },
    'deepseek-chat',
    { model: 'qwen-plus' },
    { id: '' },
  ]), [
    { id: 'gpt-4o-mini', label: 'GPT-4o mini', providerName: 'provider' },
    { id: 'deepseek-chat', label: 'Deepseek Chat' },
    { id: 'qwen-plus', label: 'qwen-plus' },
  ])
})

test('fetches gateway models and derives a default when the proxy omits one', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/models')
    assert.equal(options.method, 'GET')
    return new Response(JSON.stringify({ data: [{ id: 'gateway-model', owned_by: 'provider' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const result = await fetchAvailableModels()
  assert.equal(result.source, 'gateway')
  assert.equal(result.defaultModel, 'gateway-model')
  assert.deepEqual(result.models, [{ id: 'gateway-model', label: 'gateway-model', providerName: 'provider' }])
})

test('keeps a saved model when the gateway still offers it', () => {
  assert.equal(resolveSelectedModel('claude', [{ id: 'claude' }, { id: 'gpt' }], 'gpt'), 'claude')
})

test('falls back to the gateway default when the saved model is gone', () => {
  assert.equal(resolveSelectedModel('old-model', [{ id: 'gpt' }, { id: 'deepseek' }], 'deepseek'), 'deepseek')
})

test('uses the first gateway model when no default is marked', () => {
  assert.equal(resolveSelectedModel('', [{ id: 'first' }, { id: 'second' }], null), 'first')
})

test('returns empty when the gateway lists no models', () => {
  assert.equal(resolveSelectedModel('saved', [], 'saved'), '')
})

test('returns UI fallback models while retaining the gateway error', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'unavailable' } }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  })
  const result = await fetchAvailableModels({ fallbackOnError: true })
  assert.equal(result.source, 'fallback')
  assert.equal(result.defaultModel, null)
  assert.equal(result.error.status, 503)
  assert.deepEqual(result.models, FALLBACK_MODEL_OPTIONS)
})

test('cancels and releases the reader on an SSE provider error', async () => {
  let cancelled = false
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"error":{"message":"no quota"}}\n\n'))
    },
    cancel() { cancelled = true },
  })
  globalThis.fetch = async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  await assert.rejects(() => streamChatCompletion({ messages: completionMessages() }), /no quota/)
  assert.equal(cancelled, true)
  assert.equal(stream.locked, false)
})

test('reports AbortError when generation is cancelled while reading', async () => {
  const controller = new AbortController()
  const statuses = []
  let streamController
  const stream = new ReadableStream({ start(value) { streamController = value } })
  globalThis.fetch = async (_url, options) => {
    options.signal.addEventListener('abort', () => streamController.error(new DOMException('aborted', 'AbortError')), { once: true })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }
  const pending = streamChatCompletion({ messages: completionMessages(), signal: controller.signal, onStatus: ({ phase }) => statuses.push(phase) })
  await new Promise((resolve) => setTimeout(resolve, 0))
  controller.abort()
  await assert.rejects(() => pending, (error) => error.name === 'AbortError')
  assert.equal(statuses.at(-1), 'aborted')
  assert.equal(stream.locked, false)
})


test('retains string provider names without passing credentials or metadata into model options', () => {
  const secret = 'never-copy-this-credential'
  const result = normalizeModelOptions([
    { id: 'a', providerName: ' Public provider ', provider: { name: 'Other', apiKey: secret }, apiKey: secret, endpoint: 'https://private.invalid' },
    { id: 'b', provider: { name: ' Nested provider ', apiKey: secret }, metadata: { token: secret } },
    { id: 'c', provider: 'String provider' },
    { id: 'd', providerName: { token: secret }, provider: { name: { token: secret } }, owned_by: 42 },
    { id: 'e', providerName: '  ', provider: {}, owned_by: 'Owner' },
  ])
  assert.deepEqual(result, [
    { id: 'a', label: 'a', providerName: 'Public provider' },
    { id: 'b', label: 'b', providerName: 'Nested provider' },
    { id: 'c', label: 'c', providerName: 'String provider' },
    { id: 'd', label: 'd' },
    { id: 'e', label: 'e', providerName: 'Owner' },
  ])
  assert.equal(JSON.stringify(result).includes(secret), false)
})
