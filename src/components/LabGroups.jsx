import { TemplateImport } from './GroupWorkflows'
import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import SidebarMenuButton from './SidebarMenuButton'
import { PlusIcon } from '../icons'
import { websiteOrigin } from '../lib/desktop'
import { FIELD_CODES, FIELD_LABELS, GROUP_FIELDS, applyGroup, getGroup, groupError, listGroups, rememberReturnPath, updateGroup } from '../lib/groupsClient'
import './lab-groups.css'

const LabGroupRoom = lazy(() => import('./LabGroupRoom'))

/** /groups, /groups/mine, /groups/new[?resubmit=slug] and /groups/<slug>[?invite=…]. */
export function readGroupsRoute(location = window.location) {
  const params = new URLSearchParams(location.search)
  const rest = location.pathname.replace(/\/+$/, '').slice('/groups'.length).replace(/^\//, '')
  if (!rest) return { page: 'discover' }
  if (rest === 'mine') return { page: 'mine' }
  if (rest === 'new') return { page: 'apply', resubmit: params.get('resubmit') || '' }
  let slug = rest.split('/')[0]
  try { slug = decodeURIComponent(slug) } catch { /* left as is; the server rejects it */ }
  return { page: 'group', slug, invite: params.get('invite') || '' }
}

export const groupsPath = (path, workspace) => (workspace ? `${path}${path.includes('?') ? '&' : '?'}workspace=1` : path)

export function Topbar({ zh, isSidebarOpen, onToggleSidebar, children }) {
  return (
    <header className="workspace-topbar lab-groups__topbar">
      <SidebarMenuButton className="new-chat-view__menu" open={isSidebarOpen} onClick={onToggleSidebar} labelOpen={zh ? '收起侧边栏' : 'Collapse sidebar'} labelClosed={zh ? '打开侧边栏' : 'Open sidebar'} />
      <nav className="lab-groups__crumbs" aria-label={zh ? '位置' : 'Location'}>{children}</nav>
    </header>
  )
}

/** Interest groups: the corridor of groups, the application form and each group's room. */
export default function LabGroups({ onWork, language = 'zh', user = null, mode = 'workspace', onLogin, isSidebarOpen, onToggleSidebar }) {
  const zh = language !== 'en'
  const workspace = mode === 'workspace'
  const [route, setRoute] = useState(() => readGroupsRoute())
  useEffect(() => {
    const sync = () => setRoute(readGroupsRoute())
    window.addEventListener('popstate', sync)
    window.addEventListener('fantasyai:groups-route', sync)
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('fantasyai:groups-route', sync) }
  }, [])
  const navigate = useCallback(path => {
    const url = groupsPath(path, workspace)
    if (`${window.location.pathname}${window.location.search}` !== url) window.history.pushState({}, '', url)
    setRoute(readGroupsRoute())
  }, [workspace])
  // Signing up from a group brings the visitor back to it afterwards.
  const signIn = useCallback(() => {
    rememberReturnPath(window.location.pathname + window.location.search)
    onLogin?.()
  }, [onLogin])
  const common = { onWork, language, zh, user, workspace, navigate, onLogin: signIn, isSidebarOpen, onToggleSidebar }
  if (route.page === 'group') {
    return (
      <Suspense fallback={<div className="lab-groups__status" role="status">{zh ? '正在打开教室…' : 'Opening the room…'}</div>}>
        <LabGroupRoom key={`${route.slug}:${user?.id || ''}`} slug={route.slug} invite={route.invite} {...common} />
      </Suspense>
    )
  }
  if (route.page === 'apply' && user) return <GroupApply key={route.resubmit} resubmit={route.resubmit} {...common} />
  // One corridor for both tabs: switching tabs must not remount it (no refetch, nothing moves).
  return <GroupCorridor tab={route.page === 'mine' && user ? 'mine' : 'all'} {...common} />
}

