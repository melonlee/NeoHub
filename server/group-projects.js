import { randomUUID } from 'node:crypto'
import { httpError } from './http.js'

function requireValue(condition, message, status = 400) {
  if (!condition) throw httpError(status, 'PROJECT_' + status, message)
}
function field(value, max) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= max, '请检查文本内容或长度。')
  return value.trim()
}

// Small, bounded project documents. Updates compare revisions in SQL, including
// review/restore, so a stale browser can never approve an unseen revision.
export function createProjects({ db, statements, access, requireUser, nowIso }) {
  const list = db.prepare('SELECT id, revision, payload, updated_at FROM lab_projects WHERE group_id=? ORDER BY updated_at DESC, id')
  const find = db.prepare('SELECT * FROM lab_projects WHERE group_id=? AND id=?')
  const insert = db.prepare('INSERT INTO lab_projects(id, group_id, revision, payload, updated_at) VALUES(?,?,1,?,?)')
  const save = db.prepare('UPDATE lab_projects SET payload=?, updated_at=?, revision=revision+1 WHERE id=? AND group_id=? AND revision=?')
  const recent = groupId => list.all(groupId).map(row => {
    const p = JSON.parse(row.payload)
    return { id:row.id, revision:row.revision, title:p.title, at:row.updated_at,
      tasks:p.tasks, files:p.files.map(f => ({ name:f.name, version:f.versions.length, approved:f.approved })) }
  })

  function origin(groupId, input) {
    const source = {}
    if (input.messageId) {
      const m = statements.message.get(field(input.messageId,64),groupId)
      requireValue(m && !m.private_to && !m.deleted_at && (m.kind === 'user' || m.agent_status === 'done'), '只能引用本组可见讨论。')
      source.messageId = m.id
    }
    if (input.noteId) {
      const note = statements.resource.get(field(input.noteId,64),groupId)
      requireValue(note && note.kind === 'note', '资料已不可用。')
      source.noteId = note.id
      source.noteVersion = JSON.parse(note.meta_json).version || note.updated_at
      requireValue(source.noteVersion === input.noteVersion, '笔记版本已更新，请重新选择。',409)
    }
    return source
  }

  const request = db.transaction((slug,user,id,input) => {
    const { group, role } = access(slug,requireUser(user))
    requireValue(role && group.status === 'active','仅开放小组的成员可访问。',403)
    const manager = ['admin','owner'].includes(role)
    const groupId = group.id
    const now = nowIso()
    const author = { id:user.id, name:user.displayName || 'Member' }
    if (!id) {
      if (!input) return { projects:recent(groupId) }
      requireValue(input.action === 'create' && recent(groupId).length < 24,'每组最多 24 个项目。')
      id = randomUUID()
      const project = { title:field(input.title,80), tasks:[], files:[], author }
      insert.run(id,groupId,JSON.stringify(project),now)
      return { ...project,id,revision:1 }
    }
    const row = find.get(groupId,id)
    requireValue(row,'找不到项目。',404)
    const project = JSON.parse(row.payload)
    if (!input) return { ...project,id,revision:row.revision }
    requireValue(input.revision === row.revision,'项目已更新，请刷新后再试。',409)
    const { tasks, files } = project
    const task = tasks.find(t => t.id === input.taskId)
    const action = input.action
    if (action === 'task') {
      requireValue(tasks.length < 60,'每个项目最多 60 个任务。')
      tasks.push({ id:randomUUID(), title:field(input.title,160), author, state:'open', at:now, ...origin(groupId,input) })
    } else if (['claim','submit','accept','return','release'].includes(action)) {
      requireValue(task,'找不到任务。',404)
      if (action === 'claim') {
        requireValue(task.state === 'open','任务已被领取。',409)
        task.assignee = author
        task.state = 'active'
      } else if (action === 'submit') {
        requireValue(task.state === 'active' && task.assignee.id === user.id,'仅领取者可提交。',403)
        task.state = 'review'
      } else if (action === 'release') {
        requireValue(task.state === 'active' && (manager || task.assignee.id === user.id),'不能取消其他人的领取。',403)
        delete task.assignee
        task.state = 'open'
      } else {
        requireValue(manager && task.state === 'review','仅小组管理员可验收。',403)
        task.state = action === 'accept' ? 'done' : 'active'
      }
      task.at = now
    } else {
      const name = field(input.name,80)
      requireValue(/^[\p{L}\p{N}_ .()-]+\.(md|txt|json|html)$/iu.test(name),'仅支持文本、Markdown、JSON 和 HTML。')
      let file = files.find(f => f.name === name)
      if (!file && action === 'write') {
        requireValue(files.length < 12,'每个项目最多 12 个文件。')
        file = { name,versions:[] }
        files.push(file)
      }
      requireValue(file,'未找到文件。',404)
      const versions = file.versions
      if (action === 'consent') {
        requireValue(group.visibility === 'public' && versions.at(-1).author.id === user.id && input.confirm === true,
          '仅当前版本作者可同意公开。',403)
        file.consented = versions.length
      } else if (action === 'publish') {
        requireValue(group.visibility === 'public' && manager && input.confirm === true &&
          file.approved === versions.length && file.consented === versions.length, '请先获得作者许可和小组审核。',403)
        file.publication = { key:randomUUID(),version:versions.length }
      } else if (action === 'withdraw') {
        requireValue(manager || versions.at(-1).author.id === user.id,'需要作者或管理员权限。',403)
        delete file.publication
        delete file.consented
      } else if (action === 'approve') {
        requireValue(manager && versions.length,'需要管理员审核。',403)
        file.approved = versions.length
        file.reviewer = author
      } else {
        requireValue(['write','restore'].includes(action) && versions.length < 40,'无效操作或文件版本已达上限。')
        const source = action === 'restore' && Number.isInteger(input.version) && versions[input.version - 1]
        requireValue(action !== 'restore' || (source && manager),'仅管理员可恢复有效历史版本。',403)
        const provenance = source ? { restoredFrom:input.version } : origin(groupId,input)
        if (input.taskId) {
          requireValue(task,'任务不存在。')
          provenance.taskId = task.id
        }
        const body = source ? source.body : input.body
        requireValue(typeof body === 'string' && body.trim() && body.length <= 20000,'请输入 1 至 20000 字。')
        // A new draft invalidates both the public URL and prior consent.
        delete file.publication
        delete file.consented
        versions.push({ ...provenance,body,author:source ? source.author : author,
          ...(source && {restoredBy:author}),at:now })
      }
    }
    const payload = JSON.stringify(project)
    requireValue(Buffer.byteLength(payload) <= 1024*1024,'项目超过 1 MiB，请新建项目。',413)
    requireValue(save.run(payload,now,id,groupId,row.revision).changes,'项目已更新，请刷新。',409)
    return { ...project,id,revision:row.revision+1 }
  })
  function withdrawAll(groupId) {
    for (const row of list.all(groupId)) {
      const project = JSON.parse(row.payload)
      if (!project.files.some(f=>f.publication || f.consented)) continue
      for (const f of project.files) { delete f.publication; delete f.consented }
      requireValue(save.run(JSON.stringify(project),nowIso(),row.id,groupId,row.revision).changes,'请刷新再试。',409)
    }
  }
  function showcase(slug,id,key) {
    const group = statements.bySlug.get(slug)
    if (group?.status !== 'active' || group.visibility !== 'public') return null
    const row = find.get(group.id,id)
    const file = row && JSON.parse(row.payload).files.find(f=>f.publication?.key === key)
    if (!file || file.publication.version !== file.versions.length) return null
    const current = file.versions.at(-1)
    if (!statements.member.get(group.id,current.author.id)) return null
    return { name:file.name, body:current.body, version:file.versions.length }
  }
  return { request, showcase, withdrawAll }
}
