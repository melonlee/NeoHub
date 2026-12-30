import React, { useEffect, useRef, useState } from 'react'
import { listAdminUsers, setAdminUserRole } from '../lib/authClient'
import { ADMIN_CAPABILITIES, ROLES, capabilitiesFor, roleLabel } from '../lib/capabilities'
import { ADMIN_SECTIONS, sectionLabel } from '../lib/adminSections'

/** 角色权限: what each role may open, and which account holds which role. */
export default function AdminRolesPanel({ user, language = 'zh' }) {
  const zh = language === 'zh'
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [result, setResult] = useState({ users: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [updating, setUpdating] = useState('')
  const [revision, setRevision] = useState(0)
  const mutation = useRef(null)
  useEffect(() => () => mutation.current?.abort(), [])
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    listAdminUsers({ q: search, limit: 50, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult(data) })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [search, revision])

  const change = async (record, role) => {
    if (updating) return
    const controller = new AbortController()
    mutation.current = controller
    setUpdating(record.id)
    setError('')
    try {
      await setAdminUserRole(record.id, role, { signal: controller.signal })
      if (!controller.signal.aborted) setRevision(value => value + 1)
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message)
    } finally { if (!controller.signal.aborted) setUpdating('') }
  }

  // Without a search this shows the role holders among the newest accounts; a
  // search widens it to everyone, which is how someone new gets promoted.
  const roster = search ? result.users : result.users.filter(record => record.role !== 'user')
  return <>
    <div className="admin-users__toolbar"><div><h2>{zh ? '角色权限' : 'Roles'}</h2><p>{zh ? '运营可以处理申请与社区内容，账号、角色和客户端版本仍只有管理员能改。' : 'Operators work the queues and the community sections; accounts, roles and desktop builds stay with admins.'}</p></div></div>

    <div className="admin-roles__matrix admin-users__table-wrap"><table><thead><tr>
      <th scope="col">{zh ? '板块' : 'Section'}</th>
      {ROLES.map(role => <th key={role} scope="col">{roleLabel(role, language)}</th>)}
    </tr></thead><tbody>
      {ADMIN_SECTIONS.map(section => <tr key={section.slug}>
        <th scope="row">{sectionLabel(section, language)}</th>
        {ROLES.map(role => <td key={role} className="admin-roles__mark">{capabilitiesFor(role).includes(section.capability)
          ? <span aria-label={zh ? '可访问' : 'Allowed'}>✓</span>
          : <span className="is-off" aria-label={zh ? '不可访问' : 'Denied'}>—</span>}</td>)}
      </tr>)}
    </tbody></table></div>
    <p className="admin-roles__note">{zh
      ? `共 ${ADMIN_CAPABILITIES.length} 个板块。权限由角色推导，不单独存储。`
      : `${ADMIN_CAPABILITIES.length} sections in all. Capabilities follow from the role rather than being stored per account.`}</p>

    <div className="admin-users__toolbar"><div><h3>{zh ? '后台成员' : 'Console members'}</h3><p>{zh ? '列出最近 50 位账号中持有角色的人；搜索可找到任意账号并授予角色。' : 'Role holders among the 50 newest accounts; search to find and promote anyone else.'}</p></div><label><span className="sr-only">{zh ? '搜索邮箱或昵称' : 'Search email or name'}</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={zh ? '搜索邮箱或昵称' : 'Search email or name'} /></label></div>
    {error && <p className="admin-users__error" role="alert">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>{zh ? '重试' : 'Retry'}</button></p>}
    <div className="admin-users__table-wrap" aria-busy={loading}><table><thead><tr>
      {[zh ? '账号' : 'Account', zh ? '角色' : 'Role', zh ? '可访问板块' : 'Sections'].map(label => <th key={label} scope="col">{label}</th>)}
    </tr></thead><tbody>
      {loading ? <tr><td colSpan={3} className="admin-users__empty" role="status">{zh ? '正在加载…' : 'Loading…'}</td></tr>
        : roster.length ? roster.map(record => <tr key={record.id}>
          <td><strong>{record.displayName || '—'}</strong><span className="admin-users__email">{record.email}</span></td>
          <td>{record.id === user.id
            ? <span>{roleLabel(record.role, language)}（{zh ? '当前账号' : 'you'}）</span>
            : <label><span className="sr-only">{zh ? '角色' : 'Role'}</span><select value={record.role} disabled={Boolean(updating)} onChange={event => change(record, event.target.value)}>
              {ROLES.map(role => <option key={role} value={role}>{roleLabel(role, language)}</option>)}
            </select></label>}</td>
          <td>{capabilitiesFor(record.role).length
            ? ADMIN_SECTIONS.filter(section => capabilitiesFor(record.role).includes(section.capability)).map(section => sectionLabel(section, language)).join(zh ? '、' : ', ')
            : (zh ? '无后台权限' : 'No console access')}</td>
        </tr>) : <tr><td colSpan={3} className="admin-users__empty">{search ? (zh ? '未找到账号' : 'No account found') : (zh ? '最近的账号里没有其他后台成员' : 'No other role holders among the newest accounts')}</td></tr>}
    </tbody></table></div>
  </>
}
