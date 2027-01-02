import { Projects } from './Projects'
import { Automations } from './GroupAutomations'
import { Graph } from './GroupIntelligence'
import { AnswerContext, GroupMemory, Dialog, Digest, Handoff, NoteEditor, ReviewWorks, TemplateExport } from './GroupWorkflows'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CloseIcon, CopyIcon, OpenExternalIcon, PlusIcon, TrashIcon } from '../icons'
import { Topbar } from './LabGroups'
import {
  FIELD_LABELS, groupAction, addResource, addSection, collectMessage, deleteMessage, getGroup, getResource, getShelf, groupError, installGroupSkill,
  joinGroup, leaveGroup, olderMessages, removeMember, removeResource, removeSection, resetInvite, sendMessage, setMemberRole,
  shareExchange, subscribeGroup, updateGroup, updateResource, updateSection,
} from '../lib/groupsClient'
import { encodeSkillUpload, listSkills } from '../lib/skillClient'
import { isDesktop, websiteOrigin } from '../lib/desktop'

const PATHS = {
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  at: 'M16 12a4 4 0 1 1-8 0a4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  reply: 'M10 8l-5 4 5 4M5 12h9a5 5 0 0 1 5 5v1',
  save: 'M6 4h12v17l-6-4-6 4zM12 8v5M9.5 10.5h5',
  share: 'M12 15V4M8 8l4-4 4 4M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6',
  check: 'M5 12.5l4.5 4.5L19 7',
  back: 'M15 6l-6 6 6 6',
  invite: 'M10 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM3 20c1.3-3.3 3.8-5 7-5 1.5 0 2.8.3 4 1M18 14v6M15 17h6',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4',
  up: 'M12 19V5M6 11l6-6 6 6',
}
const Icon = ({ name, size = 16 }) => <svg className="lab-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
const TILE = { link: 'URL', note: 'MD', skill: 'SKILL', qa: 'Q&A' }
const MANAGERS = ['owner', 'admin']
const MEMBERS = ['owner', 'admin', 'member']

// Chinese names show their last character (屿 for 周屿); a name ending in a Latin word shows that word's initial (M for 阿May).
const initials = name => { const value = String(name || '?').trim(); const latin = value.match(/[A-Za-z]+$/); return latin ? latin[0][0].toUpperCase() : [...value].at(-1) }
const tone = id => [...String(id || '')].reduce((sum, char) => sum + char.codePointAt(0), 0) % 6 + 1
function Avatar({ id, name, small }) { return <span className={`lab-avatar lab-avatar--${tone(id)}${small ? ' lab-avatar--sm' : ''}`} aria-hidden="true">{initials(name)}</span> }
function AgentAvatar({ small }) { return <span className={`lab-avatar lab-avatar--agent${small ? ' lab-avatar--sm' : ''}`} aria-hidden="true"><img src="/brand/captain.png" alt="" /></span> }

const dayKey = iso => new Date(iso).toDateString()
function dayLabel(iso, zh) {
  const date = new Date(iso), today = new Date()
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1)
  const text = date.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'long', day: 'numeric', weekday: 'short' })
  if (date.toDateString() === today.toDateString()) return zh ? `今天 · ${text}` : `Today · ${text}`
  if (date.toDateString() === yesterday.toDateString()) return zh ? `昨天 · ${text}` : `Yesterday · ${text}`
  return text
}
const timeOf = (iso, zh) => new Date(iso).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit' })

/* ---------- Message text: paragraphs, lists, **bold**, @mentions and [n] citations ---------- */
const INLINE = /(\[\d{1,2}\]|\*\*[^*\n]+\*\*|@[^\s@，。,.!?！？：:；;、）)]+)/g
function Inline({ text, names, citations, onCite, zh }) {
  return String(text).split(INLINE).map((part, index) => {
    if (!part) return null
    const cite = part.match(/^\[(\d{1,2})\]$/)
    if (cite) {
      const source = citations?.find(item => item.n === Number(cite[1]))
      return source ? <button key={index} type="button" className="lab-cite" onClick={() => onCite?.(source)} aria-label={zh ? `查看依据 ${source.n}：${source.title}` : `Source ${source.n}: ${source.title}`}>{source.n}</button> : null
    }
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('@')) {
      const name = names.find(candidate => part.slice(1).startsWith(candidate))
      if (name) return <React.Fragment key={index}><span className="lab-mention">@{name}</span>{part.slice(name.length + 1)}</React.Fragment>
    }
    return <React.Fragment key={index}>{part}</React.Fragment>
  })
}
function Body({ text, ...inline }) {
  const blocks = []
  let list = null
  for (const line of String(text || '').split('\n')) {
    const ordered = line.match(/^\s*\d+[.、]\s*(.*)$/), bullet = line.match(/^\s*[-•]\s+(.*)$/)
    if (ordered || bullet) {
      const type = ordered ? 'ol' : 'ul'
      if (!list || list.type !== type) { list = { type, items: [] }; blocks.push(list) }
      list.items.push((ordered || bullet)[1])
      continue
    }
    list = null
    if (line.trim()) blocks.push({ type: 'p', text: line })
  }
  return blocks.map((block, index) => (block.type === 'p'
    ? <p key={index}><Inline text={block.text} {...inline} /></p>
    : React.createElement(block.type, { key: index }, block.items.map((item, itemIndex) => <li key={itemIndex}><Inline text={item} {...inline} /></li>))))
}

