import { EventEmitter } from 'node:events'
import { randomUUID, createHash } from 'node:crypto'
import { readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { httpError } from './http.js'
import { secureDirectory } from './files.js'
import { applyTimelineEvent } from '../src/lib/runTimeline.js'
import { openDatabase, releaseDatabase } from './database.js'
import { importLegacyRuns } from './legacy-run-import.js'

export const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

export async function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })
  await rename(temporary, file)
}

function reduce(run, event) {
  const data = event.data || {}
  run.lastSeq = event.seq
  run.updatedAt = event.timestamp
  run.timeline = applyTimelineEvent(run.timeline, event)
  switch (event.type) {
    case 'run.started': run.status = 'running'; run.startedAt = event.timestamp; break
    case 'message.delta': run.content += data.text || ''; break
    case 'tool.started': {
      if (!run.tools.some((tool) => tool.id === data.id)) run.tools.push({ ...data, status: 'running' })
      break
    }
    case 'tool.completed': {
      const index = run.tools.findIndex((tool) => tool.id === data.id)
      const tool = { ...(run.tools[index] || {}), ...data, status: data.isError ? 'failed' : 'completed' }
      if (index < 0) run.tools.push(tool)
      else run.tools[index] = tool
      break
    }
    case 'approval.required':
      run.approvals.push(data)
      run.status = 'waiting_approval'
      break
    case 'approval.resolved':
      run.approvals = run.approvals.filter((approval) => approval.id !== data.id)
      run.status = run.approvals.length ? 'waiting_approval' : 'running'
      break
    case 'artifact.created': {
      const index = run.artifacts.findIndex(file => file.name === data.name || file.id === data.id)
      if (index < 0) run.artifacts.push(data)
      else run.artifacts[index] = data
      break
    }
    case 'usage.updated': run.usage = data; break
    // The latest model call's input plus output is how much context the conversation now holds.
    case 'model.request.completed':
      if (data.usage && Number.isSafeInteger(data.usage.inputTokens)) run.context = { tokens: data.usage.inputTokens + (data.usage.outputTokens || 0), model: data.model }
      break
    case 'run.completed':
      run.status = 'completed'
      if (typeof data.content === 'string') run.content = data.content
      break
    case 'run.failed': run.status = 'failed'; run.error = data.message; if (data.code) run.errorCode = data.code; break
    case 'run.cancelled': run.status = 'cancelled'; break
  }
  if (TERMINAL.has(run.status)) {
    run.approvals = []
    run.finishedAt = event.timestamp
    run.tools = run.tools.map((tool) => tool.status === 'running' ? { ...tool, status: 'interrupted' } : tool)
  }
}

const TERMINAL_SQL = "('completed','failed','cancelled')"
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/
const CACHE_LIMIT = 64
const RUN_SELECT = `SELECT r.* FROM runs r JOIN conversations c ON c.user_id = r.user_id AND c.id = r.conversation_id WHERE c.deleted_at IS NULL`
const runNotFound = () => httpError(404, 'RUN_NOT_FOUND', 'Task not found')
const conversationNotFound = () => httpError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found')

function serializableRun(run) {
  // events is a lazy, non-enumerable compatibility getter. Do not trigger it
  // when serving a snapshot or serializing the final projection.
  return Object.fromEntries(Object.entries(run).filter(([key]) => key !== 'events'))
}

function limitValue(value = 30) {
  const limit = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw httpError(400, 'INVALID_LIMIT', 'Limit must be between 1 and 100')
  return limit
}

function cursorValue(before, kind, userId, conversationId) {
  if (before === undefined || before === null || before === '') return null
  try {
    if (typeof before !== 'string' || before.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(before)) throw new Error()
    const decoded = Buffer.from(before, 'base64url')
    if (decoded.toString('base64url') !== before) throw new Error()
    const value = JSON.parse(decoded.toString('utf8'))
    if (value.v !== 1 || value.kind !== kind || value.userId !== userId || value.conversationId !== (conversationId || null) || typeof value.time !== 'string' || !Number.isFinite(Date.parse(value.time)) || !IDENTIFIER.test(value.id)) throw new Error()
    return value
  } catch { throw httpError(400, 'INVALID_CURSOR', 'Invalid pagination cursor') }
}

