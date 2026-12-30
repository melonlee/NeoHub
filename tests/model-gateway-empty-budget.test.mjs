import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelGateway, estimateModelInput } from '../server/model-gateway.js'

const stream = body => new Response(body, { headers: { 'content-type': 'text/event-stream' } })

async function request(gateway, token, body) {
  return fetch(`${gateway.url}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('an empty stream does not consume the full output reservation before JSON fallback', async t => {
  const input = { role: 'user', content: 'hello' }
  const requestBody = { model: 'm', messages: [input], stream: true, stream_options: { include_usage: true } }
  const estimatedInput = estimateModelInput(requestBody)
  const maxTokens = 2 * (estimatedInput + 100) + 100
  const requests = []
  const usage = []
  const diagnostics = []
  const gateway = await createModelGateway({
    maxTokens,
    maxOutputTokens: 100,
    retryDelayMs: 0,
    provider: { completion: async body => {
      requests.push(structuredClone(body))
      if (requests.length === 1) return stream('data: [DONE]\n\n')
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      })
    } },
  })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'empty-budget', model: 'm', durationMs: 10000, onUsage: value => usage.push(value), onDiagnostic: value => diagnostics.push(value) })

  const response = await request(gateway, token, { messages: [input], stream: true })
  assert.equal(response.status, 200, JSON.stringify({ requests, usage, diagnostics, failure: gateway.failure(token) }))
  assert.match(await response.text(), /recovered/)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].stream, false)
  assert.equal(requests[1].max_tokens, 100)
  assert.equal(usage[0].totalTokens, estimatedInput, 'empty response should only charge the known input estimate')
})

test('a reasoning-only stream keeps conservative accounting and does not use the empty-response refund', async t => {
  let calls = 0
  const usage = []
  const gateway = await createModelGateway({ maxTokens: 1000, maxOutputTokens: 64, retryDelayMs: 0, provider: { completion: async () => {
    calls += 1
    return stream('data: {"choices":[{"index":0,"delta":{"reasoning_content":"checking"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  } } })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'reasoning-only', model: 'm', durationMs: 10000, onUsage: value => usage.push(value) })
  const response = await request(gateway, token, { messages: [{ role: 'user', content: 'think' }], stream: true })
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'MODEL_STREAM_EMPTY')
  assert.equal(calls, 1)
  assert.equal(usage.length, 1)
  assert.equal(usage[0].estimated, true)
  assert.ok(usage[0].outputTokens > 0, 'forwarded reasoning must retain the reserved output charge')
})
