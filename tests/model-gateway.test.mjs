import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createModelGateway, createModelProvider, providerEndpoint, estimateModelInput } from '../server/model-gateway.js'

test('normalizes provider endpoints while keeping credentials server-side', async () => {
  assert.equal(providerEndpoint('https://models.test/v1/chat/completions', 'models'), 'https://models.test/v1/models')
  assert.equal(providerEndpoint('https://models.test/v1/responses', 'models'), 'https://models.test/v1/models')
  assert.equal(providerEndpoint('https://models.test', 'chat/completions'), 'https://models.test/v1/chat/completions')
  let options
  const provider = createModelProvider({ apiKey: 'server-secret', baseUrl: 'https://models.test', fetchImpl: async (url, request) => {
    options = request
    return new Response(JSON.stringify({ data: [{ id: 'model-a', secret: 'hidden' }, { id: 'model-a' }] }))
  } })
  assert.deepEqual(await provider.models(), { object: 'list', data: [{ id: 'model-a' }], defaultModel: 'model-a' })
  assert.equal(options.headers.Authorization, 'Bearer server-secret')
  await assert.rejects(() => provider.resolveModel('not-allowed'), (error) => error.code === 'MODEL_UNAVAILABLE')
})

test('model list retains only normalized display names and provider grouping strings', async () => {
  const secret = 'never-expose-provider-secret'
  let requests = 0
  const provider = createModelProvider({ apiKey: secret, baseUrl: 'https://models.test', fetchImpl: async () => {
    requests++
    return Response.json({ secret, data: [
      { id: ' alpha ', name: ' Alpha display ', providerName: ' Public provider ', provider: { name: 'ignored', apiKey: secret }, apiKey: secret, endpoint: `https://${secret}.invalid`, pricing: { token: secret } },
      { id: 'alpha', name: 'Duplicate ignored', providerName: 'Duplicate provider' },
      { id: 'beta', name: { token: secret }, provider: { name: ' Nested provider ', token: secret } },
      { id: 'gamma', name: ' ', provider: ' String provider ', key: secret },
      { id: 'delta', providerName: {}, provider: { name: 42 }, owned_by: ' Owner provider ' },
      { id: 'epsilon', providerName: ' ', provider: {}, owned_by: false },
      ' legacy ', null, false, { id: 23 }, { id: ' ' },
    ] })
  } })
  const expected = { object: 'list', data: [
    { id: 'alpha', name: 'Alpha display', providerName: 'Public provider' },
    { id: 'beta', providerName: 'Nested provider' },
    { id: 'gamma', providerName: 'String provider' },
    { id: 'delta', providerName: 'Owner provider' },
    { id: 'epsilon' }, { id: 'legacy' },
  ], defaultModel: 'alpha' }
  assert.deepEqual(await provider.models(), expected)
  assert.ok(!JSON.stringify(await provider.models()).includes(secret))
  assert.equal(await provider.resolveModel('beta'), 'beta')
  assert.equal(await provider.resolveModel(''), 'alpha')
  assert.equal(requests, 1, 'safe model metadata remains cached')
})

test('the configured GPT alias gets an explicit reasoning default without affecting other models or explicit choices', async () => {
  const requests = []
  const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', apiFormat: 'chat-completions', reasoningEffort: 'low', fetchImpl: async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
  } })
  for (const input of [
    { model: 'gpt-6.1-sol' },
    { model: 'gpt-6.1-sol', reasoning_effort: 'high' },
    { model: 'another-model' },
  ]) {
    const body = { ...input, messages: [{ role: 'user', content: 'hello' }] }
    const before = structuredClone(body)
    await (await provider.completion(body, new AbortController().signal)).text()
    assert.deepEqual(body, before, 'provider defaults must not mutate the gateway request')
  }
  assert.equal(requests[0].reasoning_effort, 'low')
  assert.equal(requests[1].reasoning_effort, 'high')
  assert.equal(Object.hasOwn(requests[2], 'reasoning_effort'), false)
})

