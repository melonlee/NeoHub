import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createRunStore } from '../server/run-store.js'

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-sqlite-runs-'))
  const opened = []
  t.after(async () => { for (const store of opened) await store.close?.(); await rm(dataDir, { recursive: true, force: true }) })
  const open = async options => { const store = await createRunStore(dataDir, options); opened.push(store); return store }
  return { dataDir, open }
}

async function completed(store, userId = 'alice', conversationId = 'chat', prompt = 'Hello') {
  const run = await store.create({ userId, conversationId, prompt, model: 'test', files: [], idempotencyKey: randomUUID() })
  await store.emit(run, 'run.started')
  await store.emit(run, 'message.delta', { text: 'Answer' })
  await store.emit(run, 'run.completed', { content: 'Answer' })
  return run
}

test('run snapshots and event history persist in SQLite across close and reopen', async t => {
  const fx = await fixture(t)
  const store = await fx.open()
  const run = await completed(store)
  const snapshot = store.public(run)
  assert.equal((await readFile(join(fx.dataDir, 'fantasy.sqlite'))).subarray(0, 16).toString(), 'SQLite format 3\0')
  assert.equal((await readdir(join(fx.dataDir, 'runs')).catch(() => [])).length, 0)
  await store.close()
  const reopened = await fx.open()
  assert.deepEqual(reopened.public(reopened.get('alice', run.id)), snapshot)
  assert.deepEqual(reopened.get('alice', run.id).events.map(event => event.seq), [1, 2, 3])
  assert.equal(reopened.idempotent('alice', run.idempotencyKey).id, run.id)
  assert.throws(() => reopened.get('bob', run.id), { code: 'RUN_NOT_FOUND' })
})

test('interrupted tasks replay their durable tail then fail exactly once on restart', async t => {
  const fx = await fixture(t)
  const store = await fx.open()
  const run = await store.create({ userId: 'alice', conversationId: 'chat', prompt: 'hello', model: 'test', files: [] })
  await store.emit(run, 'run.started')
  await store.emit(run, 'message.delta', { text: 'partial' })
  await store.emit(run, 'tool.started', { id: 'write', name: 'Write' })
  await store.close()
  const restarted = await fx.open()
  assert.equal(restarted.get('alice', run.id).content, 'partial')
  assert.equal(restarted.get('alice', run.id).status, 'failed')
  assert.equal(restarted.get('alice', run.id).tools[0].status, 'interrupted')
  assert.equal(restarted.get('alice', run.id).lastSeq, 4)
  await restarted.close()
  assert.equal((await fx.open()).get('alice', run.id).lastSeq, 4)
})

test('conversation rename and deletion are durable, isolated and reject active tasks', async t => {
  const fx = await fixture(t)
  let store = await fx.open()
  const first = await completed(store)
  const other = await completed(store, 'bob')
  assert.throws(() => store.renameConversation('mallory', 'chat', 'stolen'), { code: 'CONVERSATION_NOT_FOUND' })
  assert.equal(store.renameConversation('alice', 'chat', '  Saved conversation  ').title, 'Saved conversation')
  assert.equal(store.listConversations('bob').conversations[0].title, 'Hello')
  const active = await store.create({ userId: 'alice', conversationId: 'chat', prompt: 'more', model: 'test', files: [] })
  assert.throws(() => store.deleteConversation('alice', 'chat'), { code: 'CONVERSATION_ACTIVE' })
  await store.emit(active, 'run.cancelled')
  store.deleteConversation('alice', 'chat')
  assert.throws(() => store.get('alice', first.id), { code: 'RUN_NOT_FOUND' })
  assert.equal(store.idempotent('alice', first.idempotencyKey), undefined)
  assert.deepEqual(store.list('alice'), [])
  assert.deepEqual(store.listConversations('alice').conversations, [])
  await assert.rejects(store.create({ userId: 'alice', conversationId: 'chat', prompt: 'resurrect', model: 'test', files: [] }), { code: 'CONVERSATION_NOT_FOUND' })
  await assert.rejects(store.session('alice', 'chat'), { code: 'CONVERSATION_NOT_FOUND' })
  await store.close()
  store = await fx.open()
  assert.throws(() => store.get('alice', first.id), { code: 'RUN_NOT_FOUND' })
  assert.equal(store.get('bob', other.id).status, 'completed')
})

