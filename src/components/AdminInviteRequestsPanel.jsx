import React, { useEffect, useRef, useState } from 'react'
import { websiteOrigin } from '../lib/desktop'
import { listAdminInviteRequests, updateAdminInviteRequest } from '../lib/authClient'
import { inviteRequestError } from '../lib/inviteRequestText'

const LABELS = {
  zh: { all: '全部', pending: '待审核', approved: '已通过', rejected: '已拒绝', unused: '未使用', used: '已使用', revoked: '已作废' },
  en: { all: 'All', pending: 'Pending', approved: 'Approved', rejected: 'Rejected', unused: 'Unused', used: 'Used', revoked: 'Revoked' },
}

function RequestNote({ record, busy, onSave, zh }) {
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState(record.note)
  if (!editing) return <div className="admin-requests__note">
    <p>{record.note || '—'}</p>
    <button type="button" disabled={busy} onClick={() => { setNote(record.note); setEditing(true) }}>{zh ? '编辑备注' : 'Edit note'}</button>
  </div>
  return <form className="admin-requests__note" onSubmit={async event => { event.preventDefault(); if (await onSave({ note })) setEditing(false) }}>
    <label htmlFor={`request-note-${record.id}`} className="sr-only">{zh ? '管理员备注' : 'Admin note'}</label>
    <textarea id={`request-note-${record.id}`} value={note} onChange={event => setNote(event.target.value)} maxLength={1000} rows={3} autoFocus disabled={busy} />
    <small>{note.length} / 1000</small>
    <div><button type="submit" disabled={busy}>{zh ? '保存备注' : 'Save note'}</button><button type="button" disabled={busy} onClick={() => setEditing(false)}>{zh ? '取消' : 'Cancel'}</button></div>
  </form>
}