test('Responses routing preserves the selected model and supports an explicit Chat fallback', async () => {
  for (const [apiFormat, model, resource] of [
    [undefined, 'gpt-6.1-sol', 'chat/completions'],
    [undefined, 'another-model', 'chat/completions'],
    ['chat-completions', 'gpt-6.1-sol', 'chat/completions'],
    ['responses', 'gpt-6.1-sol', 'responses'],
    ['responses', 'another-model', 'responses'],
  ]) {
    let actualUrl, actualBody
    const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', apiFormat, reasoningEffort: 'low', fetchImpl: async (url, options) => {
      actualUrl = url; actualBody = JSON.parse(options.body)
      return url.endsWith('/responses')
        ? Response.json({ id: 'resp_fixture', object: 'response', model, status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ready' }] }], usage: { input_tokens: 12, output_tokens: 2 } })
        : Response.json({ choices: [{ message: { role: 'assistant', content: 'ready' }, finish_reason: 'stop' }] })
    } })
    const request = { model, messages: [{ role: 'user', content: 'hello' }], stream: false, max_tokens: 8192 }
    const before = structuredClone(request)
    const payload = await (await provider.completion(request, new AbortController().signal)).json()
    assert.equal(actualUrl, `https://models.test/v1/${resource}`)
    assert.equal(actualBody.model, model, 'the transport must never substitute a different model')
    assert.deepEqual(request, before)
    assert.equal(payload.choices[0].message.content, 'ready')
    if (resource === 'responses') {
      assert.equal(actualBody.max_output_tokens, 8192)
      assert.equal(payload.usage.prompt_tokens, 12)
      assert.equal(payload.usage.completion_tokens, 2)
      if (model === 'gpt-6.1-sol') assert.equal(actualBody.reasoning.effort, 'low')
    }
  }
})

test('default provider requests do not change the selected protocol or reasoning effort', async () => {
  let request, url
  const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', fetchImpl: async (target, options) => {
    url = target; request = JSON.parse(options.body)
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
  } })
  const body = { model: 'gpt-6.1-sol', messages: [{ role: 'user', content: 'hello' }] }
  await (await provider.completion(body, new AbortController().signal)).text()
  assert.equal(url, 'https://models.test/v1/chat/completions')
  assert.deepEqual(request, body)
})

test('image transport bytes do not exhaust text token budgets and oversized media stays bounded', async t => {
  const image = `data:image/png;base64,${Buffer.alloc(300_000, 17).toString('base64')}`
  const body = { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: image } }] }] }
  assert.ok(estimateModelInput(body) < 10000)
  let seen
  const gateway = await createModelGateway({ provider: { completion: async input => {
    seen = input
    return new Response(JSON.stringify({ choices: [{ message: { content: 'image read' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1500, completion_tokens: 3 } }))
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'image', model: 'vision-model', durationMs: 10000 })
  assert.equal((await completionRequest(gateway, token, body)).status, 200)
  assert.equal(seen.messages[0].content[0].image_url.url, image)
  assert.throws(() => estimateModelInput({ messages: [{ content: Array.from({ length: 25 }, () => ({ image_url: { url: 'data:image/png;base64,eA==' } })) }] }), e => e.code === 'IMAGE_INPUT_TOO_LARGE')
})

test('run token pins the model, preserves tools and non-streaming, limits calls and revokes access', async (t) => {
  const calls = []
  const usage = []
  const gateway = await createModelGateway({ maxCalls: 2, maxTokens: 1000, maxOutputTokens: 64, provider: { completion: async (body) => {
    calls.push(body)
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 3 } }), { headers: { 'content-type': 'application/json' } })
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'run-a', model: 'allowed-model', durationMs: 10000, onUsage: (value) => usage.push(value) })
  const request = (credential = token) => fetch(`${gateway.url}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'injected-model', stream: false, max_tokens: 2000, messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'Read', parameters: { type: 'object' } } }] }) })
  assert.equal((await request()).status, 200)
  assert.equal(calls[0].model, 'allowed-model')
  assert.equal(calls[0].stream, false)
  assert.equal(calls[0].max_tokens, 64)
  assert.equal(calls[0].tools[0].function.name, 'Read')
  assert.equal((await request()).status, 200)
  assert.equal((await request()).status, 429)
  assert.equal(usage.at(-1).cumulativeTokens, 14)
  assert.equal(usage.at(-1).estimated, false)
  gateway.revoke(token)
  assert.equal((await request()).status, 401)
  assert.equal((await fetch(`${gateway.url.replace('/v1', '')}/api/runs`)).status, 404)
})

test('forwards fragmented SSE tool calls and captures usage without a trailing newline', async (t) => {
  const usage = []
  const frames = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"Read","arguments":"{\\\"path\\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\\"a.csv\\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}',
  ]
  const gateway = await createModelGateway({ provider: { completion: async () => new Response(new ReadableStream({ start(controller) {
    const encoder = new TextEncoder()
    const bytes = encoder.encode(frames.join(''))
    controller.enqueue(bytes.slice(0, 17)); controller.enqueue(bytes.slice(17)); controller.close()
  } }), { headers: { 'content-type': 'text/event-stream' } }) } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'run', model: 'm', durationMs: 10000, onUsage: (value) => usage.push(value) })
  const response = await fetch(`${gateway.url}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'read' }], stream: true }) })
  assert.equal(await response.text(), frames.join('') + '\n\n')
  assert.equal(usage[0].totalTokens, 15)
})

