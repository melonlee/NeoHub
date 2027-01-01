import { httpError } from './http.js'
import { createSearch, fingerprint, revision } from './group-search.js'
import { createSuggestions } from './memory-suggestions.js'
import { groupGraph } from './group-graph.js'

function endpoint(base) {
  try {
    const url = new URL(base)
    if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol))
      return ''
    return url.origin
  } catch {
    return ''
  }
}
const invalid = () => {
  throw httpError(400, 'INVALID_INTELLIGENCE', '检查模型配置、用量上限和功能开关。')
}

export function createIntelligence(deps) {
  const { db, config, statements, contextStore, nowIso, track, closing } = deps
  const read = db.prepare("SELECT payload FROM lab_ai_settings WHERE id='features'")
  const write = db.prepare(
    "INSERT INTO lab_ai_settings(id,payload) VALUES ('features',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
  )
  const defaults = {
    graph: false,
    vectors: false,
    extract: false,
    model: config.model || '',
    daily: 300,
    floor: 0.48,
  }
  const stored = JSON.parse(read.get()?.payload || '{}')
  const chatId = fingerprint(JSON.stringify([config.chatBase, config.chat, deps.model]))
  const baseId = fingerprint(config.base || '')
  let options = { ...defaults, ...stored }
  if (stored.baseId !== baseId) options = { ...options, vectors: false, model: defaults.model }
  if (stored.chatId !== chatId) options.extract = false
  const settings = () => options
  const today = () => nowIso().slice(0, 10)
  const stats = () =>
    db.prepare('SELECT calls,tokens FROM lab_ai_usage WHERE day_id=?').get(today()) || { calls: 0, tokens: 0 }
  const spend = db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO lab_ai_usage(day_id,calls,tokens) VALUES (?,0,0)').run(today())
    if (
      !db.prepare('UPDATE lab_ai_usage SET calls=calls+1 WHERE day_id=? AND calls<?').run(today(), options.daily)
        .changes
    )
      throw Error('daily limit')
  })
  const usage = (n) => {
    if (Number.isSafeInteger(n) && n > 0)
      db.prepare('UPDATE lab_ai_usage SET tokens=tokens+? WHERE day_id=?').run(n, today())
  }
  const next = db.prepare(`SELECT j.* FROM lab_ai_jobs j JOIN lab_groups g ON g.id=j.group_id
    WHERE g.status='active' AND j.state='pending' AND ((j.kind='vectors' AND ?=1) OR (j.kind='extract' AND ?=1))
    ORDER BY j.created_at,j.id LIMIT 1`)
  const done = db.prepare('DELETE FROM lab_ai_jobs WHERE id=? AND created_at=?')
  const validJob = (job) =>
    options[job.kind] &&
    !closing.signal.aborted &&
    db.prepare('SELECT 1 FROM lab_ai_jobs WHERE id=? AND created_at=?').get(job.id, job.created_at) &&
    statements.byId.get(job.group_id)?.status === 'active'
  const shared = { ...deps, settings, spend, usage, validJob }
  const search = createSearch(shared)
  const suggestions = createSuggestions(shared)
  let running = false,
    scheduled = false
  // The service is single-writer. Leave running jobs pending until their
  // outputs commit, so interruption never advances an unrecorded checkpoint.
  async function run() {
    if (running) return
    running = true
    try {
      while (!closing.signal.aborted && (options.extract || options.vectors) && stats().calls < options.daily) {
        const job = next.get(+options.vectors, +options.extract)
        if (!job) break
        try {
          const input = JSON.parse(job.payload)
          if (job.kind === 'vectors') await search.index(job, input)
          else {
            if (input.chatId !== chatId) throw Error('model changed')
            await suggestions.extract(job, input)
          }
          if (validJob(job)) {
            if (job.kind === 'extract')
              db.prepare("UPDATE lab_ai_jobs SET state='complete',payload='{}' WHERE id=?").run(job.id)
            else done.run(job.id, job.created_at)
          }
        } catch (err) {
          if (err.code === 'STALE_SUGGESTION') done.run(job.id, job.created_at)
          else if (validJob(job) && err.message !== 'daily limit')
            db.prepare("UPDATE lab_ai_jobs SET state='failed' WHERE id=? AND created_at=?").run(
              job.id,
              job.created_at,
            )
        }
        await new Promise((resolve) => setImmediate(resolve))
      }
    } finally {
      running = false
    }
  }
  function wake() {
    if (scheduled || running || closing.signal.aborted) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (!closing.signal.aborted) track(run())
    })
  }
  function enqueue(group, kind, id, data) {
    const payload = JSON.stringify(data)
    const key = fingerprint(JSON.stringify([group, kind, id, payload]))
    db.prepare(
      "INSERT OR IGNORE INTO lab_ai_jobs(id,group_id,kind,source_id,payload,state,created_at) VALUES (?,?,?,?,?,'pending',?)",
    ).run(key, group, kind, id, payload, nowIso())
    wake()
  }
  function changed(group, id, removed = false) {
    search.clear(group, id)
    db.prepare("DELETE FROM lab_ai_jobs WHERE group_id=? AND source_id=? AND kind='vectors'").run(group, id)
    if (!removed && options.vectors) {
      const row = statements.resource.get(id, group)
      if (row && !JSON.parse(row.meta_json).art)
        enqueue(group, 'vectors', id, { version: revision(row), modelId: search.space() })
    }
  }
  function rebuild() {
    db.prepare('DELETE FROM lab_vectors').run()
    db.prepare("DELETE FROM lab_ai_jobs WHERE kind='vectors'").run()
    db.prepare("DELETE FROM lab_ai_settings WHERE id LIKE 'dimension-%'").run()
    if (options.vectors)
      for (const row of db.prepare('SELECT id,group_id,meta_json,updated_at FROM lab_group_resources').all()) {
        if (!JSON.parse(row.meta_json).art)
          enqueue(row.group_id, 'vectors', row.id, { version: revision(row), modelId: search.space() })
      }
  }
  const cursor = db.prepare('SELECT last_seq FROM lab_ai_cursors WHERE group_id=?')
  const update = db.prepare(
    'INSERT INTO lab_ai_cursors(group_id,last_seq) VALUES (?,?) ON CONFLICT(group_id) DO UPDATE SET last_seq=excluded.last_seq',
  )
  const batch = db.prepare(
    "SELECT id,seq FROM lab_group_messages WHERE group_id=? AND seq>? AND private_to IS NULL AND deleted_at IS NULL AND kind='user' ORDER BY seq LIMIT 20",
  )
  const capture = db.transaction((group) => {
    if (!options.extract) return
    let position = cursor.get(group)
    while (position) {
      const rows = batch.all(group, position.last_seq)
      if (rows.length < 20) return
      enqueue(group, 'extract', 'auto', { ids: rows.map((r) => r.id), chatId })
      position = { last_seq: rows.at(-1).seq }
      update.run(group, position.last_seq)
    }
  })
  function initialize() {
    if (options.extract)
      for (const { group_id } of db.prepare('SELECT group_id FROM lab_ai_cursors').all()) capture(group_id)
    wake()
  }
  const timer = setInterval(() => {
    if (options.extract || options.vectors) wake()
  }, 60000)
  timer.unref()
  closing.signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  function status() {
    const { graph, vectors, extract, model, daily, floor } = options
    return {
      graph,
      vectors,
      extract,
      model,
      daily,
      floor,
      base: endpoint(config.base),
      chatBase: endpoint(config.chatBase),
      chat: deps.model || config.chat || '',
      ...stats(),
      indexed: db.prepare('SELECT COUNT(*) AS n FROM lab_vectors WHERE model_id=?').get(search.space()).n,
      jobs: db
        .prepare("SELECT kind,state,COUNT(*) AS n FROM lab_ai_jobs WHERE state!='complete' GROUP BY kind,state")
        .all(),
    }
  }
  function admin(input) {
    if (!input) return status()
    const prev = options
    try {
      db.transaction(() => {
        if (input.action === 'save') {
          const { graph, vectors, extract, model, daily, floor } = input
          if (
            ![graph, vectors, extract].every((v) => typeof v === 'boolean') ||
            typeof model !== 'string' ||
            model.length > 160 ||
            (vectors && (!endpoint(config.base) || !model.trim())) ||
            !Number.isInteger(daily) ||
            daily < 1 ||
            daily > 100000 ||
            !Number.isFinite(floor) ||
            floor < 0 ||
            floor > 1
          )
            invalid()
          options = { graph, vectors, extract, model: model.trim(), daily, floor, chatId, baseId }
          if (!extract || !prev.extract) {
            db.prepare('DELETE FROM lab_ai_cursors').run()
            db.prepare("DELETE FROM lab_ai_jobs WHERE kind='extract'").run()
          }
          if (vectors && (!prev.vectors || prev.model !== options.model)) rebuild()
        } else if (input.action === 'retry')
          db.prepare("UPDATE lab_ai_jobs SET state='pending' WHERE state='failed'").run()
        else if (input.action === 'rebuild' && options.vectors) rebuild()
        else if (input.action === 'clear') {
          options = { ...prev, vectors: false, extract: false }
          rebuild()
          db.prepare('DELETE FROM lab_ai_cursors').run()
          db.prepare('DELETE FROM lab_ai_jobs').run()
          db.prepare('DELETE FROM lab_ai_suggestions').run()
        } else invalid()
        write.run(JSON.stringify(options))
      })()
    } catch (err) {
      options = prev
      throw err
    }
    wake()
    return status()
  }
  const graph = (id) => groupGraph(deps, id)
  function request(group, user, role, input) {
    const id = group.id,
      manager = ['owner', 'admin'].includes(role)
    if (!role || group.status !== 'active') throw httpError(403, 'GROUP_JOIN_REQUIRED', '仅开放小组成员可访问。')
    if (input) {
      if (input.action === 'graph') {
        if (!options.graph) invalid()
        return graph(id).explore(input.root)
      }
      if (!options.extract) invalid()
      if (input.action === 'suggest') {
        const rows = suggestions.sources(id, input.ids)
        if (!manager && rows.length > 4) invalid()
        if (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM lab_ai_jobs WHERE group_id=? AND kind='extract' AND state!='complete'",
            )
            .get(id).n >= 12
        )
          throw httpError(429, 'QUEUE_FULL', '请稍后重试。')
        enqueue(id, 'extract', 'manual', { ids: rows.map((r) => r.id), chatId })
      } else {
        if (!manager) throw httpError(403, 'GROUP_MANAGER_REQUIRED', '需要小组管理员权限。')
        if (input.action === 'auto' && role === 'owner' && typeof input.enabled === 'boolean') {
          if (input.enabled) update.run(id, group.last_seq)
          else {
            db.prepare('DELETE FROM lab_ai_cursors WHERE group_id=?').run(id)
            db.prepare("DELETE FROM lab_ai_jobs WHERE group_id=? AND source_id='auto'").run(id)
          }
        } else suggestions.review(id, user, input)
      }
    }
    return {
      graph: options.graph,
      extract: options.extract,
      vectors: options.vectors,
      auto: Boolean(cursor.get(id)),
      pending: manager && options.extract ? suggestions.list(id) : [],
      tasks: manager
        ? db
            .prepare(
              "SELECT state,COUNT(*) AS n FROM lab_ai_jobs WHERE group_id=? AND kind='extract' AND state!='complete' GROUP BY state",
            )
            .all(id)
        : [],
    }
  }
  return {
    initialize,
    settings,
    admin,
    request,
    search,
    graph,
    changed,
    capture,
    removed(group, id) {
      suggestions.invalidate(group, id)
      for (const job of db
        .prepare("SELECT * FROM lab_ai_jobs WHERE group_id=? AND kind='extract' AND state!='complete'")
        .all(group))
        if (JSON.parse(job.payload).ids.includes(id)) done.run(job.id, job.created_at)
    },
  }
}
