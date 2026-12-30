import test from 'node:test'
import assert from 'node:assert/strict'
import * as agent from '../src/lib/agentClient.js'

test('conversation retrieval pages metadata separately from message history', async (t) => {
  assert.equal(typeof agent.listConversations, 'function')
  assert.equal(typeof agent.listConversationRuns, 'function')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ url, options }); return Response.json({ conversations: [], runs: [], nextCursor: 'older' }) })
  const controller = new AbortController()
  await agent.listConversations({ limit: 30, before: 'cursor+1', signal: controller.signal })
  await agent.listConversationRuns('chat / 1', { limit: 30, before: 'older', signal: controller.signal })
  assert.equal(calls[0].url, '/api/conversations?limit=30&before=cursor%2B1')
  assert.equal(calls[1].url, '/api/conversations/chat%20%2F%201/runs?limit=30&before=older')
  assert.equal(calls[1].options.signal, controller.signal)
})

test('conversation changes persist through server APIs', async (t) => {
  assert.equal(typeof agent.renameConversation, 'function')
  assert.equal(typeof agent.deleteConversation, 'function')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ url, options }); return Response.json({ ok: true }) })
  await agent.renameConversation('c1', 'Updated')
  await agent.deleteConversation('c1')
  assert.equal(calls[0].options.method, 'PATCH')
  assert.deepEqual(JSON.parse(calls[0].options.body), { title: 'Updated' })
  assert.equal(calls[1].options.method, 'DELETE')
})