test('does not return provider credential errors to the worker', async (t) => {
  const usage = []
  const gateway = await createModelGateway({ maxTokens: 600, maxOutputTokens: 1000, provider: { completion: async () => new Response('bad key: server-secret', { status: 401 }) } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 1000, onUsage: (value) => usage.push(value) })
  const response = await fetch(`${gateway.url}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) })
  const body = await response.text()
  assert.equal(response.status, 502)
  assert.ok(!body.includes('server-secret'))
  assert.ok(body.includes('401'))
  assert.equal(usage[0].estimated, true)
  assert.equal(usage[0].totalTokens, 600)
  assert.equal((await completionRequest(gateway, token)).status, 429)
})

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function completionRequest(gateway, token, body = {}) {
  return fetch(`${gateway.url}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...body }),
  })
}

async function refusedConnectionUrl() {
  const listener = createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + listener.address().port
  await new Promise(resolve => listener.close(resolve))
  return url
}

test('a real refused local connection is marked as not dispatched without exposing transport details', async () => {
  const provider = createModelProvider({ apiKey: 'fixture-secret', baseUrl: await refusedConnectionUrl() })
  await assert.rejects(provider.completion({ model: 'm', messages: [{ role: 'user', content: 'hello' }] }, new AbortController().signal), error => {
    assert.equal(error.requestDispatched, false)
    assert.doesNotMatch(JSON.stringify(error), /fixture-secret/)
    return true
  })
})

test('only explicit pre-connection failures can release an undispatched request reservation', async () => {
  for (const code of ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_HEADERS_TIMEOUT', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']) {
    const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', fetchImpl: async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('private transport details'), { code, hostname: 'private-host', address: 'private-address' }) })
    } })
    await assert.rejects(provider.completion({ model: 'm', messages: [{ role: 'user', content: 'hello' }] }, new AbortController().signal), error => {
      assert.equal(error.requestDispatched === false, ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code), code)
      if (error.requestDispatched === false) {
        assert.deepEqual(error.cause, { code })
        assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').enumerable, false)
        assert.doesNotMatch(JSON.stringify(error) + JSON.stringify(error.cause), /private transport|private-host|private-address/)
      }
      return true
    })
  }
  const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', fetchImpl: async () => {
    throw new DOMException('response headers deadline', 'TimeoutError')
  } })
  await assert.rejects(provider.completion({ messages: [{ role: 'user', content: 'hi' }] }, new AbortController().signal), error => {
    assert.notEqual(error.requestDispatched, false)
    return true
  })
})

test('a failed redirect destination cannot be mistaken for an undispatched model request', async t => {
  const rejectedUrl = await refusedConnectionUrl()
  let received = 0
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) { /* Read the actual initial HTTP request. */ }
    received++
    res.writeHead(307, { location: rejectedUrl })
    res.end()
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)) })
  const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'http://127.0.0.1:' + upstream.address().port })
  await assert.rejects(provider.completion({ model: 'm', messages: [{ role: 'user', content: 'hello' }] }, new AbortController().signal), error => {
    assert.notEqual(error.requestDispatched, false, 'the initial server already received the request')
    return true
  })
  assert.equal(received, 1)
})

