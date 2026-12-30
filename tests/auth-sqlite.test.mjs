import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID, createHmac } from 'node:crypto'
import { createLocalIdentity } from '../server/identity.js'
import { openDatabase, releaseDatabase } from '../server/database.js'

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-auth-'))
  const identity = await createLocalIdentity(dir, options)
  t.after(async () => { await identity.close?.(); await rm(dir, { recursive: true, force: true }) })
  return { dir, identity }
}
function http(cookie) {
  const headers = {}
  return { req: { headers: { cookie }, socket: { remoteAddress: '127.0.0.1' } }, res: { setHeader: (k,v) => { headers[k] = v } }, headers }
}
const input = { email: 'Alice@Example.com', password: 'correct-horse-password', displayName: 'Alice' }
// Registration requires an invite, so each call is issued a fresh code.
const invited = (identity, value) => ({ inviteCode: identity.invites.generate()[0].code, ...value })

test('registration hashes passwords and sessions, normalizes email and rejects duplicate accounts', async t => {
  const { dir, identity } = await fixture(t)
  const ctx = http()
  const result = await identity.register(ctx.req, ctx.res, invited(identity, { ...input, role: 'admin' }))
  assert.equal(result.user.email, 'alice@example.com')
  assert.equal(result.user.role, 'user')
  assert.equal(result.user.passwordHash, undefined)
  assert.match(ctx.headers['Set-Cookie'], /HttpOnly; SameSite=Strict/)
  const db = await openDatabase(dir)
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(result.user.id)
  assert.notEqual(row.password_hash, input.password)
  assert.match(row.password_hash, /^scrypt\$/)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM auth_sessions').all()).includes(ctx.headers['Set-Cookie'].split(';')[0].split('=')[1]))
  releaseDatabase(dir)
  await assert.rejects(identity.register(http().req, http().res, input), { code: 'EMAIL_EXISTS' })
  await assert.rejects(identity.register(http().req, http().res, { ...input, email: 'invalid' }), { code: 'INVALID_EMAIL' })
  await assert.rejects(identity.register(http().req, http().res, { ...input, email: 'bob@example.com', password: 'short' }), { code: 'INVALID_PASSWORD' })
})

test('login persists across restart, rotates cookies, logout and account disable revoke access', async t => {
  const { dir, identity } = await fixture(t)
  const first = http(); await identity.register(first.req, first.res, invited(identity, input))
  const cookie = first.headers['Set-Cookie'].split(';')[0]
  const id = identity(http(cookie).req).userId
  await identity.close()
  const reopened = await createLocalIdentity(dir); t.after(() => reopened.close())
  assert.equal(reopened(http(cookie).req).userId, id)
  const bad = http()
  await assert.rejects(reopened.login(bad.req, bad.res, { ...input, password: 'incorrect-password' }), { code: 'INVALID_CREDENTIALS' })
  const logged = http(); await reopened.login(logged.req, logged.res, input)
  const nextCookie = logged.headers['Set-Cookie'].split(';')[0]
  assert.notEqual(nextCookie, cookie)
  reopened.logout(http(nextCookie).req, logged.res)
  assert.throws(() => reopened(http(nextCookie).req), { status: 401 })
  const db = await openDatabase(dir)
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(id)
  releaseDatabase(dir)
  assert.throws(() => reopened(http(cookie).req), { status: 401 })
})

