import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { createApplication } from '../server/app.js'
import { openDatabase, releaseDatabase } from '../server/database.js'
import { createTokenQuota, importLegacyWallets, usagePeriod } from '../server/token-quota.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const DAY = 24 * 60 * 60 * 1000
const REGISTERED = Date.parse('2026-10-01T08:00:00.000Z')

async function database(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-quota-'))
  const db = await openDatabase(dir, await testMysql())
  t.after(async () => { releaseDatabase(dir); await rm(dir, { recursive: true, force: true }) })
  const at = new Date(REGISTERED).toISOString()
  const insert = db.prepare('INSERT INTO users (id, email, display_name, plan, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
  insert.run('pro-user', 'pro@example.com', 'Pro', 'pro', at, at)
  insert.run('free-user', 'free@example.com', 'Free', 'free', at, at)
  insert.run('guest-user', null, 'Guest', 'free', at, at)
  return { db, dir }
}

test('weeks roll every 7 days from registration', () => {
  assert.deepEqual(usagePeriod('2026-10-01T08:00:00.000Z', REGISTERED + 3 * DAY), { start: '2026-10-01T08:00:00.000Z', end: '2026-10-08T08:00:00.000Z' })
  assert.equal(usagePeriod('2026-10-01T08:00:00.000Z', REGISTERED + 7 * DAY).start, '2026-10-08T08:00:00.000Z')
  assert.equal(usagePeriod('2026-10-01T08:00:00.000Z', REGISTERED + 7 * DAY - 1).start, '2026-10-01T08:00:00.000Z')
})

test('the weekly allowance is spent first, then the bonus balance, and resets next week', async t => {
  const { db } = await database(t)
  let clock = REGISTERED + DAY
  const quota = createTokenQuota(db, { weeklyTokens: 1000, freeWeeklyTokens: 100, now: () => clock })
  const first = quota.reserve('pro-user', 600)
  assert.equal(quota.usage('pro-user').weekly.remaining, 400, 'an in-flight call holds its reservation')
  assert.throws(() => quota.reserve('pro-user', 401), { status: 402, code: 'TOKEN_QUOTA_EXCEEDED' })
  quota.settle(first, 900)
  quota.settle(first, 900)
  assert.equal(quota.usage('pro-user').weekly.used, 900, 'settling twice must not double charge')

  assert.equal(quota.credit('pro-user', 5000, { key: 'bonus:test:1', reason: 'Bonus' }), true)
  assert.equal(quota.credit('pro-user', 5000, { key: 'bonus:test:1', reason: 'Bonus' }), false, 'a reward key pays once')
  const fromBonus = quota.reserve('pro-user', 300)
  assert.equal(fromBonus.pool, 'mixed', 'spend the remaining weekly allowance before the bonus')
  quota.settle(fromBonus, 200)
  const usage = quota.usage('pro-user')
  assert.equal(usage.weekly.used, 1000)
  assert.equal(usage.bonus.balance, 4900)
  assert.deepEqual(quota.ledger('pro-user').map(row => row.amount), [-100, 5000])

  clock = REGISTERED + 8 * DAY
  const next = quota.usage('pro-user')
  assert.equal(next.weekly.used, 0, 'a new week starts empty')
  assert.equal(next.weekly.periodStart, '2026-10-08T08:00:00.000Z')
  assert.equal(next.bonus.balance, 4900, 'the bonus never expires')

  const released = quota.reserve('pro-user', 700)
  quota.release(released)
  assert.equal(quota.usage('pro-user').weekly.remaining, 1000, 'a released call costs nothing')
  // Free accounts have their own smaller weekly allowance, spent the same way.
  assert.equal(quota.usage('free-user').weekly.limit, 100)
  assert.doesNotThrow(() => quota.assertAvailable('free-user'))
  quota.settle(quota.reserve('free-user', 100), 100)
  assert.throws(() => quota.assertAvailable('free-user'), { code: 'TOKEN_QUOTA_EXCEEDED' })
  assert.doesNotThrow(() => quota.reserve('guest-user', 10_000), 'local guest sessions are not metered')
})

test('weekly and bonus availability combine and API balances expose each hold', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  quota.credit('pro-user', 200, { key: 'mixed' })
  const call = quota.reserve('pro-user', 250)
  const held = quota.usage('pro-user')
  assert.deepEqual([held.weekly.used, held.weekly.reserved, held.weekly.remaining], [0, 100, 0])
  assert.deepEqual([held.bonus.balance, held.bonus.reserved, held.bonus.remaining], [200, 150, 50])
  assert.equal(held.available, 50)
  assert.throws(() => quota.reserve('pro-user', 51), { code: 'TOKEN_QUOTA_EXCEEDED' })
  quota.settle(call, 120)
  const paid = quota.usage('pro-user')
  assert.deepEqual([paid.weekly.used, paid.weekly.reserved, paid.bonus.balance, paid.bonus.reserved, paid.available], [100, 0, 180, 0, 180])
  assert.equal(db.prepare('SELECT tokens_used FROM users WHERE id = ?').get('pro-user').tokens_used, 120)
})