test('a rejected connection near the token budget retries the same post-tool turn without replaying tools', async t => {
  const rejectedUrl = await refusedConnectionUrl(), requests = [], usage = [], diagnostics = []
  const previousCall = { id: 'write-once', type: 'function', function: { name: 'Write', arguments: '{"file_path":"a.txt","content":"saved"}' } }
  const followup = { stream: false, messages: [
    { role: 'user', content: 'Create a file and confirm.' },
    { role: 'assistant', content: null, tool_calls: [previousCall] },
    { role: 'tool', tool_call_id: previousCall.id, content: 'Saved successfully' },
  ] }
  const provider = createModelProvider({ apiKey: 'fixture-secret', baseUrl: 'https://models.test', fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body); requests.push(body)
    if (requests.length === 2) return fetch(rejectedUrl, options)
    return Response.json({ choices: [{ message: requests.length === 1 ? { role: 'assistant', content: null, tool_calls: [previousCall] } : { role: 'assistant', content: 'File confirmed.' }, finish_reason: requests.length === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
  } })
  const maxTokens = estimateModelInput({ ...followup, model: 'm' }) + 80 + 15
  const gateway = await createModelGateway({ provider, maxTokens, maxOutputTokens: 1000, maxCalls: 3, retryDelayMs: 1 })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'undispatched-after-write', model: 'm', durationMs: 10000, onUsage: value => usage.push(value), onDiagnostic: value => diagnostics.push(value) })
  const initial = await (await completionRequest(gateway, token, { messages: [followup.messages[0]], stream: false })).json()
  assert.deepEqual(initial.choices[0].message.tool_calls, [previousCall])
  const response = await completionRequest(gateway, token, followup)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.choices[0].message.content, 'File confirmed.')
  assert.equal(result.choices[0].message.tool_calls, undefined)
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[1], requests[2], 'retry must preserve the already completed tool result and model request')
  assert.equal(requests[1].max_tokens, 80)
  assert.equal(diagnostics[0].willRetry, true)
  assert.equal(usage.length, 2, 'an HTTP request that never connected cannot consume model tokens')
  assert.equal(usage.at(-1).modelCalls, 3, 'the failed connection still counts toward the call limit')
  assert.equal(usage.at(-1).cumulativeTokens, 30)
  assert.equal(usage.at(-1).cumulativeEstimated, false)
  assert.equal((await completionRequest(gateway, token)).status, 429)
})

test('undispatched failures still obey the three-attempt ceiling and shared call limit', async t => {
  for (const maxCalls of [1, 5]) {
    let calls = 0
    const usage = []
    const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', fetchImpl: async () => {
      calls++
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
    } })
    const gateway = await createModelGateway({ provider, maxCalls, maxTokens: 600, maxOutputTokens: 1000, retryDelayMs: 1 })
    t.after(() => gateway.close())
    const token = gateway.issue({ runId: 'undispatched-limits', model: 'm', durationMs: 10000, onUsage: value => usage.push(value) })
    assert.equal((await completionRequest(gateway, token)).status, 502)
    assert.equal(calls, Math.min(maxCalls, 3))
    assert.deepEqual(usage, [])
  }
})

test('header timeouts and failures after response headers remain conservatively charged', async t => {
  for (const phase of ['headers', 'body']) {
    let calls = 0
    const usage = []
    const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'https://models.test', fetchImpl: async () => {
      calls++
      if (phase === 'headers') throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })
      return new Response(new ReadableStream({ start(controller) {
        controller.error(new TypeError('body disconnected', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))
      } }), { headers: { 'content-type': 'text/event-stream' } })
    } })
    const gateway = await createModelGateway({ provider, maxTokens: 600, maxOutputTokens: 1000, retryDelayMs: 1 })
    t.after(() => gateway.close())
    const token = gateway.issue({ runId: 'dispatched-' + phase, model: 'm', durationMs: 10000, onUsage: value => usage.push(value) })
    const response = await completionRequest(gateway, token, { stream: true })
    assert.equal(response.status, 502)
    assert.equal(calls, 1, 'uncertain or already-started requests must consume the reservation')
    assert.equal(usage.length, 1)
    assert.equal(usage[0].totalTokens, 600)
    assert.equal(usage[0].estimated, true)
    assert.equal((await completionRequest(gateway, token)).status, 429)
  }
})

