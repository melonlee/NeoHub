import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApplication } from '../server/app.js'

const password = 'correct-horse-password'
const runtime = { check: async () => ({ available: true }), start: async () => ({ completion: Promise.resolve({ content: 'done' }), cancel: async () => {} }) }

async function fixture(t) {
  const calls = []
  const provider = {
    models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }),
    resolveModel: async (model) => { if (model && model !== 'test-model') { const error = new Error('Model not allowed'); error.status = 400; error.code = 'MODEL_NOT_ALLOWED'; throw error } return 'test-model' },
    completion: async (body) => { calls.push(body); return Response.json({ id: 'c1', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from the cloud' }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30 } }) },
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-client-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { adminEmails: ['owner@example.com'], allowGuests: false } }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, body: await response.json().catch(() => null) }
  }
  await call('/api/auth/register', { method: 'POST', body: { email: 'owner@example.com', password } })
  return { call, calls, base }
}

test('the desktop signs in for a bearer token that works on the existing APIs', async t => {
  const fx = await fixture(t)
  const login = await fx.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password } })
  assert.equal(login.status, 200)
  assert.match(login.body.token, /^[A-Za-z0-9_-]{32,}$/)
  assert.equal(login.body.user.email, 'owner@example.com')
  const auth = { Authorization: `Bearer ${login.body.token}` }
  const usage = await fx.call('/api/account/usage', { headers: auth })
  assert.equal(usage.status, 200, 'account APIs accept the bearer token')
  assert.equal((await fx.call('/api/groups', { headers: auth })).status, 200, '…and so do groups')
  assert.equal((await fx.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password: 'wrong-password-1' } })).status, 401)
  assert.equal((await fx.call('/api/client/v1/models')).status, 401, 'no token, no models')
  assert.equal((await fx.call('/api/client/v1/models', { headers: { Authorization: 'Bearer not-a-real-session-token-at-all' } })).status, 401)
})

test('model calls from the desktop go through the gateway and are charged to the account', async t => {
  const fx = await fixture(t)
  const { token } = (await fx.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password } })).body
  const auth = { Authorization: `Bearer ${token}` }
  const before = (await fx.call('/api/account/usage', { headers: auth })).body
  const models = await fx.call('/api/client/v1/models', { headers: auth })
  assert.deepEqual(models.body.data.map(model => model.id), ['test-model'])

  const reply = await fx.call('/api/client/v1/chat/completions', { method: 'POST', headers: auth, body: { model: 'test-model', messages: [{ role: 'user', content: 'hi' }] } })
  assert.equal(reply.status, 200)
  assert.equal(reply.body.choices[0].message.content, 'Hello from the cloud')
  assert.equal(fx.calls.length, 1)
  const after = (await fx.call('/api/account/usage', { headers: auth })).body
  assert.equal(after.weekly.used - before.weekly.used, 150, 'the measured usage is charged to the shared allowance')

  const refused = await fx.call('/api/client/v1/chat/completions', { method: 'POST', headers: auth, body: { model: 'some-other-model', messages: [] } })
  assert.equal(refused.status, 400, 'only allowed models')
  assert.equal(fx.calls.length, 1)
})