// The rows come from every group the visitor can see, so the board keeps its height on both tabs;
// only the counts follow the list that is shown.
function Directory({ zh, groups, counted, field, onField }) {
  const labels = FIELD_LABELS[zh ? 'zh' : 'en']
  const fields = GROUP_FIELDS.filter(key => groups.some(group => group.field === key))
  const rows = [['all', '··', zh ? '全部' : 'All', counted.length], ...fields.map(key => [key, FIELD_CODES[key], labels[key], counted.filter(group => group.field === key).length])]
  return (
    <nav className="lab-board" aria-label={zh ? '楼层导览，按分类筛选' : 'Directory, filter by field'}>
      <div className="lab-board__head" aria-hidden="true"><span>{zh ? '楼层导览' : 'Directory'}</span><span>DIRECTORY</span></div>
      {rows.map(([key, code, name, count]) => (
        <button key={key} type="button" className="lab-board__row" aria-pressed={field === key} onClick={() => onField(key)}>
          <span className="lab-board__code">{code}</span><span className="lab-board__name">{name}</span><span className="lab-board__dots" aria-hidden="true" /><span className="lab-board__count">{zh ? `${count} 间` : `${count}`}</span>
        </button>
      ))}
    </nav>
  )
}

function DoorLeaf({ sign }) {
  return (
    <>
      <span className="lab-door__in" />
      <span className="lab-door__leaf">
        <span className="lab-door__panel lab-door__panel--top" />
        <span className="lab-door__panel lab-door__panel--bottom" />
        <span className="lab-door__window" />
        <span className="lab-door__handle" />
        <span className="lab-door__kick" />
        {sign && <span className="lab-door__sign">{sign}</span>}
      </span>
    </>
  )
}

// A room with talk today is lit in daylight white; from this many messages on, in warm yellow.
const BUSY_TODAY = 5

const openWith = (event, action) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  action()
}

function Room({ group, zh, workspace, navigate }) {
  const inside = ['owner', 'admin', 'member'].includes(group.role)
  const lit = group.today > 0
  const busy = group.today >= BUSY_TODAY
  const archived = group.status === 'archived'
  const label = [group.name, group.room && (zh ? `${group.room} 室` : `room ${group.room}`), zh ? `${group.members} 位成员` : `${group.members} members`, zh ? `${group.resources} 份资料` : `${group.resources} resources`,
    lit ? (zh ? `今天 ${group.today} 条讨论${busy ? '，很热闹' : ''}` : `${group.today} messages today${busy ? ', busy' : ''}`) : (zh ? '今天还没有讨论' : 'quiet today'),
    group.role === 'owner' ? (zh ? '我创建的' : 'yours') : inside ? (zh ? '已加入' : 'joined') : '', archived ? (zh ? '已下架' : 'closed') : ''].filter(Boolean).join(zh ? '，' : ', ')
  const href = groupsPath(`/groups/${group.slug}`, workspace)
  return (
    <a className={`lab-room${lit ? ' is-lit' : ''}${busy ? ' is-busy' : ''}${inside ? ' is-in' : ''}`} href={href} onClick={event => openWith(event, () => navigate(`/groups/${group.slug}`))} aria-label={label}>
      <span className="lab-room__lamp" aria-hidden="true" />
      <span className="lab-plate" aria-hidden="true">
        <span className="lab-plate__no">{group.room || FIELD_CODES[group.field]}</span>
        <span className="lab-plate__text"><span className="lab-plate__name">{group.name}</span><span className="lab-plate__sub">{group.tags.join(' · ') || FIELD_LABELS[zh ? 'zh' : 'en'][group.field]}</span></span>
      </span>
      <span className="lab-door" aria-hidden="true"><DoorLeaf sign={archived ? (zh ? '暂停开放' : 'Closed') : ''} /></span>
      <span className="lab-paper" aria-hidden="true">
        <span><b>{group.members}</b>{zh ? ' 人' : ' members'}</span>
        <span><b>{group.resources}</b>{zh ? ' 份资料' : ' resources'}</span>
        <span className="lab-paper__agent">{zh ? '助教 ' : 'Assistant '}{group.agentName}</span>
        <span className="lab-paper__muted">{lit ? (zh ? `今天 ${group.today} 条讨论` : `${group.today} today`) : (zh ? '今天还没人说话' : 'Quiet today')}</span>
      </span>
      <span className="lab-room__floor" aria-hidden="true" />
      <span className="lab-room__spill" aria-hidden="true" />
      {inside && <span className="lab-room__mat" aria-hidden="true">{group.role === 'owner' ? (zh ? '我的教室' : 'MY ROOM') : (zh ? '已加入' : 'JOINED')}</span>}
    </a>
  )
}