export default function LabGroupRoom({ onWork, slug, invite, language, zh, user, workspace, navigate, onLogin, isSidebarOpen, onToggleSidebar }) {
  const [data, setData] = useState(null)
  const [messages, setMessages] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [progress, setProgress] = useState({})
  const [pane, setPane] = useState('chat')
  const [root,setRoot]=useState('')
  const [projectRef,setProjectRef]=useState(null)
  function explore(id='') { setRoot(id);setModal('graph') }
  const [draft, setDraft] = useState('')
  const [privateMode, setPrivateMode] = useState(false)
  const [replyTo, changeReply] = useState(null)
  const [refs,setRefs] = useState([])
  const [origin,setOrigin] = useState(null)
  function setReplyTo(item) { changeReply(item); setRefs([]) }
  const [mention, setMention] = useState(null)
  const [clarify, setClarify] = useState(null)
  const [evidence, setEvidence] = useState(null)
  const [excerpt, setExcerpt] = useState(null)
  const [historic, setHistoric] = useState(false)
  const [drawer, setDrawer] = useState(null)
  const [modal, setModal] = useState(() => new URLSearchParams(location.search).get('automations')==='1'?'automations':null)
  const [toast, setToast] = useState('')
  const [sending, setSending] = useState(false)
  const [flash, setFlash] = useState(null)
  const [olderLoading, setOlderLoading] = useState(false)
  const cursor = useRef(0)
  const listRef = useRef(null)
  const stick = useRef(true)
  const inputRef = useRef(null)
  const toastTimer = useRef(null)

  const showToast = useCallback(text => {
    setToast(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3600)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const upsert = useCallback(message => {
    if (message.rev) cursor.current = Math.max(cursor.current, message.rev)
    if (message.deleted) { setMessages(list => list.filter(item => item.id !== message.id)); return }
    // An instant reply can arrive via SSE before the POST's streaming stub.
    setMessages(list => {
      if (list.some(item => item.id === message.id && item.rev >= message.rev)) return list
      return [...list.filter(item => item.id !== message.id), message].sort((a, b) => a.seq - b.seq)
    })
    if (message.status !== 'streaming') setProgress(current => { if (!(message.id in current)) return current; const next = { ...current }; delete next[message.id]; return next })
  }, [])

  const load = useCallback(async signal => {
    const next = await getGroup(slug, { invite, signal })
    if (signal?.aborted) return
    cursor.current = next.cursor
    setData(next)
    setMessages(next.messages || [])
    setHasMore(Boolean(next.hasMore))
    setLoadError('')
  }, [slug, invite])
  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).catch(error => { if (!controller.signal.aborted) setLoadError(groupError(error, language)) })
    return () => controller.abort()
  }, [load, language])

  const refreshShelf = useCallback(() => {
    getShelf(slug).then(result => setData(current => (current ? { ...current, sections: result.sections } : current))).catch(() => {})
  }, [slug])
  const refreshGroup = useCallback(() => {
    getGroup(slug, { invite }).then(next => setData(current => (current ? { ...next, messages: undefined } : current))).catch(() => {})
  }, [slug, invite])

  const role = data?.role
  const streamKey = data && user && !['visitor', 'invited'].includes(role) ? `${data.group.id}:${role}` : ''
  useEffect(() => {
    if (!streamKey) return undefined
    return subscribeGroup(slug, cursor.current, event => {
      if (event.type === 'message') upsert(event.message)
      else if (event.type === 'message.removed') upsert({ id: event.id, rev: event.rev, deleted: true })
      else if (event.type === 'agent.progress') setProgress(current => ({ ...current, [event.id]: event.body }))
      else if (event.type === 'shelf') refreshShelf()
      else if (event.type === 'group') refreshGroup()
    })
  }, [streamKey, slug, upsert, refreshShelf, refreshGroup])

  // Follow the conversation while the reader is at the bottom; leave them alone when they scroll up.
  useEffect(() => {
    const list = listRef.current
    if (list && stick.current) list.scrollTop = list.scrollHeight
  }, [messages, progress, pane])
  useEffect(() => {
    if (!flash) return undefined
    document.querySelector(`[data-message="${flash}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const timer = setTimeout(() => setFlash(null), 2400)
    return () => clearTimeout(timer)
  }, [flash])
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`
  }, [draft])

  const group = data?.group
  const members = useMemo(() => data?.members || [], [data])
  const names = useMemo(() => (group ? [group.agentName,...(group.specialists || []).map(a=>a.name), ...members.map(member => member.name)].filter(Boolean).sort((a, b) => b.length - a.length) : []), [group, members])
  const canTalk = Boolean(user) && MEMBERS.includes(role) && group?.status === 'active'
  const manager = MEMBERS.includes(role) && MANAGERS.includes(role)
  const canEditShelf = manager && ['active', 'pending', 'rejected'].includes(group?.status)

  const run = useCallback(async (action, success) => {
    try {
      const result = await action()
      if (success) showToast(typeof success === 'function' ? success(result) : success)
      return result
    } catch (error) {
      showToast(groupError(error, language))
      return null
    }
  }, [language, showToast])

  const jump = async id => {
    setDrawer(null)
    setModal(null)
    const result = await run(() => groupAction(slug, 'context/' + encodeURIComponent(id)))
    if (!result) return
    stick.current = false
    setPane('chat')
    setMessages(result.messages)
    setHasMore(result.hasMore)
    setHistoric(true)
    setFlash(id)
  }
  const take = source => { setDrawer(null); setExcerpt(source) }
  const openCitation = source => { setDrawer({ id: source.resourceId, cite: source }); }
  const join = () => run(async () => { await joinGroup(slug, invite); await load() }, zh ? '已加入小组' : 'You joined the group')

  /* ---------- Composer ---------- */
  const candidates = useMemo(() => {
    if (!mention || !group) return []
    const query = mention.query.toLowerCase()
    return [{ key: 'agent', name: group.agentName, agent: true },
      ...(!draft.slice(0,mention.start ?? draft.lastIndexOf('@')).trim() ? (group.specialists || []).map(a=>({key:'assistant:'+a.name,name:a.name,agent:true,job:zh?a.zh:a.en})) : []),
      ...members.filter(member => member.id !== user?.id).map(member => ({ key: member.id, name: member.name, role: member.role }))]
      .filter(item => item.name.toLowerCase().includes(query)).slice(0, 8)
  }, [mention, group, members, user,draft,zh])
  const updateMention = (value, caret) => {
    const match = privateMode ? null : value.slice(0, caret).match(/@([^\s@]*)$/)
    setMention(match ? { query: match[1], index: 0 } : null)
  }
  const pick = name => {
    const input = inputRef.current
    const caret = input?.selectionStart ?? draft.length
    const before = draft.slice(0, caret).replace(/@([^\s@]*)$/, `@${name} `)
    const next = before + draft.slice(caret)
    setDraft(next)
    setMention(null)
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(before.length, before.length) })
  }
  const insertAgent = () => {
    if (!group) return
    const prefix = draft && !/\s$/.test(draft) ? `${draft} ` : draft
    setDraft(`${prefix}@${group.agentName} `)
    requestAnimationFrame(() => inputRef.current?.focus())
  }
  const submit = async (standalone = false, overrides = []) => {
    const body = draft.trim()
    if (!body || sending || !group) return
    const mentions = []
    if (body.includes(`@${group.agentName}`)) mentions.push('agent')
    for (const member of members) if (member.id !== user?.id && body.includes(`@${member.name}`)) mentions.push(member.id)
    setSending(true)
    try {
      const result = await sendMessage(slug, { body, mentions,projectId:projectRef?.id.slice(8), private: privateMode, standalone, overrides, references:refs.map(r=>r.id), ...(replyTo ? { replyTo: replyTo.id } : {}) })
      if (result.clarification) {
        setClarify({...result.clarification,standalone})
        return
      }
      stick.current = true
      upsert(result.message)
      if (result.answer) upsert(result.answer)
      setDraft(''); setProjectRef(null); setReplyTo(null); setMention(null)
    } catch (error) {
      showToast(groupError(error, language))
    } finally {
      setSending(false)
    }
  }
  const onKeyDown = event => {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229
    if (mention && candidates.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMention(current => ({ ...current, index: (current.index + (event.key === 'ArrowDown' ? 1 : candidates.length - 1)) % candidates.length })); return }
      if ((event.key === 'Enter' || event.key === 'Tab') && !composing) { event.preventDefault(); pick(candidates[mention.index].name); return }
      if (event.key === 'Escape') { setMention(null); return }
    }
    if (event.key === 'Enter' && !event.shiftKey && !composing) { event.preventDefault(); submit() }
  }

  const loadOlder = async () => {
    if (olderLoading || !messages.length) return
    const list = listRef.current
    const height = list?.scrollHeight || 0
    setOlderLoading(true)
    try {
      const page = await olderMessages(slug, messages[0].seq)
      stick.current = false
      setMessages(current => [...page.messages.filter(item => !current.some(existing => existing.id === item.id)), ...current])
      setHasMore(page.hasMore)
      requestAnimationFrame(() => { if (list) list.scrollTop = list.scrollHeight - height })
    } catch (error) { showToast(groupError(error, language)) } finally { setOlderLoading(false) }
  }

  if (loadError) {
    return (
      <div className="lab-groups">
        {workspace && <Topbar zh={zh} isSidebarOpen={isSidebarOpen} onToggleSidebar={onToggleSidebar}><button type="button" className="lab-link" onClick={() => navigate('/groups')}>{zh ? '兴趣小组' : 'Interest Groups'}</button></Topbar>}
        <div className="lab-groups__scroll"><div className="lab-groups__missing"><strong>{zh ? '找不到这个小组' : 'Group not found'}</strong><p>{loadError}</p>{!user && <button type="button" className="lab-button" onClick={onLogin}>{zh ? '登录后再试' : 'Log in and try again'}</button>}<button type="button" className="lab-button lab-button--dark" onClick={() => navigate('/groups')}>{zh ? '回到走廊' : 'Back to the corridor'}</button></div></div>
      </div>
    )
  }
  if (!data) return <div className="lab-groups"><div className="lab-groups__status" role="status">{zh ? '正在打开教室…' : 'Opening the room…'}</div></div>

  const resourceCount = data.sections.reduce((sum, section) => sum + section.resources.length, 0)
  const labels = FIELD_LABELS[zh ? 'zh' : 'en']

  /* ---------- Header ---------- */
  const actions = role === 'owner'
    ? <><button type="button" className="lab-button" onClick={() => setModal('invite')}><Icon name="invite" />{zh ? '邀请' : 'Invite'}</button><button type="button" className="lab-button" onClick={() => setModal('settings')}><Icon name="sliders" />{zh ? '小组设置' : 'Settings'}</button></>
    : MEMBERS.includes(role) ? <button type="button" className="lab-joined" onClick={() => setModal('members')}><Icon name="check" />{zh ? '已加入' : 'Joined'}</button>
      : role === 'guest' && group.status === 'active' ? <button type="button" className="lab-button lab-button--dark" onClick={join}>{zh ? '加入小组' : 'Join'}</button>
        : role === 'invited' ? <button type="button" className="lab-button lab-button--dark" onClick={join}>{zh ? '接受邀请并加入' : 'Accept and join'}</button>
          : role === 'visitor' ? <button type="button" className="lab-button lab-button--dark" onClick={onLogin}>{zh ? '注册加入' : 'Sign up to join'}</button> : null
  const notice = group.status === 'pending' ? (zh ? '申请审核中。可以先整理资料架，审核通过后小组会出现在走廊里。' : 'In review. You can set up the shelf; the group appears in the corridor once approved.')
    : group.status === 'rejected' ? `${zh ? '申请未通过' : 'Not approved'}${group.reviewNote ? `：${group.reviewNote}` : ''}`
      : group.status === 'archived' ? `${zh ? '这个小组已被管理员下架，内容只读。' : 'An admin closed this group. It is read-only.'}${group.reviewNote && MANAGERS.includes(role) ? ` ${zh ? '原因：' : 'Reason: '}${group.reviewNote}` : ''}` : ''

  /* ---------- Conversation items ---------- */
  const items = []
  let lastDay = ''
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    const day = dayKey(message.createdAt)
    if (day !== lastDay) { items.push({ kind: 'day', key: `day-${day}`, label: dayLabel(message.createdAt, zh) }); lastDay = day }
    if (message.private) {
      const exchange = [message]
      while (messages[index + 1]?.private && messages[index + 1].pairId === message.pairId) exchange.push(messages[++index])
      items.push({ kind: 'private', key: `private-${message.pairId}`, pairId: message.pairId, messages: exchange })
    } else items.push({ kind: 'message', key: message.id, message })
  }
  const byId = new Map(messages.map(message => [message.id, message]))
  const inline = { names, citations: [], onCite: openCitation, zh }

  const renderMessage = message => {
    if (message.kind === 'system') return <div key={message.id} className="lab-system"><span>{zh ? message.body : message.body.replace(/加入了小组$/, ' joined the group').replace(/^小组通过审核，已上线$/, 'Group approved and live')}</span></div>
    const agent = message.kind === 'agent'
    const mine = message.author?.id === user?.id
    const streaming = message.status === 'streaming'
    const quoted = message.replyTo && byId.get(message.replyTo)
    const live = group.status === 'active'
    const tools = []
    if (canTalk && live && !message.private && !streaming && message.status !== 'failed') {
      if (group.features?.extract && message.kind==='user') tools.push(<button key="suggest" className="lab-act" onClick={()=>{
        const source=[message,replyTo,...refs].filter(m=>m?.kind==='user'&&!m.private)
        const ids=[...new Set(source.map(m=>m.id))].slice(0,4)
        if(window.confirm(zh?'将这 '+ids.length+' 条公开发言发送给聊天模型提炼，交由小组管理员审核？':'Send '+ids.length+' public message(s) to the chat model for review by group managers?'))
          run(()=>groupAction(slug,'intelligence',{action:'suggest',ids}),zh?'已提交提炼':'Extraction queued')
      }}>{zh?'提炼记忆':'Suggest memory'}</button>)
      tools.push(<button key="project"  className="lab-act" onClick={() => {setOrigin(message); setModal('projects')}}>{zh ? '关联项目' : 'Link project'}</button>)
      if (replyTo && replyTo.id !== message.id && refs.length < 3 && !refs.some(r=>r.id===message.id)) {
        tools.push(<button key="ref" className="lab-act" onClick={()=>setRefs([...refs,message])}>{zh ? '加入参考' : 'Add reference'}</button>)
      }
    }
    if (canTalk && live && !message.private && !streaming) tools.push(<button key="reply" type="button" className="lab-act" onClick={() => { setReplyTo(message); setPrivateMode(false); inputRef.current?.focus() }}><Icon name="reply" size={14} />{zh ? '回复' : 'Reply'}</button>)
    if (manager && live && !message.private && !streaming && message.status !== 'failed') tools.push(message.savedResourceId
      ? <span key="saved" className="lab-act lab-act--done"><Icon name="check" size={14} />{zh ? '已在资料架' : 'On the shelf'}</span>
      : <button key="save" type="button" className="lab-act" onClick={() => run(() => collectMessage(slug, message.id), zh ? '已收进资料架的「精选问答」' : 'Saved to the shelf')}><Icon name="save" size={14} />{zh ? '收进资料' : 'Save to shelf'}</button>)
    if (!streaming && (mine || (agent && message.private) || manager || data.staff)) tools.push(<button key="delete" type="button" className="lab-act lab-act--quiet" aria-label={zh ? '删除这条消息' : 'Delete message'} onClick={() => run(() => deleteMessage(slug, message.id), zh ? '已删除' : 'Deleted')}><TrashIcon size={14} /></button>)
    const text = streaming ? progress[message.id] || '' : message.body
    return (
      <div key={message.id} data-message={message.id} className={`lab-message${agent ? ' lab-message--agent' : ''}${flash === message.id ? ' is-flash' : ''}`}>
        {agent ? <AgentAvatar /> : <Avatar id={message.author?.id} name={message.author?.name} />}
        <div className="lab-message__main">
          <div className="lab-message__head">
            <span className="lab-message__name">{agent ? message.agentName || group.agentName : message.author?.name}</span>
            {agent && <span className="lab-ai">AI</span>}
            <time className="lab-message__time" dateTime={message.createdAt}>{timeOf(message.createdAt, zh)}</time>
          </div>
          {quoted && <button type="button" className="lab-quote" onClick={() => setFlash(quoted.id)}><Icon name="reply" size={13} /><span>{zh ? '回复 ' : 'Reply to '}{quoted.kind === 'agent' ? quoted.agentName || group.agentName : quoted.author?.name}：{quoted.body.replace(/\s+/g, ' ')}</span></button>}
          {agent ? (
            <div className={`lab-answer${message.status === 'failed' ? ' is-failed' : ''}`}>
              {streaming && !text ? <div className="lab-thinking"><span className="lab-dots" aria-hidden="true"><i /><i /><i /></span>{zh ? '正在检索资料架…' : 'Searching the shelf…'}</div>
                : <div className="lab-message__body"><Body text={text} {...inline} citations={streaming ? [] : message.citations} /></div>}
              {message.status === 'done' && (
                <>
                  {message.citations.length ? (
                    <div className="lab-sources"><span className="lab-sources__label">{zh ? '依据' : 'Sources'}</span>
                      {message.citations.map(source => <button key={source.n} type="button" className="lab-source" onClick={() => openCitation(source)}><span className="lab-source__n">{source.n}</span><span className={`lab-tile lab-tile--xs${source.kind === 'skill' ? ' lab-tile--skill' : ''}`} aria-hidden="true">{TILE[source.kind]}</span><span className="lab-source__title">{source.title}</span></button>)}
                    </div>
                  ) : <div className="lab-sources"><span className="lab-sources__label">{zh ? '这条回答没有标注资料引用。' : 'No shelf citations in this answer.'}</span></div>}
                  <div className="lab-answer__foot">{canTalk && <button className="lab-link" onClick={() => setEvidence(message)}>{zh ? '回答上下文' : 'Answer context'}</button>}<span>{message.citations.length ? (zh ? '基于资料架回答' : 'Grounded in the shelf') : (zh ? '未标注引用' : 'No citations')}</span>{message.totalTokens ? <span>{zh ? `消耗提问者 ${message.totalTokens.toLocaleString('en-US')} tokens` : `${message.totalTokens.toLocaleString('en-US')} tokens from the asker`}</span> : null}</div>
                  {onWork && user && <button className="lab-link lab-handoff" onClick={() => take(message)}>{zh ? '带到工作台 →' : 'Continue in workspace →'}</button>}
                </>
              )}
            </div>
          ) : <div className="lab-message__body"><Body text={message.body} {...inline} /></div>}
        </div>
        {tools.length > 0 && <div className="lab-message__tools">{tools}</div>}
      </div>
    )
  }

  /* ---------- Shelf ---------- */
  const shelf = (
    <aside className="lab-shelf" aria-label={zh ? '资料架' : 'Shelf'}>
      <div className="lab-shelf__head">
        <h2>{zh ? '资料架' : 'Shelf'}<span className="lab-count">{resourceCount}</span></h2>
        {canEditShelf && resourceCount > 0 && <button type="button" className="lab-button lab-button--sm" onClick={() => setModal('add')}><PlusIcon size={14} />{zh ? '添加' : 'Add'}</button>}
      </div>
      {role === 'visitor' && resourceCount > (data.preview?.resources || 3) && <p className="lab-shelf__note"><Icon name="lock" size={14} />{zh ? `未登录可以打开前 ${data.preview?.resources || 3} 份资料。` : `Visitors can open the first ${data.preview?.resources || 3}.`}<button type="button" className="lab-link" onClick={onLogin}>{zh ? '注册后查看全部' : 'Sign up to see all'}</button></p>}
      {role === 'invited' ? <p className="lab-shelf__note">{zh ? '加入后可以看到资料架。' : 'Join to see the shelf.'}</p>
        : !resourceCount ? (
          <div className="lab-shelf__empty"><strong>{zh ? '资料架还是空的' : 'The shelf is empty'}</strong><p>{zh ? `添加第一份资料后，${group.agentName}就能基于它回答问题，并标出处。` : `Add the first resource and ${group.agentName} will answer from it, with sources.`}</p>{canEditShelf && <button type="button" className="lab-button lab-button--dark lab-button--sm" onClick={() => setModal('add')}><PlusIcon size={14} />{zh ? '添加资料' : 'Add a resource'}</button>}</div>
        ) : data.sections.filter(section => canEditShelf || section.resources.length).map(section => (
          <ShelfSection key={section.id} section={section} zh={zh} canEdit={canEditShelf} openId={drawer?.id} onOpen={resource => (resource.locked ? onLogin() : setDrawer({ id: resource.id }))}
            onRename={title => run(() => updateSection(slug, section.id, { title }), zh ? '已改名' : 'Renamed')}
            onRemove={() => run(() => removeSection(slug, section.id), zh ? '已删除分组' : 'Section removed')} />
        ))}
      {canEditShelf && resourceCount > 0 && <NewSection zh={zh} onAdd={title => run(() => addSection(slug, title), zh ? '已新建分组' : 'Section added')} />}
    </aside>
  )

  /* ---------- Composer ---------- */
  let composer
  if (canTalk) {
    composer = (
      <div className="lab-composer-wrap">
        {mention && candidates.length > 0 && (
          <div className="lab-mentions" role="listbox" aria-label={zh ? '提及' : 'Mention'}>
            {candidates.map((item, index) => (
              <button key={item.key} type="button" role="option" aria-selected={index === mention.index} onMouseDown={event => event.preventDefault()} onClick={() => pick(item.name)}>
                {item.agent ? <AgentAvatar small /> : <Avatar id={item.key} name={item.name} small />}
                <span className="lab-mentions__text"><strong>{item.name}</strong><span>{item.agent ? item.job || (zh ? '基于资料架回答' : 'Answers from the shelf') : item.role === 'owner' ? (zh ? '创建者' : 'Owner') : item.role === 'admin' ? (zh ? '管理员' : 'Admin') : (zh ? '成员' : 'Member')}</span></span>
                {item.agent && <span className="lab-ai">AI</span>}
              </button>
            ))}
          </div>
        )}
        <div className={`lab-composer${privateMode ? ' is-private' : ''}`}>
          {privateMode && <div className="lab-composer__note"><Icon name="lock" size={14} /><span>{zh ? `私下问${group.agentName}：问题和回答只有你能看到，之后可以分享到小组。` : `Ask ${group.agentName} privately. Only you see this until you share it.`}</span></div>}
          {projectRef&&<div className="lab-composer__note">{zh?'关联项目':'Project'} · {projectRef.label}<button className="lab-x" onClick={()=>setProjectRef(null)}>×</button></div>}
          {refs.map(r => <div key={r.id} className="lab-composer__note">
            <span className="lab-composer__quote">{zh ? '参考' : 'Reference'} · {r.body.slice(0,72)}</span>
            <button className="lab-x" onClick={()=>setRefs(refs.filter(x=>x!==r))}>×</button>
          </div>)}
          {replyTo && <div className="lab-composer__note"><Icon name="reply" size={14} /><span className="lab-composer__quote">{zh ? '回复 ' : 'Reply to '}{replyTo.kind === 'agent' ? replyTo.agentName || group.agentName : replyTo.author?.name}：{replyTo.body.replace(/\s+/g, ' ')}</span><button type="button" className="lab-x" onClick={() => setReplyTo(null)} aria-label={zh ? '取消回复' : 'Cancel reply'}><CloseIcon size={14} /></button></div>}
          <textarea ref={inputRef} rows={1} value={draft} maxLength={4000} aria-label={zh ? '消息' : 'Message'}
            placeholder={privateMode ? (zh ? `问${group.agentName}一个问题` : `Ask ${group.agentName}`) : (zh ? `发消息，输入 @ 可以提问${group.agentName}` : `Message the group. Type @ to ask ${group.agentName}`)}
            onChange={event => { setDraft(event.target.value); updateMention(event.target.value, event.target.selectionStart) }}
            onKeyDown={onKeyDown} onBlur={() => setTimeout(() => setMention(null), 120)} />
          <div className="lab-composer__bar">
            <button type="button" className="lab-tool" onClick={insertAgent} disabled={privateMode}><Icon name="at" />{zh ? `提问${group.agentName}` : `Ask ${group.agentName}`}</button>
            <button type="button" className="lab-tool" aria-pressed={privateMode} onClick={() => { setPrivateMode(value => !value); setReplyTo(null); setMention(null) }}><Icon name="lock" size={15} />{zh ? '私下问' : 'Ask privately'}</button>
            <span className="lab-composer__hint">{zh ? 'Enter 发送，Shift + Enter 换行' : 'Enter to send · Shift + Enter for a new line'}</span>
            <button type="button" className="lab-send" onClick={() => submit()} disabled={!draft.trim() || sending} aria-label={zh ? '发送' : 'Send'}><Icon name="up" size={18} /></button>
          </div>
        </div>
      </div>
    )
  } else if (role === 'visitor') {
    composer = <div className="lab-composer-wrap"><div className="lab-callout"><div><strong>{zh ? '注册后加入讨论' : 'Sign up to join the conversation'}</strong><p>{zh ? `可以看全部资料和对话，也可以向${group.agentName}提问。` : `See every resource and message, and ask ${group.agentName}.`}</p></div><button type="button" className="lab-button lab-button--dark" onClick={onLogin}>{zh ? '注册或登录' : 'Sign up or log in'}</button></div></div>
  } else if ((role === 'guest' || role === 'invited') && group.status === 'active') {
    composer = <div className="lab-composer-wrap"><div className="lab-callout"><div><strong>{zh ? '加入小组后可以发言' : 'Join to post'}</strong><p>{zh ? `也可以向${group.agentName}提问，或者私下问。` : `You can also ask ${group.agentName}, in public or privately.`}</p></div><button type="button" className="lab-button lab-button--dark" onClick={join}>{zh ? '加入小组' : 'Join'}</button></div></div>
  } else {
    composer = <div className="lab-composer-wrap"><div className="lab-callout lab-callout--quiet"><Icon name="lock" /><span>{group.status === 'active' ? '' : (zh ? '小组现在不能发言。' : 'Posting is closed for now.')}</span></div></div>
  }

  return (
    <div className={`lab-groups lab-room-page${workspace ? '' : ' lab-groups--public'}`}>
      {workspace && (
        <Topbar zh={zh} isSidebarOpen={isSidebarOpen} onToggleSidebar={onToggleSidebar}>
          <button type="button" className="lab-link" onClick={() => navigate('/groups')}>{zh ? '兴趣小组' : 'Interest Groups'}</button><span aria-hidden="true">/</span>
          <span className="lab-groups__crumb-current">{group.name}</span>
        </Topbar>
      )}
      <header className="lab-room-head">
        {!workspace && <button type="button" className="lab-back" onClick={() => navigate('/groups')}><Icon name="back" />{zh ? '回到走廊' : 'Back to the corridor'}</button>}
        <div className="lab-room-head__row">
          <div className="lab-room-head__title">
            <span className="lab-room-head__plate" aria-hidden="true">{group.room || [...group.name][0]}</span>
            <div className="lab-room-head__text">
              <h1>{group.name}</h1>
              <p>{group.description}</p>
              <div className="lab-room-head__meta">
                {!group.tags.includes(labels[group.field]) && <span className="lab-tag lab-tag--field">{labels[group.field]}</span>}
                {group.tags.map(tag => <span key={tag} className="lab-tag">{tag}</span>)}
                <span className="lab-room-head__by">{group.visibility === 'public' ? (zh ? '公开' : 'Public') : (zh ? '私密' : 'Private')} · {zh ? '创建者 ' : 'by '}{group.owner.name}</span>
              </div>
            </div>
          </div>
          <div className="lab-room-head__side">
            <button type="button" className="lab-stack" onClick={() => MEMBERS.includes(role) && setModal('members')} disabled={!MEMBERS.includes(role)} aria-label={zh ? `${group.members} 位成员` : `${group.members} members`}>
              {members.slice(0, 4).map(member => <Avatar key={member.id} id={member.id} name={member.name} small />)}
              <span>{zh ? `${group.members} 位成员` : `${group.members} members`}</span>
            </button>
            <div className="lab-room-head__actions">
              {canTalk && <button className="lab-button" onClick={() => {setOrigin(null);setModal('projects')}}>{zh ? '共享项目' : 'Projects'}</button>}
              {canTalk && <button className="lab-button" onClick={() => setModal('memory')}>{zh ? '小组记忆' : 'Group memory'}</button>}
              {canTalk && group.features?.graph && <button className="lab-button" onClick={()=>explore()}>{zh?'知识图谱':'Knowledge graph'}</button>}
              {canTalk && <button className="lab-button" onClick={() => setModal('digest')}>{zh ? '小组简报' : 'Digest'}</button>}
              {canTalk && role==='owner' && <button className="lab-button" onClick={()=>setModal('automations')}>{zh?'自动化':'Automations'}</button>}
              {canTalk && manager && <button className="lab-button" onClick={() => setModal('review')}>{zh ? '投稿' : 'Submissions'}</button>}
              {role === 'owner' && <button className="lab-button" onClick={() => setModal('template')}>{zh ? '导出模板' : 'Export template'}</button>}
              {actions}
            </div>
          </div>
        </div>
        {notice && <p className="lab-notice">{notice}{group.status === 'rejected' && role === 'owner' && <button type="button" className="lab-link" onClick={() => navigate(`/groups/new?resubmit=${encodeURIComponent(group.slug)}`)}>{zh ? '修改后重新提交' : 'Edit and resubmit'}</button>}</p>}
      </header>
      <div className="lab-room-tabs" role="tablist" aria-label={zh ? '教室内容' : 'Room'}>
        <button type="button" role="tab" aria-selected={pane === 'chat'} onClick={() => setPane('chat')}>{zh ? '对话' : 'Conversation'}</button>
        <button type="button" role="tab" aria-selected={pane === 'shelf'} onClick={() => setPane('shelf')}>{zh ? '资料架' : 'Shelf'}<span className="lab-count">{resourceCount}</span></button>
      </div>
      <div className="lab-room-body" data-pane={pane}>
        {shelf}
        <section className="lab-chat" aria-label={zh ? '对话' : 'Conversation'}>
          <div className="lab-chat__list" ref={listRef} onScroll={event => { const list = event.currentTarget; stick.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80 }}>
            {role === 'visitor' && data.preview && data.preview.messages > messages.length && <div className="lab-gate"><Icon name="lock" /><span>{zh ? `未登录可以看最近 ${data.preview.limit} 条对话。这个小组共有 ${data.preview.messages} 条，注册后查看全部。` : `Visitors see the latest ${data.preview.limit}. This group has ${data.preview.messages}; sign up to read them all.`}</span><button type="button" className="lab-button lab-button--sm" onClick={onLogin}>{zh ? '注册查看' : 'Sign up'}</button></div>}
            {role === 'invited' && <div className="lab-gate"><span>{zh ? `你收到了加入「${group.name}」的邀请。加入后可以看到对话和资料架。` : `You are invited to ${group.name}. Join to see the conversation and shelf.`}</span></div>}
            {hasMore && <button type="button" className="lab-older" onClick={loadOlder} disabled={olderLoading}>{olderLoading ? (zh ? '正在加载…' : 'Loading…') : (zh ? '加载更早的消息' : 'Load earlier messages')}</button>}
            {!messages.length && role !== 'invited' && <p className="lab-chat__empty">{zh ? `还没有人说话。发第一条消息，或者 @${group.agentName} 问个问题。` : `No messages yet. Say hello or ask @${group.agentName}.`}</p>}
            {items.map(item => {
              if (item.kind === 'day') return <div key={item.key} className="lab-day"><span>{item.label}</span></div>
              if (item.kind === 'message') return renderMessage(item.message)
              const done = item.messages.some(message => message.kind === 'agent' && message.status !== 'streaming')
              return (
                <div key={item.key} className="lab-private">
                  <div className="lab-private__label"><span><Icon name="lock" size={13} />{zh ? '私下问 · 只有你能看到' : 'Private · only you can see this'}</span>
                    {done && group.status === 'active' && <button type="button" className="lab-act" onClick={() => run(() => shareExchange(slug, item.pairId), zh ? '已分享到小组，所有成员都能看到' : 'Shared with the group')}><Icon name="share" size={14} />{zh ? '分享到小组' : 'Share with the group'}</button>}
                  </div>
                  {item.messages.map(renderMessage)}
                </div>
              )
            })}
          </div>
          {historic && <button className="lab-link" onClick={async () => {
            stick.current = true
            await run(load)
            setHistoric(false)
            if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
          }}>{zh ? '回到最新消息 ↓' : 'Back to latest ↓'}</button>}
          {composer}
        </section>
      </div>
      {modal==='automations' && canTalk && role==='owner' && <Automations key={slug} {...{slug,zh,jump}} pro={user.plan==='pro'} onClose={()=>setModal(null)}/>}
      {modal === 'projects' && <Projects explore={group.features?.graph?explore:null} allowPublic={group.visibility==='public'} key={slug} slug={slug} manager={manager} user={user} sections={data.sections} source={origin} zh={zh} onClose={()=>setModal(null)} jump={jump} />}
      {modal === 'memory' && <GroupMemory owner={role==='owner'} features={group.features} explore={explore} jump={jump} slug={slug} zh={zh} manager={manager} sections={data.sections} onClose={() => setModal(null)} />}
      {modal==='graph'&&<Graph {...{root,slug,zh,jump}} onClose={()=>setModal(null)}
        open={({id})=>{setModal(null);setDrawer({id})}}
        ask={node=>{setProjectRef(node);setModal(null);if(!draft.includes('@'+group.agentName))insertAgent()}}/>}
      {evidence && <AnswerContext slug={slug} zh={zh} message={evidence} onClose={() => setEvidence(null)}
        jump={id => { setEvidence(null); jump(id) }}
        open={item => { setEvidence(null); openCitation({ ...item, resourceId: item.id }) }}
        onTake={onWork && (source => { setEvidence(null); take(source) })} />}
      {clarify?.conflicts && <Dialog title={zh?'与小组记忆有差异':'Check group decisions'} zh={zh} onClose={()=>setClarify(null)}>
        <p>{zh?'发送前请核对以下约定。本次例外不会更改小组记忆。':'Review these rules first. A one-time exception leaves group memory unchanged.'}</p>
        {clarify.conflicts.map(c=><div key={c.id}><strong>{c.title}</strong><p>{c.body}</p></div>)}
        <div className="group-actions">
          <button className="lab-button" onClick={()=>setClarify(null)}>{zh?'修改问题':'Edit question'}</button>
          <button className="lab-button lab-button--dark" onClick={()=>{
            setClarify(null);submit(!replyTo && clarify.standalone,clarify.conflicts.map(({id,version})=>({id,version})))
          }}>{zh?'仅本次例外':'Override once'}</button>
        </div>
      </Dialog>}
      {clarify?.choices && <Dialog title={zh ? '你指的是哪条消息？' : 'Which message do you mean?'} zh={zh} onClose={() => setClarify(null)}>
        <p>{zh ? '问题尚未发送。先选主要对象，再用其他公开消息的「加入参考」补充最多三条。' : 'Your draft has not been sent. Pick the main message, then use Add reference on up to three others.'}</p>
        <div className="group-flow">
          {clarify.choices.map(item => <button key={item.id} className="lab-context-choice" onClick={() => {
            setReplyTo(item); setClarify(null); inputRef.current?.focus()
          }}><strong>{item.author.name}</strong><span>{item.body}</span></button>)}
          <div className="group-actions">
            <button className="lab-button" onClick={() => { setClarify(null); inputRef.current?.focus() }}>{zh ? '补充说明' : 'Edit question'}</button>
            <button className="lab-button" onClick={() => { setClarify(null); submit(true) }}>{zh ? '不带历史消息发送' : 'Send without history'}</button>
          </div>
        </div>
      </Dialog>}
      {excerpt && <Handoff zh={zh} group={group} source={excerpt} onClose={() => setExcerpt(null)} pro={user.plan === 'pro'} onWork={onWork} />}
      {modal === 'digest' && <Digest zh={zh} slug={slug} onClose={() => setModal(null)} jump={jump} open={id => { setModal(null); setDrawer({ id }) }} />}
      {modal === 'review' && <ReviewWorks zh={zh} slug={slug} onClose={() => setModal(null)} />}
      {modal === 'template' && <TemplateExport zh={zh} slug={slug} user={user} sections={data.sections} onClose={() => setModal(null)} />}
      {drawer && <ResourceDrawer onTake={user && onWork ? take : null} key={drawer.id + (drawer.cite?.version || '')} slug={slug} drawer={drawer} group={group} data={data} zh={zh} language={language} canEdit={canEditShelf} onClose={() => setDrawer(null)} onLogin={onLogin} onJump={jump} onCite={source => setDrawer({ id: source.resourceId, cite: source })} run={run} names={names} />}
      {modal === 'add' && <AddResource slug={slug} sections={data.sections} group={group} zh={zh} language={language} onClose={() => setModal(null)} onAdded={() => { setModal(null); setPane('shelf'); showToast(zh ? '已添加到资料架' : 'Added to the shelf') }} />}
      {modal === 'settings' && <GroupSettings slug={slug} group={group} zh={zh} language={language} onClose={() => setModal(null)} onSaved={next => { setData(current => ({ ...current, group: { ...current.group, ...next } })); setModal(null); showToast(zh ? '已保存，立即生效' : 'Saved') }} />}
      {modal === 'invite' && <InviteDialog slug={slug} group={group} zh={zh} onClose={() => setModal(null)} run={run} onToken={inviteToken => setData(current => ({ ...current, group: { ...current.group, inviteToken } }))} showToast={showToast} />}
      {modal === 'members' && <MembersDialog slug={slug} data={data} user={user} zh={zh} onClose={() => setModal(null)} run={run} onChanged={() => load()} onLeft={() => { setModal(null); navigate('/groups') }} />}
      {toast && <div className="lab-toast" role="status">{toast}</div>}
    </div>
  )
}