test('an old period hold never reduces a new week and settles into its original period', async t => {
  const { db } = await database(t)
  let clock = REGISTERED
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => clock })
  quota.credit('pro-user', 200, { key: 'reset' })
  const old = quota.reserve('pro-user', 150)
  clock += 7 * DAY
  assert.deepEqual([quota.usage('pro-user').weekly.reserved, quota.usage('pro-user').weekly.remaining, quota.usage('pro-user').bonus.reserved], [0, 100, 50])
  const current = quota.reserve('pro-user', 100)
  quota.settle(old, 120)
  assert.deepEqual([quota.usage('pro-user').weekly.used, quota.usage('pro-user').weekly.reserved], [0, 100])
  assert.equal(db.prepare('SELECT tokens FROM token_usage_periods WHERE user_id = ? AND period_start = ?').get('pro-user', new Date(REGISTERED).toISOString()).tokens, 100)
  quota.release(current)
  assert.equal(quota.usage('pro-user').weekly.remaining, 100)
})

test('failed database settlement retains the reservation and can be retried exactly once', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  const call = quota.reserve('pro-user', 80)
  db.exec(db.dialect === 'mysql'
    ? "CREATE TRIGGER fail_quota BEFORE INSERT ON token_usage_periods FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'write failed'"
    : "CREATE TRIGGER fail_quota BEFORE INSERT ON token_usage_periods BEGIN SELECT RAISE(ABORT, 'write failed'); END")
  assert.throws(() => quota.settle(call, 60), /write failed|ER_SIGNAL_EXCEPTION/)
  assert.equal(quota.usage('pro-user').weekly.remaining, 20)
  assert.equal(db.prepare('SELECT tokens_used FROM users WHERE id = ?').get('pro-user').tokens_used, 0)
  db.exec('DROP TRIGGER fail_quota')
  quota.settle(call, 60)
  quota.settle(call, 60)
  assert.deepEqual([quota.usage('pro-user').weekly.used, quota.usage('pro-user').weekly.remaining], [60, 40])
})

test('invalid amounts cannot create credit or silently erase a pending debit', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  for (const bad of [0, -1, 1.5, '10', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => quota.reserve('pro-user', bad), { code: 'INVALID_TOKEN_AMOUNT' })
  }
  const call = quota.reserve('pro-user', 80)
  for (const bad of [-1, 1.5, '10', undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => quota.settle(call, bad), { code: 'INVALID_TOKEN_AMOUNT' })
    assert.equal(quota.usage('pro-user').weekly.remaining, 20)
  }
  quota.settle(call, 0)
  assert.equal(quota.usage('pro-user').weekly.remaining, 100, 'explicit measured zero is valid')
})

test('insufficient reservation reports the available and required amount instead of claiming zero balance', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  assert.throws(() => quota.reserve('pro-user', 101), error => error.code === 'TOKEN_QUOTA_EXCEEDED' && /不够这一步使用/.test(error.message) && /100/.test(error.message) && /101/.test(error.message))
})

test('settlement uses the stored reservation and cannot consume another call’s bonus hold', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  quota.credit('pro-user', 100, { key: 'concurrent' })
  const first = quota.reserve('pro-user', 100)
  const second = quota.reserve('pro-user', 100)
  quota.settle({ ...first, userId: 'free-user', amount: -100, pool: 'bonus' }, 150)
  assert.deepEqual([quota.usage('pro-user').weekly.used, quota.usage('pro-user').bonus.balance, quota.usage('pro-user').bonus.remaining], [150, 100, 0])
  quota.settle(second, 80)
  assert.equal(quota.usage('pro-user').bonus.balance, 20)
  assert.equal(db.prepare('SELECT tokens_used FROM users WHERE id = ?').get('pro-user').tokens_used, 230)
  assert.equal(db.prepare('SELECT tokens_used FROM users WHERE id = ?').get('free-user').tokens_used, 0)
})