test('cursor pages return recent runs chronologically without duplicates or cross-user rows', async t => {
  const fx = await fixture(t)
  const store = await fx.open()
  const created = []
  for (let index = 0; index < 7; index++) created.push(await completed(store, 'alice', 'chat', `Prompt ${index}`))
  await completed(store, 'bob', 'chat', 'secret')
  const all = store.list('alice')
  const newest = store.listPage('alice', { conversationId: 'chat', limit: 3 })
  assert.deepEqual(newest.runs.map(run => run.id), all.slice(-3).map(run => run.id))
  assert.ok(newest.nextCursor)
  const middle = store.listPage('alice', { conversationId: 'chat', limit: 3, before: newest.nextCursor })
  const oldest = store.listPage('alice', { conversationId: 'chat', limit: 3, before: middle.nextCursor })
  assert.deepEqual([...oldest.runs, ...middle.runs, ...newest.runs].map(run => run.id), all.map(run => run.id))
  assert.equal(oldest.nextCursor, null)
  assert.throws(() => store.listPage('alice', { before: 'not/a/cursor' }), { code: 'INVALID_CURSOR' })
  assert.throws(() => store.listPage('bob', { conversationId: 'chat', before: newest.nextCursor }), { code: 'INVALID_CURSOR' })
  assert.throws(() => store.listPage('alice', { limit: 0 }), { code: 'INVALID_LIMIT' })
  assert.throws(() => store.listPage('alice', { limit: 101 }), { code: 'INVALID_LIMIT' })
  assert.throws(() => store.listPage('alice', { conversationId: 'missing' }), { code: 'CONVERSATION_NOT_FOUND' })
  for (let index = 0; index < 4; index++) await completed(store, 'alice', `extra-${index}`)
  const page = store.listConversations('alice', { limit: 2 })
  const next = store.listConversations('alice', { limit: 2, before: page.nextCursor })
  assert.equal(new Set([...page.conversations, ...next.conversations].map(conversation => conversation.id)).size, 4)
  assert.ok(page.conversations.every(conversation => Object.keys(conversation).sort().join(',') === 'createdAt,id,title,updatedAt'))
})

test('events commit before subscribers run and remain ordered under concurrent emissions', async t => {
  const fx = await fixture(t)
  const store = await fx.open()
  const run = await store.create({ userId: 'alice', conversationId: 'chat', prompt: 'hello', model: 'test', files: [] })
  const seen = []
  store.subscribe(run.id, event => { seen.push(event.seq); assert.equal(store.eventsAfter('alice', run.id, event.seq - 1)[0].seq, event.seq) })
  await Promise.all(Array.from({ length: 25 }, (_, i) => store.emit(run, 'message.delta', { text: String(i) })))
  await store.emit(run, 'run.completed')
  assert.deepEqual(seen, Array.from({ length: 26 }, (_, i) => i + 1))
  assert.equal(store.eventsAfter('alice', run.id, 24).length, 2)
  assert.throws(() => store.eventsAfter('bob', run.id), { code: 'RUN_NOT_FOUND' })
})

test('runtime resume IDs persist in SQLite while workspace directories stay on disk', async t => {
  const fx = await fixture(t)
  const store = await fx.open()
  const session = await store.session('alice', 'chat')
  await store.saveSession(session, 'runtime-session-1')
  await store.close()
  const restarted = await fx.open()
  const restored = await restarted.session('alice', 'chat')
  assert.equal(restored.resumeSessionId, 'runtime-session-1')
  assert.equal(restored.workspaceDir, session.workspaceDir)
  assert.equal((await restarted.session('bob', 'chat')).resumeSessionId, undefined)
  await assert.rejects(readFile(join(session.root, 'session.json')), { code: 'ENOENT' })
})

