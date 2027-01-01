import React, { useEffect, useState } from 'react'
import { createAdminInvites, listAdminInvites, revokeAdminInvite } from '../lib/authClient'

const STATUS_LABELS = {
  zh: { all: '全部', unused: '未使用', used: '已使用', revoked: '已作废' },
  en: { all: 'All', unused: 'Unused', used: 'Used', revoked: 'Revoked' },
}

export default function AdminInvitesPanel({ language = 'zh' }) {
  const zh = language === 'zh'
  const labels = STATUS_LABELS[zh ? 'zh' : 'en']
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [count, setCount] = useState(5)
  const [plan, setPlan] = useState('free')
  const [result, setResult] = useState({ invites: [], total: 0, limit: 25 })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    listAdminInvites({ status, page, signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult(data)
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [status, page, revision])

  const run = async (key, action) => {
    if (busy) return
    setBusy(key)
    setError('')
    try {
      await action()
      setRevision(value => value + 1)
    } catch (failure) { setError(failure.message) } finally { setBusy('') }
  }
  const generate = () => run('generate', async () => { await createAdminInvites(Number(count), { plan }); setStatus('unused'); setPage(1) })
  const revoke = code => run(code, () => revokeAdminInvite(code))
  const copy = async code => {
    try { await navigator.clipboard.writeText(code); setCopied(code) } catch { setError(zh ? '复制失败，请手动选择邀请码。' : 'Copy failed. Select the code manually.') }
  }
  const formatDate = value => value ? new Date(value).toLocaleString(zh ? 'zh-CN' : 'en-US') : '—'
  const totalPages = Math.max(1, Math.ceil(result.total / result.limit))
  const columns = [zh ? '邀请码' : 'Code', zh ? '套餐' : 'Plan', zh ? '状态' : 'Status', zh ? '生成时间' : 'Created', zh ? '使用者' : 'Used by', zh ? '使用时间' : 'Used at', zh ? '操作' : 'Action']

  return <>
    <div className="admin-users__toolbar">
      <div><h2>{zh ? '邀请码' : 'Invite codes'}</h2><p>{zh ? `共 ${result.total} 个 · 默认生成成员邀请码` : `${result.total} codes · new codes open the free tier by default`}</p></div>
      <div className="admin-invites__actions">
        <label><span className="sr-only">{zh ? '生成数量' : 'How many'}</span><input type="number" min={1} max={50} value={count} onChange={event => setCount(event.target.value)} /></label>
        <label><span className="sr-only">{zh ? '会员等级' : 'Tier'}</span><select value={plan} onChange={event => setPlan(event.target.value)}>
          <option value="free">{zh ? '成员' : 'Member'}</option>
          <option value="pro">{zh ? '创作者' : 'Creator'}</option>
        </select></label>
        <button type="button" className="admin-invites__generate" disabled={Boolean(busy) || !(Number(count) >= 1 && Number(count) <= 50)} onClick={generate}>{busy === 'generate' ? '…' : zh ? '生成邀请码' : 'Generate'}</button>
      </div>
    </div>
    <div className="admin-invites__filters" role="group" aria-label={zh ? '按状态筛选' : 'Filter by status'}>
      {Object.keys(labels).map(key => <button key={key} type="button" aria-pressed={status === key} className={status === key ? 'is-selected' : ''} onClick={() => { setStatus(key); setPage(1) }}>{labels[key]}</button>)}
    </div>
    {error && <p className="admin-users__error" role="alert">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>{zh ? '重试' : 'Retry'}</button></p>}
    <div className="admin-users__table-wrap" aria-busy={loading}><table><thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
      {loading ? <tr><td colSpan={columns.length} className="admin-users__empty" role="status">{zh ? '正在加载…' : 'Loading…'}</td></tr>
        : result.invites.length ? result.invites.map(invite => <tr key={invite.code}>
          <td><code className="admin-invites__code">{invite.code}</code> <button type="button" className="admin-invites__copy" onClick={() => copy(invite.code)}>{copied === invite.code ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</button></td>
          <td>{invite.plan === 'pro' ? (zh ? '创作者' : 'Creator') : (zh ? '成员' : 'Member')}</td>
          <td><span className={`admin-users__status ${invite.status === 'unused' ? 'is-active' : ''}`}>{labels[invite.status]}</span></td>
          <td>{formatDate(invite.createdAt)}</td>
          <td>{invite.usedBy ? <><strong>{invite.usedBy.displayName || '—'}</strong><span className="admin-users__email">{invite.usedBy.email}</span></> : '—'}</td>
          <td>{formatDate(invite.usedAt)}</td>
          <td>{invite.status === 'unused' ? <button type="button" disabled={Boolean(busy)} onClick={() => revoke(invite.code)}>{busy === invite.code ? '…' : zh ? '作废' : 'Revoke'}</button> : '—'}</td>
        </tr>)
        : <tr><td colSpan={columns.length} className="admin-users__empty">{zh ? '暂无邀请码' : 'No invite codes'}</td></tr>}
    </tbody></table></div>
    <nav className="admin-users__pagination" aria-label={zh ? '邀请码分页' : 'Invite pages'}><button type="button" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>{zh ? '上一页' : 'Previous'}</button><span>{page} / {totalPages}</span><button type="button" disabled={loading || page >= totalPages} onClick={() => setPage(value => value + 1)}>{zh ? '下一页' : 'Next'}</button></nav>
  </>
}