function ShelfSection({ section, zh, canEdit, openId, onOpen, onRename, onRemove }) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(section.title)
  return (
    <section className="lab-shelf__section">
      <div className="lab-shelf__section-head">
        {editing ? (
          <form onSubmit={event => { event.preventDefault(); onRename(title); setEditing(false) }}><input value={title} onChange={event => setTitle(event.target.value)} maxLength={20} autoFocus aria-label={zh ? '分组名称' : 'Section name'} onBlur={() => setEditing(false)} /></form>
        ) : <h3>{!zh && section.title === '资料' ? 'Resources' : section.title}<span>{section.resources.length}</span></h3>}
        {canEdit && !editing && <span className="lab-shelf__section-tools">
          <button type="button" onClick={() => { setTitle(section.title); setEditing(true) }}>{zh ? '改名' : 'Rename'}</button>
          {!section.resources.length && <button type="button" onClick={onRemove}>{zh ? '删除' : 'Delete'}</button>}
        </span>}
      </div>
      {section.resources.map(resource => (
        <button key={resource.id} type="button" className={`lab-resource${openId === resource.id ? ' is-open' : ''}${resource.locked ? ' is-locked' : ''}`} onClick={() => onOpen(resource)}>
          <span className={`lab-tile${resource.kind === 'skill' ? ' lab-tile--skill' : ''}`} aria-hidden="true">{TILE[resource.kind]}</span>
          <span className="lab-resource__text">
            <span className="lab-resource__title">{resource.title}</span>
            <span className="lab-resource__meta">{resource.locked ? (zh ? '注册后查看' : 'Sign up to open') : resource.kind === 'link' ? (resource.fetchStatus === 'pending' ? (zh ? '正在抓取网页…' : 'Saving the page…') : resource.fetchStatus === 'failed' ? (zh ? `${resource.domain} · 没能抓取正文` : `${resource.domain} · page not saved`) : resource.domain)
              : resource.kind === 'skill' ? `Skill · ${resource.skill?.name}` : resource.kind === 'qa' ? (zh ? '精选问答' : 'Saved answer') : `${resource.excerpt ? (zh ? '摘录' : 'Excerpt') : (zh ? '笔记' : 'Note')} · ${resource.addedBy?.name}`}</span>
          </span>
          {resource.locked && <span className="lab-resource__lock"><Icon name="lock" size={15} /></span>}
        </button>
      ))}
    </section>
  )
}

