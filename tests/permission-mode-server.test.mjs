import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApplication } from '../server/app.js'

const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: 'done' } }] }) }

// The runtime records the permission mode each task was started with.
async function fixture(t, { desktop }) {
  const modes = []
  const runtime = { check: async () => ({ available: true }), async start(ctx) { modes.push(ctx.permissionMode); return { completion: Promise.resolve({ content: 'done' }), cancel: async () => {} } } }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-permission-test-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    ...(desktop ? { auth: { allowGuests: false }, cloud: { url: 'http://127.0.0.1:9', token: 'desktop-token' } } : {}) }
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const cookie = desktop
    ? `neohub_session=${app.desktopSession({ id: randomUUID(), email: 'desk@example.com', displayName: 'Desk', plan: 'pro' })}`
    : (await fetch(`${base}/api/runs`)).headers.get('set-cookie').split(';')[0]
  const call = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, body: await response.json() }
  }
  const start = body => call('/api/runs', { method: 'POST', body: { conversationId: `chat-${randomUUID()}`, prompt: 'List my Desktop', model: 'test-model', idempotencyKey: randomUUID(), ...body } })
  const finish = async id => {
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 20))) {
      const run = (await call(`/api/runs/${id}`)).body
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
    }
    throw new Error('Task did not finish')
  }
  return { modes, start, finish }
}

test('desktop tasks carry the chosen permission mode to the runtime; unknown modes are refused', async t => {
  const { modes, start, finish } = await fixture(t, { desktop: true })
  for (const permissionMode of ['ask', 'auto', 'full']) {
    const created = await start({ permissionMode })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal((await finish(created.body.id)).status, 'completed')
  }
  // An older client sends no mode: the runtime falls back to asking.
  await finish((await start({})).body.id)
  assert.deepEqual(modes, ['ask', 'auto', 'full', undefined])

  const refused = await start({ permissionMode: 'yolo' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error.code, 'INVALID_PERMISSION_MODE')

  // The mode is part of the request: replaying a request ID with another mode is a conflict.
  const idempotencyKey = randomUUID(), conversationId = `chat-${randomUUID()}`
  const first = await start({ idempotencyKey, conversationId, permissionMode: 'ask' })
  await finish(first.body.id)
  assert.equal((await start({ idempotencyKey, conversationId, permissionMode: 'ask' })).body.id, first.body.id)
  assert.equal((await start({ idempotencyKey, conversationId, permissionMode: 'full' })).status, 409)
})

test('the website has no permission modes', async t => {
  const { modes, start, finish } = await fixture(t, { desktop: false })
  const refused = await start({ permissionMode: 'full' })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error.code, 'INVALID_PERMISSION_MODE')
  await finish((await start({})).body.id)
  assert.deepEqual(modes, [undefined])
})
