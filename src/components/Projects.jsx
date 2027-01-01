import { websiteOrigin } from '../lib/desktop'
import React, { useEffect, useState } from 'react'
import { groupAction, groupError } from '../lib/groupsClient'
import { Dialog } from './GroupWorkflows'
import './projects.css'

const states = { open:['待领取','Open'], active:['进行中','In progress'], review:['待验收','In review'], done:['已完成','Done'] }

export function Projects({ explore,allowPublic,zh,slug,manager,user,source,sections,onClose,jump }) {
  const t = (cn,en) => zh ? cn : en
  const [list,setList] = useState([])
  const [project,setProject] = useState(null)
  const [title,setTitle] = useState('')
  const [task,setTask] = useState('')
  const [taskId,setTaskId] = useState('')
  const [name,setName] = useState('')
  const [body,setBody] = useState('')
  const [noteId,setNoteId] = useState('')
  const [working,setWorking] = useState(false)
  const [pending,setPending] = useState(false)
  const [error,setError] = useState('')
  const [origin,setOrigin] = useState(source)
  const [compare,setCompare] = useState(0)
  const file = project?.files.find(f => f.name === name)
  const latest = file?.versions.at(-1)
  const notes = sections.flatMap(s => s.resources).filter(r => r.kind === 'note' && !r.art)
  function edit(f) {
    setWorking(Boolean(f)); setName(f?.name || ''); setBody(f?.versions.at(-1).body || ''); setCompare(0)
  }
  async function load(id,action,fields = {}) {
    setPending(true); setError('')
    try {
      let link = {}
      if (['task','write'].includes(action)) {
        if (origin) link.messageId = origin.id
        if (noteId) link = { ...link,noteId,noteVersion:notes.find(n=>n.id===noteId)?.version }
      }
      const result = await groupAction(slug,id ? 'projects/'+id : 'projects',
        action ? { action,revision:project?.revision,...fields,...link } : undefined)
      if (!id && !action) { setList(result.projects); setProject(null) }
      else setProject(result)
      if (!action || action === 'create') { if(action==='create') setTitle(''); setTask(''); setTaskId(''); edit(null); setNoteId('') }
      if (action === 'task') { setTask(''); setOrigin(null) }
      if (action === 'write' || action === 'restore') {
        edit(result.files.find(f => f.name === fields.name)); setOrigin(null)
      }
    } catch (e) {
      setError(e.status === 409 ? t('项目已变化。请先复制草稿，再刷新。','Copy your draft before refreshing the changed project.') : groupError(e,zh?'zh':'en'))
    } finally { setPending(false) }
  }
  useEffect(() => { load() },[slug])
  const act = (action,fields) => load(project?.id,action,fields)
  const link = entry => entry.messageId && <button className="lab-link" onClick={() => { onClose(); jump(entry.messageId) }}>{t('讨论','Discussion')} ↗</button>
  return <Dialog title={project?.title || t('共享项目','Shared projects')} zh={zh} onClose={onClose} wide>
    <fieldset className="group-flow nh-project" disabled={pending}>
      {error && <p role="alert">{error}</p>}
      {origin && <div className="group-context-card">{t('关联讨论','Link discussion')} · {origin.body.slice(0,90)} <button className="lab-link" onClick={() => setOrigin(null)}>{t('取消关联','Unlink')}</button></div>}
      {!project ? <>
        <small>{t('共同领取任务、审阅文件。项目内容仅本组成员可见。','Claim tasks and review files together. Members only.')}</small>
        {list.map(p => <button className="lab-context-choice" key={p.id} onClick={() => load(p.id)}><strong>{p.title}</strong>
          <span>{p.tasks.filter(x => x.state==='done').length}/{p.tasks.length} {t('已完成','done')} · {p.files.length} {t('个文件','files')}</span></button>)}
        <input placeholder={t('新项目名称','New project name')} value={title} maxLength={80} onChange={e => setTitle(e.target.value)}/>
        <button className="lab-button lab-button--dark" disabled={!title.trim()} onClick={() => act('create',{title})}>{t('创建项目','Create project')}</button>
      </> : <>
        <div className="group-actions">
          <button className="lab-link" onClick={() => load()}>← {t('所有项目','Projects')}</button>
          {explore&&<button className="lab-link" onClick={()=>explore('project:'+project.id)}>{t('知识图谱','Knowledge graph')}</button>}
          <button className="lab-link" onClick={() => load(project.id)}>{t('重新载入','Reload')} · r{project.revision}</button>
        </div>
        <details><summary>{t('关联笔记','Reference note')}{noteId ? ' · '+notes.find(n=>n.id===noteId)?.title : ''}</summary>
          <select value={noteId} onChange={e => setNoteId(e.target.value)}><option value="">{t('不关联','None')}</option>
            {notes.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select>
        </details>
        <strong>{t('任务','Tasks')}</strong>
        {project.tasks.map(item => {
          const button = (action,label) => <button className="lab-link" onClick={() => act(action,{taskId:item.id})}>{label}</button>
          const mine = item.assignee?.id === user.id
          return <div key={item.id} className="group-context-card">
            <b>{item.title}</b> · {states[item.state][zh?0:1]} {item.assignee?.name}
            <div className="group-actions">{link(item)}
              {explore&&<button className="lab-link" onClick={()=>explore('task:'+item.id)}>{t('查看关联','Connections')}</button>}
              {item.state==='open' && button('claim',t('领取','Claim'))}
              {item.state==='active' && mine && button('submit',t('提交验收','Request review'))}
              {item.state==='active' && (mine || manager) && button('release',t('释放任务','Release'))}
              {item.state==='review' && manager && <>{button('accept',t('通过','Accept'))}{button('return',t('退回','Return'))}</>}
            </div>
          </div>
        })}
        <div className="nh-row"><input placeholder={t('添加任务','New task')} value={task} maxLength={160} onChange={e => setTask(e.target.value)}/>
        <button className="lab-button" disabled={!task.trim()} onClick={() => act('task',{title:task})}>{t('添加任务','Add task')}</button></div>
        <strong>{t('共享文件','Shared files')}</strong>
        <div className="group-actions">
          {project.files.map(f => <button className="lab-button" key={f.name} onClick={() => edit(f)}>{f.name} · v{f.versions.length}{f.approved === f.versions.length && ' ✓'}</button>)}
          <button className="lab-link" onClick={() => {edit(null);setWorking(true)}}>＋ {t('新文件','New file')}</button>
        </div>
        {(working || !project.files.length) && <>
        {latest && <><small>{latest.author.name} · {new Date(latest.at).toLocaleString()} {link(latest)}
          {explore&&<button className="lab-link" onClick={()=>explore('file:'+project.id+':'+file.name+':'+file.versions.length)}>{t('查看关联','Connections')}</button>}
          {latest.noteVersion && ' · '+(notes.find(n=>n.id===latest.noteId)?.title || t('原笔记','Note'))+' @ '+latest.noteVersion}
          {latest.taskId && ' · '+project.tasks.find(v=>v.id===latest.taskId)?.title}
          {latest.restoredFrom && ' ↩ v'+latest.restoredFrom}</small>
          {file.approved && <small>✓ v{file.approved} · {file.reviewer.name}</small>}
          {manager && file.approved !== file.versions.length && <button className="lab-link" disabled={body !== latest.body} onClick={() => act('approve',{name})}>{t('审核通过当前版本','Approve current version')}</button>}
          {allowPublic && <details className="group-flow">
            <summary>{t('公开作品','Showcase')}</summary>
            <p>{t('任何拿到链接的人都能看到文件名和本版全文。不会附加讨论、作者或历史。新版本会撤下旧链接。','Anyone with the link can read the filename and current text. No discussion, author or history is included. Saving a new version revokes the link.')}</p>
            {file.publication && <input aria-label={t('公开链接','Public URL')} readOnly onFocus={e=>e.target.select()} value={websiteOrigin()+'/showcase/'+slug+'/'+project.id+'/'+file.publication.key}/>}
            {latest.author.id===user.id && !file.consented && <button className="lab-button" disabled={body!==latest.body} onClick={()=>act('consent',{name,confirm:true})}>{t('同意管理员公开此版本','Allow publication of this version')}</button>}
            {!file.consented && <small>{t('等待作者授权','Awaiting author consent')}</small>}
            {manager && file.consented && !file.publication && <button className="lab-button" disabled={body!==latest.body || file.approved!==file.versions.length} onClick={()=>act('publish',{name,confirm:true})}>{t('确认生成公开链接','Publish reviewed version')}</button>}
            {(manager || latest.author.id===user.id) && file.consented && <button className="lab-link" onClick={()=>act('withdraw',{name})}>{t('撤回授权并取消公开','Withdraw and unpublish')}</button>}
          </details>}
          {file.versions.length>1 && <select value={compare} onChange={e=>setCompare(Number(e.target.value))}>
            <option value={0}>{t('对照历史版本','Compare versions')}</option>
            {file.versions.slice(0,-1).map((v,i)=><option key={i} value={i+1}>v{i+1} · {v.author.name} · {new Date(v.at).toLocaleString()}</option>)}
          </select>}
          {compare>0 && <div><pre>{file.versions[compare-1].body}</pre>{manager && <button className="lab-link" onClick={()=>act('restore',{name,version:compare})}>{t('恢复为新版本','Restore as new version')}</button>}</div>}
        </>}
        <select value={taskId} onChange={e=>setTaskId(e.target.value)}><option value="">{t('关联任务（可选）','Link a task (optional)')}</option>
          {project.tasks.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select>
        <input readOnly={!!latest} placeholder="brief.md" maxLength={80} value={name} onChange={e=>{setName(e.target.value);setCompare(0)}}/>
        <textarea rows={4} placeholder={t('粘贴要共享的文本，支持 md / txt / json / html','Paste text to share · md / txt / json / html')} value={body} maxLength={20000} onChange={e=>setBody(e.target.value)}/>
        <small>{t('保存后组员可查看全部历史。请移除密钥和私人信息。','All versions are visible to members. Remove credentials and personal data.')}</small>
        <button className="lab-button lab-button--dark" disabled={!body.trim() || !name.trim() || latest?.body===body} onClick={()=>act('write',{name,body,taskId})}>{t('保存共享版本','Save shared version')}</button></>}
      </>}
    </fieldset>
  </Dialog>
}
