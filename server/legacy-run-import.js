import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATION = 'legacy-json-runs-v1'
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/

function readOptional(path) {
  try { return readFileSync(path, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error; return undefined }
}

// Migration runs once in a single transaction. Files remain untouched as a
// recoverable backup, including a truncated last JSONL record after a crash.
// Reading one run at a time bounds import memory to one legacy history.
export async function importLegacyRuns({ db, dataDir, reduce, terminal }) {
  if (db.prepare('SELECT 1 FROM run_store_migrations WHERE name = ?').get(MIGRATION)) return
  const directory = join(dataDir, 'runs')
  let names
  try { names = readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).sort() } catch (error) { if (error.code !== 'ENOENT') throw error; names = [] }
  const insertUser = db.prepare("INSERT INTO users (id, display_name, role, status, created_at, updated_at) VALUES (?, ?, 'user', 'active', ?, ?) ON CONFLICT(id) DO NOTHING")
  const insertConversation = db.prepare('INSERT INTO conversations (user_id, id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET created_at = MIN(created_at, excluded.created_at), updated_at = MAX(updated_at, excluded.updated_at)')
  const insertRun = db.prepare('INSERT INTO runs (id, user_id, conversation_id, status, created_at, updated_at, idempotency_key, request_hash, snapshot_json, snapshot_seq, last_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const insertEvent = db.prepare('INSERT INTO run_events (run_id, seq, type, timestamp, data_json) VALUES (?, ?, ?, ?, ?)')
  const insertSession = db.prepare('INSERT INTO runtime_sessions (user_id, conversation_id, runtime_session_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, conversation_id) DO NOTHING')
  db.transaction(() => {
    for (const name of names) {
      const base = JSON.parse(readFileSync(join(directory, name), 'utf8'))
      if (base.id !== name.slice(0, -5) || !IDENTIFIER.test(base.userId) || !IDENTIFIER.test(base.conversationId) || !Number.isFinite(Date.parse(base.createdAt)) || typeof base.prompt !== 'string' || !Number.isSafeInteger(base.lastSeq) || base.lastSeq < 0 || !['queued', 'running', 'waiting_approval', ...terminal].includes(base.status)) throw new Error(`Invalid legacy run: ${name}`)
      const run = { ...base, content: base.content || '', tools: base.tools || [], artifacts: base.artifacts || [], approvals: base.approvals || [], timeline: base.timeline || [] }
      delete run.events
      const log = readOptional(join(directory, `${base.id}.jsonl`)) || ''
      const lines = log.split('\n')
      const events = []
      let lastSeq = 0
      for (let index = 0; index < lines.length; index++) {
        if (!lines[index]) continue
        let event
        try { event = JSON.parse(lines[index]) } catch (error) {
          if (index === lines.length - 1 && !log.endsWith('\n')) break
          throw new Error(`Malformed legacy event history: ${name}`, { cause: error })
        }
        if (event.runId !== run.id || !Number.isSafeInteger(event.seq) || event.seq !== lastSeq + 1 || typeof event.type !== 'string' || !Number.isFinite(Date.parse(event.timestamp)) || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) throw new Error(`Invalid legacy event sequence or data: ${name}`)
        lastSeq = event.seq
        events.push(event)
        if (event.seq > base.lastSeq) reduce(run, event)
      }
      if (lastSeq < base.lastSeq) throw new Error(`Legacy snapshot is ahead of event history: ${name}`)
      const timestamp = run.updatedAt || run.createdAt
      insertUser.run(run.userId, `本地用户 ${run.userId.slice(0, 8)}`, run.createdAt, timestamp)
      insertConversation.run(run.userId, run.conversationId, run.prompt.trim().slice(0, 120) || '新对话', run.createdAt, timestamp)
      insertRun.run(run.id, run.userId, run.conversationId, run.status, run.createdAt, timestamp, run.idempotencyKey ?? null, run.requestHash ?? null, JSON.stringify(run), run.lastSeq, run.lastSeq)
      for (const event of events) insertEvent.run(run.id, event.seq, event.type, event.timestamp, JSON.stringify(event.data))
      const key = createHash('sha256').update(run.conversationId).digest('hex').slice(0, 32)
      const metadata = readOptional(join(dataDir, 'users', run.userId, 'sessions', key, 'session.json'))
      if (metadata) {
        const session = JSON.parse(metadata)
        if (!IDENTIFIER.test(session.runtimeSessionId)) throw new Error(`Invalid legacy runtime session for ${name}`)
        insertSession.run(run.userId, run.conversationId, session.runtimeSessionId, timestamp)
      }
    }
    db.prepare('INSERT INTO run_store_migrations (name, imported_at) VALUES (?, ?)').run(MIGRATION, new Date().toISOString())
  })()
}