function NewSection({ zh, onAdd }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  if (!open) return <button type="button" className="lab-shelf__new" onClick={() => setOpen(true)}><PlusIcon size={14} />{zh ? '新建分组' : 'New section'}</button>
  return (
    <form className="lab-shelf__new-form" onSubmit={event => { event.preventDefault(); if (title.trim()) { onAdd(title.trim()); setTitle(''); setOpen(false) } }}>
      <input value={title} onChange={event => setTitle(event.target.value)} maxLength={20} autoFocus placeholder={zh ? '分组名称，例如「入门路线」' : 'Section name'} aria-label={zh ? '分组名称' : 'Section name'} />
      <button type="submit" className="lab-button lab-button--sm">{zh ? '添加' : 'Add'}</button>
      <button type="button" className="lab-button lab-button--sm" onClick={() => setOpen(false)}>{zh ? '取消' : 'Cancel'}</button>
    </form>
  )
}

function ResourceDrawer({ onTake, slug, drawer, group, data, zh, language, canEdit, onClose, onLogin, onJump, onCite, run, names }) {
  const [state, setState] = useState({ loading: true, resource: null, error: null })
  const [installed, setInstalled] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    getResource(slug, drawer.id, { signal: controller.signal, chunks: drawer.cite?.chunks })
      .then(result => { if (!controller.signal.aborted) setState({ loading: false, resource: result.resource, error: null }) })
      .catch(error => { if (!controller.signal.aborted) setState({ loading: false, resource: null, error }) })
    return () => controller.abort()
  }, [slug, drawer.id, drawer.cite])
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const resource = state.resource
  const kindName = resource ? { link: zh ? '链接' : 'Link', note: zh ? '笔记' : 'Note', skill: 'Skill', qa: zh ? '精选问答' : 'Saved answer' }[resource.kind] : ''
  const install = async () => {
    const result = await run(() => installGroupSkill(slug, resource.id), zh ? '已安装到你的技能，聊天时可以在输入框里勾选' : 'Installed. Pick it from the composer when you chat.')
    if (result) setInstalled(true)
  }
  let body
  if (state.loading) body = <p className="lab-drawer__muted" role="status">{zh ? '正在打开…' : 'Opening…'}</p>
  else if (state.error) body = state.error.code === 'SIGN_IN_TO_VIEW'
    ? <div className="lab-drawer__gate"><p>{zh ? '注册或登录后可以查看全部资料。' : 'Sign up or log in to open every resource.'}</p><button type="button" className="lab-button lab-button--dark" onClick={onLogin}>{zh ? '注册或登录' : 'Sign up or log in'}</button></div>
    : <p className="lab-drawer__muted">{zh ? '这份资料已被移除。' : 'This resource was removed.'}</p>
  else if (resource.kind === 'link') body = <>
    <a className="lab-drawer__external" href={resource.url} target="_blank" rel="noopener noreferrer"><OpenExternalIcon size={15} />{resource.domain}</a>
    <p className="lab-drawer__muted">{resource.fetchStatus === 'pending' ? (zh ? '正在抓取网页正文…' : 'Saving the page…') : resource.fetchStatus === 'failed' ? (zh ? '没能抓取正文，助教只能看到标题。' : 'The page could not be saved; the assistant only sees its title.') : `${resource.addedBy.name} · ${zh ? `正文快照 ${resource.size.toLocaleString('en-US')} 字` : `${resource.size.toLocaleString('en-US')} characters saved`}`}</p>
    {resource.summary && <><h4>{zh ? '摘要' : 'Summary'}</h4><p>{resource.summary}</p></>}
    {resource.snapshot && <><h4>{zh ? '正文快照（节选）' : 'Saved text (excerpt)'}</h4><div className="lab-drawer__snapshot">{resource.snapshot}</div></>}
  </>
  else if (resource.kind === 'note') body = <>
    <p className="lab-drawer__muted">{resource.excerpt ? (zh ? '摘录' : 'Excerpt') : (zh ? '笔记' : 'Note')} · {resource.addedBy.name}</p>
    <div className="lab-drawer__prose"><Body text={resource.body} names={names} citations={[]} zh={zh} /></div>
  </>
  else if (resource.kind === 'skill') body = <>
    <p>{resource.skill.description}</p>
    <dl className="lab-facts"><dt>{zh ? '技能名' : 'Skill'}</dt><dd><code>{resource.skill.name}</code></dd><dt>{zh ? '内容' : 'Contents'}</dt><dd>{resource.skill.builtin ? (zh ? '平台内置技能' : 'Built-in skill') : `${resource.skill.fileCount} ${zh ? '个文件' : 'files'} · ${Math.max(1, Math.round(resource.skill.size / 1024))} KB`}</dd><dt>{zh ? '添加者' : 'Added by'}</dt><dd>{resource.addedBy.name}</dd></dl>
    <p className="lab-drawer__muted">{isDesktop ? (zh ? '安装后会放进这台电脑上的技能列表。' : 'It installs into the skills on this computer.') : (zh ? '安装后会出现在你的技能列表里，聊天时可以在输入框勾选。' : 'It appears in your skills; pick it from the composer when you chat.')}</p>
  </>
  else body = <>
    <h4>{zh ? '问题' : 'Question'}</h4><p>{resource.question}</p>
    <h4>{zh ? '回答' : 'Answer'}</h4>
    <div className="lab-drawer__prose"><Body text={resource.answer} names={names} citations={resource.citations} onCite={onCite} zh={zh} /></div>
    {resource.sourceMessageId && <button type="button" className="lab-link" onClick={() => onJump(resource.sourceMessageId)}><Icon name="reply" size={14} />{zh ? '跳到原消息' : 'Go to the message'}</button>}
  </>
  const sections = data.sections
  return (
    <div className="lab-layer lab-layer--drawer">
      <button type="button" className="lab-layer__scrim" onClick={onClose} aria-label={zh ? '关闭' : 'Close'} tabIndex={-1} />
      <aside className="lab-drawer" role="dialog" aria-modal="true" aria-label={resource?.title || (zh ? '资料' : 'Resource')}>
        <div className="lab-drawer__head">
          <span className={`lab-tile${resource?.kind === 'skill' ? ' lab-tile--skill' : ''}`} aria-hidden="true">{resource ? TILE[resource.kind] : ''}</span>
          <div className="lab-drawer__title"><span>{kindName}</span><h2>{resource?.title || drawer.cite?.title || ''}</h2></div>
          <button type="button" className="lab-x" onClick={onClose} aria-label={zh ? '关闭' : 'Close'} autoFocus><CloseIcon size={18} /></button>
        </div>
        <div className="lab-drawer__body">
          {drawer.cite && resource && <div className="lab-drawer__cite"><Icon name="save" size={14} />{zh ? `${group.agentName}在回答里引用了这份资料（依据 ${drawer.cite.n}）` : `${group.agentName} quoted this as source ${drawer.cite.n}`}</div>}
          {drawer.cite?.version && resource && (drawer.cite.version !== resource.version
            ? <p className="lab-notice">{zh ? '资料已更新，当前版本可能与当时的依据不同。' : 'This source has changed since the answer.'}</p>
            : resource.passages?.map((part, i) => <div key={i} className="group-passage"><mark>{part}</mark></div>))}
          {resource?.image && <img className="group-art" src={resource.image} alt={resource.title} />}
          {body}
          {canEdit && resource?.kind === 'note' && <NoteEditor resource={resource} slug={slug} zh={zh} onSave={next => setState(current => ({ ...current, resource:next }))} />}
          {onTake && resource && ['qa','note'].includes(resource.kind) && <button className="lab-link" onClick={() => onTake(resource)}>{zh ? '带到工作台 →' : 'Continue in workspace →'}</button>}
        </div>
        {resource && (
          <div className="lab-drawer__foot">
            {resource.kind === 'skill' && (resource.skill.builtin ? <button type="button" className="lab-button" disabled><Icon name="check" />{zh ? '已是内置技能' : 'Built in'}</button>
              : installed ? <button type="button" className="lab-button" disabled><Icon name="check" />{zh ? '已安装' : 'Installed'}</button>
                : <button type="button" className="lab-button lab-button--dark" onClick={data.role === 'visitor' ? onLogin : install}>{zh ? '安装到我的技能' : 'Install to my skills'}</button>)}
            {resource.kind === 'link' && <a className="lab-button" href={resource.url} target="_blank" rel="noopener noreferrer"><OpenExternalIcon size={15} />{zh ? '打开原网页' : 'Open the page'}</a>}
            {canEdit && sections.length > 1 && (
              <label className="lab-drawer__move"><span>{zh ? '分组' : 'Section'}</span>
                <select value={resource.sectionId} onChange={async event => { const result = await run(() => updateResource(slug, resource.id, { sectionId: event.target.value }), zh ? '已移动' : 'Moved'); if (result) setState(current => ({ ...current, resource: { ...current.resource, ...result.resource } })) }}>
                  {sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
                </select>
              </label>
            )}
            {canEdit && <button type="button" className="lab-button lab-button--danger" onClick={async () => { if (await run(() => removeResource(slug, resource.id), zh ? '已从资料架移除，引用它的回答会显示「资料已移除」' : 'Removed from the shelf')) onClose() }}><TrashIcon size={15} />{zh ? '移除' : 'Remove'}</button>}
          </div>
        )}
      </aside>
    </div>
  )
}

