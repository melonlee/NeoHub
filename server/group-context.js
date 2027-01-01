import { httpError } from './http.js'

// Only interrupt short, target-dependent requests. More complex conflicts
// are handled by the assistant, which can ask a follow-up in the room.
export function needsTarget(text) {
  const value = text.toLowerCase().replace(/[。！？!?.，,\s]+$/u, '').trim()
  return /^(?:请|麻烦|帮我|请帮我)?(?:把|将|按|用|照着|继续|修改|改改|优化|解释|完善|重写|整理|总结)?(?:这个|那个|这份|那份|上面那个|刚才那个|它|这一版|那一版|上一版)(?:方案|版本|文档|文件|内容|回答)?(?:呢|怎么样|可以吗|来|做|写|改|改好|改一下|改改|优化一下|怎么改|怎么办|完善一下|解释一下|重新写|重写|总结一下|继续)?$/u.test(value) ||
    /^(?:(?:please |can you |could you )?(?:fix|change|update|revise|use|explain|summarize|improve|rewrite|continue|go with|what about) )?(?:it|this|that|this one|that one|the previous one|the last version)(?: please)?$/.test(value)
}

const version = row => JSON.parse(row.meta_json).version || row.updated_at
const publicTurn = row => row && !row.deleted_at && !row.private_to &&
  (row.kind === 'user' || (row.kind === 'agent' && row.agent_status === 'done'))
const maxMemory = 4

export function createGroupContext({ db, statements, nowIso, short }) {
  const readMemory = db.prepare(`SELECT r.*, m.version AS confirmed_version, m.confirmed_at, u.display_name AS reviewer
    FROM lab_group_memory m JOIN lab_group_resources r ON r.id=m.resource_id AND r.group_id=m.group_id
    LEFT JOIN users u ON u.id=m.confirmed_by WHERE m.group_id=? ORDER BY m.confirmed_at, r.id`)
  const memories = groupId => readMemory.all(groupId).filter(row => version(row) === row.confirmed_version)
  const unpin = db.prepare('DELETE FROM lab_group_memory WHERE group_id=? AND resource_id=?')
  const add = db.prepare('INSERT INTO lab_group_memory (resource_id,group_id,version,confirmed_by,confirmed_at) VALUES (?,?,?,?,?)')
  const record = db.prepare('INSERT INTO lab_answer_context (message_id,context_json) VALUES (?,?)')
  const lookup = db.prepare('SELECT context_json FROM lab_answer_context WHERE message_id=?')
  const discard = db.prepare('DELETE FROM lab_answer_context WHERE message_id=?')

  function memory(groupId) {
    return { limit: maxMemory, items: memories(groupId).map(row => ({
      id: row.id, version: version(row), title: row.title, body: row.body, reviewer: row.reviewer, at: row.confirmed_at,
    })) }
  }

  const confirm = db.transaction((groupId, user, id, input) => {
    const row = statements.resource.get(id, groupId)
    if (!row || row.kind !== 'note' || JSON.parse(row.meta_json).art) throw httpError(404, 'NOTE_NOT_FOUND', '请选择本组的文字笔记。')
    if (version(row) !== input?.version) throw httpError(409, 'NOTE_CONFLICT', '笔记已修改，请重新查看后确认。')
    if (typeof input.enabled !== 'boolean') throw httpError(400, 'INVALID_MEMORY', '需要明确确认或移除。')
    unpin.run(groupId, id)
    if (input.enabled) {
      if ([...row.body].length > 600) throw httpError(400, 'MEMORY_TOO_LONG', '请先将决定整理成 600 字以内的笔记。')
      if (memories(groupId).length >= maxMemory) throw httpError(409, 'MEMORY_LIMIT', '已确认 4 条记忆，请先移除一条。')
      add.run(id, groupId, version(row), user.id, nowIso())
    }
    return memory(groupId)
  })

  function choices(group) {
    return statements.recent.all(group.id, group.last_seq + 1).slice(0, 4).map(row => ({
      id: row.id, kind: row.kind, author: { name: row.author_name || group.agent_name }, body: short(row.body, 120),
    }))
  }

  function select(group, question, replyTo, retrieve, standalone) {
    // A chosen thread supersedes the room timeline, even if its root has
    // scrolled out of the window. Never bridge to an unrelated private pair.
    const thread = []
    let next = replyTo
    while (next && thread.length < 6) {
      const item = statements.message.get(next, group.id)
      if (!publicTurn(item) || thread.some(row => row.id === item.id)) break
      thread.push(item)
      next = item.reply_to
    }
    const turns = replyTo ? thread : standalone ? [] : statements.recent.all(group.id, group.last_seq + 1)
    const history = turns.reverse().map(row => ({
      id: row.id, role: row.kind, name: row.author_name || group.agent_name,
      text: short(row.body.replace(/\s+/g, ' '), replyTo ? 600 : 240),
    }))
    const pinned = memories(group.id).map(row => ({
      resourceId: row.id, title: row.title, kind: 'note', version: version(row), memory: true,
      chunks: [], excerpts: [row.body],
    }))
    const matches = retrieve(group.id, replyTo && history.length ? question + ' ' + history.at(-1).text : question)
    const sources = [...pinned, ...matches.filter(row => !pinned.some(pin => row.resourceId === pin.resourceId))]
    sources.forEach((source, index) => { source.n = index + 1 })
    const mode = replyTo ? 'thread' : standalone ? 'standalone' : 'recent'
    // Persist identities and versions only. Recheck group, visibility and
    // source version when someone inspects or exports a context later.
    const manifest = { mode, turns: history.map(row => row.id), sources: sources.map(source => ({
      id: source.resourceId, version: source.version, memory: Boolean(source.memory), n: source.n, chunks: source.chunks,
    })) }
    return { history, mode, sources, manifest }
  }

  function inspect(group, viewer, id) {
    const row = statements.message.get(id, group.id)
    if (!row || row.kind !== 'agent' || row.deleted_at || (row.private_to && row.private_to !== viewer)) {
      throw httpError(404, 'MESSAGE_NOT_FOUND', '回答不存在或不可见。')
    }
    const json = lookup.get(id)?.context_json
    if (!json) return { available: false }
    const { mode, turns, sources } = JSON.parse(json)
    const cited = new Set(JSON.parse(row.citations_json).map(c => c.n))
    const request = row.reply_to && statements.message.get(row.reply_to, group.id)
    const question = request && !request.deleted_at && (!request.private_to || request.private_to === viewer) ? row.question : ''
    const active = new Set(memories(group.id).map(item => item.id))
    return {
      available: true, mode, question,
      turns: turns.map(key => {
        const item = statements.message.get(key, group.id)
        return publicTurn(item)
          ? { id: key, name: item.author_name || group.agent_name, body: short(item.body.replace(/\s+/g, ' '), mode === 'thread' ? 600 : 240) }
          : { unavailable: true }
      }),
      sources: sources.map(source => {
        const item = statements.resource.get(source.id, group.id)
        const info = { n: source.n, memory: source.memory, cited: cited.has(source.n), version: source.version }
        if (!item) return { ...info, unavailable: true }
        const stale = source.version !== version(item)
        const released = source.memory && !active.has(item.id)
        return { ...info, id: item.id, title: item.title, stale, released, chunks: stale ? [] : source.chunks,
          ...(source.memory && !stale && !released ? { body: item.body } : {}) }
      }),
    }
  }

  return {
    memory, confirm, choices, select, inspect,
    invalidate: (groupId, id) => unpin.run(groupId, id),
    save: (id, manifest) => record.run(id, JSON.stringify(manifest)),
    remove: id => discard.run(id),
  }
}