function encodeCursor(kind, userId, conversationId, time, id) {
  return Buffer.from(JSON.stringify({ v: 1, kind, userId, conversationId: conversationId || null, time, id })).toString('base64url')
}

function conversationValue(row) {
  return { id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at }
}

export async function createRunStore(dataDir, { db: suppliedDb, workspaceRoot = null } = {}) {
  const db = suppliedDb || await openDatabase(dataDir)
  const ownsDb = !suppliedDb
  let closed = false
  try {
    // Tables, indexes and pragmas live in database.js so identity and chat
    // storage can open the same file in either order.
    await importLegacyRuns({ db, dataDir, reduce, terminal: TERMINAL })
  } catch (error) {
    if (ownsDb) await releaseDatabase(dataDir)
    throw error
  }
  const cache = new Map()
  const queues = new Map()
  const sessionOwners = new WeakMap()
  const emitter = new EventEmitter()
  emitter.setMaxListeners(100)
  const getRow = db.prepare(`${RUN_SELECT} AND r.user_id = ? AND r.id = ?`)
  const getConversation = db.prepare('SELECT * FROM conversations WHERE user_id = ? AND id = ?')
  const insertUser = db.prepare("INSERT INTO users (id, display_name, role, status, created_at, updated_at) VALUES (?, ?, 'user', 'active', ?, ?) ON CONFLICT(id) DO NOTHING")
  const insertConversation = db.prepare('INSERT INTO conversations (user_id, id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO NOTHING')
  const insertRun = db.prepare('INSERT INTO runs (id, user_id, conversation_id, status, created_at, updated_at, idempotency_key, request_hash, snapshot_json, snapshot_seq, last_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const readEvents = db.prepare('SELECT seq, run_id, type, timestamp, data_json FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq')
  const insertEvent = db.prepare('INSERT INTO run_events (run_id, seq, type, timestamp, data_json) VALUES (?, ?, ?, ?, ?)')
  const touchConversation = db.prepare('UPDATE conversations SET updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL')
  const updateProgress = db.prepare('UPDATE runs SET status = ?, updated_at = ?, last_seq = ? WHERE id = ?')
  const updateSnapshot = db.prepare('UPDATE runs SET snapshot_json = ?, snapshot_seq = ? WHERE id = ?')
  const readRuntimeSession = db.prepare('SELECT runtime_session_id FROM runtime_sessions WHERE user_id = ? AND conversation_id = ?')
  const writeRuntimeSession = db.prepare('INSERT INTO runtime_sessions (user_id, conversation_id, runtime_session_id, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, conversation_id) DO UPDATE SET runtime_session_id = excluded.runtime_session_id, updated_at = excluded.updated_at')
  const assertOpen = () => { if (closed) throw new Error('Run store is closed') }
  const visibleConversation = (userId, id) => {
    assertOpen()
    const row = getConversation.get(userId, id)
    if (!row || row.deleted_at) throw conversationNotFound()
    return row
  }
  function ensureConversation(userId, id, title, timestamp) {
    if (!IDENTIFIER.test(userId) || !IDENTIFIER.test(id)) throw httpError(400, 'INVALID_CONVERSATION', 'Invalid conversation identifier')
    const row = getConversation.get(userId, id)
    if (row?.deleted_at) throw conversationNotFound()
    insertUser.run(userId, `本地用户 ${userId.slice(0, 8)}`, timestamp, timestamp)
    insertConversation.run(userId, id, title.trim().slice(0, 120) || '新对话', timestamp, timestamp)
  }
  function events(id, after = 0) {
    return readEvents.all(id, after).map(row => ({ seq: row.seq, runId: row.run_id, type: row.type, timestamp: row.timestamp, data: JSON.parse(row.data_json) }))
  }
  function remember(run) {
    cache.delete(run.id)
    cache.set(run.id, run)
    // Keep active objects stable for running tasks. Only completed snapshots
    // count toward the LRU bound; event history remains on disk.
    let completedCount = [...cache.values()].filter(value => TERMINAL.has(value.status)).length
    for (const [id, value] of cache) {
      if (completedCount <= CACHE_LIMIT) break
      if (TERMINAL.has(value.status)) { cache.delete(id); completedCount-- }
    }
    return run
  }
  function hydrate(row) {
    const cached = cache.get(row.id)
    if (cached?.lastSeq === row.last_seq) return remember(cached)
    const run = JSON.parse(row.snapshot_json)
    for (const event of events(row.id, row.snapshot_seq)) reduce(run, event)
    Object.defineProperty(run, 'events', { get: () => events(run.id), enumerable: false })
    return remember(run)
  }
  const store = {
    dataDir,
    // origin: 'build' for tasks started by Build voice, 'image' for drawing (image: its size and count).
    // library: the library items the task references.
    async create({ userId, conversationId, prompt, model, files, skills = [], retryOf, idempotencyKey, requestHash, origin, library = [], image }) {
      assertOpen()
      const run = {
        id: randomUUID(), userId, conversationId, prompt, model, files, skills, ...(retryOf ? { retryOf } : {}),
        ...(origin ? { origin } : {}), ...(library.length ? { library } : {}), ...(image ? { image } : {}),
        idempotencyKey, requestHash, createdAt: new Date().toISOString(),
        status: 'queued', content: '', tools: [], artifacts: [], approvals: [], timeline: [], lastSeq: 0,
      }
      db.transaction(() => {
        ensureConversation(userId, conversationId, prompt, run.createdAt)
        insertRun.run(run.id, userId, conversationId, run.status, run.createdAt, run.createdAt, idempotencyKey ?? null, requestHash ?? null, JSON.stringify(run), 0, 0)
        touchConversation.run(run.createdAt, userId, conversationId)
      })()
      Object.defineProperty(run, 'events', { get: () => events(run.id), enumerable: false })
      return remember(run)
    },
    get(userId, id) {
      assertOpen()
      const row = getRow.get(userId, id)
      if (!row) throw runNotFound()
      return hydrate(row)
    },
    list(userId) {
      assertOpen()
      return db.prepare(`${RUN_SELECT} AND r.user_id = ? ORDER BY r.created_at, r.id`).all(userId).map(hydrate)
    },
    listPage(userId, { conversationId, limit, before } = {}) {
      assertOpen()
      if (conversationId) visibleConversation(userId, conversationId)
      const count = limitValue(limit)
      const cursor = cursorValue(before, 'runs', userId, conversationId)
      const where = [RUN_SELECT, 'AND r.user_id = ?']
      const parameters = [userId]
      if (conversationId) { where.push('AND r.conversation_id = ?'); parameters.push(conversationId) }
      if (cursor) { where.push('AND (r.created_at < ? OR (r.created_at = ? AND r.id < ?))'); parameters.push(cursor.time, cursor.time, cursor.id) }
      const rows = db.prepare(`${where.join(' ')} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`).all(...parameters, count + 1)
      const hasMore = rows.length > count
      const selected = rows.slice(0, count)
      const last = selected.at(-1)
      return { runs: selected.reverse().map(hydrate), nextCursor: hasMore ? encodeCursor('runs', userId, conversationId, last.created_at, last.id) : null }
    },
    listConversations(userId, { limit, before } = {}) {
      assertOpen()
      const count = limitValue(limit)
      const cursor = cursorValue(before, 'conversations', userId)
      const rows = cursor
        ? db.prepare('SELECT * FROM conversations WHERE user_id = ? AND deleted_at IS NULL AND (updated_at < ? OR (updated_at = ? AND id < ?)) ORDER BY updated_at DESC, id DESC LIMIT ?').all(userId, cursor.time, cursor.time, cursor.id, count + 1)
        : db.prepare('SELECT * FROM conversations WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?').all(userId, count + 1)
      const selected = rows.slice(0, count)
      const last = selected.at(-1)
      return { conversations: selected.map(conversationValue), nextCursor: rows.length > count ? encodeCursor('conversations', userId, null, last.updated_at, last.id) : null }
    },
    renameConversation(userId, id, title) {
      visibleConversation(userId, id)
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || /[\x00-\x1f\x7f]/.test(title)) throw httpError(400, 'INVALID_TITLE', 'Conversation title must be between 1 and 120 characters')
      db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL').run(title.trim(), new Date().toISOString(), userId, id)
      return conversationValue(visibleConversation(userId, id))
    },
    deleteConversation(userId, id) {
      db.transaction(() => {
        visibleConversation(userId, id)
        if (db.prepare(`SELECT 1 FROM runs WHERE user_id = ? AND conversation_id = ? AND status NOT IN ${TERMINAL_SQL} LIMIT 1`).get(userId, id)) throw httpError(409, 'CONVERSATION_ACTIVE', 'Cancel the active task before deleting this conversation')
        const now = new Date().toISOString()
        db.prepare('UPDATE conversations SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?').run(now, now, userId, id)
        db.prepare('DELETE FROM runtime_sessions WHERE user_id = ? AND conversation_id = ?').run(userId, id)
      })()
      for (const [key, run] of cache) if (run.userId === userId && run.conversationId === id) cache.delete(key)
      return { id, deleted: true }
    },
    idempotent(userId, key) {
      assertOpen()
      if (!key) return undefined
      const row = db.prepare(`${RUN_SELECT} AND r.user_id = ? AND r.idempotency_key = ? LIMIT 1`).get(userId, key)
      return row ? hydrate(row) : undefined
    },
    active(userId, conversationId) {
      assertOpen()
      const row = db.prepare(`${RUN_SELECT} AND r.user_id = ? AND r.conversation_id = ? AND r.status NOT IN ${TERMINAL_SQL} LIMIT 1`).get(userId, conversationId)
      return row ? hydrate(row) : undefined
    },
    activeCount(userId) {
      assertOpen()
      return db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE user_id = ? AND status NOT IN ${TERMINAL_SQL}`).get(userId).n
    },
    eventsAfter(userId, id, after = 0) {
      assertOpen()
      if (!getRow.get(userId, id)) throw runNotFound()
      if (!Number.isSafeInteger(after) || after < 0) throw httpError(400, 'INVALID_EVENT_CURSOR', 'Invalid event sequence')
      return events(id, after)
    },
    public(run) {
      const { userId, idempotencyKey, requestHash, ...value } = serializableRun(run)
      return structuredClone(value)
    },
    emit(run, type, data = {}) {
      const previous = queues.get(run.id) || Promise.resolve()
      const pending = previous.then(() => {
        assertOpen()
        if (TERMINAL.has(run.status)) return
        if (run.lastSeq >= 15000 && !type.startsWith('run.')) throw httpError(413, 'EVENT_LIMIT', 'Task event limit exceeded')
        if (type === 'message.delta' && run.content.length + (data.text?.length || 0) > 2 * 1024 * 1024) throw httpError(413, 'OUTPUT_LIMIT', 'Task output limit exceeded')
        const event = { seq: run.lastSeq + 1, runId: run.id, type, timestamp: new Date().toISOString(), data }
        const status = type === 'run.started' ? 'running' : type === 'approval.required' ? 'waiting_approval' : type === 'approval.resolved' ? (run.approvals.some(value => value.id !== data.id) ? 'waiting_approval' : 'running') : type === 'run.completed' ? 'completed' : type === 'run.failed' ? 'failed' : type === 'run.cancelled' ? 'cancelled' : run.status
        let finalSnapshot
        if (TERMINAL.has(status)) {
          finalSnapshot = structuredClone(serializableRun(run))
          reduce(finalSnapshot, event)
        }
        db.transaction(() => {
          const current = getRow.get(run.userId, run.id)
          if (!current) throw runNotFound()
          if (current.last_seq !== run.lastSeq || TERMINAL.has(current.status)) throw httpError(409, 'RUN_STATE_CHANGED', 'Task changed in another process')
          insertEvent.run(run.id, event.seq, type, event.timestamp, JSON.stringify(data))
          updateProgress.run(status, event.timestamp, event.seq, run.id)
          if (finalSnapshot) updateSnapshot.run(JSON.stringify(finalSnapshot), event.seq, run.id)
          touchConversation.run(event.timestamp, run.userId, run.conversationId)
        })()
        reduce(run, event)
        remember(run)
        emitter.emit(run.id, event)
        return event
      })
      const settled = pending.catch(() => {})
      queues.set(run.id, settled)
      settled.finally(() => { if (queues.get(run.id) === settled) queues.delete(run.id) })
      return pending
    },
    subscribe(id, callback) { emitter.on(id, callback); return () => emitter.off(id, callback) },
    async flush() { await Promise.all(queues.values()) },
    async close() {
      if (closed) return
      await store.flush()
      closed = true
      emitter.removeAllListeners()
      cache.clear()
      if (ownsDb) await releaseDatabase(dataDir)
    },
    /** Where a conversation's workspace is (without creating it), and the folder it sits in. */
    workspace(userId, conversationId) {
      const key = createHash('sha256').update(conversationId).digest('hex').slice(0, 32)
      // The desktop keeps each conversation's workspace in a visible folder (~/NeoHub/<date>-<id>);
      // the agent's own state stays in the data directory.
      const created = workspaceRoot ? db.prepare('SELECT created_at FROM conversations WHERE user_id = ? AND id = ?').get(userId, conversationId)?.created_at : null
      return workspaceRoot
        ? { key, root: workspaceRoot, dir: join(workspaceRoot, `${String(created || new Date().toISOString()).slice(0, 10)}-${key.slice(0, 8)}`) }
        : { key, root: dataDir, dir: join(dataDir, 'users', userId, 'workspaces', key) }
    },
    async session(userId, conversationId) {
      assertOpen()
      db.transaction(() => ensureConversation(userId, conversationId, '新对话', new Date().toISOString()))()
      const { key, dir: workspaceDir } = store.workspace(userId, conversationId)
      const root = join(dataDir, 'users', userId, 'sessions', key)
      const paths = { root, workspaceDir, homeDir: join(root, 'home'), configDir: join(root, 'config') }
      for (const [name, directory] of Object.entries(paths)) await secureDirectory(name === 'workspaceDir' && workspaceRoot ? workspaceRoot : dataDir, directory)
      let metadata = readRuntimeSession.get(userId, conversationId)
      if (!metadata) {
        // Legacy sessions without a run are imported when first accessed.
        let legacy
        try { legacy = JSON.parse(await readFile(join(root, 'session.json'), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
        if (typeof legacy?.runtimeSessionId === 'string' && IDENTIFIER.test(legacy.runtimeSessionId)) {
          writeRuntimeSession.run(userId, conversationId, legacy.runtimeSessionId, new Date().toISOString())
          metadata = readRuntimeSession.get(userId, conversationId)
        }
      }
      const session = { ...paths, workspaceRoot: workspaceRoot || dataDir, resumeSessionId: metadata?.runtime_session_id }
      sessionOwners.set(session, { userId, conversationId })
      return session
    },
    /** A finished task's output, edited and saved on the desktop: the same file, now `size` bytes. */
    artifactSaved(userId, id, artifactId, size) {
      assertOpen()
      const row = getRow.get(userId, id)
      if (!row) throw runNotFound()
      const resize = list => (list || []).map(file => (file.id === artifactId ? { ...file, size } : file))
      const snapshot = JSON.parse(row.snapshot_json)
      snapshot.artifacts = resize(snapshot.artifacts)
      updateSnapshot.run(JSON.stringify(snapshot), row.snapshot_seq, id)
      const cached = cache.get(id)
      if (cached) cached.artifacts = resize(cached.artifacts)
    },
    async saveSession(session, runtimeSessionId) {
      assertOpen()
      if (typeof runtimeSessionId !== 'string' || !IDENTIFIER.test(runtimeSessionId)) return
      const owner = sessionOwners.get(session)
      if (!owner) throw httpError(400, 'INVALID_SESSION', 'Runtime session was not created by this store')
      visibleConversation(owner.userId, owner.conversationId)
      writeRuntimeSession.run(owner.userId, owner.conversationId, runtimeSessionId, new Date().toISOString())
    },
  }
  // Read only interrupted task tails at startup; terminal histories load on
  // demand. Never silently replay commands that may have external effects.
  const interrupted = db.prepare(`${RUN_SELECT} AND r.status NOT IN ${TERMINAL_SQL}`).all()
  for (const row of interrupted) await store.emit(hydrate(row), 'run.failed', { code: 'SERVER_RESTARTED', message: 'Server restarted during the task. Start a new task to continue.' })
  return store
}