function ApplicationRoom({ group, zh, navigate }) {
  const pending = group.status === 'pending'
  return (
    <article className="lab-room lab-room--application" aria-label={`${group.name}，${pending ? (zh ? '审核中' : 'in review') : (zh ? '未通过' : 'not approved')}`}>
      <span className="lab-room__lamp" aria-hidden="true" />
      <span className="lab-plate" aria-hidden="true">
        <span className="lab-plate__no">{FIELD_CODES[group.field]}··</span>
        <span className="lab-plate__text"><span className="lab-plate__name">{group.name}</span><span className="lab-plate__sub">{pending ? (zh ? '筹备中，等待审核' : 'Being set up, in review') : (zh ? '审核未通过' : 'Not approved')}</span></span>
      </span>
      <span className="lab-door" aria-hidden="true">
        <DoorLeaf sign={pending ? '' : (zh ? '未通过' : 'Declined')} />
        {pending && <><span className="lab-tape" /><span className="lab-tape lab-tape--low" /></>}
      </span>
      <div className="lab-paper lab-paper--wide">
        {pending ? (
          <>
            <span><b>{zh ? '审核中' : 'In review'}</b></span>
            <span className="lab-paper__muted">{zh ? '结果会贴在这里。可以先整理资料架。' : 'The result will be posted here. You can set up the shelf meanwhile.'}</span>
            <button type="button" className="lab-paper__button" onClick={() => navigate(`/groups/${group.slug}`)}>{zh ? '整理资料架' : 'Set up shelf'}</button>
          </>
        ) : (
          <>
            <span><b>{zh ? '未通过' : 'Declined'}</b></span>
            <span className="lab-paper__reason">{group.reviewNote}</span>
            <button type="button" className="lab-paper__button" onClick={() => navigate(`/groups/new?resubmit=${encodeURIComponent(group.slug)}`)}>{zh ? '修改后重新提交' : 'Edit and resubmit'}</button>
          </>
        )}
      </div>
      <span className="lab-room__floor" aria-hidden="true" />
    </article>
  )
}

function EmptyRoom({ zh, workspace, navigate }) {
  return (
    <a className="lab-room lab-room--empty" href={groupsPath('/groups/new', workspace)} onClick={event => openWith(event, () => navigate('/groups/new'))} aria-label={zh ? '空教室，申请创建小组' : 'Empty room: start a group'}>
      <span className="lab-room__lamp" aria-hidden="true" />
      <span className="lab-plate lab-plate--empty" aria-hidden="true">
        <span className="lab-plate__no">+</span>
        <span className="lab-plate__text"><span className="lab-plate__name">{zh ? '空教室' : 'Empty room'}</span><span className="lab-plate__sub">{zh ? '创作者可以申请' : 'For Creators'}</span></span>
      </span>
      <span className="lab-door lab-door--empty" aria-hidden="true"><span className="lab-door__cta"><PlusIcon size={20} />{zh ? '申请开一间' : 'Open one'}</span></span>
      <span className="lab-paper" aria-hidden="true"><span>{zh ? '管理员审核通过后开门。' : 'Opens once an admin approves it.'}</span><span className="lab-paper__muted">{zh ? '每人同时最多一个申请' : 'One application at a time'}</span></span>
      <span className="lab-room__floor" aria-hidden="true" />
    </a>
  )
}