function AddResource({ slug, sections, group, zh, language, onClose, onAdded }) {
  const [kind, setKind] = useState('link')
  const [form, setForm] = useState({ url: '', title: '', body: '', skillId: '', sectionId: sections[0]?.id || '' })
  const [skills, setSkills] = useState(null)
  const [files, setFiles] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // On the desktop, your skills live on this computer; the group's shelf is in the cloud, so they are uploaded instead.
  useEffect(() => {
    if (kind !== 'skill' || isDesktop || skills) return
    listSkills().then(result => setSkills(result.skills.filter(skill => skill.enabled !== false))).catch(() => setSkills([]))
  }, [kind, skills])
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); setError('') }
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      let input
      if (kind === 'link') input = { kind, url: form.url.trim(), title: form.title }
      else if (kind === 'note') input = { kind, title: form.title, body: form.body }
      else {
        const upload = files?.length ? await encodeSkillUpload(files) : null
        if (!upload && !form.skillId) throw Object.assign(new Error(zh ? '选择一个 Skill，或者上传技能文件。' : 'Pick a skill or upload one.'), { code: 'NO_SKILL' })
        input = { kind, ...(upload || { skillId: form.skillId }) }
      }
      await addResource(slug, { ...input, sectionId: form.sectionId || undefined })
      onAdded()
    } catch (failure) {
      setError(failure.code === 'NO_SKILL' ? failure.message : groupError(failure, language))
      setBusy(false)
    }
  }
  return (
    <Dialog title={zh ? '添加资料' : 'Add a resource'} zh={zh} onClose={onClose}>
      <form className="lab-form" onSubmit={submit} noValidate>
        <div className="lab-tabs" role="tablist">
          {[['link', zh ? '链接' : 'Link'], ['note', zh ? '文字' : 'Text'], ['skill', 'Skill']].map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={kind === key} onClick={() => { setKind(key); setError('') }}>{label}</button>)}
        </div>
        {kind === 'link' && <>
          <label className="lab-field"><span>{zh ? '网址' : 'Address'}</span><input value={form.url} onChange={set('url')} inputMode="url" placeholder="https://" autoFocus /><small>{zh ? '添加后会抓取网页正文存一份快照，助教回答时能引用；原网页失效后也还在。只能是公开网页。' : 'The page text is saved so the assistant can quote it, even if the page goes away. Public pages only.'}</small></label>
          <label className="lab-field"><span>{zh ? '标题（可选）' : 'Title (optional)'}</span><input value={form.title} onChange={set('title')} maxLength={80} placeholder={zh ? '留空会使用网页标题' : 'Uses the page title when empty'} /></label>
        </>}
        {kind === 'note' && <>
          <label className="lab-field"><span>{zh ? '标题' : 'Title'}</span><input value={form.title} onChange={set('title')} maxLength={80} autoFocus /></label>
          <label className="lab-field"><span>{zh ? '正文' : 'Text'}</span><textarea value={form.body} onChange={set('body')} rows={8} maxLength={20000} placeholder={zh ? '每行一段；用「1. 」或「- 」开头写列表。' : 'One paragraph per line. Start lines with "1. " or "- " for lists.'} /></label>
        </>}
        {kind === 'skill' && <>
          {!isDesktop && (
            <fieldset className="lab-field"><legend>{zh ? '从你的技能里选' : 'From your skills'}</legend>
              {skills === null ? <p className="lab-drawer__muted">{zh ? '正在读取…' : 'Loading…'}</p> : !skills.length ? <p className="lab-drawer__muted">{zh ? '你还没有可用的技能。' : 'You have no skills yet.'}</p> : (
                <div className="lab-choice lab-choice--list">
                  {skills.map(skill => <label key={skill.id} className="lab-choice__option"><input type="radio" name="skill" value={skill.id} checked={form.skillId === skill.id} onChange={event => { setForm(current => ({ ...current, skillId: event.target.value })); setFiles(null) }} /><span><strong><code>{skill.name}</code>{skill.builtin ? (zh ? ' · 内置' : ' · built-in') : ''}</strong><small>{skill.description}</small></span></label>)}
                </div>
              )}
            </fieldset>
          )}
          <label className="lab-field"><span>{isDesktop ? (zh ? '上传技能文件' : 'Upload a skill') : (zh ? '或者上传技能文件' : 'Or upload a skill')}</span><input type="file" accept=".md,.zip" multiple onChange={event => { setFiles(event.target.files); setForm(current => ({ ...current, skillId: '' })) }} /><small>{zh ? 'SKILL.md、ZIP 压缩包，最多 100 个文件、共 8 MB，沿用技能安装的检查。' : 'A SKILL.md or ZIP, up to 100 files and 8 MB, checked like any skill install.'}</small></label>
        </>}
        {sections.length > 1 && <label className="lab-field"><span>{zh ? '放进分组' : 'Section'}</span><select value={form.sectionId} onChange={set('sectionId')}>{sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}</select></label>}
        {error && <p className="lab-groups__error" role="alert">{error}</p>}
        <div className="lab-form__actions"><button type="submit" className="lab-button lab-button--dark" disabled={busy}>{busy ? (zh ? '正在添加…' : 'Adding…') : (zh ? '添加' : 'Add')}</button><button type="button" className="lab-button" onClick={onClose}>{zh ? '取消' : 'Cancel'}</button></div>
        {kind === 'skill' && <p className="lab-drawer__muted">{zh ? `成员可以把它装进自己的技能。${group.agentName}在聊天里只读它的说明，不会运行它。` : `Members can install it. ${group.agentName} reads its description but does not run it.`}</p>}
      </form>
    </Dialog>
  )
}