test('a successful retry does not turn an earlier budget reservation into measured cumulative usage', async t => {
  const usage = []
  let calls = 0
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async () => {
    if (++calls === 1) throw new TypeError('fetch failed')
    return Response.json({ choices: [{ message: { content: 'recovered' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'usage-retry', model: 'm', durationMs: 10000, onUsage: value => usage.push(value) })
  assert.equal((await completionRequest(gateway, token)).status, 200)
  assert.equal(usage.length, 2)
  assert.equal(usage[0].estimated, true)
  assert.equal(usage[1].estimated, false)
  assert.equal(usage[1].cumulativeEstimated, true)
  assert.equal(usage[1].exactCalls, 1)
  assert.equal(usage[1].estimatedCalls, 1)
  assert.equal(usage[1].exactTokens, 15)
  assert.equal(usage[1].estimatedTokens, usage[0].totalTokens)
  assert.deepEqual(usage[1].estimationReasons, { request_incomplete: 1 })
})

test('retries a pre-output connection failure and preserves the original model and messages', async t => {
  const calls = [], diagnostics = []
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async body => {
    calls.push(structuredClone(body))
    if (calls.length === 1) throw new TypeError('fetch failed with provider-secret')
    return new Response(JSON.stringify({ choices: [{ message: { content: 'recovered' }, finish_reason: 'stop' }] }))
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'network', model: 'same-model', durationMs: 10000, onDiagnostic: d => diagnostics.push(d) })
  assert.equal((await completionRequest(gateway, token)).status, 200)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].messages, calls[1].messages)
  assert.equal(calls[1].model, 'same-model')
  assert.equal(diagnostics[0].willRetry, true)
  assert.equal(diagnostics[0].code, 'MODEL_CONNECTION_FAILED')
  assert.ok(!JSON.stringify(diagnostics).includes('provider-secret'))
})

test('pre-header DOM timeout is normalized and retried without exposing numeric DOM codes', async t => {
  let calls = 0
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async () => {
    calls++
    throw new DOMException('private endpoint timed out', 'TimeoutError')
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'headers-timeout', model: 'm', durationMs: 10000 })
  const response = await completionRequest(gateway, token)
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.equal(payload.error.code, 'MODEL_CONNECTION_FAILED')
  assert.equal(calls, 3)
  assert.doesNotMatch(payload.error.message, /private/)
})

test('JSON empty responses fail after bounded retry instead of reporting success', async t => {
  let calls = 0
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async () => {
    calls++
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] }))
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'empty-json', model: 'm', durationMs: 10000 })
  const response = await completionRequest(gateway, token)
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'MODEL_STREAM_EMPTY')
  assert.equal(calls, 3)
  assert.equal(gateway.failure(token).code, 'MODEL_STREAM_EMPTY')
})

test('reserves input and output atomically across concurrent calls and refunds actual usage', async (t) => {
  const entered = deferred(), release = deferred(), calls = [], usage = []
  const gateway = await createModelGateway({ maxTokens: 600, maxOutputTokens: 1000, provider: { completion: async (body) => {
    calls.push(body); entered.resolve()
    await release.promise
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
  } } })
  t.after(() => { release.resolve(); return gateway.close() })
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onUsage: (value) => usage.push(value) })
  const first = completionRequest(gateway, token)
  await entered.promise
  assert.equal((await completionRequest(gateway, token)).status, 429)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].max_tokens > 0 && calls[0].max_tokens < 600)
  release.resolve()
  assert.equal((await first).status, 200)
  assert.equal(usage[0].cumulativeTokens, 15)
  assert.equal((await completionRequest(gateway, token)).status, 200)
  assert.equal(calls[1].max_tokens, calls[0].max_tokens - 15)
})

test('missing or invalid usage consumes the reservation instead of bypassing the budget', async (t) => {
  const cases = [undefined, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: 'NaN', completion_tokens: 2 }, { prompt_tokens: 'Infinity', completion_tokens: 2 }, { prompt_tokens: 1, completion_tokens: 1e100 }, { prompt_tokens: 1 }]
  let nextUsage
  const usage = []
  const gateway = await createModelGateway({ maxTokens: 600, maxOutputTokens: 1000, provider: { completion: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: nextUsage })) } })
  t.after(() => gateway.close())
  for (const candidate of cases) {
    nextUsage = candidate
    const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onUsage: (value) => usage.push(value) })
    assert.equal((await completionRequest(gateway, token)).status, 200)
    assert.equal(usage.at(-1).estimated, true)
    assert.equal(usage.at(-1).estimationReason, 'usage_missing')
    assert.equal(usage.at(-1).cumulativeTokens, 600)
    assert.equal((await completionRequest(gateway, token)).status, 429)
  }
})