function GroupCorridor({ zh, language, user, workspace, navigate, onLogin, tab, isSidebarOpen, onToggleSidebar }) {
  const [state, setState] = useState({ loading: true, error: '', data: null })
  const [field, setField] = useState('all')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState(current => ({ ...current, loading: true, error: '' }))
    listGroups({ signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setState({ loading: false, error: '', data }) })
      .catch(error => { if (!controller.signal.aborted) setState({ loading: false, error: groupError(error, language), data: null }) })
    return () => controller.abort()
  }, [language, user?.id, revision])
  const groups = state.data?.groups || []
  const mine = state.data?.mine || []
  const applications = state.data?.applications || []
  // Each tab starts unfiltered.
  useEffect(() => { setField('all') }, [tab])
  const inField = group => field === 'all' || group.field === field
  const listed = tab === 'mine' ? [...mine, ...applications] : groups
  const shown = (tab === 'mine' ? mine : groups).filter(inField)
  const shownApplications = tab === 'mine' ? applications.filter(inField) : []
  const boardGroups = [...groups, ...mine, ...applications]
  const empty = !state.loading && !state.error && !shown.length && !shownApplications.length
  return (
    <div className={`lab-groups${workspace ? '' : ' lab-groups--public'}`}>
      {workspace && <Topbar zh={zh} isSidebarOpen={isSidebarOpen} onToggleSidebar={onToggleSidebar}><span className="lab-groups__crumb-current">{zh ? '兴趣小组' : 'Interest Groups'}</span></Topbar>}
      <div className="lab-groups__scroll">
        <div className="lab-groups__page">
          <div className="lab-lobby">
            <div className="lab-lobby__intro">
              {!workspace && <span className="lab-lobby__eyebrow">{zh ? '兴趣小组' : 'Interest Groups'}{groups.length > 0 && (zh ? ` · ${groups.length} 间教室开放中` : ` · ${groups.length} rooms open`)}</span>}
              <h1>{workspace ? (zh ? '兴趣小组' : 'Interest Groups') : (zh ? '找到同样着迷的人，一起把一件事研究透' : 'Dig into one thing, together')}</h1>
              <p>{zh ? '沿着走廊找一间教室。每间都有整理好的资料架，也有随时能问的助教。' : 'Walk the corridor and pick a room. Each has a curated shelf and an assistant you can ask any time.'}</p>
              {user && <button type="button" className="lab-button lab-button--dark" onClick={() => navigate('/groups/new')}><PlusIcon size={16} />{zh ? '申请创建小组' : 'Start a group'}<span className="lab-pro">{zh ? '创作者' : 'Creator'}</span></button>}
            </div>
            {boardGroups.length > 0 && <Directory zh={zh} groups={boardGroups} counted={listed} field={field} onField={setField} />}
          </div>
          {!user && (
            <div className="lab-callout">
              <div><strong>{zh ? '注册后可以加入小组，也可以向助教提问' : 'Sign up to join a group and ask its assistant'}</strong><p>{zh ? '平台目前是邀请制，没有邀请码可以先申请。' : 'Membership is by invitation for now. You can request an invite.'}</p></div>
              <button type="button" className="lab-button lab-button--dark" onClick={onLogin}>{zh ? '注册或登录' : 'Sign up or log in'}</button>
            </div>
          )}
          <div className="lab-lobby__bar">
            {user ? (
              <div className="lab-tabs" role="tablist" aria-label={zh ? '小组列表' : 'Group lists'}>
                <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => navigate('/groups')}>{zh ? '发现' : 'Discover'}</button>
                <button type="button" role="tab" aria-selected={tab === 'mine'} onClick={() => navigate('/groups/mine')}>{zh ? '我加入的' : 'Mine'}<span className="lab-count">{mine.length + applications.length}</span></button>
              </div>
            ) : <span />}
            <p className="lab-key"><span><i className="lab-key__lamp" />{zh ? '白光：今天有讨论' : 'White light: active today'}</span><span><i className="lab-key__lamp lab-key__lamp--busy" />{zh ? `暖光：今天 ${BUSY_TODAY} 条以上` : `Warm light: ${BUSY_TODAY}+ today`}</span>{user && <span><i className="lab-key__door" />{zh ? '门半开：你已加入' : 'Door ajar: you joined'}</span>}</p>
          </div>
          {state.error && <p className="lab-groups__error" role="alert">{state.error} <button type="button" className="lab-link" onClick={() => setRevision(value => value + 1)}>{zh ? '重试' : 'Retry'}</button></p>}
          {state.loading && !state.data && <div className="lab-corridor lab-corridor--loading" aria-busy="true"><span className="lab-groups__status" role="status">{zh ? '正在点亮走廊…' : 'Lighting the corridor…'}</span></div>}
          {state.data && (
            <div className="lab-corridor">
              {shown.map(group => <Room key={group.id} group={group} zh={zh} workspace={workspace} navigate={navigate} />)}
              {shownApplications.map(group => <ApplicationRoom key={group.id} group={group} zh={zh} navigate={navigate} />)}
              {tab === 'all' && user && <EmptyRoom zh={zh} workspace={workspace} navigate={navigate} />}
            </div>
          )}
          {empty && <p className="lab-groups__empty">{field !== 'all' ? (zh ? '这一类里还没有小组。' : 'No groups in this field yet.') : tab === 'mine' ? (zh ? '你还没有加入任何小组。去「发现」里推开一扇门吧。' : 'You have not joined a group yet. Try one from Discover.') : (zh ? '走廊还空着，第一间教室等你来开。' : 'The corridor is empty. Be the first to open a room.')}</p>}
        </div>
      </div>
    </div>
  )
}

