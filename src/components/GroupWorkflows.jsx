import { TemplateCatalog } from './TemplateCatalog'
import React, { useState, useEffect } from 'react'
import { CloseIcon } from '../icons'
import { getResource, groupAction, groupError, listGroups, updateResource } from '../lib/groupsClient'
import './lab-groups.css'

export function Dialog({ title, zh, onClose, children, wide }) {
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return <div className="lab-layer">
    <button type="button" className="lab-layer__scrim" onClick={onClose} aria-label={zh ? '关闭' : 'Close'} tabIndex={-1} />
    <div className={`lab-dialog${wide ? ' lab-dialog--wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
      <div className="lab-dialog__head"><h2>{title}</h2><button type="button" className="lab-x" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}><CloseIcon size={18} /></button></div>
      {children}
    </div>
  </div>
}

function useAction(zh) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async fn => {
    setError('')
    setBusy(true)
    try { await fn() } catch (e) { setError(groupError(e, zh ? 'zh' : 'en')) } finally { setBusy(false) }
  }
  return { busy, run, notice: error ? <p role="alert" className="lab-groups__error">{error}</p> : null }
}

export function Handoff({ zh, group, source, onClose, onWork, pro }) {
  const refs = (source.citations || []).map(s => '[' + s.n + '] ' + s.title).join('\n')
  const [prompt, setPrompt] = useState(() => [group.name + ' · ' + (source.title || group.agentName), source.answer || source.body, refs].filter(Boolean).join('\n\n'))
  const tooLong = prompt.length > 4000
  return <Dialog title={zh ? '带到个人工作台' : 'Continue in your workspace'} zh={zh} onClose={onClose}>
    <label className="lab-field"><span>{zh ? '确认要带走的摘录和来源' : 'Review the excerpt and sources'}</span>
      <textarea rows={8} value={prompt} onChange={e => setPrompt(e.target.value)} />
      <small>{zh ? '可自由删改。请在 Chat 草稿末尾写下自己的任务。Build 只在你发起文件任务时附加摘录。' : 'Edit before continuing. Add your own task at the end of the Chat draft. Build includes this excerpt with file tasks only.'}</small>
    </label>
    <div className="group-actions">
      <button className="lab-button lab-button--dark" disabled={!prompt.trim()} onClick={() => onWork([zh ? '小组摘录（仅作参考）' : 'Group excerpt (reference only)', prompt, zh ? '我的任务' : 'My task'].join('\n\n') + '\n', false, group.name)}>{zh ? '在 Chat 继续' : 'Continue in Chat'}</button>
      {pro && <button className="lab-button" disabled={!prompt.trim() || tooLong} onClick={() => onWork(prompt, true)}>Build</button>}
      {pro && tooLong && <small>{zh ? 'Build 摘录最多 4000 字' : 'Build accepts 4,000 characters'}</small>}
    </div>
  </Dialog>
}

export function NoteEditor({ resource, slug, zh, onSave }) {
  const [editing, setEditing] = useState(false)
  const [versions, setVersions] = useState(null)
  const [title, setTitle] = useState(resource.title)
  const [body, setBody] = useState(resource.body)
  const { busy, run, notice } = useAction(zh)
  const save = () => run(async () => {
    const result = await updateResource(slug, resource.id, { title, body, version: resource.version })
    onSave({ ...resource, ...result.resource, body: body.trim(), passages: [] })
    setEditing(false)
    setVersions(null)
  })
  return <div className="group-flow">
    {resource.editedAt && <small>{zh ? '上次修改' : 'Last edited'} · {resource.editor} · {new Date(resource.editedAt).toLocaleString()}</small>}
    {editing && <><label className="lab-field"><span>{zh ? '标题' : 'Title'}</span><input maxLength={80} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label className="lab-field"><span>{zh ? '正文' : 'Text'}</span><textarea rows={8} value={body} maxLength={20000} onChange={e => setBody(e.target.value)} /></label></>}
    <div className="group-actions">
      {editing && <button className="lab-button lab-button--dark" onClick={save} disabled={busy || !title.trim() || !body.trim()}>{zh ? '保存笔记' : 'Save note'}</button>}
      <button className="lab-button" onClick={() => { setTitle(resource.title); setBody(resource.body); setEditing(!editing) }}>{editing ? (zh ? '取消' : 'Cancel') : (zh ? '编辑笔记' : 'Edit note')}</button>
      <button className="lab-link" onClick={() => run(async () => setVersions(versions ? null : (await groupAction(slug,'history/' + resource.id)).versions))}>{zh ? '历史版本' : 'Version history'}</button>
    </div>
    {notice}
    {versions && <small>{zh ? '最近 20 个旧版本' : 'Last 20 previous versions'}</small>}
    {versions?.map((v,i) => <details key={i}><summary>{v.title} · {v.editor} · {new Date(v.at).toLocaleString()}</summary><pre>{v.body}</pre></details>)}
  </div>
}

export function Digest({ zh, slug, onClose, jump, open }) {
  const [data, setData] = useState(null)
  const { busy, run, notice } = useAction(zh)
  const load = generate => run(async () => {
    const [summary, {projects}, memory] = await Promise.all([groupAction(slug,'digest',{generate,en:!zh}),groupAction(slug,'projects'),groupAction(slug,'memory')])
    setData({...summary,projects,memory:memory.items})
  })
  useEffect(() => { load(false) }, [slug])
  return <Dialog title={zh ? '小组简报' : 'Group digest'} zh={zh} onClose={onClose}>
    {notice}
    {data && <>
      <p>{zh ? `自上次标记已读后，有 ${data.count} 条公开消息。生成简报会使用你的模型额度，不含私问。` : `${data.count} public messages since your last checkpoint. Generation uses your model allowance and excludes private questions.`}</p>
      <details className="group-flow">
        <summary>{zh?'当前项目和约定':'Projects and decisions'} · {data.projects.length} / {data.memory.length}</summary>
        {data.projects.map(p=><div key={p.id}><strong>{p.title}</strong> · {p.tasks.filter(t=>t.state==='done').length}/{p.tasks.length} · {p.files.length} {zh?'个文件':'files'}
          {p.tasks.filter(t=>t.state!=='done').map(t=><p key={t.id}>{t.title} · {t.assignee?.name || '—'} · {zh?({active:'进行中',open:'待领取',review:'待验收'})[t.state]:t.state}</p>)}</div>)}
        {data.memory.map(m=><p key={m.id}>{m.title} · {m.body}</p>)}
      </details>
      {data.more && <small>{zh ? '当前只显示最早 100 条，标记后可继续查看下一批。' : 'First 100 shown. Mark as read to see the next batch.'}</small>}
      {['decision','question'].map(kind => data.items && <div className="group-flow" key={kind}>
        <strong>{kind === 'decision' ? (zh ? '已决定' : 'Decisions') : (zh ? '待回答' : 'Open questions')}</strong>
        {data.items.filter(i => i.kind === kind).map((v,i) => <button key={i} className="lab-link" onClick={() => jump(v.id)}>{v.text} ↗</button>)}
        {!data.items.some(i => i.kind === kind) && <small>—</small>}
      </div>)}
      {data.resources.length > 0 && <div className="group-flow"><strong>{zh ? '新资料' : 'New resources'}</strong>
        {data.resources.map(v => <button key={v.id} className="lab-link" onClick={() => open(v.id)}>{v.title} ↗</button>)}</div>}
      <div className="group-actions">
        {!data.items && data.count > 0 && <button className="lab-button lab-button--dark" disabled={busy} onClick={() => load(true)}>{busy ? '…' : zh ? '生成 AI 简报' : 'Generate AI digest'}</button>}
        <button className="lab-button" disabled={busy} onClick={() => run(async () => { await groupAction(slug, 'digest', { mark:true, seq:data.seq, at:data.at }); onClose() })}>{zh ? '标记本批已读' : 'Mark batch as read'}</button>
      </div>
    </>}
  </Dialog>
}

export function TemplateExport({ zh, slug, sections, user, onClose }) {
  const [selected, setSelected] = useState([])
  const { busy, run, notice } = useAction(zh)
  const notes = sections.flatMap(s => s.resources.filter(r => r.kind === 'note' && r.addedBy?.id === user.id && !r.submission && !r.excerpt))
  function save() {
    run(async () => {
      const template = await groupAction(slug, 'template', { noteIds:selected })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([JSON.stringify(template,null,2)], { type:'application/json' }))
      a.download = slug + '.neohub.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      onClose()
    })
  }
  return <Dialog title={zh ? '导出小组模板' : 'Export group template'} zh={zh} onClose={onClose}>
    <p>{zh ? '包含小组介绍、助教说明和分组。只勾选有权分享的原创笔记。不会导出成员、聊天、链接或邀请码。' : 'Includes the description, assistant instructions and sections. Select only notes you can share. Members, chat, links and invites stay private.'}</p>
    {notes.map(n => <label key={n.id}><input type="checkbox" checked={selected.includes(n.id)} onChange={e => setSelected(e.target.checked ? [...selected,n.id] : selected.filter(id => id !== n.id))} /> {n.title}</label>)}
    {notice}<button className="lab-button lab-button--dark" disabled={busy} onClick={save}>{zh ? '下载模板' : 'Download template'}</button>
  </Dialog>
}

export function TemplateImport({ zh, setForm, form }) {
  const { run, notice } = useAction(zh)
  const read = file => run(async () => {
    if (!file || file.size > 450000) throw new Error(zh ? '文件过大' : 'File too large')
    const v = JSON.parse(await file.text())
    if (v.format !== 'neohub.group/1' || !Array.isArray(v.sections) || !Array.isArray(v.tags) ||
        ![v.name,v.description,v.field,v.agentName,v.agentInstructions,...v.tags].every(x => typeof x === 'string') ||
        !v.sections.every(s => typeof s.title === 'string' && Array.isArray(s.notes) && s.notes.every(n => typeof n.title === 'string' && typeof n.body === 'string'))) {
      throw new Error(zh ? '请选择有效的 NeoHub 模板。' : 'Choose a NeoHub template.')
    }
    setForm({ name:v.name, description:v.description, field:v.field, agentName:v.agentName, agentInstructions:v.agentInstructions,
      tags:v.tags.join(', '), slug:'', visibility:'private', template:{ format:v.format, sections:v.sections } })
  })
  return <div className="group-flow">
    <TemplateCatalog zh={zh} read={read}/>
    <label className="lab-button nh-upload"><span>{zh ? '导入本地模板' : 'Import local template'}</span><input type="file"  accept=".json" onChange={e => { if (e.target.files[0]) read(e.target.files[0]); e.target.value='' }} /></label>
    {notice}
    {form.template && <><strong>{zh ? '检查助教说明和即将导入的笔记' : 'Check instructions and notes before submitting'}</strong>
      {form.template.sections.map((s,i) => <details key={i}><summary>{s.title} ({s.notes.length})</summary>
        {s.notes.map((n,j) => <div key={j}><b>{n.title}</b><pre>{n.body}</pre></div>)}</details>)}
      <button type="button" className="lab-link" onClick={() => setForm({ ...form, template:undefined })}>{zh ? '不导入分组与笔记' : 'Skip sections and notes'}</button></>}
  </div>
}

async function prepareCopy(item, zh) {
  const image = /\.(png|jpe?g|webp)$/i.test(item.name || item.title)
  const max = image ? 3 * 1024 * 1024 : 80000
  const tooLarge = () => new Error(zh ? '图片上限 3 MB，Markdown 上限 2 万字。' : 'Limit: 3 MB per image or 20,000 characters per note.')
  if (item.size > max) throw tooLarge()
  const r = await fetch(item.downloadUrl, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(zh ? '作品读取失败。' : 'Could not read file.')
  const blob = await r.blob()
  if (blob.size > max) throw tooLarge()
  if (!image) {
    const body = await blob.text()
    if (body.length > 20000) throw tooLarge()
    return { body }
  }
  const type = /\.png$/i.test(item.name) ? 'image/png' : /\.webp$/i.test(item.name) ? 'image/webp' : 'image/jpeg'
  const data = await new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob.slice(0,blob.size,type))
  })
  return { image:data }
}

export function SubmitWork({ item, zh, onClose }) {
  const [copy, setCopy] = useState(null)
  const [groups, setGroups] = useState([])
  const [slug, setSlug] = useState('')
  const [title, setTitle] = useState(item.title.slice(0,80))
  const [sent, setSent] = useState(false)
  const { busy, run, notice } = useAction(zh)
  useEffect(() => {
    run(async () => {
      const [list, material] = await Promise.all([listGroups(), prepareCopy(item,zh)])
      setGroups(list.mine.filter(g => g.status === 'active'))
      setCopy(material)
    })
  }, [item.id])
  return <Dialog title={zh ? '投稿到小组' : 'Submit to a group'} zh={zh} onClose={onClose}>
    {notice}
    {sent ? <p role="status">{zh ? '副本已提交，等待小组管理员审核。' : 'Copy submitted for review.'}</p>
      : copy && <>
        <label className="lab-field"><span>{zh ? '选择小组' : 'Choose a group'}</span>
          <select value={slug} onChange={e => setSlug(e.target.value)}>
            <option value="">{groups.length ? '—' : zh ? '请先加入小组' : 'Join a group first'}</option>
            {groups.map(g => <option key={g.slug} value={g.slug}>{g.name} · {zh ? (g.visibility === 'public' ? '公开' : '私密') : g.visibility}</option>)}
          </select>
        </label>
        <label className="lab-field"><span>{zh ? '作品标题' : 'Title'}</span><input maxLength={80} value={title} onChange={e => setTitle(e.target.value)} /></label>
        <div className="group-flow">{copy.image ? <img src={copy.image} alt={title} /> : <pre>{copy.body}</pre>}</div>
        <small>{zh ? '只提交这份文件副本及署名，审核后进入资料架。公开小组可供访客预览，请检查内容和图片元数据。' : 'Only this file copy and your credit are submitted. Approved work may be visible to visitors in public groups. Review its contents and metadata.'}</small>
        <button className="lab-button lab-button--dark" disabled={!slug || !title.trim() || busy} onClick={() => run(async () => {
          await groupAction(slug,'submissions',{ ...copy,title })
          setSent(true)
        })}>{zh ? '确认投稿' : 'Submit copy'}</button>
      </>}
  </Dialog>
}

export function ReviewWorks({ slug, zh, onClose }) {
  const [items, setItems] = useState(null)
  const [item, setItem] = useState(null)
  const { busy, run, notice } = useAction(zh)
  useEffect(() => { run(async () => setItems((await groupAction(slug,'submissions')).items)) }, [slug])
  const review = action => run(async () => {
    await groupAction(slug,'submissions/' + item.id, { action })
    setItems(items.filter(v => v.id !== item.id))
    setItem(null)
  })
  return <Dialog title={zh ? '审核投稿' : 'Review submissions'} zh={zh} onClose={onClose}>
    {notice}
    {items?.length === 0 && <p>{zh ? '没有待审核的投稿。' : 'No pending submissions.'}</p>}
    {items?.map(i => <button key={i.id} className="lab-link" disabled={busy} onClick={() => run(async () => setItem((await groupAction(slug,'submissions/' + i.id)).item))}>{i.title} · {i.author}</button>)}
    {item && <div className="group-flow">
      <strong>{item.title}</strong>
      {item.image ? <img src={item.image} alt={item.title} /> : <pre>{item.body}</pre>}
      <div className="group-actions">
        <button className="lab-button lab-button--dark" disabled={busy} onClick={() => review('approve')}>{zh ? '收进资料架' : 'Add to shelf'}</button>
        <button className="lab-button" disabled={busy} onClick={() => review('reject')}>{zh ? '退回并删除副本' : 'Reject and discard copy'}</button>
      </div>
    </div>}
  </Dialog>
}

const categories = {decision:'决定',constraint:'限制',preference:'偏好',profile:'小组目标',progress:'进度',question:'待确认',knowledge:'知识'}
export function GroupMemory({ slug, zh, manager, sections, onClose }) {
  const [data, setData] = useState(null)
  const [preview, setPreview] = useState(null)
  const { busy, run, notice } = useAction(zh)
  useEffect(() => { run(async () => setData(await groupAction(slug, 'memory'))) }, [slug])
  const [category,setCategory] = useState('decision')
  const [until,setUntil] = useState('')
  const [replaces,setReplaces] = useState('')
  const available = sections.flatMap(section => section.resources).filter(item =>
    item.kind === 'note' && !item.art && !data?.items.some(row => row.id === item.id))
  const update = (item, enabled) => run(async () => {
    setData(await groupAction(slug, 'memory/' + encodeURIComponent(item.id), {
      enabled, version:item.version, category, expiresAt: until ? new Date(until).toISOString() : '',
      replaces, previousVersion:data.items.find(m=>m.id===replaces)?.version,
    }))
    setPreview(null);setReplaces('');setUntil('')
  })
  const long = preview && [...preview.body].length > 600
  return <Dialog title={zh ? '小组记忆' : 'Group memory'} zh={zh} onClose={onClose}>
    <p>{zh ? '保存最多 32 条有效记忆，每轮按相关性和类型选取最多 4 条。修改后需重新确认。移除记忆会保留原笔记，仍可按问题检索。' : 'Keep up to 32 active memories. Up to four are selected by relevance and category. Edits need new confirmation. Removing a memory keeps its note searchable.'}</p>
    {notice}
    {data && <div className="group-flow">
      {!data.items.length && <small>{zh ? '还没有确认的约定。' : 'No confirmed notes yet.'}</small>}
      {data.items.map(item => <div key={item.id} className="group-context-card">
        <strong>{item.title}</strong><p>{item.body}</p>
        <small>{zh ? categories[item.category] : item.category} · {item.expiresAt && new Date(item.expiresAt).toLocaleString()}{item.replaces && (zh?' 已替代旧约定':' Supersedes a prior note')}</small>
        <small>{zh ? '确认人' : 'Confirmed by'} {item.reviewer} · {new Date(item.at).toLocaleDateString()}</small>
        {manager && <button className="lab-link" disabled={busy} onClick={() => update(item, false)}>{zh ? '移除记忆' : 'Remove from memory'}</button>}
      </div>)}
      {manager && <>
        <label className="lab-field"><span>{zh ? '从资料架选择一条短笔记' : 'Choose a short shelf note'}</span>
          <select disabled={busy} value={preview?.id || ''} onChange={e => {
            const id = e.target.value
            setPreview(null)
            if (id) run(async () => setPreview((await getResource(slug, id)).resource))
          }}>
            <option value="">{zh ? '选择笔记，预览后确认' : 'Choose a note to review'}</option>
            {available.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        {preview && <><pre>{preview.body}</pre>
          <label>{zh?'类型':'Category'}<select className="nh-input" value={category} onChange={e=>setCategory(e.target.value)}>
            {Object.entries(categories).map(([id,label])=><option key={id} value={id}>{zh?label:id}</option>)}
          </select></label>
          <label>{zh?'到期时间（可选）':'Expiry (optional)'}<input className="nh-input" type="datetime-local" value={until} onChange={e=>setUntil(e.target.value)}/></label>
          <label>{zh?'替代旧约定':'Supersede'}<select className="nh-input" value={replaces} onChange={e=>setReplaces(e.target.value)}>
            <option value="">{zh?'不替代':'None'}</option>
            {data.items.map(m=><option key={m.id} value={m.id}>{m.title}</option>)}
          </select></label>
          {long && <small>{zh ? '请先整理为 600 字以内的短笔记。' : 'Shorten the note to 600 characters first.'}</small>}
          <button className="lab-button lab-button--dark" disabled={busy || long} onClick={() => update(preview, true)}>{zh ? '确认为小组记忆' : 'Confirm as group memory'}</button>
        </>}
      </>}
    </div>}
  </Dialog>
}

export function AnswerContext({ slug, zh, message, onClose, jump, open, onTake }) {
  const [data, setData] = useState(null)
  const { run, notice } = useAction(zh)
  useEffect(() => { run(async () => setData(await groupAction(slug, 'evidence/' + encodeURIComponent(message.id)))) }, [slug, message.id])
  const missing = zh ? '已删除或不可见' : 'Deleted or unavailable'
  const status = item => item.unavailable ? missing : item.stale ? (zh ? '版本已更新' : 'Version changed') : item.released ? (zh ? '已移除记忆' : 'Memory removed') : ''
  const handoff = () => run(async () => {
    const current = await groupAction(slug, 'evidence/' + encodeURIComponent(message.id))
    if (JSON.stringify(current) !== JSON.stringify(data)) {
      setData(current)
      throw new Error(zh ? '上下文有更新，请重新核对。' : 'The context changed. Review it again.')
    }
    const memories = data.sources.filter(item => item.body).map(item => `[${item.n}] ${item.title} · ${item.body}`)
    const refs = data.sources.filter(item => item.cited).map(item => [
      '[' + item.n + ']', item.title, status(item), item.version,
    ].filter(Boolean).join(' '))
    const lines = [
      data.question && (zh ? '问题 · ' : 'Question · ') + data.question,
      ...(data.mode === 'thread' ? data.turns.filter(item => item.id).map(item => item.name + ' · ' + item.body) : []),
      (zh ? '助教回答' : 'Assistant reply') + '\n' + message.body,
      memories.length && (zh ? '小组记忆' : 'Group memory'), ...memories,
      ...refs,
    ]
    onTake({ body: lines.filter(Boolean).join('\n\n') })
  })
  return <Dialog title={zh ? '回答上下文' : 'Answer context'} zh={zh} onClose={onClose}>
    {notice}
    {data && !data.available && <p>{zh ? '这条历史回答没有上下文记录。' : 'This older answer has no context record.'}</p>}
    {data?.available && <div className="group-flow">
      {data.question && <div className="group-context-card"><strong>{zh ? '本轮问题' : 'Question'}</strong>{data.question}</div>}
      <strong>{data.mode === 'thread' ? (zh ? '指定回复链' : 'Selected reply thread') : (zh ? '近期公开对话' : 'Recent public messages')}</strong>
      {!data.turns.length && <small>{zh ? '未附带历史消息' : 'No prior messages included'}</small>}
      {data.turns.map((item, i) => item.id
        ? <button key={item.id} className="lab-link" onClick={() => jump(item.id)}>{item.name} · {item.body}</button>
        : <small key={i}>{missing}</small>)}
      <strong>{zh ? '提供给助教的资料' : 'Sources sent to the assistant'}</strong>
      {!data.sources.length && <small>{zh ? '没有附带资料' : 'No sources included'}</small>}
      {data.sources.map(item => <div className="group-context-card" key={item.n}>
        <button className="lab-link" disabled={!item.id} onClick={() => open(item)}>[{item.n}] {item.title || missing}</button>
        <small>{[item.memory ? (zh ? '小组记忆' : 'Group memory') : (zh ? '资料架' : 'Shelf'), item.cited ? (zh ? '已引用' : 'Cited') : (zh ? '未引用' : 'Not cited'), status(item)].filter(Boolean).join(' · ')}</small>
        {item.body && <p>{item.body}</p>}
        <small>{zh ? '回答时版本' : 'Version at answer time'} · {item.version}</small>
      </div>)}
      {onTake && <button className="lab-button lab-button--dark" onClick={handoff}>{zh ? '预览工作台简报' : 'Review workspace brief'}</button>}
    </div>}
  </Dialog>
}
