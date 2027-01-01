import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../server/app.js'
import { listAdminUsers, setAdminUserStatus, setAdminUserTokenLimit, setAdminUserPlan, setAdminUserRole, registerAccount, loginAccount, createAdminInvites, listAdminInvites, revokeAdminInvite, listAdminInviteRequests } from '../src/lib/authClient.js'

// The console is what the operator actually uses after launch, so the browser
// client is driven against the real HTTP surface instead of a mock.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-admin-console-'))
  const runtime = {
    check: async () => ({ available: true, mode: 'test-fixture' }),
    async start(ctx) {
      return { completion: (async () => { await ctx.emit('message.delta', { text: 'ok' }); return { status: 'completed' } })(), cancel: async () => {} }
    },
  }
  const provider = {
    models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }),
    resolveModel: async () => 'test-model',
    completion: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { headers: { 'content-type': 'application/json' } }),
  }
  const config = {
    root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'model-secret' },
    runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    // Mirror the public deployment profile: accounts are required, so a revoked
    // session fails closed instead of falling back to a fresh guest identity.
    // Two allowlisted addresses so a demotion can be attempted against someone
    // other than the account making the request.
    auth: { adminEmails: ['boss@example.com', 'chief@example.com'], allowGuests: false },
  }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  const jars = new Map()
  const state = { actor: 'anonymous' }
  const direct = globalThis.fetch
  globalThis.fetch = async (path, options = {}) => {
    const cookie = jars.get(state.actor)
    const response = await direct(`${base}${path}`, { ...options, headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) } })
    for (const value of response.headers.getSetCookie?.() || []) jars.set(state.actor, value.split(';')[0])
    return response
  }
  t.after(async () => { globalThis.fetch = direct; await app.close(); await rm(root, { recursive: true, force: true }) })
  const as = name => { state.actor = name }
  return { as, base, direct }
}

const credentials = { password: 'correct-horse-password' }

test('the admin console lists registered accounts, stays admin-only and never leaks credentials', async t => {
  const { as } = await fixture(t)

  as('boss')
  const boss = await registerAccount({ email: 'boss@example.com', displayName: '站长', ...credentials })
  assert.equal(boss.user.role, 'admin', 'the operator allowlist must apply without a restart')
  const [invite] = (await createAdminInvites(1)).invites

  as('member')
  const member = await registerAccount({ email: 'member@example.com', displayName: 'Member', inviteCode: invite.code, ...credentials })
  assert.equal(member.user.role, 'user')
  assert.equal(member.user.plan, 'free')
  const created = await fetch('/api/runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: 'chat-member', prompt: 'hi', model: 'test-model', idempotencyKey: randomUUID() }),
  })
  assert.equal(created.status, 201)
  await assert.rejects(listAdminUsers(), error => error.status === 403 && error.code === 'ADMIN_REQUIRED')

  as('boss')
  const first = await listAdminUsers({ limit: 1, page: 1 })
  assert.equal(first.total, 2)
  assert.equal(first.users.length, 1)
  const second = await listAdminUsers({ limit: 1, page: 2 })
  assert.notEqual(second.users[0].id, first.users[0].id, 'pagination must advance')
  const search = await listAdminUsers({ q: 'member' })
  assert.deepEqual(search.users.map(row => row.email), ['member@example.com'])
  assert.equal(search.users[0].conversationCount, 1)
  // Every column the console renders must exist in the payload it receives.
  assert.ok(Number.isFinite(search.users[0].totalTokens), 'token usage must be reported')
  assert.ok(search.users[0].createdAt && search.users[0].lastLoginAt, 'registration and sign-in times must be visible')
  const raw = await (await fetch('/api/admin/users?q=&page=1&limit=25')).text()
  assert.ok(!/scrypt\$|password/i.test(raw), 'the console payload must carry no credential material')

  // The console shows this week's usage and can override one account's allowance.
  const listed = search.users.find(record => record.id === member.user.id) || (await listAdminUsers({ q: 'member@example.com' })).users[0]
  assert.equal(listed.usage.weekly.custom, false)
  assert.deepEqual([(await setAdminUserTokenLimit(member.user.id, 5000)).usage.weekly.limit, (await listAdminUsers({ q: 'member@example.com' })).users[0].usage.weekly.custom], [5000, true])
  as('member')
  const ownUsageResponse = await fetch(`/api/account/usage?userId=${boss.user.id}`)
  assert.equal(ownUsageResponse.headers.get('cache-control'), 'no-store')
  const ownUsage = await ownUsageResponse.json()
  assert.equal(ownUsage.weekly.limit, 5000, 'a query parameter cannot select another account’s quota')
  assert.equal(ownUsage.available, ownUsage.weekly.remaining + ownUsage.bonus.remaining)
  assert.equal(ownUsage.weekly.remaining, Math.max(0, ownUsage.weekly.limit - ownUsage.weekly.used - ownUsage.weekly.reserved))
  assert.equal(ownUsage.bonus.remaining, Math.max(0, ownUsage.bonus.balance - ownUsage.bonus.reserved))
  await assert.rejects(setAdminUserTokenLimit(member.user.id, 99999), error => error.status === 403)
  as('boss')
  await assert.rejects(setAdminUserTokenLimit(member.user.id, -5), error => error.code === 'INVALID_TOKEN_LIMIT')
  assert.equal((await setAdminUserTokenLimit(member.user.id, null)).usage.weekly.custom, false)

  // Disabling an account revokes its live sessions immediately.
  assert.equal((await setAdminUserStatus(member.user.id, 'disabled')).user.status, 'disabled')
  await assert.rejects(setAdminUserStatus(boss.user.id, 'disabled'), error => error.code === 'CANNOT_DISABLE_SELF')

  as('member')
  assert.equal((await fetch('/api/conversations')).status, 401)
  await assert.rejects(loginAccount({ email: 'member@example.com', ...credentials }), error => error.code === 'ACCOUNT_DISABLED')

  as('boss')
  assert.equal((await setAdminUserStatus(member.user.id, 'active')).user.status, 'active')
  as('member')
  assert.equal((await loginAccount({ email: 'member@example.com', ...credentials })).user.status, 'active')
  // Re-enabling restores the account's own history, not a blank workspace.
  const restored = await (await fetch('/api/conversations')).json()
  assert.deepEqual(restored.conversations.map(row => row.id), ['chat-member'])
})

