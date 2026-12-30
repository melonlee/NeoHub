import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelGateway } from '../server/model-gateway.js'

const validStream = 'data: {"choices":[{"index":0,"delta":{"content":"recovered"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
const stream = body => new Response(body, { headers: { 'content-type': 'text/event-stream' } })

test('a busy JSON fallback gets one bounded final streaming retry', async t => {
  const requests = [], diagnostics = []
  const gateway = await createModelGateway({ retryDelayMs: 0, provider: { completion: async body => {
    requests.push(structuredClone(body))
    if (requests.length === 1) return stream('data: [DONE]\n\n')
    if (requests.length === 2) return new Response('temporary provider failure', { status: 500 })
    return stream(validStream)
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'fallback-recovery', model: 'same-model', durationMs: 5000, onDiagnostic: value => diagnostics.push(value) })
  const response = await fetch(`${gateway.url}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'continue' }] }),
  })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), validStream)
  assert.equal(requests.length, 3)
  assert.equal(requests[0].stream, true)
  assert.equal(requests[1].stream, false)
  assert.equal(requests[2].stream, true)
  assert.deepEqual(requests[0].messages, requests[2].messages)
  assert.equal(diagnostics[0].retryMode, 'nonstreaming')
  assert.equal(diagnostics[1].code, 'MODEL_SERVICE_BUSY')
  assert.equal(diagnostics[1].retryMode, 'same_protocol')
  assert.equal(diagnostics[1].willRetry, true)
  assert.equal(gateway.failure(token), null)
})

test('persistent busy fallback stops at the extra retry ceiling', async t => {
  let calls = 0
  const gateway = await createModelGateway({ retryDelayMs: 0, provider: { completion: async body => {
    calls++
    return body.stream ? stream('data: [DONE]\n\n') : new Response('busy', { status: 500 })
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'fallback-limit', model: 'm', durationMs: 5000 })
  const response = await fetch(`${gateway.url}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'continue' }] }),
  })
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'MODEL_SERVICE_BUSY')
  assert.equal(calls, 3)
})
