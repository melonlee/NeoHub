import { AutomationAdmin } from './GroupAutomations'
import { IntelligenceAdmin } from './GroupIntelligence'
import React, { useEffect, useRef, useState } from 'react'
import { FIELD_LABELS, groupError, listAdminGroups, reviewGroup } from '../lib/groupsClient'
import './admin-lab-groups.css'

const STATUSES = ['pending', 'active', 'rejected', 'archived']
const LABELS = {
  zh: { all: '全部', pending: '待审核', active: '已上线', rejected: '未通过', archived: '已下架' },
  en: { all: 'All', pending: 'Pending', active: 'Live', rejected: 'Declined', archived: 'Closed' },
}

/** Reject and archive ask for a reason; the owner sees it on their application or group. */
function ReasonForm({ zh, action, busy, onSubmit, onCancel }) {
  const [note, setNote] = useState('')
  const required = action === 'reject'
  return (
    <form className="admin-requests__note" onSubmit={event => { event.preventDefault(); if (!required || note.trim()) onSubmit(note.trim()) }}>
      <textarea aria-label={zh ? '原因（创建者会看到）' : 'Reason (shown to the owner)'} placeholder={required ? (zh ? '拒绝原因，创建者会看到' : 'Why it was declined; the owner sees this') : (zh ? '下架原因（可选）' : 'Reason (optional)')} value={note} onChange={event => setNote(event.target.value)} maxLength={1000} rows={2} autoFocus disabled={busy} />
      <div><button type="submit" disabled={busy || (required && !note.trim())}>{action === 'reject' ? (zh ? '确认拒绝' : 'Decline') : (zh ? '确认下架' : 'Close group')}</button><button type="button" disabled={busy} onClick={onCancel}>{zh ? '取消' : 'Cancel'}</button></div>
    </form>
  )
}

