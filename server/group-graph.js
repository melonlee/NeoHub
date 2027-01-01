import { fingerprint, revision } from './group-search.js'

// Resolve relationships from live, group-scoped records. Only IDs and a
// digest of each path are saved on answers. Never traverse public share URLs.
export function groupGraph({ db, statements, contextStore }, groupId) {
  const nodes = new Map(),
    edges = [],
    messages = new Map()
  const notes = new Map(statements.resources.all(groupId).map((r) => [r.id, r]))
  const active = new Map(contextStore.memory(groupId).items.map((m) => [m.id, m]))
  const { events, inactive } = contextStore.history(groupId)
  const add = (id, type, label, extra = {}) => {
    nodes.set(id, { id, type, label, ...extra })
    return id
  }
  const person = (p) => p && add('member:' + p.id, 'member', p.name)
  const edge = (from, kind, to, version = '') => {
    if (!nodes.has(from) || !nodes.has(to)) return
    const key = fingerprint(
      JSON.stringify([from, kind, to, version, nodes.get(from).version, nodes.get(to).version]),
    )
    edges.push({ from, kind, to, key })
  }
  function discussion(id) {
    if (!id) return
    if (!messages.has(id)) messages.set(id, statements.message.get(id, groupId))
    const row = messages.get(id)
    if (!row || row.deleted_at || row.private_to || row.kind !== 'user') return
    const key = 'message:' + id
    if (!nodes.has(key)) {
      add(key, 'message', row.body.slice(0, 240), { message: id, version: row.seq })
      edge(key, 'saidBy', person({ id: row.author_id, name: row.author_name }))
    }
    return key
  }
  for (const [id, row] of notes) {
    const version = revision(row),
      old = inactive.get(id)
    const historical = old && (!old.version || old.version === version) ? old.kind : undefined
    add('note:' + id, active.has(id) ? 'memory' : 'resource', row.title, { resource: id, version, historical })
  }
  for (const [id, memory] of active) {
    const key = 'note:' + id
    const event = events.find(
      (e) => e.kind === 'confirmed' && e.resource_id === id && e.version === memory.version,
    )
    if (!event) continue
    const reviewed = db
      .prepare('SELECT confirmed_by FROM lab_group_memory WHERE resource_id=? AND group_id=?')
      .get(id, groupId)
    if (reviewed) edge(key, 'confirmedBy', person({ id: reviewed.confirmed_by, name: memory.reviewer }))
    const prior = notes.get(event.related_id)
    if (prior && revision(prior) === event.related_version) edge(key, 'supersedes', 'note:' + prior.id)
    for (const message of JSON.parse(event.evidence_json)) {
      const from = discussion(message)
      if (from) edge(key, 'basedOn', from)
      else nodes.get(key).needsReview = true
    }
  }
  function origin(id, item) {
    if (item.noteId && nodes.get('note:' + item.noteId)?.version === item.noteVersion)
      edge(id, 'references', 'note:' + item.noteId)
    if (item.messageId) edge(id, 'basedOn', discussion(item.messageId))
  }
  for (const row of db
    .prepare('SELECT id,revision,payload FROM lab_projects WHERE group_id=? ORDER BY updated_at DESC')
    .all(groupId)) {
    const p = JSON.parse(row.payload)
    const project = add('project:' + row.id, 'project', p.title, { version: row.revision })
    for (const task of p.tasks) {
      const id = add('task:' + task.id, 'task', task.title, { version: task.at, state: task.state })
      edge(project, 'includes', id)
      edge(id, 'assignedTo', person(task.assignee))
      origin(id, task)
    }
    for (const file of p.files) {
      const prefix = 'file:' + row.id + ':' + file.name + ':'
      for (const [i, v] of file.versions.entries()) {
        const historical = i + 1 < file.versions.length ? 'revision' : undefined
        const id = add(prefix + (i + 1), 'file', file.name + ' · v' + (i + 1), { version: i + 1, historical })
        if (!historical) edge(project, 'contains', id)
        if (i) edge(id, 'previous', prefix + i)
        if (v.restoredFrom) edge(id, 'restoredFrom', prefix + v.restoredFrom)
        edge(id, 'writtenBy', person(v.author))
        if (v.taskId) edge(id, 'implements', 'task:' + v.taskId)
        origin(id, v)
      }
    }
  }
  function walk(start, depth = 2, limit = 32, forAnswer = false) {
    const found = new Map()
    let frontier = new Set(start.filter((id) => nodes.has(id)))
    for (let i = 0; i < depth; i++) {
      const next = new Set()
      for (const e of edges) {
        if (found.has(e.key) || (!frontier.has(e.from) && !frontier.has(e.to))) continue
        if (forAnswer && (nodes.get(e.from).historical || nodes.get(e.to).historical)) continue
        found.set(e.key, e)
        if (found.size >= limit) return [...found.values()]
        for (const k of [e.from, e.to]) if (nodes.get(k).type !== 'member') next.add(k)
      }
      frontier = next
    }
    return [...found.values()]
  }
  const view = (links) => ({
    edges: links,
    nodes: [...new Set(links.flatMap((e) => [e.from, e.to]))].map((k) => nodes.get(k)),
  })
  const roots = [...nodes.values()].filter(
    (n) => !n.historical && ['memory', 'project', 'task', 'file'].includes(n.type),
  )
  return {
    explore(id) {
      const root = id || roots[0]?.id
      const graph = view(walk([root]))
      if (nodes.has(root) && !graph.nodes.some((n) => n.id === root)) graph.nodes.unshift(nodes.get(root))
      return { ...graph, roots, root }
    },
    answer(sources, question, projectId) {
      const matches = roots.filter((n) => n.label && question.toLowerCase().includes(n.label.toLowerCase()))
      const seed = [
        ...(projectId ? ['project:' + projectId] : []),
        ...matches.map((n) => n.id),
        ...sources.map((s) => 'note:' + s.resourceId),
      ]
      const links = walk(seed, 2, 16, true)
      const describe = (id) => {
        const n = nodes.get(id)
        return [n.type, n.label, n.state, n.needsReview ? 'evidence unavailable' : ''].filter(Boolean).join(' · ')
      }
      return { keys: links.map((l) => l.key), facts: links.map((e) => [describe(e.from), e.kind, describe(e.to)]) }
    },
    inspect(keys) {
      const links = edges.filter((e) => keys.includes(e.key))
      return { ...view(links), unavailable: links.length !== keys.length }
    },
  }
}