const EMPTY_FORM = zh => ({ name: '', slug: '', description: '', field: 'ai', tags: '', visibility: 'public', agentName: zh ? '助教' : 'Assistant', agentInstructions: '' })
const FIELD_OF_ERROR = { INVALID_GROUP_NAME: 'name', INVALID_GROUP_SLUG: 'slug', GROUP_SLUG_TAKEN: 'slug', INVALID_GROUP_DESCRIPTION: 'description', INVALID_GROUP_FIELD: 'field', INVALID_GROUP_TAGS: 'tags', INVALID_AGENT_NAME: 'agentName', INVALID_AGENT_INSTRUCTIONS: 'agentInstructions' }

function GroupApply({ zh, language, user, navigate, resubmit, isSidebarOpen, onToggleSidebar }) {
  const [form, setForm] = useState(() => EMPTY_FORM(zh))
  const [failure, setFailure] = useState(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(Boolean(resubmit))
  const canApply = user?.plan === 'pro'
  useEffect(() => {
    if (!resubmit) return undefined
    const controller = new AbortController()
    getGroup(resubmit, { signal: controller.signal }).then(({ group }) => {
      if (controller.signal.aborted) return
      setForm({ name: group.name, slug: group.slug, description: group.description, field: group.field, tags: group.tags.join(zh ? '，' : ', '), visibility: group.visibility, agentName: group.agentName, agentInstructions: group.agentInstructions || '' })
      setLoading(false)
    }).catch(error => { if (!controller.signal.aborted) { setFailure({ message: groupError(error, language) }); setLoading(false) } })
    return () => controller.abort()
  }, [resubmit, zh, language])
  const set = key => event => { setForm(current => ({ ...current, [key]: event.target.value })); if (failure?.field === key) setFailure(null) }
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true); setFailure(null)
    try {
      if (resubmit) await updateGroup(resubmit, { name: form.name, description: form.description, field: form.field, tags: form.tags, visibility: form.visibility, agentName: form.agentName, agentInstructions: form.agentInstructions, resubmit: true })
      else await applyGroup(form)
      navigate('/groups/mine')
    } catch (error) {
      setFailure({ message: groupError(error, language), field: FIELD_OF_ERROR[error.code] })
      setBusy(false)
    }
  }
  const groupHost = new URL(websiteOrigin()).host
  const invalid = key => (failure?.field === key ? { 'aria-invalid': true, 'aria-describedby': 'lab-apply-error' } : {})
  const labels = FIELD_LABELS[zh ? 'zh' : 'en']
  return (
    <div className="lab-groups">
      <Topbar zh={zh} isSidebarOpen={isSidebarOpen} onToggleSidebar={onToggleSidebar}>
        <button type="button" className="lab-link" onClick={() => navigate('/groups')}>{zh ? '兴趣小组' : 'Interest Groups'}</button><span aria-hidden="true">/</span>
        <span className="lab-groups__crumb-current">{resubmit ? (zh ? '修改申请' : 'Edit application') : (zh ? '申请创建' : 'Start a group')}</span>
      </Topbar>
      <div className="lab-groups__scroll">
        <form className="lab-apply" onSubmit={submit} noValidate>
          <h1>{resubmit ? (zh ? '修改后重新提交' : 'Edit and resubmit') : (zh ? '申请创建兴趣小组' : 'Apply to start an interest group')}</h1>
          <p className="lab-apply__lede">{zh ? '创作者可以申请。管理员审核通过后小组上线，结果会出现在「我加入的」里。' : 'Creators can apply. Once an admin approves it, the group opens and the result shows under Mine.'}</p>
          {!canApply && <p className="lab-notice">{zh ? '只有 创作者可以申请创建小组。' : 'Only Creators can start a group.'}</p>}
          {failure && <p className="lab-groups__error" id="lab-apply-error" role="alert">{failure.message}</p>}
          {!resubmit && canApply && <TemplateImport zh={zh} form={form} setForm={setForm} />}
          <fieldset className="lab-apply__fields" disabled={busy || loading || !canApply}>
            <label className="lab-field"><span>{zh ? '小组名称' : 'Name'}</span><input value={form.name} onChange={set('name')} maxLength={20} required {...invalid('name')} /></label>
            <label className="lab-field"><span>{zh ? '链接' : 'Link'}</span>
              <span className="lab-prefix"><span>{groupHost}/groups/</span><input value={form.slug} onChange={set('slug')} maxLength={32} autoCapitalize="off" spellCheck={false} readOnly={Boolean(resubmit)} placeholder="quant-lab" {...invalid('slug')} /></span>
              <small>{zh ? '小写字母、数字和连字符，3 到 32 位。提交后不能修改。' : 'Lowercase letters, digits and hyphens, 3–32 long. It cannot change later.'}</small>
            </label>
            <label className="lab-field"><span>{zh ? '简介' : 'Description'}</span><textarea value={form.description} onChange={set('description')} maxLength={200} rows={3} {...invalid('description')} /></label>
            <div className="lab-field-row">
              <label className="lab-field"><span>{zh ? '分类' : 'Field'}</span><select value={form.field} onChange={set('field')} {...invalid('field')}>{GROUP_FIELDS.map(key => <option key={key} value={key}>{`${FIELD_CODES[key]} · ${labels[key]}`}</option>)}</select></label>
              <label className="lab-field"><span>{zh ? '标签' : 'Tags'}</span><input value={form.tags} onChange={set('tags')} placeholder={zh ? '量化，回测' : 'quant, backtests'} {...invalid('tags')} /><small>{zh ? '最多 5 个，用逗号分隔。' : 'Up to 5, separated by commas.'}</small></label>
            </div>
            <fieldset className="lab-field">
              <legend>{zh ? '谁能看到' : 'Who can see it'}</legend>
              <div className="lab-choice">
                {[['public', zh ? '公开' : 'Public', zh ? '出现在走廊里。登录用户可以直接加入，未登录访客能看到部分内容。' : 'Listed in the corridor. Anyone signed in can join; visitors see a preview.'], ['private', zh ? '私密' : 'Private', zh ? '不出现在走廊里，只能通过邀请链接加入。' : 'Not listed. People join through an invite link.']].map(([value, title, hint]) => (
                  <label key={value} className="lab-choice__option"><input type="radio" name="visibility" value={value} checked={form.visibility === value} onChange={set('visibility')} /><span><strong>{title}</strong><small>{hint}</small></span></label>
                ))}
              </div>
            </fieldset>
            <fieldset className="lab-field lab-field--box">
              <legend>{zh ? '助教' : 'Assistant'}</legend>
              <label className="lab-field"><span>{zh ? '名称' : 'Name'}</span><input value={form.agentName} onChange={set('agentName')} maxLength={12} {...invalid('agentName')} /><small>{zh ? '成员输入 @名称 来提问。最多 12 个字，不能有空格。' : 'Members type @name to ask it. Up to 12 characters, no spaces.'}</small></label>
              <label className="lab-field"><span>{zh ? '说明' : 'Instructions'}</span><textarea value={form.agentInstructions} onChange={set('agentInstructions')} maxLength={1000} rows={4} placeholder={zh ? '例如：回答量化和回测问题，优先引用资料架；涉及个股时说明不构成投资建议。' : 'For example: answer questions on backtesting, quote the shelf first, and say it is not investment advice.'} {...invalid('agentInstructions')} /><small>{zh ? '助教回答时会遵循这段说明，审核时会一起检查。' : 'The assistant follows this when it answers. It is reviewed with the application.'}</small></label>
            </fieldset>
          </fieldset>
          <div className="lab-apply__actions">
            <button type="submit" className="lab-button lab-button--dark" disabled={busy || loading || !canApply}>{busy ? (zh ? '正在提交…' : 'Submitting…') : resubmit ? (zh ? '重新提交' : 'Resubmit') : (zh ? '提交申请' : 'Submit')}</button>
            <button type="button" className="lab-button" onClick={() => navigate(resubmit ? '/groups/mine' : '/groups')}>{zh ? '取消' : 'Cancel'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}