function GroupSettings({ slug, group, zh, language, onClose, onSaved }) {
  const [form, setForm] = useState({ name: group.name, description: group.description, tags: group.tags.join(zh ? '，' : ', '), visibility: group.visibility, agentName: group.agentName, agentInstructions: group.agentInstructions || '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); setError('') }
  const submit = async event => {
    event.preventDefault()
    setBusy(true)
    try { onSaved((await updateGroup(slug, form)).group) } catch (failure) { setError(groupError(failure, language)); setBusy(false) }
  }
  return (
    <Dialog title={zh ? '小组设置' : 'Group settings'} zh={zh} onClose={onClose}>
      <form className="lab-form" onSubmit={submit} noValidate>
        <p className="lab-drawer__muted">{zh ? '修改立即生效，不需要重新审核。平台管理员可以随时下架违规的小组。' : 'Changes apply at once without another review. Admins can close groups that break the rules.'}</p>
        <label className="lab-field"><span>{zh ? '小组名称' : 'Name'}</span><input value={form.name} onChange={set('name')} maxLength={20} /></label>
        <label className="lab-field"><span>{zh ? '简介' : 'Description'}</span><textarea value={form.description} onChange={set('description')} rows={2} maxLength={200} /></label>
        <label className="lab-field"><span>{zh ? '标签' : 'Tags'}</span><input value={form.tags} onChange={set('tags')} /></label>
        <fieldset className="lab-field"><legend>{zh ? '谁能看到' : 'Who can see it'}</legend><div className="lab-choice">
          {[['public', zh ? '公开' : 'Public', zh ? '出现在走廊里，访客能看到部分内容。' : 'Listed; visitors see a preview.'], ['private', zh ? '私密' : 'Private', zh ? '只能通过邀请链接加入。' : 'Invite link only.']].map(([value, title, hint]) => <label key={value} className="lab-choice__option"><input type="radio" name="settings-visibility" value={value} checked={form.visibility === value} onChange={set('visibility')} /><span><strong>{title}</strong><small>{hint}</small></span></label>)}
        </div></fieldset>
        <label className="lab-field"><span>{zh ? '助教名称' : 'Assistant name'}</span><input value={form.agentName} onChange={set('agentName')} maxLength={12} /></label>
        <label className="lab-field"><span>{zh ? '助教说明' : 'Assistant instructions'}</span><textarea value={form.agentInstructions} onChange={set('agentInstructions')} rows={4} maxLength={1000} /></label>
        {error && <p className="lab-groups__error" role="alert">{error}</p>}
        <div className="lab-form__actions"><button type="submit" className="lab-button lab-button--dark" disabled={busy}>{zh ? '保存' : 'Save'}</button><button type="button" className="lab-button" onClick={onClose}>{zh ? '取消' : 'Cancel'}</button></div>
      </form>
    </Dialog>
  )
}

function InviteDialog({ slug, group, zh, onClose, run, onToken, showToast }) {
  const inputRef = useRef(null)
  const link = `${websiteOrigin()}/groups/${group.slug}${group.visibility === 'private' && group.inviteToken ? `?invite=${group.inviteToken}` : ''}`
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); showToast(zh ? '已复制链接' : 'Link copied') } catch { inputRef.current?.select(); showToast(zh ? '没能自动复制，链接已选中，请手动复制' : 'Copy the selected link') }
  }
  return (
    <Dialog title={zh ? '邀请成员' : 'Invite people'} zh={zh} onClose={onClose}>
      <p className="lab-drawer__muted">{group.visibility === 'public' ? (zh ? '公开小组：任何人打开链接都能看到小组，登录后可以直接加入。' : 'Public group: anyone with the link can see it and join after signing in.') : (zh ? '私密小组：拿到这个链接的人可以加入。泄露后可以重置，旧链接立即失效。' : 'Private group: anyone with this link can join. Reset it if it leaks; the old link stops working.')}</p>
      <div className="lab-copy"><input ref={inputRef} readOnly value={link} aria-label={zh ? '邀请链接' : 'Invite link'} onFocus={event => event.target.select()} /><button type="button" className="lab-button lab-button--dark" onClick={copy}><CopyIcon size={15} />{zh ? '复制' : 'Copy'}</button></div>
      {group.visibility === 'private' && <button type="button" className="lab-link" onClick={async () => { const result = await run(() => resetInvite(slug), zh ? '已重置，旧链接失效' : 'Reset. The old link no longer works.'); if (result) onToken(result.inviteToken) }}>{zh ? '重置链接' : 'Reset link'}</button>}
    </Dialog>
  )
}