test('registration requires a single-use invite and the console shows who used it', async t => {
  const { as } = await fixture(t)
  as('boss')
  await registerAccount({ email: 'boss@example.com', ...credentials })
  const { invites } = await createAdminInvites(2)
  assert.equal(invites.length, 2)
  assert.ok(invites.every(item => /^FAI-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(item.code) && item.status === 'unused' && item.plan === 'free'))
  await assert.rejects(createAdminInvites(51), error => error.code === 'INVALID_INVITE_COUNT')

  as('guest')
  await assert.rejects(registerAccount({ email: 'nocode@example.com', ...credentials }), error => error.code === 'INVITE_REQUIRED')
  await assert.rejects(registerAccount({ email: 'forged@example.com', inviteCode: 'FAI-AAAA-BBBB-CCCC', ...credentials }), error => error.code === 'INVALID_INVITE')
  // Codes are case-insensitive so a retyped code still works.
  const joined = await registerAccount({ email: 'ann@example.com', displayName: 'Ann', inviteCode: invites[0].code.toLowerCase(), ...credentials })
  assert.equal(joined.user.plan, 'free')
  await assert.rejects(listAdminInvites(), error => error.status === 403)
  await assert.rejects(createAdminInvites(1), error => error.status === 403)

  as('second')
  await assert.rejects(registerAccount({ email: 'reuse@example.com', inviteCode: invites[0].code, ...credentials }), error => error.code === 'INVALID_INVITE')

  as('boss')
  const used = await listAdminInvites({ status: 'used' })
  assert.equal(used.total, 1)
  assert.equal(used.invites[0].usedBy.email, 'ann@example.com')
  assert.equal(used.invites[0].usedBy.displayName, 'Ann')
  assert.ok(used.invites[0].usedAt)
  await assert.rejects(revokeAdminInvite(invites[0].code), error => error.code === 'INVITE_NOT_REVOCABLE')
  assert.equal((await revokeAdminInvite(invites[1].code)).invite.status, 'revoked')
  assert.equal((await listAdminInvites({ status: 'unused' })).total, 0)

  as('second')
  await assert.rejects(registerAccount({ email: 'late@example.com', inviteCode: invites[1].code, ...credentials }), error => error.code === 'INVALID_INVITE')
})

