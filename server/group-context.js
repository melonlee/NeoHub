import { randomUUID } from 'node:crypto'
import { httpError } from './http.js'

// Only interrupt short, target-dependent requests. More complex conflicts
// are handled by the assistant, which can ask a follow-up in the room.
export function needsTarget(text) {
  const value = text.toLowerCase().replace(/[。！？!?.，,\s]+$/u, '').trim()
  return /^(?:请|帮我|麻烦)?(?:把|将|按|用|沿用|参考|对比|比较)(?:上面那个|刚才那个|它|这版|那版|上一版|这一版|那一版|这份|那份|这个|那个)(?:的|改|和|做|换|调|重新|继续|优化|变|整理|生成|写|加|删|，|、)/u.test(value) ||
    /^(?:please )?(?:make|change|use|compare|combine|update|revise|rewrite|turn) (?:this one|that one|it|the previous (?:one|version))\s+\S/.test(value) ||
    /^(?:请|麻烦|帮我|请帮我)?(?:把|将|按|用|照着|继续|修改|改改|优化|解释|完善|重写|整理|总结)?(?:这个|那个|这份|那份|上面那个|刚才那个|它|这一版|那一版|上一版)(?:方案|版本|文档|文件|内容|回答)?(?:呢|怎么样|可以吗|来|做|写|改|改好|改一下|改改|优化一下|怎么改|怎么办|完善一下|解释一下|重新写|重写|总结一下|继续)?$/u.test(value) ||
    /^(?:(?:please |can you |could you )?(?:fix|change|update|revise|use|explain|summarize|improve|rewrite|continue|go with|what about) )?(?:it|this|that|this one|that one|the previous one|the last version)(?: please)?$/.test(value)
}

const version = row => JSON.parse(row.meta_json).version || row.updated_at
const publicTurn = row => row && !row.deleted_at && !row.private_to &&
  (row.kind === 'user' || (row.kind === 'agent' && row.agent_status === 'done'))
const speaker = (row, group) => row.author_name || JSON.parse(row.mentions_json || '[]').find(v=>v.startsWith('assistant:'))?.slice(10) || group.agent_name
const maxMemory = 32
export const categories = ['decision','constraint','preference','profile','progress','question','knowledge']

// Only prompt on concrete competing values; unrecognized conflicts still go
// through the assistant's clarification instructions.
const domains = [
  ['蓝色','橙色','红色','绿色','紫色','blue','orange','red','green','purple'],
  ['周一','周二','周三','周四','周五','周六','周日','monday','tuesday','wednesday','thursday','friday','saturday','sunday'],
]
function conflicts(question, rows) {
  if (!/(改|换|设置|调整|使用|采用|推迟|提前|设为|change|move|use|switch|set )/i.test(question)) return []
  return rows.filter(row => domains.some(domain => {
    const matches = s => domain.flatMap((word,i) => {
      const found = /[a-z]/.test(word) ? new RegExp('\\b'+word+'\\b','i').test(s) : s.includes(word)
      return found ? [i % (domain.length/2)] : []
    })
    const before = matches(row.body), after = matches(question)
    return before.length === 1 && after.length === 1 && before[0] !== after[0]
  })).map(row => ({ id:row.id, version:version(row), title:row.title, body:row.body }))
}

