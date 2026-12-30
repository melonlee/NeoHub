import test from 'node:test'
import assert from 'node:assert/strict'
import { applyRunEvent, cancelRun, createRun, encodeFiles, isRunActive, subscribeRun } from '../src/lib/agentClient.js'

const frame = (seq, type, data = {}) => `data: ${JSON.stringify({ seq, runId: 'run-1', type, data })}\n\n`
const stream = (...chunks) => new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close() } }), { headers: { 'Content-Type': 'text/event-stream' } })

test('task creation retries a lost response with the same idempotency key', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body))
    if (requests.length === 1) throw new TypeError('Network lost')
    return Response.json({ id: 'accepted' })
  })
  assert.deepEqual(await createRun({ prompt: 'Analyze', conversationId: 'c' }), { id: 'accepted' })
  assert.equal(requests.length, 2)
  assert.ok(requests[0].idempotencyKey)
  assert.equal(requests[0].idempotencyKey, requests[1].idempotencyKey)
})

test('task validation errors are surfaced without retrying', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'Invalid model' } }, { status: 400 }))
  await assert.rejects(createRun({ prompt: 'hello' }), /Invalid model/)
  assert.equal(fetch.mock.calls.length, 1)
})

test('event reconnection resumes after last sequence and ignores replayed events', async (t) => {
  const urls = []
  const events = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url)
    return urls.length === 1
      ? stream(frame(3, 'message.delta', { text: 'Hello' }).slice(0, 15), frame(3, 'message.delta', { text: 'Hello' }).slice(15))
      : stream(frame(3, 'message.delta', { text: 'Hello' }), frame(4, 'message.delta', { text: ' world' }), frame(5, 'run.completed'))
  })
  await subscribeRun('run-1', { after: 2, retryDelay: 0, onEvent: (event) => events.push(event) })
  assert.deepEqual(urls, ['/api/runs/run-1/events?after=2', '/api/runs/run-1/events?after=3'])
  assert.deepEqual(events.map(({ seq }) => seq), [3, 4, 5])
})

test('disconnecting a subscription does not cancel the task', async (t) => {
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async () => stream(frame(1, 'message.delta', { text: 'hi' })))
  await subscribeRun('run-1', { signal: controller.signal, onEvent: () => controller.abort() })
  assert.equal(fetch.mock.calls.length, 1)
  assert.match(fetch.mock.calls[0].arguments[0], /\/events/)
})

test('explicit cancellation does not inherit an aborted stream signal', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'cancelled' }))
  await cancelRun('run-1')
  assert.equal(fetch.mock.calls[0].arguments[0], '/api/runs/run-1/cancel')
  assert.equal(fetch.mock.calls[0].arguments[1].signal, undefined)
  assert.equal(fetch.mock.calls[0].arguments[1].method, 'POST')
})

test('history snapshots discard already applied events and preserve task transitions', () => {
  let run = { id: 'run-1', status: 'running', content: 'saved', lastSeq: 2 }
  assert.equal(applyRunEvent(run, { seq: 1, runId: 'run-1', type: 'message.delta', data: { text: 'saved' } }), run)
  run = applyRunEvent(run, { seq: 3, runId: 'run-1', type: 'approval.required', data: { id: 'a', toolName: 'Bash' } })
  assert.equal(run.status, 'waiting_approval')
  assert.equal(isRunActive(run), true)
  run = applyRunEvent(run, { seq: 4, runId: 'run-1', type: 'approval.resolved', data: { id: 'a', behavior: 'deny' } })
  assert.deepEqual(run.approvals, [])
  run = applyRunEvent(run, { seq: 5, runId: 'run-1', type: 'run.completed', data: { content: 'Final report' } })
  assert.equal(run.content, 'Final report')
  assert.equal(isRunActive(run), false)
})

test('uploads preserve file bytes and reject size/count limits before reading files', async () => {
  const file = { name: 'data.csv', size: 4, arrayBuffer: async () => new Uint8Array([0, 10, 128, 255]).buffer }
  assert.deepEqual(await encodeFiles([file]), [{ name: 'data.csv', contentBase64: 'AAqA/w==' }])
  await assert.rejects(encodeFiles(Array(6).fill(file)), /5/)
  await assert.rejects(encodeFiles([{ ...file, size: 8 * 1024 * 1024 + 1 }]), /8 MB/)
})

test('terminal access errors stop reconnect attempts', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }))
  await assert.rejects(subscribeRun('run-1', { retryDelay: 0 }), /403/)
  assert.equal(fetch.mock.calls.length, 1)
})

test('terminal events interrupt unfinished tools and clear pending approvals', () => {
  const run = { id: 'run-1', status: 'waiting_approval', content: '', lastSeq: 1, tools: [{ id: 'tool-1', name: 'Bash', status: 'running' }], approvals: [{ id: 'approval-1' }] }
  for (const type of ['run.cancelled', 'run.failed', 'run.completed']) {
    const next = applyRunEvent(run, { seq: 2, runId: 'run-1', type, data: { message: 'Failed' } })
    assert.equal(next.tools[0].status, 'interrupted')
    assert.deepEqual(next.approvals, [])
  }
})
