import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplication } from '../server/app.js'
import { createLocalIdentity } from '../server/identity.js'
import { openDatabase, releaseDatabase } from '../server/database.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-invite-requests-'))
  const dataDir = join(root, 'data')
  const app = await createApplication({
    mysql: await testMysql(),
    root, dataDir, host: '127.0.0.1', port: 0, model: { apiKey: 'test' },
    runtime: {}, maxConcurrentRuns: 1, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    auth: { adminEmails: ['admin@example.com'], allowGuests: false },
  }, {
    runtime: { check: async () => ({ available: true }) },
    provider: { models: async () => ({ data: [], defaultModel: '' }) },
  })
  const base = await app.listen(0)
  const db = await openDatabase(dataDir)
  t.after(async () => { releaseDatabase(dataDir); await app.close(); await rm(root, { recursive: true, force: true }) })
  const request = async (path, { cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const admin = await request('/api/auth/register', { body: { email: 'admin@example.com', password: 'test-password-123' } })
  const manage = (path = '', options = {}) => request(`/api/admin/invite-requests${path}`, { ...options, cookie: admin.cookie })
  const submit = email => request('/api/auth/invite-requests', { body: { email } })
  return { db, request, manage, submit, admin }
}

test('anonymous applications normalize and deduplicate email without exposing accounts or review state', async t => {
  const { request, submit, manage, db } = await fixture(t)
  const submitted = await submit(' Alice@Example.com ')
  assert.equal(submitted.status, 202)
  assert.deepEqual(submitted.data, { accepted: true })
  assert.equal(submitted.cookie, undefined)
  assert.deepEqual((await submit('alice@example.com')).data, submitted.data)
  assert.deepEqual((await submit('admin@example.com')).data, submitted.data)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invite_requests').get().n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1, 'applying must not create an account')
  const record = (await manage()).data.requests[0]
  assert.equal(record.email, 'alice@example.com')
  assert.equal(record.status, 'pending')
  assert.equal(record.invite, null)
  for (const email of ['', 'bad', 'a@@example.com', 'a@b.c', 42, 'x'.repeat(250) + '@example.com']) {
    assert.equal((await submit(email)).status, 400)
  }
  assert.equal((await request('/api/admin/invite-requests')).status, 401)
  assert.equal((await request(`/api/admin/invite-requests/${record.id}`, { method: 'PATCH', body: { action: 'approve' } })).status, 401)
  const cross = await request('/api/auth/invite-requests', { body: { email: 'cross@example.com' }, headers: { Origin: 'https://evil.example' } })
  assert.equal(cross.status, 403)
  assert.equal((await request('/api/auth/invite-requests')).status, 405)
})

test('admin approval is atomic and idempotent, manual sending is separate, and the issued invite registers once', async t => {
  const { submit, manage, request, admin, db } = await fixture(t)
  await submit('alice@example.com')
  const { id } = (await manage()).data.requests[0]
  const update = body => manage(`/${id}`, { method: 'PATCH', body })
  assert.equal((await update({ action: 'mark_sent' })).status, 409)
  const approvals = await Promise.all([update({ action: 'approve', note: '首批体验' }), update({ action: 'approve' })])
  assert.ok(approvals.every(result => result.status === 200))
  const approved = approvals[0].data.request
  assert.equal(approved.status, 'approved')
  assert.equal(approved.note, '首批体验')
  assert.equal(approved.reviewedBy.id, admin.data.user.id)
  assert.ok(approved.reviewedAt)
  assert.equal(approved.sentAt, null)
  assert.equal(approved.invite.status, 'unused')
  assert.match(approved.invite.code, /^FAI-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  assert.equal(approvals[1].data.request.invite.code, approved.invite.code)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invite_codes').get().n, 1)
  const sent = await update({ action: 'mark_sent', expectedInviteCode: approved.invite.code })
  assert.ok(sent.data.request.sentAt)
  assert.equal((await update({ action: 'mark_sent', expectedInviteCode: approved.invite.code })).data.request.sentAt, sent.data.request.sentAt)
  assert.equal((await update({ action: 'reject' })).status, 409)
  assert.equal((await update({ action: 'regenerate' })).status, 409)
  await submit('ALICE@example.com')
  assert.equal((await manage()).data.requests[0].note, '首批体验')
  const joined = await request('/api/auth/register', { body: { email: 'actual-user@example.com', password: 'test-password-123', inviteCode: approved.invite.code } })
  assert.equal(joined.status, 201)
  // Applying from the sign-up page opens the free tier; Pro comes from an admin or the Lab.
  assert.equal(joined.data.user.plan, 'free')
  assert.equal((await request('/api/admin/invite-requests', { cookie: joined.cookie })).status, 403)
  assert.equal((await request(`/api/admin/invite-requests/${id}`, { cookie: joined.cookie, method: 'PATCH', body: { action: 'reject' } })).status, 403)
  assert.equal((await manage()).data.requests[0].invite.usedBy.email, 'actual-user@example.com')
  assert.equal((await request('/api/auth/register', { body: { email: 'alice@example.com', password: 'test-password-123', inviteCode: approved.invite.code } })).status, 400)
})

test('review supports rejection, reopening, notes, escaped search, pagination, revoked-code replacement and rollback', async t => {
  const { submit, manage, request, admin, db } = await fixture(t)
  await submit('one@example.com'); await submit('two@example.com'); await submit('percent%_name@example.com')
  const first = await manage('?limit=1&page=1')
  const second = await manage('?limit=1&page=2')
  assert.equal(first.data.total, 3)
  assert.notEqual(first.data.requests[0].id, second.data.requests[0].id)
  assert.equal((await manage('?q=%25_')).data.total, 1, 'LIKE metacharacters must be literal')
  const { id } = (await manage('?q=one@')).data.requests[0]
  const update = body => manage(`/${id}`, { method: 'PATCH', body })
  assert.equal((await update({ note: '仅后台可见' })).data.request.note, '仅后台可见')
  assert.equal((await update({ note: 'x'.repeat(1001) })).status, 400)
  assert.equal((await update({ note: 22 })).status, 400)
  assert.equal((await update({ action: 'unknown' })).status, 400)
  assert.equal((await update({})).status, 400)
  assert.equal((await update({ action: 'reject' })).data.request.status, 'rejected')
  await submit('one@example.com')
  assert.equal((await manage('?status=rejected')).data.total, 1)
  assert.equal((await update({ action: 'approve' })).status, 409)
  assert.equal((await update({ action: 'reopen' })).data.request.status, 'pending')
  assert.equal((await manage('?status=pending')).data.total, 3)
  // A failure after code generation must roll back both tables.
  db.exec(db.dialect === 'mysql'
    ? "CREATE TRIGGER fail_approval BEFORE UPDATE ON invite_requests FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture rollback'"
    : "CREATE TRIGGER fail_approval BEFORE UPDATE ON invite_requests WHEN NEW.status = 'approved' BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END")
  assert.equal((await update({ action: 'approve' })).status, 500)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invite_codes').get().n, 0)
  assert.equal((await manage('?q=one@')).data.requests[0].status, 'pending')
  db.exec('DROP TRIGGER fail_approval')
  const approved = (await update({ action: 'approve' })).data.request
  await update({ action: 'mark_sent', expectedInviteCode: approved.invite.code })
  assert.equal((await request(`/api/admin/invites/${approved.invite.code}`, { method: 'DELETE', cookie: admin.cookie })).status, 200)
  assert.equal((await update({ action: 'mark_sent' })).status, 409)
  const replacement = (await update({ action: 'regenerate' })).data.request
  assert.notEqual(replacement.invite.code, approved.invite.code)
  assert.equal(replacement.sentAt, null)
  assert.equal((await update({ action: 'mark_sent', expectedInviteCode: approved.invite.code })).status, 409, 'sending an old code must not mark a replacement as sent')
  assert.equal((await update({ action: 'mark_sent' })).status, 409, 'a send marker must identify the code that was sent')
  assert.equal((await update({ action: 'mark_sent', expectedInviteCode: replacement.invite.code })).status, 200)
  assert.equal(replacement.note, '仅后台可见')
  assert.equal((await update({ action: 'regenerate' })).status, 409)
  assert.equal((await manage('/missing', { method: 'PATCH', body: { action: 'approve' } })).status, 404)
})

test('applications survive restart and unauthenticated submissions share the source rate limit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-invite-persistence-'))
  let identity = await createLocalIdentity(dir, { maxAuthAttempts: 2, trustProxy: true })
  t.after(async () => { await identity.close(); await rm(dir, { recursive: true, force: true }) })
  assert.equal(typeof identity.requestInvite, 'function')
  const req = { headers: { 'x-forwarded-for': 'forged, 203.0.113.5' }, socket: { remoteAddress: '127.0.0.1' } }
  identity.requestInvite(req, { email: 'persist@example.com' })
  identity.requestInvite(req, { email: 'persist@example.com' })
  assert.throws(() => identity.requestInvite({ ...req, headers: { 'x-forwarded-for': 'other-forged, 203.0.113.5' } }, { email: 'blocked@example.com' }), { status: 429 })
  const before = identity.inviteRequests.list().requests[0]
  await identity.close()
  identity = await createLocalIdentity(dir)
  assert.deepEqual(identity.inviteRequests.list().requests[0], before)
})
