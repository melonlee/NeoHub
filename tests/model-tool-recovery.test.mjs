import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createModelGateway, createModelProvider } from '../server/model-gateway.js'
import { relayModelStream } from '../server/model-stream.js'

const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`
const tool = (id, name, args) => ({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] })
const completeTool = (id, name, args) => chunk(tool(id, name, args)) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n'
const response = text => new Response(text, { headers: { 'content-type': 'text/event-stream' } })
const messages = [
  { role: 'user', content: 'Check the weather' },
  { role: 'assistant', tool_calls: [{ id: 'search-done', type: 'function', function: { name: 'WebSearch', arguments: '{"query":"weather"}' } }] },
  { role: 'tool', tool_call_id: 'search-done', content: 'Search already completed.' },
]
const request = (gateway, token, signal) => fetch(`${gateway.url}/chat/completions`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages, stream: true }), signal,
})

test('a stalled small tool call retries before exposing partial arguments or replaying earlier tools', { timeout: 5000 }, async t => {
  const requests = [], diagnostics = [], usage = []
  const upstream = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part
    requests.push(JSON.parse(body))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (requests.length === 1) res.write(chunk(tool('abandoned-fetch', 'WebFetch', '{"url":"https://example.')))
    else res.end(completeTool('ready-fetch', 'WebFetch', '{"url":"https://example.com","prompt":"Read"}'))
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)) })
  const provider = createModelProvider({ apiKey: 'fixture', baseUrl: `http://127.0.0.1:${upstream.address().port}`, timeoutMs: 150 })
  const gateway = await createModelGateway({ provider, retryDelayMs: 0 })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'small-tool', model: 'same-model', durationMs: 4000, onDiagnostic: value => diagnostics.push(value), onUsage: value => usage.push(value) })
  const result = await request(gateway, token)
  assert.equal(result.status, 200)
  const text = await result.text()
  assert.match(text, /ready-fetch/)
  assert.doesNotMatch(text, /abandoned-fetch/)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1], 'only the current model request is retried with its existing tool results')
  assert.equal(diagnostics[0].code, 'MODEL_RESPONSE_TIMEOUT')
  assert.equal(diagnostics[0].willRetry, true)
  assert.equal(gateway.failure(token), null)
  assert.equal(usage.length, 2, 'every dispatched attempt remains accounted for')
})

test('incomplete small tool arguments can recover, with at most three charged attempts', async t => {
  for (const recover of [true, false]) {
    let calls = 0
    const gateway = await createModelGateway({ retryDelayMs: 0, provider: { completion: async () => {
      calls++
      return response(completeTool(`fetch-${calls}`, 'WebFetch', recover && calls === 2 ? '{"url":"https://example.com"}' : '{"url":'))
    } } })
    try {
      const token = gateway.issue({ runId: 'invalid-tool', model: 'm', durationMs: 5000 })
      const result = await request(gateway, token)
      if (recover) { assert.equal(result.status, 200); assert.match(await result.text(), /fetch-2/) }
      else { assert.equal(result.status, 502); assert.equal((await result.json()).error.code, 'MODEL_STREAM_TOOL_INVALID') }
      assert.equal(calls, recover ? 2 : 3)
    } finally { await gateway.close() }
  }
})

test('streamed text, thinking, large writes and oversized tool arguments never replay', async t => {
  for (const prefix of [
    chunk({ content: 'Visible answer' }),
    chunk({ reasoning_content: 'Visible thinking' }),
    chunk(tool('write-1', 'Write', '{"content":')),
    chunk(tool('big-fetch', 'WebFetch', JSON.stringify({ url: 'https://example.com', prompt: 'a'.repeat(70_000) }))),
  ]) {
    let calls = 0
    const gateway = await createModelGateway({ retryDelayMs: 0, provider: { completion: async () => {
      calls++
      return response(prefix + chunk(tool('fetch-1', 'WebFetch', '{"url":')))
    } } })
    try {
      const token = gateway.issue({ runId: 'already-streamed', model: 'm', durationMs: 5000 })
      await assert.rejects(async () => { await (await request(gateway, token)).text() })
      assert.equal(calls, 1)
    } finally { await gateway.close() }
  }
})

test('revocation and call budgets stop partial-tool retries', async t => {
  for (const revoke of [true, false]) {
    let calls = 0, token
    const gateway = await createModelGateway({ maxCalls: revoke ? 3 : 1, retryDelayMs: 0, provider: { completion: async () => {
      calls++
      return response(chunk(tool('incomplete-fetch', 'WebFetch', '{"url":')))
    } } })
    try {
      token = gateway.issue({ runId: 'bounded-retry', model: 'm', durationMs: 5000, onDiagnostic: () => { if (revoke) gateway.revoke(token) } })
      const result = await request(gateway, token)
      assert.ok([401, 502].includes(result.status))
      assert.equal(calls, 1)
    } finally { await gateway.close() }
  }
})