test('expired/tampered sessions fail closed and production cookies are secure', async t => {
  const { dir, identity } = await fixture(t, { secureCookies: true })
  const ctx = http(); await identity.register(ctx.req, ctx.res, invited(identity, input))
  assert.match(ctx.headers['Set-Cookie'], /; Secure/)
  const cookie = ctx.headers['Set-Cookie'].split(';')[0]
  assert.throws(() => identity(http(cookie + 'forged').req), { status: 401 })
  const db = await openDatabase(dir)
  db.prepare("UPDATE auth_sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run()
  releaseDatabase(dir)
  assert.throws(() => identity(http(cookie).req), { status: 401 })
})

test('valid legacy guest is claimed once on registration without orphaning history identity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-legacy-auth-'))
  const id = randomUUID(), secret = randomBytes(32)
  await mkdir(join(dir, 'identity/users'), { recursive: true })
  await writeFile(join(dir, 'session.key'), secret)
  await writeFile(join(dir, 'identity/users', `${id}.json`), JSON.stringify({ id, displayName: 'Legacy', createdAt: '2026-01-01T00:00:00.000Z', status: 'active' }))
  const value = `${id}.${Date.now() + 60000}`
  const cookie = `neohub_session=${value}.${createHmac('sha256', secret).update(value).digest('base64url')}`
  const identity = await createLocalIdentity(dir)
  t.after(async () => { await identity.close(); await rm(dir, { recursive: true, force: true }) })
  assert.throws(() => identity(http(cookie).req), { status: 401 })
  const ctx = http(cookie)
  assert.equal((await identity.register(ctx.req, ctx.res, invited(identity, input))).user.id, id)
  const second = http(cookie)
  assert.notEqual((await identity.register(second.req, second.res, invited(identity, { ...input, email: 'second@example.com' }))).user.id, id)
  assert.ok(await readFile(join(dir, 'identity/users', `${id}.json`)))
})

test('auth attempts are bounded per source and administrator responses omit credential material', async t => {
  const { identity } = await fixture(t, { maxAuthAttempts: 3 })
  const ctx = http(); const { user } = await identity.register(ctx.req, ctx.res, invited(identity, input))
  for (let i = 0; i < 2; i++) await assert.rejects(identity.login(ctx.req, ctx.res, { ...input, password: 'wrong-password' }), { code: 'INVALID_CREDENTIALS' })
  await assert.rejects(identity.login(ctx.req, ctx.res, { ...input, password: 'wrong-password' }), { status: 429 })
  await identity.promoteAdmin(input.email)
  const page = identity.listUsers({ q: 'alice', page: 1, limit: 10 })
  assert.equal(page.users[0].id, user.id)
  assert.equal(page.total, 1)
  assert.equal(page.users[0].password_hash, undefined)
  assert.throws(() => identity.setUserStatus(user.id, 'disabled', user.id), { code: 'CANNOT_DISABLE_SELF' })
})

test('the operator allowlist applies on registration and sign-in, never to other accounts', async t => {
  // A fresh deployment registers its operator after boot, so promotion cannot
  // depend on a restart sweep.
  const { dir, identity } = await fixture(t, { adminEmails: ['Alice@Example.com '] })
  const first = http()
  assert.equal((await identity.register(first.req, first.res, input)).user.role, 'admin')
  const other = http()
  assert.equal((await identity.register(other.req, other.res, invited(identity, { ...input, email: 'bob@example.com' }))).user.role, 'user')
  assert.equal((await identity.login(http().req, http().res, input)).user.role, 'admin')
  await identity.close()

  // An account that predates the allowlist is promoted the next time it signs in.
  const plain = await createLocalIdentity(dir)
  const late = http()
  assert.equal((await plain.register(late.req, late.res, invited(plain, { ...input, email: 'carol@example.com' }))).user.role, 'user')
  await plain.close()
  const promoted = await createLocalIdentity(dir, { adminEmails: ['carol@example.com'] })
  t.after(() => promoted.close())
  assert.equal((await promoted.login(http().req, http().res, { ...input, email: 'carol@example.com' })).user.role, 'admin')
})

test('a desktop sign-in takes over an email a different cloud account left in the local mirror', async t => {
  // Signing in against another server (or after the account was registered again) returns a new
  // id for an email the local database already holds.
  const { dir, identity } = await fixture(t)
  const before = { id: randomUUID(), email: 'alice@example.com', plan: 'pro' }
  const oldCookie = `neohub_session=${identity.desktopSession(before)}`
  assert.equal(identity(http(oldCookie).req).userId, before.id)

  const after = { id: randomUUID(), email: 'alice@example.com', plan: 'free' }
  const cookie = `neohub_session=${identity.desktopSession(after)}`
  assert.equal(identity(http(cookie).req).user.email, 'alice@example.com')
  assert.equal(identity(http(cookie).req).userId, after.id)
  assert.throws(() => identity(http(oldCookie).req), { status: 401 })
  const db = await openDatabase(dir)
  const rows = db.prepare('SELECT id, email FROM users ORDER BY created_at, id').all()
  releaseDatabase(dir)
  assert.deepEqual(rows.find(row => row.id === before.id), { id: before.id, email: null })
  assert.equal(rows.length, 2)
})