/** 兴趣小组: applications to start a group, and the groups that are live or closed. */
export default function AdminLabGroupsPanel({ user,language = 'zh' }) {
  const zh = language === 'zh'
  const labels = LABELS[zh ? 'zh' : 'en']
  const fields = FIELD_LABELS[zh ? 'zh' : 'en']
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('pending')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState({ groups: [], total: 0, limit: 25, counts: {} })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [asking, setAsking] = useState(null)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setPage(1) }, 300)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    listAdminGroups({ status, q: search, page, signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(data.total / data.limit))
      if (page > lastPage) { setPage(lastPage); return }
      setResult(data)
    }).catch(failure => { if (!controller.signal.aborted) setError(groupError(failure, language)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [search, status, page, revision, language])

  const review = async (id, action, note) => {
    if (busy) return
    setBusy(true); setError('')
    try {
      await reviewGroup(id, { action, ...(note ? { note } : {}) })
      if (mounted.current) { setAsking(null); setRevision(value => value + 1) }
    } catch (failure) {
      if (mounted.current) setError(groupError(failure, language))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }
  const formatDate = value => (value ? new Date(value).toLocaleString(zh ? 'zh-CN' : 'en-US') : '—')
  const totalPages = Math.max(1, Math.ceil(result.total / result.limit))
  const disabled = busy || loading
  const columns = zh ? ['小组', '创建者', '助教', '状态与操作'] : ['Group', 'Owner', 'Assistant', 'Status and actions']

  return (
    <section className="admin-requests admin-lab-groups" aria-label={zh ? '兴趣小组管理' : 'Interest group management'}>
      <div className="admin-users__toolbar">
        <div><h2>{zh ? '兴趣小组' : 'Interest groups'}</h2><p>{zh ? `创作者申请创建，通过后上线并分配教室编号 · ${result.counts.pending || 0} 个待审核` : `Creators apply; approval opens the group and assigns its room · ${result.counts.pending || 0} pending`}</p></div>
        <label><input type="search" aria-label={zh ? '搜索小组名、链接或邮箱' : 'Search name, link or email'} value={query} onChange={event => { setQuery(event.target.value); setError('') }} disabled={busy} placeholder={zh ? '搜索小组名、链接或邮箱' : 'Search name, link or email'} maxLength={200} /></label>
      </div>
      {user?.role==='admin'&&<><IntelligenceAdmin zh={zh}/><AutomationAdmin zh={zh}/></>}
      <div className="admin-invites__filters"  role="group" aria-label={zh ? '按状态筛选' : 'Filter by status'}>
        {['all', ...STATUSES].map(value => <button key={value} type="button" disabled={busy} aria-pressed={status === value} className={status === value ? 'is-selected' : ''} onClick={() => { setStatus(value); setPage(1); setError(''); setAsking(null) }}>{labels[value]}{value !== 'all' && result.counts[value] ? ` ${result.counts[value]}` : ''}</button>)}
        <button type="button" disabled={disabled} onClick={() => { setError(''); setRevision(value => value + 1) }}>{zh ? '刷新' : 'Refresh'}</button>
      </div>
      {error && <p className="admin-users__error" role="alert">{error}</p>}
      <div className="admin-users__table-wrap" aria-busy={loading}><table><thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
        {loading && <tr><td colSpan={columns.length} role="status">{zh ? '正在加载…' : 'Loading…'}</td></tr>}
        {result.groups.length ? result.groups.map(group => (
          <tr key={group.id}>
            <td className="admin-lab-groups__content">
              <strong>{group.name}</strong>{group.room && <span className="admin-lab-groups__seed">{group.room}</span>}
              <span className="admin-users__email">/groups/{group.slug} · {fields[group.field]} · {group.visibility === 'public' ? (zh ? '公开' : 'Public') : (zh ? '私密' : 'Private')}{group.tags.length ? ` · ${group.tags.join('、')}` : ''}</span>
              <p>{group.description}</p>
              <span className="admin-users__email">{zh ? '提交于 ' : 'Submitted '}{formatDate(group.createdAt)} · {group.members} {zh ? '位成员' : 'members'} · {group.resources} {zh ? '份资料' : 'resources'}</span>
            </td>
            <td><strong>{group.owner.name || '—'}</strong><span className="admin-users__email">{group.owner.email}</span></td>
            <td className="admin-lab-groups__content"><strong>{group.agentName}</strong><p>{group.agentInstructions}</p></td>
            <td>
              <span className={`admin-users__status ${group.status === 'active' ? 'is-active' : ''}`}>{labels[group.status]}</span>
              {group.reviewNote && <span className="admin-users__email">{zh ? '原因：' : 'Reason: '}{group.reviewNote}</span>}
              {group.reviewedAt && <span className="admin-users__email">{formatDate(group.reviewedAt)}</span>}
              {asking?.id === group.id ? (
                <ReasonForm zh={zh} action={asking.action} busy={busy} onSubmit={note => review(group.id, asking.action, note)} onCancel={() => setAsking(null)} />
              ) : (
                <div className="admin-requests__actions">
                  {group.status === 'pending' && <><button type="button" disabled={disabled} onClick={() => review(group.id, 'approve')}>{zh ? '通过并上线' : 'Approve'}</button><button type="button" disabled={disabled} onClick={() => setAsking({ id: group.id, action: 'reject' })}>{zh ? '拒绝' : 'Decline'}</button></>}
                  {group.status === 'active' && <><a href={`/groups/${group.slug}?workspace=1`} target="_blank" rel="noreferrer">{zh ? '查看' : 'Open'}</a><button type="button" disabled={disabled} onClick={() => setAsking({ id: group.id, action: 'archive' })}>{zh ? '下架' : 'Close'}</button></>}
                  {group.status === 'archived' && <button type="button" disabled={disabled} onClick={() => review(group.id, 'restore')}>{zh ? '恢复上线' : 'Reopen'}</button>}
                </div>
              )}
            </td>
          </tr>
        )) : !loading && <tr><td colSpan={columns.length} className="admin-users__empty">{zh ? '没有小组' : 'No groups'}</td></tr>}
      </tbody></table></div>
      <nav className="admin-users__pagination" aria-label={zh ? '小组分页' : 'Group pages'}><button type="button" disabled={disabled || page <= 1} onClick={() => setPage(value => value - 1)}>{zh ? '上一页' : 'Previous'}</button><span>{page} / {totalPages}</span><button type="button" disabled={disabled || page >= totalPages} onClick={() => setPage(value => value + 1)}>{zh ? '下一页' : 'Next'}</button></nav>
    </section>
  )
}
