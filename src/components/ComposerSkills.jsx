import React, { useEffect, useRef, useState } from 'react'
import { installSkill, listSkills, removeSkill, setSkillEnabled } from '../lib/skillClient'
import { skillDisplay } from '../lib/skillDisplay'
import './composer-builtin-skills.css'

function SkillIcon({ wand = false }) {
  return <svg width={wand ? '14' : '16'} height={wand ? '14' : '16'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{wand ? <><path d="m15 4 5 5M4 20l16-16M4 4h.01M9 2h.01M22 15h.01"/><path d="m2 7 2-3 3-2M18 20l2-2 2-1"/></> : <><path d="m12 3 2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7L12 3Z"/><path d="M20 2v4M18 4h4"/></>}</svg>
}

function formatSize(size) {
  if (!Number.isFinite(size)) return null
  return size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`
}

export default function ComposerSkills({ language, selected = [], onSelectionChange, disabled, onSkillsChange }) {
  const zh = language === 'zh'
  const root = useRef(null), panel = useRef(null), trigger = useRef(null), manageButton = useRef(null), search = useRef(null)
  const fileInput = useRef(null), folderInput = useRef(null), skillsRef = useRef([]), selectionRef = useRef(selected), busyRef = useRef(false), loadRevision = useRef(0)
  const [open, setOpen] = useState(false), [managing, setManaging] = useState(false), [skills, setSkills] = useState([])
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(''), [error, setError] = useState(null), [notice, setNotice] = useState(''), [removeId, setRemoveId] = useState('')
  selectionRef.current = selected
  const update = next => {
    skillsRef.current = next; setSkills(next); onSkillsChange?.(next)
    const available = new Set(next.filter(skill => skill.enabled).map(skill => skill.id))
    const remaining = selectionRef.current.filter(id => available.has(id))
    if (remaining.length !== selectionRef.current.length) onSelectionChange(remaining)
  }
  const applyMutation = next => { loadRevision.current += 1; setLoading(false); update(next) }
  const close = (restoreFocus = false) => {
    setOpen(false); setManaging(false); setRemoveId(''); setQuery(''); setFilter('all')
    if (restoreFocus) trigger.current?.focus()
  }
  const refresh = async signal => {
    const revision = ++loadRevision.current
    setLoading(true); setError(null)
    try {
      const data = await listSkills({ signal })
      if (!signal?.aborted && revision === loadRevision.current) update(data.skills || [])
    } catch (cause) {
      if (!signal?.aborted && revision === loadRevision.current) setError({ message: cause.message, load: true })
    } finally {
      if (!signal?.aborted && revision === loadRevision.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    refresh(controller.signal)
    return () => controller.abort()
  }, [open])
  useEffect(() => {
    if (!open) return undefined
    const outside = event => { if (!root.current?.contains(event.target)) close() }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  useEffect(() => {
    // Touch: don't pop the keyboard over the list just because the panel opened.
    if (open) (managing && !window.matchMedia?.('(pointer: coarse)').matches ? search.current : manageButton.current)?.focus()
  }, [open, managing])
  useEffect(() => {
    if (removeId) panel.current?.querySelector('.composer-skill__confirm-cancel')?.focus()
  }, [removeId])

  const act = async (key, fn) => {
    if (busyRef.current) return
    const previousFocus = document.activeElement
    busyRef.current = true
    // A list response started before this mutation must not restore stale state.
    loadRevision.current += 1
    setLoading(false); setBusy(key); setError(null); setNotice('')
    try { await fn() } catch (cause) { setError({ message: cause.message }) }
    finally {
      busyRef.current = false; setBusy('')
      requestAnimationFrame(() => {
        if (!panel.current || document.activeElement !== document.body) return
        if (panel.current.contains(previousFocus) && !previousFocus.disabled) previousFocus.focus()
        else (search.current || manageButton.current)?.focus()
      })
    }
  }
  const install = event => {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    act('install', async () => {
      const result = await installSkill(files)
      if (!result?.skill) throw new Error(zh ? '没有收到安装结果。重新加载技能列表，看看是否已经装好。' : 'No installation result came back. Reload the skill list to check whether it installed.')
      applyMutation([...skillsRef.current.filter(item => item.id !== result.skill.id), result.skill])
      setQuery(''); setFilter('all')
      setNotice(zh ? `${result.skill.name} 安装好了，用得上时会自动调用。` : `${result.skill.name} is installed and will be used when it fits.`)
    })
  }
  const toggleSelection = skill => {
    onSelectionChange(selected.includes(skill.id) ? selected.filter(id => id !== skill.id) : [...selected, skill.id])
  }
  const toggleEnabled = skill => act(`toggle:${skill.id}`, async () => {
    const data = await setSkillEnabled(skill.id, !skill.enabled)
    applyMutation(skillsRef.current.map(item => item.id === skill.id ? data.skill : item))
    setNotice(zh ? `${skill.name} 已${data.skill.enabled ? '启用' : '停用'}。` : `${skill.name} ${data.skill.enabled ? 'enabled' : 'disabled'}.`)
  })
  const cancelRemove = id => {
    setRemoveId('')
    panel.current?.querySelector(`[data-remove-skill="${CSS.escape(id)}"]`)?.focus()
  }
  const uninstall = skill => act(`remove:${skill.id}`, async () => {
    await removeSkill(skill.id)
    applyMutation(skillsRef.current.filter(item => item.id !== skill.id))
    setRemoveId(''); setNotice(zh ? `${skill.name} 已卸载。` : `${skill.name} uninstalled.`)
    search.current?.focus()
  })
  const handleKeys = event => {
    if (event.key === 'Enter' && event.target === search.current) { event.preventDefault(); event.stopPropagation() }
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation()
      if (removeId && !busy) cancelRemove(removeId)
      else close(true)
    }
    if (event.key !== 'Tab' || !open) return
    const focusable = Array.from(panel.current?.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden]), summary, a[href]') || []).filter(element => element.getClientRects().length)
    if (!focusable.length) return
    const first = focusable[0], last = focusable.at(-1)
    if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus() }
  }
  const filtered = skills.filter(skill => { const label = skillDisplay(skill, language); return `${skill.name} ${skill.description || ''} ${label.name} ${label.capability}`.toLowerCase().includes(query.trim().toLowerCase()) && (filter === 'all' || (filter === 'enabled' ? skill.enabled : !skill.enabled)) })
  const enabledCount = skills.filter(skill => skill.enabled).length
  const locked = disabled || loading || Boolean(busy)

  return <div ref={root} className="composer-skills" onKeyDown={handleKeys}>
    <button ref={trigger} type="button" className="composer-tool-button composer-skills__trigger" disabled={disabled} aria-expanded={open} aria-haspopup="dialog" aria-label={zh ? '技能' : 'Skills'} title={zh ? '技能' : 'Skills'} onClick={() => open ? close() : setOpen(true)}><SkillIcon/>{selected.length > 0 && <small>{selected.length}</small>}</button>
    {open && <section ref={panel} className={`composer-popover composer-skills__popover ${managing ? 'composer-skills__management' : 'composer-skills__quick'}`} role="dialog" aria-label={zh ? (managing ? '技能管理' : '技能') : (managing ? 'Manage skills' : 'Skills')}>
      <header><strong>{zh ? (managing ? '技能管理' : '技能') : (managing ? 'Manage skills' : 'Skills')}</strong><button ref={manageButton} type="button" className="composer-skills__manage" onClick={() => { setManaging(!managing); setQuery(''); setFilter('all'); setRemoveId('') }}>{managing ? (zh ? '返回' : 'Back') : (zh ? '管理' : 'Manage')}</button></header>
      {managing && <>
        <div className="composer-skills__search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input ref={search} className="composer-search" placeholder={zh ? '搜索已安装技能…' : 'Search installed skills…'} aria-label={zh ? '搜索技能' : 'Search skills'} value={query} onChange={event => setQuery(event.target.value)}/>{query && <button type="button" aria-label={zh ? '清除搜索' : 'Clear search'} onClick={() => { setQuery(''); search.current?.focus() }}>×</button>}</div>
        <div className="composer-skills__filters" role="group" aria-label={zh ? '技能状态' : 'Skill status'}>{[['all', zh ? '全部' : 'All', skills.length], ['enabled', zh ? '已启用' : 'Enabled', enabledCount], ['disabled', zh ? '未启用' : 'Disabled', skills.length - enabledCount]].map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setRemoveId('') }}>{label}<span>{count}</span></button>)}</div>
        <p className="composer-skills__explanation">{zh ? '已启用的技能会在用得上时自动调用；勾选某个技能，下一条消息一定会用它。' : 'Enabled skills are used automatically when they fit. Check a skill to make sure your next message uses it.'}</p>
      </>}
      {!managing && <p className="composer-skills__explanation">{zh ? '技能是 NeoHub 做某类作品的方法，比如做演示稿、写数据报告。用得上时会自动调用；勾选后，下一条消息一定会用它。' : 'A skill is a method the AI follows for one kind of work, like slides or a data report. It is used automatically when it fits; check one to make sure your next message uses it.'}</p>}
      <div className={managing ? 'composer-skills__list' : 'composer-skills__quick-list'} aria-busy={loading}>
        {loading ? <p className="composer-empty" role="status">{zh ? '正在加载技能…' : 'Loading skills…'}</p> : !filtered.length ? (!error?.load && <div className="composer-empty"><p>{skills.length ? (zh ? '没有匹配的技能' : 'No matching skills') : (zh ? '还没有安装技能' : 'No skills installed yet')}</p>{(query || filter !== 'all') && <button type="button" onClick={() => { setQuery(''); setFilter('all'); search.current?.focus() }}>{zh ? '清除筛选' : 'Clear filters'}</button>}</div>) : filtered.map(skill => managing ? <article className={`composer-skill${!skill.enabled ? ' is-disabled' : ''}`} key={skill.id}>
          <div className="composer-skill__main">
            <label className="composer-skill__select"><input type="checkbox" checked={selected.includes(skill.id)} disabled={locked || !skill.enabled} aria-label={`${zh ? '下一条消息使用' : 'Use in next message'} ${skill.name}`} onChange={() => toggleSelection(skill)}/><span><strong>{skillDisplay(skill, language).name}{skillDisplay(skill, language).name !== skill.name && <span className="composer-skill__id">{skill.name}</span>}{skill.builtin && <span className="composer-skill__builtin">{zh ? '内置' : 'Built-in'}</span>}</strong><small>{(zh && skillDisplay(skill, language).capability) || skill.description || (zh ? '暂无描述' : 'No description')}</small></span></label>
            <div className="composer-skill__actions"><button type="button" className={`composer-switch${skill.enabled ? ' is-enabled' : ''}`} role="switch" aria-checked={skill.enabled} aria-label={`${zh ? '启用技能' : 'Enable skill'} ${skill.name}`} title={zh ? (skill.enabled ? '停用技能' : '启用技能') : (skill.enabled ? 'Disable skill' : 'Enable skill')} disabled={locked} onClick={() => toggleEnabled(skill)}><span/></button></div>
          </div>
          <div className="composer-skill__meta"><span>{busy === `toggle:${skill.id}` ? (zh ? '正在更新…' : 'Updating…') : skill.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '未启用' : 'Disabled')}</span>{selected.includes(skill.id) && <span>{zh ? '下条消息使用' : 'Pinned for next message'}</span>}{!skill.builtin && <button type="button" className="composer-skill__remove" data-remove-skill={skill.id} disabled={locked} onClick={() => setRemoveId(removeId === skill.id ? '' : skill.id)} aria-label={`${zh ? '卸载' : 'Uninstall'} ${skill.name}`}>{zh ? '卸载' : 'Uninstall'}</button>}</div>
          <details className="composer-skill__details"><summary>{zh ? '技能详情' : 'Skill details'}{skill.warnings?.length > 0 && <span>{zh ? '含兼容性说明' : 'Compatibility notes'}</span>}</summary><div className="composer-skill__detail-body"><p>{skill.description || (zh ? '暂无描述' : 'No description')}</p><dl>{Number.isFinite(skill.fileCount) && <><dt>{zh ? '文件' : 'Files'}</dt><dd>{skill.fileCount}{formatSize(skill.size) && ` · ${formatSize(skill.size)}`}</dd></>}{skill.license && <><dt>{zh ? '许可' : 'License'}</dt><dd>{skill.license}</dd></>}{skill.source && <><dt>{zh ? '来源' : 'Source'}</dt><dd>{skill.sourceUrl ? <a href={skill.sourceUrl} target="_blank" rel="noopener noreferrer" title={skill.sourceCommit}>{skill.source} ↗</a> : skill.source}</dd></>}</dl>{!skill.enabled && <p className="composer-skill__hint">{zh ? '启用后，用得上时会自动调用，也可以勾选给下一条消息用。' : 'Enable it to have it used automatically, or check it for your next message.'}</p>}{skill.warnings?.length > 0 && <div className="composer-skill__compatibility"><strong>{zh ? '兼容性说明' : 'Compatibility notes'}</strong><ul>{skill.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}</div></details>
          {!skill.builtin && removeId === skill.id && <div className="composer-skill__confirm" role="group" aria-label={zh ? '确认卸载技能' : 'Confirm uninstall'}><div><strong>{zh ? `卸载 ${skill.name}？` : `Uninstall ${skill.name}?`}</strong><p>{zh ? '卸载后就不能用了，之后可以重新安装。已有的对话和作品都会保留。' : 'You can install it again later. Your conversations and works stay.'}</p></div><div><button type="button" className="composer-skill__confirm-cancel" disabled={locked} onClick={() => cancelRemove(skill.id)}>{zh ? '取消' : 'Cancel'}</button><button type="button" className="composer-skill__confirm-remove" disabled={locked} onClick={() => uninstall(skill)}>{busy === `remove:${skill.id}` ? (zh ? '正在卸载…' : 'Uninstalling…') : (zh ? '卸载' : 'Uninstall')}</button></div></div>}
        </article> : <label className={`composer-skills__quick-row${!skill.enabled ? ' is-disabled' : ''}`} key={skill.id} title={skill.enabled ? (skillDisplay(skill, language).capability ? `${skillDisplay(skill, language).name}：${skillDisplay(skill, language).capability}` : skill.description) : (zh ? '这个技能还没启用，点右上角「管理」打开它。' : 'This skill is off. Turn it on under Manage.')}>
          <input type="checkbox" checked={selected.includes(skill.id)} disabled={locked || !skill.enabled} onChange={() => toggleSelection(skill)}/><SkillIcon wand/><span className="composer-skills__quick-copy"><strong>{skillDisplay(skill, language).name}</strong>{skillDisplay(skill, language).capability && <small>{skillDisplay(skill, language).capability}</small>}</span>{!skill.enabled && <small className="composer-skills__quick-state">{zh ? '未启用' : 'Disabled'}</small>}
        </label>)}
      </div>
      {error && <div className="composer-inline-error" role="alert"><span>{error.message}</span>{error.load && <button type="button" disabled={loading || Boolean(busy)} onClick={() => refresh()}>{zh ? '重新加载' : 'Reload'}</button>}</div>}
      {notice && <p className="composer-inline-notice" role="status">{notice}</p>}
      {managing && <footer className="composer-skills__install"><input ref={fileInput} type="file" accept=".zip,.md" hidden onChange={install}/><input ref={folderInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={install}/><div><button type="button" disabled={locked} onClick={() => fileInput.current?.click()}>{busy === 'install' ? <><span className="composer-spinner" aria-hidden="true"/>{zh ? '正在安装…' : 'Installing…'}</> : (zh ? '＋ 安装 ZIP / SKILL.md' : '＋ Install ZIP / SKILL.md')}</button><button type="button" disabled={locked} onClick={() => folderInput.current?.click()}>{zh ? '选择文件夹' : 'Select folder'}</button></div><p>{zh ? '每次安装一个技能，最多 100 个文件，共 8 MB。' : 'One skill at a time. Up to 100 files, 8 MB total.'}</p></footer>}
    </section>}
  </div>
}
