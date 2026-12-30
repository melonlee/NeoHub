import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { openDatabase, releaseDatabase } from '../server/database.js'

// The shape of `users` and the tables pointing at it before the operator role existed.
// Rebuilding the table is the only way to widen its CHECK, and a drop with the
// references enforced would cascade through auth_sessions and sign everyone out.
function seedLegacy(dir) {
  const db = new Database(join(dir, 'fantasy.sqlite'))
  db.pragma('foreign_keys = ON')
  db.exec(`
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT, password_hash TEXT, display_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT,
      plan TEXT NOT NULL DEFAULT 'free' CHECK(plan IN ('free','pro')),
      tokens_used INTEGER NOT NULL DEFAULT 0 CHECK(tokens_used >= 0),
      bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK(bonus_tokens >= 0),
      weekly_token_limit INTEGER CHECK(weekly_token_limit IS NULL OR weekly_token_limit >= 0)
    );
    CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
    CREATE INDEX users_registered_created ON users(created_at DESC, id DESC) WHERE email IS NOT NULL;
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0
    );
  `)
  const now = '2026-11-01T00:00:00.000Z'
  // Every migration before this one is marked applied, so only the rebuild runs.
  for (const name of ['2026-10-24-invite-requests', '2026-10-22-user-plan-and-usage', '2026-10-22-weekly-quota-ledger',
    '2026-10-22-user-weekly-token-limit', '2026-10-27-voice-usage',
    '2026-10-29-library',
    '2026-10-30-analytics', '2026-10-30-lab-groups',
    '2026-10-31-image-usage']) {
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, now)
  }
  db.prepare("INSERT INTO users (id, email, display_name, role, status, created_at, updated_at, plan, tokens_used) VALUES ('u1','a@example.com','Ann','admin','active',?,?,'pro',4200)").run(now, now)
  db.prepare("INSERT INTO users (id, email, display_name, role, status, created_at, updated_at) VALUES ('u2','b@example.com','Bob','user','active',?,?)").run(now, now)
  db.prepare("INSERT INTO auth_sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES ('s1','u1',?,?,?)").run(now, now, '2099-01-01T00:00:00.000Z')
  db.prepare("INSERT INTO auth_sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES ('s2','u2',?,?,?)").run(now, now, '2099-01-01T00:00:00.000Z')
  db.close()
}

test('the operator role migration rebuilds users without signing anyone out', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-role-'))
  t.after(async () => { releaseDatabase(dir); await rm(dir, { recursive: true, force: true }) })
  seedLegacy(dir)

  const db = await openDatabase(dir)

  // The accounts and, above all, the sessions survive the rebuild.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 2)
  assert.deepEqual(db.prepare('SELECT id, email, display_name, role, plan, tokens_used FROM users ORDER BY id').all(), [
    { id: 'u1', email: 'a@example.com', display_name: 'Ann', role: 'admin', plan: 'pro', tokens_used: 4200 },
    { id: 'u2', email: 'b@example.com', display_name: 'Bob', role: 'user', plan: 'free', tokens_used: 0 },
  ])
  assert.equal(db.pragma('foreign_key_check').length, 0)
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')

  // The rebuilt table keeps both partial indexes and leaves no scaffolding behind.
  assert.deepEqual(
    db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='users' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name),
    ['users_email', 'users_registered_created'])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'users_rebuilt'").get().n, 0)

  const now = new Date().toISOString()
  const add = role => db.prepare('INSERT INTO users (id, display_name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`probe-${role}`, 'Probe', role, 'active', now, now)
  add('operator')
  assert.equal(db.prepare("SELECT role FROM users WHERE id = 'probe-operator'").get().role, 'operator')
  assert.throws(() => add('superuser'))

  // The session foreign key still bites on the rebuilt table.
  assert.throws(() => db.prepare("INSERT INTO auth_sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES ('s3','ghost',?,?,?)").run(now, now, now))

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name = '2026-11-05-operator-role'").get().n, 1)
})