test('a dispatched incomplete request settles the account reservation conservatively', async (t) => {
  const settled = [], released = []
  const gateway = await createModelGateway({ maxCalls: 1, maxTokens: 600, maxOutputTokens: 1000, provider: {
    completion: async () => new Response('data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n', { headers: { 'content-type': 'text/event-stream' } }),
  } })
  t.after(() => gateway.close())
  const token = gateway.issue({
    runId: 'incomplete-account-settlement', model: 'm', durationMs: 10000,
    onReserve: ({ amount }) => ({ id: 'quota-reservation', amount }),
    onSettle: (reservation, measured) => settled.push({ reservation, measured }),
    onRelease: reservation => released.push(reservation),
  })
  await assert.rejects(async () => { const response = await completionRequest(gateway, token, { stream: true }); await response.text() })
  assert.equal(settled.length, 1, 'a request that reached the provider must settle the account quota')
  assert.equal(settled[0].measured.totalTokens, 600)
  assert.equal(released.length, 0)
})

test('rejects oversized input before reaching the provider', async (t) => {
  let calls = 0
  const gateway = await createModelGateway({ maxTokens: 600, provider: { completion: async () => { calls++; return new Response('{}') } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000 })
  assert.equal((await completionRequest(gateway, token, { messages: [{ role: 'user', content: 'a'.repeat(600) }] })).status, 429)
  assert.equal(calls, 0)
})

test('revocation aborts an in-flight provider call and conservatively accounts it without leaking errors', async (t) => {
  const entered = deferred(), usage = []
  const gateway = await createModelGateway({ maxTokens: 600, maxOutputTokens: 1000, provider: { completion: async (_body, signal) => {
    entered.resolve()
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('provider credential server-secret')), { once: true }))
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onUsage: (value) => usage.push(value) })
  const pending = completionRequest(gateway, token)
  await entered.promise
  gateway.revoke(token)
  const response = await pending
  assert.equal(response.status, 502)
  assert.ok(!(await response.text()).includes('server-secret'))
  assert.equal(usage.length, 1)
  assert.equal(usage[0].estimated, true)
  assert.equal(usage[0].estimationReason, 'request_incomplete')
  assert.equal(usage[0].totalTokens, 600)
  assert.equal((await completionRequest(gateway, token)).status, 401)
})

test('forces streaming usage and records it before forwarding terminal frames', async (t) => {
  const enteredUsage = deferred(), releaseUsage = deferred()
  let requestBody, measured
  const frames = [
    'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\r\n\r\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
    'data: [DONE]\n\n',
  ]
  const gateway = await createModelGateway({ provider: { completion: async (body) => {
    requestBody = body
    return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } })
  } } })
  t.after(() => { releaseUsage.resolve(); return gateway.close() })
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onUsage: async (value) => {
    measured = value; enteredUsage.resolve(); await releaseUsage.promise
  } })
  const response = await completionRequest(gateway, token, { stream: true, stream_options: { include_usage: false, other: true } })
  const reader = response.body.getReader()
  const first = await reader.read()
  assert.equal(new TextDecoder().decode(first.value), frames[0])
  await enteredUsage.promise
  assert.equal(measured.totalTokens, 15)
  assert.equal(measured.estimated, false)
  assert.deepEqual(requestBody.stream_options, { include_usage: true, other: true })
  let terminalArrived = false
  const terminal = reader.read().then((value) => { terminalArrived = true; return value })
  await new Promise(setImmediate)
  assert.equal(terminalArrived, false)
  releaseUsage.resolve()
  let remainder = new TextDecoder().decode((await terminal).value)
  for (;;) { const value = await reader.read(); if (value.done) break; remainder += new TextDecoder().decode(value.value) }
  assert.equal(remainder, frames.slice(1).join(''))
})