test('unused weekly holds are available before spending the bonus at settlement', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 100, now: () => REGISTERED })
  quota.credit('pro-user', 200, { key: 'refund' })
  const first = quota.reserve('pro-user', 100)
  const second = quota.reserve('pro-user', 100)
  quota.settle(first, 20)
  quota.settle(second, 100)
  assert.deepEqual([quota.usage('pro-user').weekly.used, quota.usage('pro-user').bonus.balance], [100, 180])
})

test('an admin override replaces the plan allowance for one account until it is cleared', async t => {
  const { db } = await database(t)
  const quota = createTokenQuota(db, { weeklyTokens: 1000, now: () => REGISTERED + DAY })
  quota.settle(quota.reserve('pro-user', 300), 300)
  assert.deepEqual([quota.setWeeklyLimit('pro-user', 200).weekly.remaining, quota.usage('pro-user').weekly.custom], [0, true])
  assert.throws(() => quota.reserve('pro-user', 1), { code: 'TOKEN_QUOTA_EXCEEDED' }, 'lowering below this week’s usage stops new calls')
  assert.equal(quota.setWeeklyLimit('free-user', 500).weekly.limit, 500, 'a free account can be granted an allowance')
  assert.doesNotThrow(() => quota.reserve('free-user', 400))
  const cleared = quota.setWeeklyLimit('pro-user', null).weekly
  assert.deepEqual([cleared.limit, cleared.custom, cleared.remaining], [1000, false, 700])
  for (const bad of [-1, 1.5, '100', 2e12]) assert.throws(() => quota.setWeeklyLimit('pro-user', bad), { code: 'INVALID_TOKEN_LIMIT' })
  assert.throws(() => quota.setWeeklyLimit('guest-user', 100), { code: 'USER_NOT_FOUND' })
})

test('legacy JSON wallets are imported into the ledger once', async t => {
  const { db, dir } = await database(t)
  const quota = createTokenQuota(db)
  await mkdir(join(dir, 'wallets'))
  await writeFile(join(dir, 'wallets', 'pro-user.json'), JSON.stringify({ userId: 'pro-user', balance: 12000 }))
  await importLegacyWallets(quota, db, dir)
  await importLegacyWallets(quota, db, dir)
  assert.equal(quota.usage('pro-user').bonus.balance, 12000)
})

test('existing accounts migrate to Pro with their historical usage', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-quota-migrate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const legacy = new Database(join(dir, 'fantasy.sqlite'))
  legacy.exec("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, password_hash TEXT, display_name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT)")
  legacy.prepare("INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES ('old', 'old@example.com', 'Old', 'x', 'x'), ('guest', NULL, 'Guest', 'x', 'x')").run()
  legacy.close()
  const db = await openDatabase(dir)
  const rows = Object.fromEntries(db.prepare('SELECT id, plan, tokens_used, bonus_tokens FROM users').all().map(row => [row.id, row]))
  assert.deepEqual(rows.old, { id: 'old', plan: 'pro', tokens_used: 0, bonus_tokens: 0 })
  assert.equal(rows.guest.plan, 'free')
  const migrations = db.prepare('SELECT name, applied_at FROM schema_migrations ORDER BY name').all()
  assert.ok(migrations.some(row => row.name === '2026-10-24-invite-requests'))
  db.prepare("INSERT INTO invite_requests (id, email, created_at, updated_at) VALUES ('request', 'new@example.com', 'x', 'x')").run()
  releaseDatabase(dir)
  const again = await openDatabase(dir)
  assert.deepEqual(again.prepare('SELECT name, applied_at FROM schema_migrations ORDER BY name').all(), migrations, 'reopening must not re-run migrations')
  assert.equal(again.prepare("SELECT email FROM invite_requests WHERE id = 'request'").get().email, 'new@example.com')
  releaseDatabase(dir)
})