test('invite codes decide the tier on arrival and an admin can move an account between tiers', async t => {
  const { as } = await fixture(t)
  as('boss')
  const boss = await registerAccount({ email: 'boss@example.com', ...credentials })
  const [freeCode] = (await createAdminInvites(1)).invites
  const [proCode] = (await createAdminInvites(1, { plan: 'pro' })).invites
  assert.deepEqual([freeCode.plan, proCode.plan], ['free', 'pro'], 'codes default to free; Pro is opt-in')

  as('basic')
  const basic = await registerAccount({ email: 'basic@example.com', displayName: 'Basic', inviteCode: freeCode.code, ...credentials })
  assert.equal(basic.user.plan, 'free')
  as('paid')
  assert.equal((await registerAccount({ email: 'paid@example.com', displayName: 'Paid', inviteCode: proCode.code, ...credentials })).user.plan, 'pro')

  as('boss')
  assert.equal((await setAdminUserPlan(basic.user.id, 'pro')).user.plan, 'pro')
  assert.equal((await setAdminUserPlan(basic.user.id, 'free')).user.plan, 'free')
  await assert.rejects(setAdminUserPlan(basic.user.id, 'premium'), error => error.code === 'INVALID_PLAN')
  await assert.rejects(setAdminUserPlan(boss.user.id, 'free'), error => error.code === 'CANNOT_CHANGE_OWN_PLAN')
  as('basic')
  await assert.rejects(setAdminUserPlan(basic.user.id, 'pro'), error => error.status === 403)
})

test('an operator works the queues but cannot reach accounts or roles', async t => {
  const { as } = await fixture(t)
  as('boss')
  const boss = await registerAccount({ email: 'boss@example.com', displayName: '站长', ...credentials })
  assert.ok(boss.user.capabilities.includes('users') && boss.user.capabilities.includes('roles'))
  const [helperCode, chiefCode] = (await createAdminInvites(2)).invites

  as('helper')
  const helper = await registerAccount({ email: 'helper@example.com', displayName: 'Helper', inviteCode: helperCode.code, ...credentials })
  assert.deepEqual(helper.user.capabilities, [], 'a plain account has no console at all')
  // A plain account is turned away at the door; an operator gets in and is then
  // refused per section, so the two failures must stay distinguishable.
  await assert.rejects(listAdminInviteRequests(), error => error.code === 'ADMIN_REQUIRED')

  as('chief')
  const chief = await registerAccount({ email: 'chief@example.com', displayName: 'Chief', inviteCode: chiefCode.code, ...credentials })
  assert.equal(chief.user.role, 'admin')

  as('boss')
  const promoted = (await setAdminUserRole(helper.user.id, 'operator')).user
  assert.equal(promoted.role, 'operator')
  assert.ok(promoted.capabilities.includes('inviteRequests') && !promoted.capabilities.includes('users'))
  await assert.rejects(setAdminUserRole(helper.user.id, 'superuser'), error => error.code === 'INVALID_USER_ROLE')
  await assert.rejects(setAdminUserRole(boss.user.id, 'operator'), error => error.code === 'CANNOT_CHANGE_OWN_ROLE')
  // Demoting an allowlisted address would be undone at its next sign-in.
  await assert.rejects(setAdminUserRole(chief.user.id, 'operator'), error => error.code === 'OPERATOR_EMAIL_LOCKED')

  // The promotion applies to the session that is already open: the role is read
  // back from the account on every request.
  as('helper')
  assert.equal((await (await fetch('/api/auth/me')).json()).user.role, 'operator')
  assert.ok(Array.isArray((await listAdminInviteRequests()).requests))
  assert.equal((await fetch('/api/admin/analytics')).status, 200)
  assert.equal((await fetch('/api/admin/lab-groups?status=all')).status, 200)
  assert.ok(Array.isArray((await listAdminInvites()).invites))

  for (const denied of [listAdminUsers(), setAdminUserStatus(boss.user.id, 'disabled'), setAdminUserRole(boss.user.id, 'user'), setAdminUserRole(helper.user.id, 'admin')]) {
    await assert.rejects(denied, error => error.status === 403 && error.code === 'FORBIDDEN')
  }

  as('boss')
  assert.deepEqual((await setAdminUserRole(helper.user.id, 'user')).user.capabilities, [])
  as('helper')
  await assert.rejects(listAdminInviteRequests(), error => error.code === 'ADMIN_REQUIRED')
})