const validStream = 'data: {"choices":[{"index":0,"delta":{"content":"recovered"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n'
const streamResponse = (text) => new Response(text, { headers: { 'content-type': 'text/event-stream' } })

test('retries an empty model stream with JSON transport, keeping model and task unchanged', async t => {
  const requests = [], diagnostics = [], usage = []
  const gateway = await createModelGateway({ provider: { completion: async body => {
    requests.push(structuredClone(body))
    return streamResponse(requests.length === 1 ? ': heartbeat\n\ndata: [DONE]\n\n' : validStream)
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'unchanged-model', durationMs: 10000, onUsage: value => usage.push(value), onDiagnostic: value => diagnostics.push(value) })
  const response = await completionRequest(gateway, token, { stream: true })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), validStream)
  assert.equal(requests.length, 2)
  assert.deepEqual({ ...requests[0], stream: false, stream_options: undefined }, { ...requests[1], stream_options: undefined })
  assert.equal(requests[1].stream, false)
  assert.equal(diagnostics[0].code, 'MODEL_STREAM_EMPTY')
  assert.equal(diagnostics[0].willRetry, true)
  assert.equal(usage.length, 2)
  assert.equal(usage[0].estimated, true)
  assert.equal(usage[1].modelCalls, 2)
  assert.equal(gateway.failure(token), null)
})

test('reports real model request lifecycles with distinct IDs for retry attempts and following turns', async t => {
  const events = [], requests = []
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async body => {
    requests.push(structuredClone(body))
    assert.equal(events.at(-1).type, 'model.request.started')
    return streamResponse(requests.length === 1 ? 'data: [DONE]\n\n' : validStream)
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'same-model', durationMs: 10000,
    onRequest: (type, data) => events.push({ type, data }),
    onDiagnostic: data => events.push({ type: 'model.request.failed', data }),
  })
  assert.equal(await (await completionRequest(gateway, token, { stream: true })).text(), validStream)
  assert.equal(await (await completionRequest(gateway, token, { stream: true })).text(), validStream)
  assert.deepEqual(events.map(event => [event.type, event.data.id, event.data.attempt, event.data.call, event.data.transport]), [
    ['model.request.started', 'model-call-1', 1, 1, 'streaming'],
    ['model.request.failed', 'model-call-1', 1, 1, 'streaming'],
    ['model.request.started', 'model-call-2', 2, 2, 'nonstreaming'],
    ['model.request.completed', 'model-call-2', 2, 2, 'nonstreaming'],
    ['model.request.started', 'model-call-3', 1, 3, 'streaming'],
    ['model.request.completed', 'model-call-3', 1, 3, 'streaming'],
  ])
  assert.ok(events.every(event => event.data.model === 'same-model' && Number.isFinite(event.data.durationMs) && event.data.durationMs >= 0))
  assert.deepEqual(events.at(-1).data.usage, { inputTokens: 10, outputTokens: 2, totalTokens: 12 })
  assert.equal(events[1].data.willRetry, true)
})

test('persistent empty streams stop after three attempts and expose a safe actionable failure', async t => {
  let calls = 0
  const diagnostics = []
  const gateway = await createModelGateway({ provider: { completion: async () => { calls++; return streamResponse('data: [DONE]\n\n') } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onDiagnostic: value => diagnostics.push(value) })
  const response = await completionRequest(gateway, token, { stream: true })
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'MODEL_STREAM_EMPTY')
  assert.equal(calls, 3)
  assert.equal(diagnostics.at(-1).willRetry, false)
  assert.equal(gateway.failure(token).code, 'MODEL_STREAM_EMPTY')
})