export default function AdminInviteRequestsPanel({ language = 'zh' }) {
  const zh = language === 'zh'
  const labels = LABELS[zh ? 'zh' : 'en']
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('pending')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState({ requests: [], total: 0, limit: 25 })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const mutation = useRef(null)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; mutation.current?.abort() } }, [])
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setPage(1) }, 300)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    listAdminInviteRequests({ q: search, status, page, signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(data.total / data.limit))
      if (page > lastPage) { setPage(lastPage); return }
      setResult(data)
    }).catch(failure => { if (!controller.signal.aborted) setError(inviteRequestError(failure, language)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [search, status, page, revision, language])

  const update = async (id, input) => {
    if (mutation.current || loading) return false
    const controller = new AbortController()
    mutation.current = controller
    setBusy(true); setError(''); setNotice('')
    try {
      await updateAdminInviteRequest(id, input, { signal: controller.signal })
      if (controller.signal.aborted) return false
      setNotice(input.action === 'approve'
        ? (zh ? '审核已通过。请在「已通过」中复制邀请码并手动发送邮件。' : 'Approved. Find the code under Approved and send the invitation manually.')
        : (zh ? '申请记录已更新。' : 'Request updated.'))
      setRevision(value => value + 1)
      return true
    } catch (failure) {
      if (!controller.signal.aborted) setError(inviteRequestError(failure, language) + (input.action === undefined ? (zh ? ' 请点击「保存备注」重试。' : ' Click Save note to retry.') : ''))
      return false
    } finally {
      if (!controller.signal.aborted) { mutation.current = null; setBusy(false) }
    }
  }
  const copy = async value => {
    try {
      await navigator.clipboard.writeText(value)
      if (mounted.current) { setError(''); setNotice(zh ? '已复制。' : 'Copied.') }
    } catch { if (mounted.current) setError(zh ? '复制失败，请手动选择邮箱或邀请码。' : 'Copy failed. Select the email or code manually.') }
  }
  const invitation = record => zh
    ? `收件人：${record.email}\n\n欢迎加入 NeoHub！你的入驻申请已通过。\n邀请码：${record.invite.code}\n注册地址：${websiteOrigin()}/signup\n\n邀请码仅可使用一次，请妥善保管。期待看到你的作品。`
    : `To: ${record.email}\n\nWelcome to NeoHub! Your request has been approved.\nInvite code: ${record.invite.code}\nSign up: ${websiteOrigin()}/signup\n\nThis code can be used once. Keep it private. We look forward to what you create.`
  const formatDate = value => value ? new Date(value).toLocaleString(zh ? 'zh-CN' : 'en-US') : '—'
  const totalPages = Math.max(1, Math.ceil(result.total / result.limit))
  const disabled = busy || loading
  const columns = zh ? ['申请邮箱', '审核状态', '关联邀请码', '邀请发送', '管理员备注', '操作'] : ['Applicant', 'Review', 'Invite code', 'Delivery', 'Admin note', 'Actions']

  return <section className="admin-requests" aria-label={zh ? '入驻申请管理' : 'Invite request management'}>
    <div className="admin-users__toolbar">
      <div><h2>{zh ? '入驻申请' : 'Invite requests'}</h2><p>{zh ? `共 ${result.total} 条 · 审核通过后，请手动发送邀请邮件` : `${result.total} requests · Send invitation emails manually after approval`}</p></div>
      <label><span className="sr-only">{zh ? '搜索申请邮箱' : 'Search applicant email'}</span><input type="search" value={query} onChange={event => { setQuery(event.target.value); setError('') }} disabled={busy} placeholder={zh ? '搜索申请邮箱' : 'Search applicant email'} maxLength={254} /></label>
    </div>
    <div className="admin-invites__filters" role="group" aria-label={zh ? '按审核状态筛选' : 'Filter review status'}>
      {['all', 'pending', 'approved', 'rejected'].map(value => <button key={value} type="button" disabled={busy} aria-pressed={status === value} className={status === value ? 'is-selected' : ''} onClick={() => { setStatus(value); setPage(1); setError('') }}>{labels[value]}</button>)}
      <button type="button" disabled={disabled} onClick={() => { setError(''); setRevision(value => value + 1) }}>{zh ? '刷新' : 'Refresh'}</button>
    </div>
    {error && <p className="admin-users__error" role="alert">{error} <button type="button" disabled={disabled} onClick={() => { setError(''); setRevision(value => value + 1) }}>{zh ? '刷新列表' : 'Reload list'}</button></p>}
    {notice && <p className="admin-requests__notice" role="status">{notice}</p>}
    <div className="admin-users__table-wrap" aria-busy={loading}><table><thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
      {loading && <tr><td colSpan={columns.length} role="status">{zh ? '正在加载…' : 'Loading…'}</td></tr>}
      {result.requests.length ? result.requests.map(record => <tr key={record.id}>
          <td><strong className="admin-requests__email">{record.email}</strong><span className="admin-users__email">{formatDate(record.createdAt)}</span><button type="button" className="admin-requests__copy-email" onClick={() => copy(record.email)}>{zh ? '复制邮箱' : 'Copy email'}</button></td>
          <td><span className={`admin-users__status ${record.status === 'approved' ? 'is-active' : ''}`}>{labels[record.status]}</span>{record.reviewedAt && <><span className="admin-users__email">{formatDate(record.reviewedAt)}</span><span className="admin-users__email">{record.reviewedBy?.email}</span></>}</td>
          <td>{record.invite ? <><code className="admin-invites__code">{record.invite.code}</code><span className="admin-users__email">{labels[record.invite.status]}</span>{record.invite.usedBy && <span className="admin-users__email">{zh ? '使用者：' : 'Used by: '}{record.invite.usedBy.email}</span>}
            {record.invite.status === 'unused' && <div className="admin-requests__actions"><button type="button" onClick={() => copy(record.invite.code)}>{zh ? '复制邀请码' : 'Copy code'}</button><button type="button" onClick={() => copy(invitation(record))}>{zh ? '复制邀请文案' : 'Copy invitation'}</button></div>}</> : '—'}</td>
          <td>{record.sentAt ? <><span>{zh ? '已发送' : 'Sent'}</span><span className="admin-users__email">{formatDate(record.sentAt)}</span></> : <span>{zh ? '未发送' : 'Not sent'}</span>}
            {record.status === 'approved' && record.invite?.status !== 'revoked' && !record.sentAt && <div className="admin-requests__actions"><button type="button" disabled={disabled} onClick={() => update(record.id, { action: 'mark_sent', expectedInviteCode: record.invite.code })}>{zh ? '标记已发送' : 'Mark as sent'}</button></div>}</td>
          <td><RequestNote record={record} zh={zh} busy={disabled} onSave={input => update(record.id, input)} /></td>
          <td><div className="admin-requests__actions">
            {record.status === 'pending' && <><button type="button" disabled={disabled} onClick={() => update(record.id, { action: 'approve' })}>{zh ? '通过并生成邀请码' : 'Approve & create code'}</button><button type="button" disabled={disabled} onClick={() => update(record.id, { action: 'reject' })}>{zh ? '拒绝' : 'Reject'}</button></>}
            {record.status === 'rejected' && <button type="button" disabled={disabled} onClick={() => update(record.id, { action: 'reopen' })}>{zh ? '重新打开' : 'Reopen'}</button>}
            {record.invite?.status === 'revoked' && <button type="button" disabled={disabled} onClick={() => update(record.id, { action: 'regenerate' })}>{zh ? '重新生成邀请码' : 'Generate replacement'}</button>}
          </div></td>
        </tr>) : !loading && <tr><td colSpan={columns.length} className="admin-users__empty">{zh ? '暂无申请记录' : 'No requests found'}</td></tr>}
    </tbody></table></div>
    <nav className="admin-users__pagination" aria-label={zh ? '申请记录分页' : 'Request pages'}><button type="button" disabled={disabled || page <= 1} onClick={() => setPage(value => value - 1)}>{zh ? '上一页' : 'Previous'}</button><span>{page} / {totalPages}</span><button type="button" disabled={disabled || page >= totalPages} onClick={() => setPage(value => value + 1)}>{zh ? '下一页' : 'Next'}</button></nav>
  </section>
}