test('desktop mode: local runs call models through the cloud, account routes come from the cloud', async t => {
  const cloud = await fixture(t)
  const { token, user } = (await cloud.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password } })).body
  const cloudBase = cloud.base

  // The local agent calls its local gateway like the real runtime does.
  const localRuntime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      const response = await fetch(`${ctx.gatewayUrl}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.gatewayToken}` }, body: JSON.stringify({ model: ctx.model, messages: [{ role: 'user', content: ctx.prompt }] }) })
      const body = await response.json()
      return { completion: Promise.resolve({ content: body.choices?.[0]?.message?.content || `failed ${response.status}` }), cancel: async () => {} }
    },
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-desktop-')))
  const local = await createApplication({ root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 2, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { allowGuests: false }, cloud: { url: cloudBase, token } }, { runtime: localRuntime })
  const localBase = await local.listen(0)
  t.after(async () => { await local.close(); await rm(root, { recursive: true, force: true }) })
  const cookie = `neohub_session=${local.desktopSession(user)}`
  const localCall = async (path, init = {}) => {
    const response = await fetch(`${localBase}${path}`, { ...init, headers: { Cookie: cookie, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } })
    return { status: response.status, body: await response.json().catch(() => null) }
  }

  const before = (await localCall('/api/account/usage')).body
  assert.equal(before.weekly.limit, (await cloud.call('/api/account/usage', { headers: { Authorization: `Bearer ${token}` } })).body.weekly.limit, 'usage is the cloud account’s')
  const run = (await localCall('/api/runs', { method: 'POST', body: JSON.stringify({ conversationId: 'desk-1', prompt: 'hello', model: 'test-model', idempotencyKey: 'desk-run-1' }) })).body
  assert.ok(run?.id, JSON.stringify(run))
  // Generous budget: under a loaded full-suite run the local run can take several seconds.
  for (let i = 0; i < 400 && (await localCall(`/api/runs/${run.id}`)).body.status !== 'completed'; i += 1) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal((await localCall(`/api/runs/${run.id}`)).body.content, 'Hello from the cloud')
  const after = (await localCall('/api/account/usage')).body
  assert.equal(after.weekly.used - before.weekly.used, 150, 'the local run was charged in the cloud')
  assert.equal(cloud.calls.length, 1)
})

test('desktop mode: the admin console reads and writes the cloud, which enforces the role', async t => {
  const cloud = await fixture(t)
  const owner = (await cloud.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password } })).body
  const [code] = (await cloud.call('/api/admin/invites', { method: 'POST', headers: { Authorization: `Bearer ${owner.token}` }, body: { count: 1 } })).body.invites.map(invite => invite.code)
  assert.equal((await cloud.call('/api/auth/register', { method: 'POST', body: { email: 'member@example.com', password, inviteCode: code } })).status, 201)
  const member = (await cloud.call('/api/client/login', { method: 'POST', body: { email: 'member@example.com', password } })).body

  const desktopFor = async (account) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-desktop-admin-')))
    const local = await createApplication({ root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 1, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { allowGuests: false }, cloud: { url: cloud.base, token: account.token } }, { runtime })
    const base = await local.listen(0)
    t.after(async () => { await local.close(); await rm(root, { recursive: true, force: true }) })
    const cookie = `neohub_session=${local.desktopSession(account.user)}`
    return async (path, init = {}) => {
      const response = await fetch(`${base}${path}`, { ...init, headers: { Cookie: cookie, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } })
      return { status: response.status, body: await response.json().catch(() => null) }
    }
  }

  const asMember = await desktopFor(member)
  assert.equal((await asMember('/api/auth/me')).body.user.role, 'user')
  const refused = await asMember('/api/admin/users')
  assert.equal(refused.status, 403)
  assert.equal(refused.body.error.code, 'ADMIN_REQUIRED')

  const asOwner = await desktopFor(owner)
  assert.equal((await asOwner('/api/auth/me')).body.user.role, 'admin')
  const users = await asOwner('/api/admin/users')
  assert.equal(users.status, 200, JSON.stringify(users.body))
  assert.deepEqual(users.body.users.map(user => user.email).sort(), ['member@example.com', 'owner@example.com'], 'the cloud’s accounts, not the empty local mirror')
  const disabled = await asOwner(`/api/admin/users/${member.user.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'disabled' }) })
  assert.equal(disabled.status, 200, JSON.stringify(disabled.body))
  assert.equal(disabled.body.user.status, 'disabled')
})

test('retired APIs are absent even for a signed-in admin', async t => {
  const fx = await fixture(t)
  const login = await fx.call('/api/client/login', { method: 'POST', body: { email: 'owner@example.com', password } })
  const headers = { Authorization: `Bearer ${login.body.token}` }
  for (const path of ['/api/arena', '/api/learning/me', '/api/lab/curriculum/catalog', '/api/wishes', '/api/desktop/releases/latest', '/api/admin/arena', '/api/admin/wishes', '/api/admin/researcher-requests', '/api/admin/desktop-releases']) {
    assert.equal((await fx.call(path, { headers })).status, 404, path)
  }
  assert.equal((await fx.call('/api/auth/researcher-requests', { method: 'POST', headers, body: {} })).status, 404)
})