test('does not retry after forwarding text or tool arguments and records truncated stream failure', async t => {
  for (const delta of [{ content: 'partial' }, { tool_calls: [{ index: 0, id: 'write-1', type: 'function', function: { name: 'Write', arguments: '{"file_path":' } }] }]) {
    let calls = 0
    const gateway = await createModelGateway({ provider: { completion: async () => { calls++; return streamResponse(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`) } } })
    try {
      const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000 })
      await assert.rejects(async () => { const response = await completionRequest(gateway, token, { stream: true }); await response.text() })
      assert.equal(calls, 1)
      assert.equal(gateway.failure(token).code, 'MODEL_STREAM_INCOMPLETE')
    } finally { await gateway.close() }
  }
})

test('empty-stream retries obey shared model call budget and revocation', async t => {
  for (const cancel of [false, true]) {
    let calls = 0, token
    const gateway = await createModelGateway({ maxCalls: cancel ? 10 : 1, provider: { completion: async () => { calls++; return streamResponse('data: [DONE]\n\n') } } })
    try {
      token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onDiagnostic: () => { if (cancel) gateway.revoke(token) } })
      const response = await completionRequest(gateway, token, { stream: true })
      assert.ok([401, 502].includes(response.status))
      assert.equal(calls, 1)
    } finally { await gateway.close() }
  }
})

test('does not retry a failed response after forwarding thinking to the worker', async t => {
  let calls = 0
  const diagnostics = []
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async () => {
    calls++
    return streamResponse('data: {"choices":[{"index":0,"delta":{"reasoning_content":"检查文件"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onDiagnostic: value => diagnostics.push(value) })
  await assert.rejects(async () => { const response = await completionRequest(gateway, token, { stream: true }); await response.text() })
  assert.equal(calls, 1)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].code, 'MODEL_STREAM_EMPTY')
  assert.equal(diagnostics[0].willRetry, false)
  assert.equal(diagnostics[0].protocol.hasContent, false)
  assert.equal(diagnostics[0].protocol.hasTools, false)
  assert.equal(gateway.failure(token).code, 'MODEL_STREAM_EMPTY')
})

test('normalizes JSON fallback to SSE for a streaming worker', async t => {
  const gateway = await createModelGateway({ provider: { completion: async () => new Response(JSON.stringify({ id: 'fallback', choices: [{ index: 0, message: { role: 'assistant', content: 'JSON fallback' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { headers: { 'content-type': 'application/json' } }) } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000 })
  const response = await completionRequest(gateway, token, { stream: true })
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const frames = await response.text()
  assert.match(frames, /"delta":/)
  assert.match(frames, /JSON fallback/)
  assert.match(frames, /\[DONE\]/)
})

test('empty streaming fallback reveals provider busy status with safe request ID', async t => {
  const diagnostics = [], requests = []
  const gateway = await createModelGateway({ retryDelayMs: 1, provider: { completion: async body => {
    requests.push(body)
    if (body.stream) return streamResponse('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}],"usage":null}\n\n')
    return new Response(JSON.stringify({ error: { code: 'bad_response', message: 'server-secret service busy (request id: support-12345678)' } }), { status: 500 })
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'r', model: 'same-model', durationMs: 10000, onDiagnostic: value => diagnostics.push(value) })
  const response = await completionRequest(gateway, token, { stream: true })
  assert.equal(response.status, 502)
  const payload = await response.text()
  assert.match(payload, /MODEL_SERVICE_BUSY/)
  assert.ok(!payload.includes('server-secret'))
  assert.equal(requests.length, 3)
  assert.equal(requests[1].stream, false)
  assert.equal(requests[1].stream_options, undefined)
  assert.equal(requests[2].stream, true)
  assert.equal(diagnostics[0].retryMode, 'nonstreaming')
  assert.equal(diagnostics[1].willRetry, true)
  assert.equal(diagnostics[1].retryMode, 'same_protocol')
  assert.equal(diagnostics[1].upstream.requestId, 'support-12345678')
})

test('busy errors back off once and revocation prevents a delayed retry', async t => {
  for (const revoke of [false, true]) {
    let calls = 0, token
    const started = Date.now()
    const gateway = await createModelGateway({ retryDelayMs: 30, provider: { completion: async () => {
      calls++
      return calls === 1 ? new Response('{}', { status: 503 }) : streamResponse(validStream)
    } } })
    try {
      token = gateway.issue({ runId: 'r', model: 'm', durationMs: 10000, onDiagnostic: () => { if (revoke) setTimeout(() => gateway.revoke(token), 5) } })
      const response = await completionRequest(gateway, token, { stream: true })
      if (revoke) { assert.notEqual(response.status, 200); assert.equal(calls, 1) }
      else { assert.equal(await response.text(), validStream); assert.equal(calls, 2); assert.ok(Date.now() - started >= 30) }
    } finally { await gateway.close() }
  }
})