export function createGroupContext({ db, statements, nowIso, short }) {
  const readMemory = db.prepare(`SELECT r.*, m.version AS confirmed_version, m.confirmed_at, u.display_name AS reviewer, rules.category, rules.expires_at, rules.replaces_id
    FROM lab_group_memory m JOIN lab_group_resources r ON r.id=m.resource_id AND r.group_id=m.group_id
    LEFT JOIN lab_memory_rules rules ON rules.resource_id=r.id
    LEFT JOIN users u ON u.id=m.confirmed_by WHERE m.group_id=? ORDER BY m.confirmed_at, r.id`)
  const memories = groupId => readMemory.all(groupId).filter(row => version(row) === row.confirmed_version && (!row.expires_at || row.expires_at > nowIso()))
  const unpin = db.prepare('DELETE FROM lab_group_memory WHERE group_id=? AND resource_id=?')
  const add = db.prepare('INSERT INTO lab_group_memory (resource_id,group_id,version,confirmed_by,confirmed_at) VALUES (?,?,?,?,?)')
  const record = db.prepare('INSERT INTO lab_answer_context (message_id,context_json) VALUES (?,?)')
  const lookup = db.prepare('SELECT context_json FROM lab_answer_context WHERE message_id=?')
  const discard = db.prepare('DELETE FROM lab_answer_context WHERE message_id=?')

  const event = db.prepare('INSERT INTO lab_memory_events(id,group_id,resource_id,version,kind,happened_at,related_id,related_version,evidence_json) VALUES (?,?,?,?,?,?,?,?,?)')
  function log(groupId, id, rev, kind, extra = {}) {
    event.run(randomUUID(),groupId,id,rev,kind,extra.at || nowIso(),extra.replaces || null,
      extra.previousVersion || null,JSON.stringify(extra.evidence || []))
  }
  // Older versions retained only active confirmations and one replacement ID.
  // Never infer a missing past revision from the current text.
  db.transaction(() => {
    const legacy = db.prepare(`SELECT m.*,r.replaces_id FROM lab_group_memory m LEFT JOIN lab_memory_rules r ON m.resource_id=r.resource_id
      WHERE NOT EXISTS (SELECT 1 FROM lab_memory_events e WHERE e.resource_id=m.resource_id AND e.version=m.version)`).all()
    for (const row of legacy) log(row.group_id,row.resource_id,row.version,'confirmed',{at:row.confirmed_at,replaces:row.replaces_id})
  })()
  function history(groupId) {
    const events = db.prepare('SELECT * FROM lab_memory_events WHERE group_id=? ORDER BY happened_at DESC,id DESC').all(groupId)
    const inactive = new Map()
    const live = new Set(memories(groupId).map(row => row.id))
    for (const row of readMemory.all(groupId)) {
      if (!live.has(row.id) && row.expires_at && row.expires_at <= nowIso())
        inactive.set(row.id,{version:row.confirmed_version,kind:'expired',at:row.expires_at})
    }
    for (const e of events) {
      if (e.kind !== 'confirmed' && !live.has(e.resource_id) && !inactive.has(e.resource_id))
        inactive.set(e.resource_id,{version:e.version,kind:e.kind,at:e.happened_at})
      if (e.related_id && !e.related_version && !live.has(e.related_id) && !inactive.has(e.related_id))
        inactive.set(e.related_id,{kind:'superseded',at:e.happened_at})
    }
    return {events, inactive}
  }
  function invalidate(groupId,id,kind='edited') {
    const row = db.prepare('SELECT version FROM lab_group_memory WHERE resource_id=? AND group_id=?').get(id,groupId)
    if (row) log(groupId,id,row.version,kind)
    unpin.run(groupId,id)
  }

  function memory(groupId) {
    return { limit: maxMemory, items: memories(groupId).map(row => ({
      category:row.category || 'decision', expiresAt:row.expires_at || '', replaces:row.replaces_id || '',
      id: row.id, version: version(row), title: row.title, body: row.body, reviewer: row.reviewer, at: row.confirmed_at,
    })) }
  }

  const confirm = db.transaction((groupId, user, id, input, evidence = []) => {
    const row = statements.resource.get(id, groupId)
    if (!row || row.kind !== 'note' || JSON.parse(row.meta_json).art) throw httpError(404, 'NOTE_NOT_FOUND', '请选择本组的文字笔记。')
    if (version(row) !== input?.version) throw httpError(409, 'NOTE_CONFLICT', '笔记已修改，请重新查看后确认。')
    if (typeof input.enabled !== 'boolean') throw httpError(400, 'INVALID_MEMORY', '需要明确确认或移除。')
    if (input.enabled) unpin.run(groupId,id)
    else invalidate(groupId,id,'removed')
    if (input.enabled) {
      if ([...row.body].length > 600) throw httpError(400, 'MEMORY_TOO_LONG', '请先将决定整理成 600 字以内的笔记。')
      const category = input.category ?? 'decision'
      const expires = input.expiresAt ?? ''
      if (!categories.includes(category) || typeof expires !== 'string' ||
          (expires && (!Number.isFinite(Date.parse(expires)) || new Date(expires).toISOString() !== expires || expires <= nowIso()))) {
        throw httpError(400,'INVALID_MEMORY','检查类型及到期时间。')
      }
      if (input.replaces) {
        const previous = memories(groupId).find(item => item.id === input.replaces && version(item) === input.previousVersion)
        if (!previous) throw httpError(409,'NOTE_CONFLICT','旧约定已变更，请刷新。')
        invalidate(groupId,previous.id,'superseded')
      }
      if (memories(groupId).length >= maxMemory) throw httpError(409, 'MEMORY_LIMIT', '已确认 32 条记忆，请先移除一条。')
      log(groupId,id,version(row),'confirmed',{replaces:input.replaces,previousVersion:input.previousVersion,evidence})
      add.run(id, groupId, version(row), user.id, nowIso())
      db.prepare('INSERT INTO lab_memory_rules(resource_id,category,expires_at,replaces_id) VALUES(?,?,?,?)')
        .run(id,category,expires,input.replaces || '')
    }
    return memory(groupId)
  })

  function choices(group) {
    return statements.recent.all(group.id, group.last_seq + 1).slice(0, 4).map(row => ({
      id: row.id, kind: row.kind, author: { name: speaker(row,group) }, body: short(row.body, 120),
    }))
  }

  function select(group, question, replyTo, retrieve, standalone, references = [], override = false) {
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
    if (!Array.isArray(references) || references.length > 3 || (references.length && !replyTo)) {
      throw httpError(400,'INVALID_REFERENCES','请先选择主要回复对象，最多另选三条消息。')
    }
    for (const id of references) {
      const item = typeof id === 'string' && statements.message.get(id,group.id)
      if (!publicTurn(item)) throw httpError(404,'MESSAGE_NOT_FOUND','消息不存在或不可见。')
      if (!turns.some(t => t.id === id)) turns.splice(1,0,item)
    }
    const history = turns.reverse().map(row => ({
      id: row.id, role: row.kind, name: speaker(row,group),
      text: short(row.body.replace(/\s+/g, ' '), replyTo ? 600 : 240),
    }))
    const matches = retrieve(group.id, replyTo && history.length ? question + ' ' + history.at(-1).text : question)
    const relevant = new Set(matches.map(match => match.resourceId))
    const confirmed = memories(group.id)
    const score = r => (relevant.has(r.id) ? 10 : 0) + ({constraint:4,decision:3,profile:2}[r.category || 'decision'] || 0)
    const pinned = confirmed.sort((a,b) => score(b)-score(a) || b.confirmed_at.localeCompare(a.confirmed_at)).slice(0,4).map(row => ({
      category:row.category || 'decision', via:matches.find(m=>m.resourceId===row.id)?.via,
      resourceId: row.id, title: row.title, kind: 'note', version: version(row), memory: true,
      chunks: [], excerpts: [row.body],
    }))
    const sources = [...pinned, ...matches.filter(row => !pinned.some(pin => row.resourceId === pin.resourceId))]
    sources.forEach((source, index) => { source.n = index + 1 })
    const mode = replyTo ? 'thread' : standalone ? 'standalone' : 'recent'
    // Persist identities and versions only. Recheck group, visibility and
    // source version when someone inspects or exports a context later.
    const manifest = { mode, override, turns: history.map(row => row.id), sources: sources.map(source => ({
      id: source.resourceId, via: source.via, historical: source.historical, version: source.version, memory: Boolean(source.memory), n: source.n, chunks: source.chunks,
    })) }
    return { history, mode, sources, manifest, override }
  }

  function inspect(group, viewer, id) {
    const row = statements.message.get(id, group.id)
    if (!row || row.kind !== 'agent' || row.deleted_at || (row.private_to && row.private_to !== viewer)) {
      throw httpError(404, 'MESSAGE_NOT_FOUND', '回答不存在或不可见。')
    }
    const json = lookup.get(id)?.context_json
    if (!json) return { available: false }
    const { mode, turns, sources, override, links } = JSON.parse(json)
    const cited = new Set(JSON.parse(row.citations_json).map(c => c.n))
    const request = row.reply_to && statements.message.get(row.reply_to, group.id)
    const question = request && !request.deleted_at && (!request.private_to || request.private_to === viewer) ? row.question : ''
    const active = new Set(memories(group.id).map(item => item.id))
    return {
      available: true, links, mode, question, override:Boolean(override),
      turns: turns.map(key => {
        const item = statements.message.get(key, group.id)
        return publicTurn(item)
          ? { id: key, name: speaker(item,group), body: short(item.body.replace(/\s+/g, ' '), mode === 'thread' ? 600 : 240) }
          : { unavailable: true }
      }),
      sources: sources.map(source => {
        const item = statements.resource.get(source.id, group.id)
        const info = { n: source.n, via:source.via, historical:source.historical, memory: source.memory, cited: cited.has(source.n), version: source.version }
        if (!item) return { ...info, unavailable: true }
        const stale = source.version !== version(item)
        const released = source.memory && !active.has(item.id)
        const passages=stale || source.memory ? [] : source.chunks.slice(0,2).map(id=>db.prepare(
          'SELECT content FROM lab_group_chunks WHERE rowid=? AND resource_id=? AND group_id=?'
        ).get(id,item.id,group.id)?.content.split('\n').slice(1).join('\n')).filter(Boolean)
        return { ...info, passages, id: item.id, title: item.title, stale, released, chunks: stale ? [] : source.chunks,
          ...(source.memory && !stale && !released ? { body: item.body } : {}) }
      }),
    }
  }

  return {
    memory, confirm, choices, select, inspect, history, invalidate,
    conflicts: (id,question) => conflicts(question, memories(id).filter(r => !['knowledge','question','progress'].includes(r.category))),
    save: (id, manifest) => record.run(id, JSON.stringify(manifest)),
    remove: id => discard.run(id),
  }
}
