import React, { useEffect, useRef, useState } from 'react'
import { listAdminUsers, setAdminUserPlan, setAdminUserStatus, setAdminUserTokenLimit } from '../lib/authClient'
import { formatExactTokens } from '../lib/accountUsage'
import { roleLabel } from '../lib/capabilities'

const WAN = 10_000

/** This week's usage against the allowance, with an inline editor for a per-account override. */
function QuotaCell({ record, language, onSaved }) {
  const zh = language === 'zh'
  const weekly = record.usage?.weekly
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!weekly) return '—'
  const save = async limit => {
    setBusy(true); setError('')
    try { await setAdminUserTokenLimit(record.id, limit); setEditing(false); onSaved() } catch (failure) { setError(failure.message) } finally { setBusy(false) }
  }
  const submit = event => {
    event.preventDefault()
    const amount = Number(value)
    if (value.trim() === '' || !Number.isFinite(amount) || amount < 0) { setError(zh ? '请输入不小于 0 的数字' : 'Enter a number ≥ 0'); return }
    save(Math.round(amount * WAN))
  }
  const ratio = weekly.limit ? Math.min(1, (weekly.used + (weekly.reserved || 0)) / weekly.limit) : 0
  if (editing) {
    return <form className="admin-quota__form" onSubmit={submit}>
      <label><span className="sr-only">{zh ? '每周额度（万 Tokens）' : 'Weekly allowance (×10k tokens)'}</span><input type="number" min="0" step="any" autoFocus value={value} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setEditing(false) }} /></label>
      <span>{zh ? '万' : '×10k'}</span>
      <button type="submit" disabled={busy}>{zh ? '保存' : 'Save'}</button>
      {weekly.custom && <button type="button" disabled={busy} onClick={() => save(null)}>{zh ? '恢复默认' : 'Reset'}</button>}
      <button type="button" disabled={busy} onClick={() => setEditing(false)}>{zh ? '取消' : 'Cancel'}</button>
      {error && <small role="alert">{error}</small>}
    </form>
  }
  return <div className="admin-quota">
    <div className="admin-quota__line">
      <span>{formatExactTokens(weekly.used, language)} / {formatExactTokens(weekly.limit, language)}</span>
      {weekly.custom && <em>{zh ? '自定义' : 'Custom'}</em>}
      <button type="button" onClick={() => { setValue(String(weekly.limit / WAN)); setError(''); setEditing(true) }}>{zh ? '调整' : 'Edit'}</button>
    </div>
    <i className={`admin-quota__bar${ratio >= 0.9 ? ' is-full' : ''}`}><b style={{ width: `${ratio * 100}%` }} /></i>
    <small>{zh ? '周额度可用' : 'Weekly available'} {formatExactTokens(weekly.remaining, language)} · {zh ? '预留' : 'Held'} {formatExactTokens(weekly.reserved ?? 0, language)}</small>
    {record.usage.voice && <small className="admin-quota__voice">{zh ? 'Build 语音' : 'Build voice'} {record.usage.voice.limit ? `${formatExactTokens(record.usage.voice.used, language)} / ${formatExactTokens(record.usage.voice.limit, language)}` : (zh ? '未开通' : 'not included')}</small>}
  </div>
}

