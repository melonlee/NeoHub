import { randomUUID } from 'node:crypto'
import { httpError } from './http.js'
import { fingerprint } from './group-search.js'
import {
  createAutomationWork,
  schedule,
  nextDue,
  quietNow,
  validClock,
  invalid,
  kinds,
} from './automation-work.js'

const defaults = {
  enabled: false,
  digest: true,
  maintenance: true,
  research: false,
  build: false,
  mac: false,
  daily: 30,
  parallel: 1,
}
const forbidden = () => {
  throw httpError(403, 'AUTOMATION_FORBIDDEN', '仅开放小组的组主可管理自动化。')
}
const conflict = () => {
  throw httpError(409, 'AUTOMATION_CONFLICT', '请刷新后检查待审核内容、队列和用量。')
}
const decode = (row) => row && { ...row, config: JSON.parse(row.config_json) }
const parseRun = (r) => ({ ...r, result: JSON.parse(r.result_json) })
const pending = ['queued', 'running', 'review', 'device']
const sqlPending = "('queued','running','review','device')"

export function createAutomations(deps) {
  const { db, nowIso, closing, track, statements, workflows, targetSection, limits, publish, config, model } =
    deps
  const work = createAutomationWork(deps)
  const read = db.prepare('SELECT payload FROM lab_ai_settings WHERE id=?')
  const write = db.prepare(
    'INSERT INTO lab_ai_settings(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
  )
  const serviceId = fingerprint(JSON.stringify([config.chatBase, config.chat, model]))
  const stored = JSON.parse(read.get('automation')?.payload || '{}')
  // Changed provider destinations need fresh consent, including for old schedules.
  if (stored.serviceId && stored.serviceId !== serviceId)
    db.prepare("UPDATE lab_automations SET enabled=0,due_at=''").run()
  let options = stored.serviceId === serviceId ? stored.options : defaults
  const prefKey = (user) => 'notices-' + fingerprint(user)
  const preferences = (user) =>
    JSON.parse(read.get(prefKey(user))?.payload || '{"mute":false,"from":"22:00","to":"07:00"}')
  const active = new Map()
  const today = () => nowIso().slice(0, 10)
  const usage = () =>
    db.prepare('SELECT attempts FROM lab_auto_usage WHERE day_id=?').get(today())?.attempts || 0
  const find = db.prepare('SELECT * FROM lab_automations WHERE id=?')
  const runs = db.prepare(
    'SELECT * FROM lab_auto_runs WHERE job_id=? ORDER BY created_at DESC,updated_at DESC,id DESC LIMIT 15',
  )
  const blocked = db.prepare(
    'SELECT 1 FROM lab_auto_runs WHERE job_id=? AND state IN ' + sqlPending + ' LIMIT 1',
  )
  const owner = db.prepare(`SELECT u.plan FROM lab_groups g JOIN users u ON u.id=g.owner_id
 JOIN lab_group_members m ON m.group_id=g.id AND m.user_id=u.id
 WHERE g.id=? AND u.id=? AND m.role='owner' AND g.status='active' AND u.status='active'`)
  function allowed(job) {
    if (!job?.enabled || !options.enabled || !options[job.config.kind] || closing.signal.aborted) return false
    const account = owner.get(job.group_id, job.owner_id)
    return !!account && (!['mac', 'build'].includes(job.config.kind) || account.plan === 'pro')
  }
  function log(action, job = '', run = '', actor = 'system') {
    db.prepare('INSERT INTO lab_auto_audit VALUES(?,?,?,?,?,?)').run(
      randomUUID(),
      job,
      run,
      actor,
      action,
      nowIso(),
    )
  }
  function transition(run, state, result = {}, actor = 'system') {
    const changed = db
      .prepare(
        'UPDATE lab_auto_runs SET state=?,result_json=?,updated_at=? WHERE id=? AND job_id=? AND state=?',
      )
      .run(state, JSON.stringify(result), nowIso(), run.id, run.job_id, run.state)
    if (!changed.changes) conflict()
    log(state, run.job_id, run.id, actor)
  }
  const enqueue = (job, reason, actor = 'system') => {
    if (!allowed(job)) forbidden()
    if (blocked.get(job.id)) conflict()
    const id = randomUUID(),
      at = nowIso()
    db.prepare("INSERT INTO lab_auto_runs VALUES(?,?,?,'queued','{}',?,?)").run(id, job.id, reason, at, at)
    log('queue_' + reason, job.id, id, actor)
  }
  // Checkpoints and clocks advance in the same transaction as queue insertion.
  // Coalesce downtime into one occurrence and leave any pending review intact.
  function scan() {
    const at = nowIso()
    const due = db
      .prepare(
        `SELECT * FROM lab_automations WHERE enabled=1 AND due_at!='' AND due_at<=? ORDER BY due_at,id LIMIT 100`,
      )
      .all(at)
    const events = new Map()
    for (const row of due) {
      const job = decode(row),
        c = job.config
      db.transaction(() => {
        db.prepare('UPDATE lab_automations SET due_at=? WHERE id=?').run(nextDue(c, at), job.id)
        if (!allowed(job) || blocked.get(job.id)) return
        if (c.trigger === 'event') {
          if (!events.has(job.group_id)) events.set(job.group_id, work.context(job.group_id, true).key)
          if (job.last_fingerprint === events.get(job.group_id)) return
        }
        enqueue(job, c.trigger)
      })()
    }
  }
  const claim = db.transaction(() => {
    if (usage() >= options.daily) return
    const rows = db
      .prepare(
        "SELECT r.* FROM lab_auto_runs r JOIN lab_automations j ON r.job_id=j.id WHERE r.state='queued' AND j.enabled=1 ORDER BY r.created_at,r.id LIMIT 50",
      )
      .all()
    for (const run of rows) {
      const job = decode(find.get(run.job_id))
      if (!allowed(job)) {
        transition(run, 'cancelled')
        continue
      }
      db.prepare('INSERT OR IGNORE INTO lab_auto_usage(day_id,attempts) VALUES(?,0)').run(today())
      if (
        !db
          .prepare('UPDATE lab_auto_usage SET attempts=attempts+1 WHERE day_id=? AND attempts<?')
          .run(today(), options.daily).changes
      )
        return
      transition(run, 'running')
      return { job, run: { ...run, state: 'running' } }
    }
  })
  async function perform({ job, run }) {
    const control = new AbortController()
    active.set(job.id, { control, job })
    const signal = AbortSignal.any([
      closing.signal,
      control.signal,
      AbortSignal.timeout(job.config.kind === 'build' ? 1800000 : 150000),
    ])
    const guard = () => {
      if (!allowed(decode(find.get(job.id)))) forbidden()
    }
    let result, eventKey, conversationId
    const progress = (update) => {
      if (update.eventKey) {
        eventKey = update.eventKey
        return
      }
      conversationId = update.conversationId
      db.prepare("UPDATE lab_auto_runs SET result_json=?,updated_at=? WHERE id=? AND state='running'").run(
        JSON.stringify(update),
        nowIso(),
        run.id,
      )
    }
    try {
      result = await work.execute(job, run, signal, guard, progress)
      signal.throwIfAborted()
      guard()
    } catch (err) {
      const code = [
        'RUNTIME_UNAVAILABLE',
        'TOKEN_QUOTA_EXCEEDED',
        'USER_RUN_CAPACITY',
        'RUN_CAPACITY',
        'LINK_NOT_PUBLIC',
        'LINK_NOT_HTML',
        'LINK_FETCH_FAILED',
      ].includes(err.code)
        ? err.code
        : signal.aborted
          ? 'INTERRUPTED'
          : 'TASK_FAILED'
      // Don't drain the daily budget by retrying one failed change every 30 seconds.
      result = { state: control.signal.aborted ? 'cancelled' : 'failed', code, conversationId, key: eventKey }
    }
    try {
      db.transaction(() => {
        if (!find.get(job.id)) return
        const { state, key, ...payload } = result
        if (key) db.prepare('UPDATE lab_automations SET last_fingerprint=? WHERE id=?').run(key, job.id)
        transition(run, state, payload)
      })()
    } finally {
      active.delete(job.id)
      wake()
    }
  }
  let scheduled = false,
    lastClean = ''
  function tick() {
    if (closing.signal.aborted || !db.open) return
    if (lastClean !== today()) {
      const cutoff = new Date(Date.parse(nowIso()) - 30 * 86400000).toISOString()
      db.prepare('DELETE FROM lab_auto_runs WHERE updated_at<? AND state NOT IN ' + sqlPending).run(cutoff)
      db.prepare('DELETE FROM lab_auto_audit WHERE created_at<?').run(cutoff)
      db.prepare('DELETE FROM lab_auto_usage WHERE day_id<?').run(cutoff.slice(0, 10))
      lastClean = today()
    }
    for (const { control, job } of active.values()) if (!allowed(decode(find.get(job.id)))) control.abort()
    if (!options.enabled) return
    scan()
    while (active.size < options.parallel) {
      const next = claim()
      if (!next) break
      track(perform(next))
    }
  }
  function wake() {
    if (scheduled || closing.signal.aborted) return
    scheduled = true
    setImmediate(() => {
      scheduled = false
      try {
        tick()
      } catch (e) {
        console.error('Automation scheduler:', e.code || e.name)
      }
    }).unref()
  }
  // A crash can occur after a tool has executed. Never replay a running job.
  db.transaction(() => {
    for (const run of db.prepare("SELECT * FROM lab_auto_runs WHERE state='running'").all())
      transition(run, 'failed', { code: 'INTERRUPTED', conversationId: parseRun(run).result.conversationId })
  })()
  const timer = setInterval(wake, 15000)
  timer.unref()
  closing.signal.addEventListener('abort', () => clearInterval(timer), { once: true })
  wake()
  function admin(user, input) {
    if (input) {
      const { daily, parallel } = input
      if (
        !Number.isInteger(daily) ||
        daily < 1 ||
        daily > 10000 ||
        !Number.isInteger(parallel) ||
        parallel < 1 ||
        parallel > 4
      )
        invalid()
      const next = { daily, parallel }
      for (const key of ['enabled', ...kinds]) {
        if (typeof input[key] !== 'boolean') invalid()
        next[key] = input[key]
      }
      db.transaction(() => {
        write.run('automation', JSON.stringify({ options: next, serviceId }))
        log(next.enabled ? 'settings_enabled' : 'settings_disabled', '', '', user.id)
        // Explicitly require resumption after a kill switch, including queued work.
        for (const row of db.prepare('SELECT * FROM lab_automations WHERE enabled=1').all()) {
          if (!next.enabled || !next[decode(row).config.kind]) pause(row, user.id)
        }
      })()
      options = next
      wake()
    }
    return {
      ...options,
      used: usage(),
      running: active.size,
      queued: db.prepare("SELECT COUNT(*) AS n FROM lab_auto_runs WHERE state='queued'").get().n,
      audit: db
        .prepare(
          'SELECT action_name,created_at,job_id,run_id,actor_id FROM lab_auto_audit ORDER BY created_at DESC,id DESC LIMIT 30',
        )
        .all(),
    }
  }
  function pause(job, user) {
    db.prepare("UPDATE lab_automations SET enabled=0,due_at='' WHERE id=?").run(job.id)
    active.get(job.id)?.control.abort()
    log('pause', job.id, '', user)
  }
  function change(group, user, input) {
    const id = group.id
    if (input.action === 'preferences') {
      const { mute, from, to } = input
      if (typeof mute !== 'boolean' || !validClock(from) || !validClock(to)) invalid()
      write.run(prefKey(user.id), JSON.stringify({ mute, from, to }))
      return
    }
    if (input.action === 'create') {
      const c = schedule(input)
      const job = { id: randomUUID(), owner_id: user.id, group_id: id, config: c, enabled: 1 }
      if (!allowed(job)) forbidden()
      if (db.prepare('SELECT COUNT(*) AS n FROM lab_automations WHERE group_id=?').get(id).n >= 12) conflict()
      const at = nowIso()
      db.prepare('INSERT INTO lab_automations VALUES(?,?,?,?,1,?,?,?)').run(
        job.id,
        id,
        user.id,
        JSON.stringify(c),
        nextDue(c, at),
        c.trigger === 'event' ? work.context(id, true).key : '',
        at,
      )
      log('create_' + c.kind, job.id, '', user.id)
      if (c.trigger === 'manual') enqueue(job, 'manual', user.id)
      return
    }
    if (typeof input.id !== 'string') invalid()
    const job = decode(find.get(input.id))
    if (!job || job.owner_id !== user.id || job.group_id !== id) forbidden()
    const action = input.action
    if (action === 'edit') {
      if (blocked.get(job.id) || input.version !== fingerprint(job.config_json)) conflict()
      const c = schedule(input)
      if (c.kind !== job.config.kind || !allowed({ ...job, enabled: 1 })) forbidden()
      const key = c.trigger === 'event' ? work.context(id, true).key : ''
      db.prepare('UPDATE lab_automations SET config_json=?,due_at=?,last_fingerprint=? WHERE id=?').run(
        JSON.stringify(c),
        job.enabled ? nextDue(c, nowIso()) : '',
        key,
        job.id,
      )
      log('edit', job.id, '', user.id)
      return
    }
    if (action === 'pause') return pause(job, user.id)
    if (action === 'remove') {
      if (active.has(job.id)) conflict()
      db.prepare('DELETE FROM lab_automations WHERE id=?').run(job.id)
      log(action, job.id, '', user.id)
      return
    }
    if (action === 'resume') {
      if (input.version && input.version !== fingerprint(job.config_json)) conflict()
      if (job.enabled || !allowed({ ...job, enabled: 1 })) forbidden()
      db.prepare('UPDATE lab_automations SET enabled=1,due_at=? WHERE id=?').run(
        nextDue(job.config, nowIso()),
        job.id,
      )
      log(action, job.id, '', user.id)
      return
    }
    if (action === 'run') {
      if (input.version && input.version !== fingerprint(job.config_json)) conflict()
      return enqueue(job, 'manual', user.id)
    }
    if (typeof input.run !== 'string') invalid()
    const run = db.prepare('SELECT * FROM lab_auto_runs WHERE job_id=? AND id=?').get(job.id, input.run)
    if (!run) conflict()
    const { result } = parseRun(run)
    if (action === 'retry' && run.state === 'failed') {
      if (input.version && input.version !== fingerprint(job.config_json)) conflict()
      if (runs.all(job.id)[0]?.id !== run.id) conflict()
      transition(run, 'retried', result, user.id)
      return enqueue(job, 'retry', user.id)
    }
    if (action === 'reject' && ['review', 'queued', 'device'].includes(run.state))
      return transition(run, 'dismissed', {}, user.id)
    if (action === 'handoffFailed' && run.state === 'handedOff') {
      transition(run, 'failed', { code: 'CHECK_MAC' }, user.id)
      return
    }
    if (action === 'handoff' && run.state === 'device' && allowed(job)) {
      transition(run, 'handedOff', {}, user.id)
      return
    }
    if (action === 'approve' && run.state === 'review') {
      if (
        !allowed(job) ||
        !work.valid(id, result.refs) ||
        statements.resourceCount.get(id).n >= limits.resources
      )
        conflict()
      const text = typeof input.text === 'string' ? input.text.trim() : result.text
      if (!text || text.length > 10000) invalid()
      const note = workflows.note(id, targetSection(id), user.id, job.config.name, text, {
        automation: run.id,
      })
      transition(run, 'saved', { note, tokens: result.tokens }, user.id)
      return
    }
    conflict()
  }
  function request(group, user, role, input) {
    if (role !== 'owner' || group.status !== 'active' || group.owner_id !== user.id) forbidden()
    if (input) {
      db.transaction(() => change(group, user, input))()
      if (input.action === 'approve') publish(group.id, { type: 'shelf' })
      wake()
    }
    const jobs = db
      .prepare(
        'SELECT * FROM lab_automations WHERE group_id=? AND owner_id=? ORDER BY created_at DESC,id DESC',
      )
      .all(group.id, user.id)
      .map((row) => {
        const { config, enabled, due_at, id } = decode(row)
        const history = runs.all(id).map((r) => {
          const { state, result, reason, created_at, updated_at } = parseRun(r)
          const base = { id: r.id, state, reason, at: created_at, updated: updated_at }
          if (state === 'review' && !work.valid(group.id, result.refs)) return { ...base, stale: true }
          const { refs, ...safe } = result
          return { ...base, ...safe, messages: refs?.messages }
        })
        return {
          id,
          ...config,
          version: fingerprint(row.config_json),
          enabled: !!enabled,
          due: due_at,
          history,
          pending: history.some((r) => pending.includes(r.state)),
        }
      })
    return { jobs, options: { ...options, used: usage() }, preferences: preferences(user.id) }
  }
  function inbox(user) {
    if (!user || !options.enabled || quietNow(preferences(user.id), nowIso())) return {}
    const latest = db
      .prepare(
        `SELECT g.slug,r.id,r.state,r.updated_at FROM lab_auto_runs r
     JOIN lab_automations j ON j.id=r.job_id JOIN lab_groups g ON j.group_id=g.id
     WHERE j.enabled=1 AND j.owner_id=? AND g.owner_id=j.owner_id AND g.status='active'
     AND (r.state IN ('review','device','delivered','failed') OR (r.state='running' AND r.result_json LIKE '%"waiting":true%')) ORDER BY r.updated_at DESC,r.id DESC LIMIT 1`,
      )
      .get(user.id)
    return { latest }
  }
  return { admin, request, inbox, wake }
}