function MembersDialog({ slug, data, user, zh, onClose, run, onChanged, onLeft }) {
  const owner = data.role === 'owner'
  const manager = MANAGERS.includes(data.role)
  const roleName = role => (role === 'owner' ? (zh ? '创建者' : 'Owner') : role === 'admin' ? (zh ? '管理员' : 'Admin') : (zh ? '成员' : 'Member'))
  return (
    <Dialog title={zh ? `成员 · ${data.group.members}` : `Members · ${data.group.members}`} zh={zh} onClose={onClose}>
      <ul className="lab-members">
        {data.members.map(member => (
          <li key={member.id}>
            <Avatar id={member.id} name={member.name} small />
            <span className="lab-members__name">{member.name}{member.id === user?.id ? (zh ? '（你）' : ' (you)') : ''}</span>
            <span className="lab-members__role">{roleName(member.role)}</span>
            {owner && member.role !== 'owner' && <button type="button" className="lab-link" onClick={async () => { if (await run(() => setMemberRole(slug, member.id, member.role === 'admin' ? 'member' : 'admin'), zh ? '已更新' : 'Updated')) onChanged() }}>{member.role === 'admin' ? (zh ? '取消管理员' : 'Remove admin') : (zh ? '设为管理员' : 'Make admin')}</button>}
            {manager && member.role !== 'owner' && member.id !== user?.id && (owner || member.role === 'member') && <button type="button" className="lab-link lab-link--danger" onClick={async () => { if (await run(() => removeMember(slug, member.id), zh ? '已移出小组' : 'Removed')) onChanged() }}>{zh ? '移出' : 'Remove'}</button>}
          </li>
        ))}
      </ul>
      {data.members.length < data.group.members && <p className="lab-drawer__muted">{zh ? `只显示前 ${data.members.length} 位。` : `Showing the first ${data.members.length}.`}</p>}
      {data.role !== 'owner' && <button type="button" className="lab-button lab-button--danger" onClick={async () => { if (await run(() => leaveGroup(slug), zh ? '已退出小组' : 'You left the group')) onLeft() }}>{zh ? '退出小组' : 'Leave the group'}</button>}
    </Dialog>
  )
}