export default function AdminUsersPanel({ user, language = 'zh' }) {
  const zh = language === 'zh'
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState({ users: [], total: 0, limit: 25 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [updating, setUpdating] = useState('')
  const [revision, setRevision] = useState(0)
  const mutationRef = useRef(null)
  const searchVersion = useRef(0)
  useEffect(() => () => mutationRef.current?.abort(), [])
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setPage(1) }, 300)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    const controller = new AbortController()
    searchVersion.current += 1
    setLoading(true)
    setError('')
    listAdminUsers({ q: search, page, signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult(data)
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [search, page, revision])

  const mutate = async (record, request) => {
    if (updating) return
    const controller = new AbortController()
    const version = searchVersion.current
    mutationRef.current = controller
    setUpdating(record.id)
    setError('')
    try {
      await request(controller.signal)
      if (!controller.signal.aborted && version === searchVersion.current) setRevision(value => value + 1)
    } catch (failure) {
      if (!controller.signal.aborted && version === searchVersion.current) setError(failure.message)
    } finally { if (!controller.signal.aborted) setUpdating('') }
  }
  const changeStatus = record => mutate(record, signal => setAdminUserStatus(record.id, record.status === 'active' ? 'disabled' : 'active', { signal }))
  const changePlan = (record, plan) => mutate(record, signal => setAdminUserPlan(record.id, plan, { signal }))
  const formatDate = value => value ? new Date(value).toLocaleString(zh ? 'zh-CN' : 'en-US') : '—'
  const totalPages = Math.max(1, Math.ceil(result.total / result.limit))
  return <>
    <div className="admin-users__toolbar"><div><h2>{zh ? '注册用户' : 'Registered users'}</h2><p>{zh ? `共 ${result.total} 位用户` : `${result.total} users`}</p></div><label><span className="sr-only">{zh ? '搜索邮箱或昵称' : 'Search email or name'}</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={zh ? '搜索邮箱或昵称' : 'Search email or name'} /></label></div>
    {error && <p className="admin-users__error" role="alert">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>{zh ? '重试' : 'Retry'}</button></p>}
    <div className="admin-users__table-wrap" aria-busy={loading}><table><thead><tr>{[zh ? '用户' : 'User', zh ? '角色' : 'Role', zh ? '套餐' : 'Plan', zh ? '状态' : 'Status', zh ? '注册时间' : 'Registered', zh ? '最近登录' : 'Last login', zh ? '会话数' : 'Chats', zh ? '周额度已用 / 上限' : 'Weekly used / limit', zh ? '累计 Tokens' : 'Total tokens', zh ? '奖励余额' : 'Bonus', zh ? '操作' : 'Action'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
      {loading ? <tr><td colSpan={11} className="admin-users__empty" role="status">{zh ? '正在加载…' : 'Loading…'}</td></tr> : result.users.length ? result.users.map(record => <tr key={record.id}><td><strong>{record.displayName || '—'}</strong><span className="admin-users__email">{record.email}</span></td><td>{roleLabel(record.role, language)}</td><td className="admin-users__plan">{record.id === user.id ? (record.plan === 'pro' ? (zh ? '创作者' : 'Creator') : (zh ? '成员' : 'Member'))
        : <label><span className="sr-only">{zh ? '会员等级' : 'Tier'}</span><select value={record.plan} disabled={Boolean(updating)} onChange={event => changePlan(record, event.target.value)}>
          <option value="free">{zh ? '成员' : 'Member'}</option>
          <option value="pro">{zh ? '创作者' : 'Creator'}</option>
        </select></label>}
        </td><td><span className={`admin-users__status ${record.status === 'active' ? 'is-active' : ''}`}>{record.status === 'active' ? (zh ? '正常' : 'Active') : (zh ? '已停用' : 'Disabled')}</span></td><td>{formatDate(record.createdAt)}</td><td>{formatDate(record.lastLoginAt)}</td><td>{Number(record.conversationCount || 0).toLocaleString()}</td><td><QuotaCell record={record} language={language} onSaved={() => setRevision(value => value + 1)} /></td><td>{Number(record.totalTokens || 0).toLocaleString()}</td><td>{Number(record.bonusTokens || 0).toLocaleString()}</td><td>{record.id === user.id ? <span>{zh ? '当前账号' : 'You'}</span> : <button type="button" disabled={Boolean(updating)} onClick={() => changeStatus(record)}>{updating === record.id ? '…' : record.status === 'active' ? (zh ? '停用' : 'Disable') : (zh ? '启用' : 'Enable')}</button>}</td></tr>) : <tr><td colSpan={11} className="admin-users__empty">{zh ? '未找到用户' : 'No users found'}</td></tr>}
    </tbody></table></div>
    <nav className="admin-users__pagination" aria-label={zh ? '用户分页' : 'User pages'}><button type="button" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>{zh ? '上一页' : 'Previous'}</button><span>{page} / {totalPages}</span><button type="button" disabled={loading || page >= totalPages} onClick={() => setPage(value => value + 1)}>{zh ? '下一页' : 'Next'}</button></nav>
  </>
}