test('a conversation stops when the week and the bonus run out and new tasks are refused', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-quota-app-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { adminEmails: ['owner@example.com'], allowGuests: false }, quota: { proWeeklyTokens: 10_000 } }
  const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: 'done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 20 } }) }
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      const completion = (async () => {
        const response = await fetch(`${ctx.gatewayUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${ctx.gatewayToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 }) })
        if (!response.ok) throw new Error('model call refused')
        return { content: 'ok' }
      })()
      return { completion, cancel: async () => {} }
    },
  }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'correct-horse-password' }) })
  const cookie = registered.headers.get('set-cookie').split(';')[0]
  const call = (path, body) => fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  let sequence = 0
  const start = () => call('/api/runs', { conversationId: 'chat-quota', prompt: 'hi', model: 'test-model', idempotencyKey: `quota-${++sequence}` })
  const finished = async id => { for (let i = 0; i < 2000; i += 1) { const run = await (await call(`/api/runs/${id}`)).json(); if (['completed', 'failed', 'cancelled'].includes(run.status)) return run; await pause(10) } throw new Error('run timeout') }

  assert.equal((await finished((await (await start()).json()).id)).status, 'completed')
  const usage = await (await call('/api/account/usage')).json()
  assert.equal(usage.plan, 'pro')
  assert.deepEqual([usage.weekly.limit, usage.weekly.used, usage.bonus.balance], [10_000, 50, 0])

  // Leave less than one model call's reservation in the week and no bonus.
  const db = await openDatabase(config.dataDir)
  const setWeek = tokens => db.prepare("UPDATE token_usage_periods SET tokens = ? WHERE period_start = ?").run(tokens, usage.weekly.periodStart)
  setWeek(9990)
  const stopped = await finished((await (await start()).json()).id)
  assert.equal(stopped.status, 'failed')
  assert.match(stopped.error, /额度不够这一步使用/)

  setWeek(10_000)
  const refused = await start()
  assert.equal(refused.status, 402)
  assert.equal((await refused.json()).error.code, 'TOKEN_QUOTA_EXCEEDED')
  releaseDatabase(config.dataDir)
})

for (const phase of ['runtime-active', 'finishing']) test(`cancellation during ${phase} records the last debit before terminal state`, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-quota-cancel-')))
  let entered, finishProvider, finishRuntime
  const dispatched = new Promise(resolve => { entered = resolve })
  const providerDone = new Promise(resolve => { finishProvider = resolve })
  const runtimeDone = new Promise(resolve => { finishRuntime = resolve })
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: {}, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 1, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { adminEmails: ['owner@example.com'], allowGuests: false }, quota: { proWeeklyTokens: 10_000 } }
  const provider = {
    resolveModel: async () => 'test-model',
    completion: async () => { entered(); await providerDone; throw Object.assign(new Error('aborted after dispatch'), { name: 'AbortError' }) },
  }
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      void fetch(`${ctx.gatewayUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${ctx.gatewayToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 }) }).then(response => response.text()).catch(() => {})
      return { completion: runtimeDone, cancel: async () => finishRuntime({}) }
    },
  }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  let enteredDrain
  const draining = new Promise(resolve => { enteredDrain = resolve })
  const originalDrain = app.gateway.drain
  app.gateway.drain = token => { enteredDrain(); return originalDrain(token) }
  t.after(async () => { finishProvider(); finishRuntime({}); await app.close(); await rm(root, { recursive: true, force: true }) })
  const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: 'correct-horse-password' }) })
  const cookie = registered.headers.get('set-cookie').split(';')[0]
  const call = (path, body) => fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const run = await (await call('/api/runs', { conversationId: 'cancel', prompt: 'hi', model: 'test-model', idempotencyKey: 'cancel' })).json()
  await dispatched
  if (phase === 'finishing') { finishRuntime({ content: 'finished' }); await draining }
  await call(`/api/runs/${run.id}/cancel`, {})
  await pause(20)
  const pending = await (await call(`/api/runs/${run.id}`)).json()
  finishProvider()
  assert.ok(!['completed', 'failed', 'cancelled'].includes(pending.status), 'terminal state must wait for in-flight accounting')
  let finished
  for (let i = 0; i < 200; i += 1) {
    finished = await (await call(`/api/runs/${run.id}`)).json()
    if (finished.status === 'cancelled') break
    await pause(10)
  }
  const usage = await (await call('/api/account/usage')).json()
  assert.equal(finished.status, 'cancelled')
  assert.ok(usage.weekly.used > 0)
  assert.equal(finished.usage.cumulativeTokens, usage.weekly.used)
  assert.equal(usage.weekly.reserved, 0)
})