async function legacyFixture(dataDir, { corrupt = false } = {}) {
  const id = randomUUID()
  const base = { id, userId: 'legacy-owner', conversationId: 'old-chat', prompt: 'Legacy', model: 'old', files: [], skills: [], createdAt: '2026-01-01T00:00:00.000Z', status: 'queued', content: '', tools: [], artifacts: [], approvals: [], timeline: [], lastSeq: 0 }
  const events = [
    { seq: 1, runId: id, type: 'run.started', timestamp: '2026-01-01T00:00:01.000Z', data: {} },
    { seq: 2, runId: id, type: 'message.delta', timestamp: '2026-01-01T00:00:02.000Z', data: { text: 'old content' } },
    { seq: 3, runId: id, type: 'run.completed', timestamp: '2026-01-01T00:00:03.000Z', data: {} },
  ]
  const directory = join(dataDir, 'runs')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${id}.json`), JSON.stringify(base))
  const log = corrupt ? `${JSON.stringify(events[0])}\n{broken}\n${JSON.stringify(events[2])}\n` : events.map(event => JSON.stringify(event)).join('\n')
  await writeFile(join(directory, `${id}.jsonl`), log)
  return { id, log, base, directory }
}

test('legacy JSON and runtime session import is idempotent and preserves original files', async t => {
  const fx = await fixture(t)
  const legacy = await legacyFixture(fx.dataDir)
  const hash = createHash('sha256').update('old-chat').digest('hex').slice(0, 32)
  const sessionRoot = join(fx.dataDir, 'users', 'legacy-owner', 'sessions', hash)
  await mkdir(sessionRoot, { recursive: true })
  await writeFile(join(sessionRoot, 'session.json'), JSON.stringify({ runtimeSessionId: 'legacy-runtime' }))
  const store = await fx.open()
  assert.equal(store.get('legacy-owner', legacy.id).content, 'old content')
  assert.equal(store.listConversations('legacy-owner').conversations[0].title, 'Legacy')
  assert.equal((await store.session('legacy-owner', 'old-chat')).resumeSessionId, 'legacy-runtime')
  assert.equal(await readFile(join(legacy.directory, `${legacy.id}.jsonl`), 'utf8'), legacy.log)
  await store.close()
  // Once migrated, backups are no longer an active source of truth.
  await writeFile(join(legacy.directory, `${legacy.id}.json`), '{old backup corrupted later')
  const reopened = await fx.open()
  assert.equal(reopened.list('legacy-owner').length, 1)
  assert.equal(reopened.get('legacy-owner', legacy.id).events.length, 3)
})

test('malformed legacy history aborts import without rewriting source files', async t => {
  const fx = await fixture(t)
  const legacy = await legacyFixture(fx.dataDir, { corrupt: true })
  await assert.rejects(fx.open(), /legacy|JSON|sequence|Unexpected/i)
  assert.equal(await readFile(join(legacy.directory, `${legacy.id}.jsonl`), 'utf8'), legacy.log)
  assert.deepEqual(JSON.parse(await readFile(join(legacy.directory, `${legacy.id}.json`), 'utf8')), legacy.base)
})

test('streaming stores only small event rows until the terminal snapshot and does not close an injected database', async t => {
  const fx = await fixture(t)
  const { openDatabase, releaseDatabase } = await import('../server/database.js')
  const db = await openDatabase(fx.dataDir)
  t.after(() => releaseDatabase(fx.dataDir))
  const store = await fx.open({ db })
  const run = await store.create({ userId: 'alice', conversationId: 'chat', prompt: 'hello', model: 'test', files: [] })
  const initial = db.prepare('SELECT snapshot_json FROM runs WHERE id = ?').get(run.id).snapshot_json
  await Promise.all(Array.from({ length: 30 }, () => store.emit(run, 'message.delta', { text: 'x' })))
  const progress = db.prepare('SELECT snapshot_json, snapshot_seq, last_seq FROM runs WHERE id = ?').get(run.id)
  assert.equal(progress.snapshot_json, initial)
  assert.equal(progress.snapshot_seq, 0)
  assert.equal(progress.last_seq, 30)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM run_events WHERE run_id = ?').get(run.id).count, 30)
  await store.emit(run, 'run.completed')
  const final = db.prepare('SELECT snapshot_json, snapshot_seq FROM runs WHERE id = ?').get(run.id)
  assert.equal(final.snapshot_seq, 31)
  assert.equal(JSON.parse(final.snapshot_json).content, 'x'.repeat(30))
  await store.close()
  assert.equal(db.prepare('SELECT 1 AS open').get().open, 1)
})

test('legacy migration rolls back already imported rows when a later source is corrupt', async t => {
  const fx = await fixture(t)
  const valid = await legacyFixture(fx.dataDir)
  const invalid = await legacyFixture(fx.dataDir, { corrupt: true })
  await assert.rejects(fx.open(), /legacy|JSON|sequence|Unexpected/i)
  const { openDatabase, releaseDatabase } = await import('../server/database.js')
  const db = await openDatabase(fx.dataDir)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM runs').get().count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM run_store_migrations').get().count, 0)
  await releaseDatabase(fx.dataDir)
  assert.equal(await readFile(join(valid.directory, `${valid.id}.jsonl`), 'utf8'), valid.log)
  assert.equal(await readFile(join(invalid.directory, `${invalid.id}.jsonl`), 'utf8'), invalid.log)
})

test('startup and listing terminal snapshots do not read historical event payloads', async t => {
  const fx = await fixture(t)
  const { openDatabase, releaseDatabase } = await import('../server/database.js')
  const db = await openDatabase(fx.dataDir)
  t.after(() => releaseDatabase(fx.dataDir))
  const store = await fx.open({ db })
  const run = await completed(store)
  await store.close()
  // Invalid event JSON is a deliberate probe: finalized snapshots suffice for
  // listing, whereas replay explicitly asks for and validates event history.
  db.prepare('UPDATE run_events SET data_json = ? WHERE run_id = ? AND seq = 1').run('{broken', run.id)
  const reopened = await fx.open({ db })
  assert.equal(reopened.listConversations('alice').conversations.length, 1)
  assert.equal(reopened.listPage('alice', { conversationId: 'chat' }).runs[0].content, 'Answer')
  assert.equal(reopened.public(reopened.get('alice', run.id)).content, 'Answer')
  assert.throws(() => reopened.eventsAfter('alice', run.id), SyntaxError)
})