test('a buffered tool followed by text, thinking or Write releases its pending frames once and never retries', async () => {
  const held = chunk(tool('held-fetch', 'WebFetch', '{"url":'))
  for (const transition of [
    chunk({ content: 'Visible answer' }),
    chunk({ reasoning_content: 'Visible thinking' }),
    chunk({ tool_calls: [{ index: 1, id: 'write-next', type: 'function', function: { name: 'Write', arguments: '{"content":' } }] }),
  ]) {
    let source, released = false
    const upstream = new Response(new ReadableStream({ start(controller) { source = controller } }), { headers: { 'content-type': 'text/event-stream' } })
    const iterator = relayModelStream(upstream, { atomicToolNames: ['WebFetch', 'Read'] })
    source.enqueue(new TextEncoder().encode(held))
    const first = iterator.next().then(value => { released = true; return value })
    await nextTurn()
    assert.equal(released, false, 'the initial tool frame is held before the transition')
    source.enqueue(new TextEncoder().encode(transition))
    assert.equal((await first).value, held + transition, 'all held and new frames are released exactly once')
    source.close()
    await assert.rejects(() => iterator.next(), error => error.code === 'MODEL_STREAM_INCOMPLETE')

    let calls = 0
    const gateway = await createModelGateway({ retryDelayMs: 0, provider: { completion: async () => {
      calls++
      return response(held + transition)
    } } })
    try {
      const token = gateway.issue({ runId: 'buffer-transition', model: 'm', durationMs: 5000 })
      await assert.rejects(async () => { await (await request(gateway, token)).text() })
      assert.equal(calls, 1, 'a later failure never repeats already released frames')
    } finally { await gateway.close() }
  }
})

test('fragmented tool names and multiple small calls remain atomic until both calls validate', async () => {
  const frames = [
    chunk(tool('fetch-id', 'Web', '{"url":')),
    chunk({ tool_calls: [{ index: 0, function: { name: 'Fetch', arguments: '"https://example.com"}' } }] }),
    chunk({ tool_calls: [{ index: 1, id: 'read-id', type: 'function', function: { name: 'Read', arguments: '{"file_path":"result.txt"}' } }] }),
    chunk({}, 'tool_calls'),
    'data: [DONE]\n\n',
  ]
  let completed = false
  const iterator = relayModelStream(response(frames.join('')), {
    atomicToolNames: ['WebFetch', 'Read'], onComplete: () => { completed = true },
  })
  const first = await iterator.next()
  assert.equal(completed, true, 'neither tool is released before completion and accounting')
  assert.equal(first.value, frames.join(''), 'name fragments, arguments and both call IDs remain unchanged')
  assert.equal((await iterator.next()).done, true)
})

test('revocation and caller cancellation close an upstream while its tool arguments are still buffered', { timeout: 2000 }, async () => {
  for (const action of ['revoke', 'cancel']) {
    let calls = 0, markStarted, markClosed
    const started = new Promise(resolve => { markStarted = resolve })
    const closed = new Promise(resolve => { markClosed = resolve })
    const upstream = createServer((_req, res) => {
      calls++
      res.once('close', markClosed)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(chunk(tool('buffered-fetch', 'WebFetch', '{"url":')))
      markStarted()
    })
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
    // The provider deadline exceeds the test limit, so only cancellation can
    // close the connection in time; an inactivity timeout cannot mask a bug.
    const provider = createModelProvider({ apiKey: 'fixture', baseUrl: `http://127.0.0.1:${upstream.address().port}`, timeoutMs: 3000 })
    const gateway = await createModelGateway({ provider, retryDelayMs: 0 })
    const controller = new AbortController()
    try {
      const token = gateway.issue({ runId: 'cancel-buffer', model: 'm', durationMs: 5000 })
      let receivedHeaders = false
      const pending = request(gateway, token, controller.signal).then(
        value => { receivedHeaders = true; return value },
        error => error,
      )
      await started
      await nextTurn()
      assert.equal(receivedHeaders, false, 'the unfinished tool call has not reached the worker')
      if (action === 'revoke') gateway.revoke(token)
      else controller.abort()
      const result = await pending
      if (action === 'cancel') assert.equal(result.name, 'AbortError')
      else { assert.equal(result.status, 502); await result.json() }
      await closed
      assert.equal(calls, 1, 'cancellation cannot schedule a second model request')
    } finally {
      controller.abort()
      await gateway.close()
      upstream.closeAllConnections()
      await new Promise(resolve => upstream.close(resolve))
    }
  }
})
