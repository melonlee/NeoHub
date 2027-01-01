import { SubmitWork } from './GroupWorkflows'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftIcon, CalendarIcon, ChatIcon, EditIcon, FileIcon, FolderIcon, ListIcon, PlusIcon, SearchIcon, TrashIcon } from '../icons'
import SidebarMenuButton from './SidebarMenuButton'
import FilePreview, { fileSize } from './FilePreview'
import { LibraryItemIcon, isGeneratedImage, isImageItem, sourceLabel } from './LibraryPicker'
import {
  GENERATE_TEMPLATES, MAX_LIBRARY_REFERENCES, canLinkLocal, canRevealLocal, dayBounds, dayKey, folderFile, getFolderEntries,
  getLibraryCalendar, libraryRef, linkLocalPaths, listLibrary, pickLocalPaths, removeLibraryItem, renameLibraryItem, revealLocalPath,
} from '../lib/libraryClient'
import './library.css'

const MODE_KEY = 'neohub:library-mode'
const SOURCES = ['chat', 'build', 'local']
const LEVELS = [1, 3, 6, 10] // items per day for each shade

function readMode() {
  try { return localStorage.getItem(MODE_KEY) === 'list' ? 'list' : 'calendar' } catch { return 'calendar' }
}

const monthStart = date => new Date(date.getFullYear(), date.getMonth(), 1)
/** The six Monday-first weeks a month is drawn in. */
function monthGrid(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1 - ((month.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + index))
  return { from: days[0], to: new Date(first.getFullYear(), first.getMonth(), first.getDate() + 42), days }
}

function dayTitle(key, zh) {
  const { from } = dayBounds(key)
  const today = dayKey(Date.now())
  const yesterday = dayKey(new Date(Date.now() - 86_400_000))
  const otherYear = from.getFullYear() !== new Date().getFullYear()
  const date = zh
    ? `${otherYear ? `${from.getFullYear()}年` : ''}${from.getMonth() + 1}月${from.getDate()}日 周${'日一二三四五六'[from.getDay()]}`
    : from.toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'short', ...(otherYear ? { year: 'numeric' } : {}) })
  if (key === today) return `${zh ? '今天' : 'Today'} · ${date}`
  if (key === yesterday) return `${zh ? '昨天' : 'Yesterday'} · ${date}`
  return date
}

/** How a day is named inside a generation prompt. */
function dayScope(key, zh) {
  const { from } = dayBounds(key)
  return zh ? `${from.getMonth() + 1}月${from.getDate()}日的` : `${from.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} `
}

function ItemRow({ onSubmitWork, item, zh, checked, onToggle, onPreview, onOpenFolder, onOpenConversation, onUse, onChanged, onError }) {
  const [editing, setEditing] = useState(false), [title, setTitle] = useState(item.title), [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false)
  const inputRef = useRef(null)
  useEffect(() => { if (editing) { setTitle(item.title); inputRef.current?.focus(); inputRef.current?.select() } }, [editing, item.title])
  const act = async fn => {
    setBusy(true)
    try { await fn() } catch (error) { onError(error.message) } finally { setBusy(false) }
  }
  const save = () => act(async () => {
    const next = title.trim()
    if (next && next !== item.title) onChanged((await renameLibraryItem(item.id, next)).item)
    setEditing(false)
  })
  const remove = () => act(async () => { await removeLibraryItem(item.id); onChanged(null, item.id) })
  const time = new Date(item.createdAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  const open = item.kind === 'folder' ? () => onOpenFolder(item) : () => onPreview(item)

  return <li className={`library-item${checked ? ' is-selected' : ''}${item.missing ? ' is-missing' : ''}`}>
    <input type="checkbox" className="library-item__check" checked={checked} onChange={() => onToggle(item)} aria-label={`${zh ? '选择' : 'Select'} ${item.title}`} />
    <button type="button" className="library-item__icon" onClick={open} tabIndex={-1} aria-hidden="true"><LibraryItemIcon item={item} /></button>
    <div className="library-item__body">
      {editing
        ? <form className="library-item__rename" onSubmit={event => { event.preventDefault(); save() }}>
          <input ref={inputRef} value={title} maxLength={200} disabled={busy} aria-label={zh ? '新名称' : 'New name'} onChange={event => setTitle(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(false) } }} />
          <button type="submit" disabled={busy}>{zh ? '保存' : 'Save'}</button>
          <button type="button" onClick={() => setEditing(false)}>{zh ? '取消' : 'Cancel'}</button>
        </form>
        : <button type="button" className="library-item__title" onClick={open} title={item.kind === 'folder' ? (zh ? '查看文件夹内容' : 'Show folder contents') : (zh ? '预览' : 'Preview')}>{item.title}</button>}
      <p className="library-item__meta">
        <span className={`library-source is-${item.source}`}>{sourceLabel(item.source, zh)}</span>
        <span>{time}</span>
        {item.size != null && <span>{fileSize(item.size)}</span>}
        {item.kind === 'folder' && <span>{zh ? '文件夹' : 'Folder'}</span>}
        {isGeneratedImage(item) && <span className="library-item__aigc" title={zh ? '用画图生成的图片' : 'Drawn with AI'}>{zh ? 'AI生成' : 'AI-generated'}</span>}
        {item.missing && <span className="library-item__missing" title={zh ? '文件已被移动或删除，可以移除这一项后重新添加。' : 'Moved or deleted. Remove this item and add it again.'}>{zh ? '已失效' : 'Missing'}</span>}
        {item.path && <span className="library-item__path" title={item.path}>{item.path}</span>}
      </p>
      {item.derivedFrom?.length > 0 && <p className="library-item__derived">{zh ? '基于：' : 'Made from '}{item.derivedFrom.map(ref => ref.title).join(zh ? '、' : ', ')}</p>}
      {confirming && <p className="library-item__confirm" role="alert">
        {item.source === 'local' ? (zh ? '从资料库移除？电脑上的文件不会被删除。' : 'Remove from the library? The file on your computer stays.') : (zh ? '从资料库移除？对话里的作品仍然保留。' : 'Remove from the library? The work stays in its chat.')}
        <button type="button" disabled={busy} onClick={remove}>{zh ? '移除' : 'Remove'}</button>
        <button type="button" onClick={() => setConfirming(false)}>{zh ? '取消' : 'Cancel'}</button>
      </p>}
    </div>
    <div className="library-item__actions">
      {item.downloadUrl && !item.missing && /\.(md|markdown|jpe?g|png|webp)$/i.test(item.name || item.title) && <button type="button" title={zh ? '投稿到小组' : 'Submit to a group'} aria-label={(zh ? '投稿到小组 ' : 'Submit to a group ') + item.title} onClick={() => onSubmitWork(item)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 16V3m-6 6 6-6 6 6M4 14v6h16v-6"/></svg>
      </button>}
      <button type="button" onClick={() => onUse(item)} title={zh ? '在新对话中使用' : 'Use in a new chat'} aria-label={`${zh ? '在新对话中使用' : 'Use in a new chat'} ${item.title}`}><PlusIcon size={16} /></button>
      {item.conversationId && <button type="button" onClick={() => onOpenConversation(item.conversationId)} title={zh ? '打开来源对话' : 'Open its chat'} aria-label={`${zh ? '打开来源对话' : 'Open its chat'} ${item.title}`}><ChatIcon size={16} /></button>}
      {item.path && canRevealLocal() && <button type="button" onClick={() => revealLocalPath(item.path)} title={zh ? '在访达中显示' : 'Show in Finder'} aria-label={`${zh ? '在访达中显示' : 'Show in Finder'} ${item.title}`}><FolderIcon size={16} /></button>}
      <button type="button" onClick={() => setEditing(true)} title={zh ? '重命名' : 'Rename'} aria-label={`${zh ? '重命名' : 'Rename'} ${item.title}`}><EditIcon size={16} /></button>
      <button type="button" onClick={() => setConfirming(true)} title={zh ? '移除' : 'Remove'} aria-label={`${zh ? '移除' : 'Remove'} ${item.title}`}><TrashIcon size={16} /></button>
    </div>
  </li>
}

/**
 * A linked folder, browsed level by level. A file opens in the preview panel
 * beside it (and is edited there on the desktop) while the folder stays open.
 */
function FolderDialog({ item, zh, openedId, onPreview, onClose, onUse }) {
  const [dir, setDir] = useState('')
  const [data, setData] = useState(null), [error, setError] = useState('')
  const closeRef = useRef(null), crumbsRef = useRef(null), listRef = useRef(null), moved = useRef(false)
  useEffect(() => { closeRef.current?.focus() }, [])
  useEffect(() => {
    const controller = new AbortController()
    setData(null); setError('')
    getFolderEntries(item.id, { path: dir, signal: controller.signal }).then(setData).catch(cause => { if (!controller.signal.aborted) setError(cause.message) })
    if (crumbsRef.current) crumbsRef.current.scrollLeft = crumbsRef.current.scrollWidth
    return () => controller.abort()
  }, [item.id, dir])
  // After moving to another level, focus lands on its first entry instead of the page.
  useEffect(() => {
    if (!moved.current || !(data || error)) return
    moved.current = false
    const target = listRef.current?.querySelector('button') || closeRef.current
    target?.focus()
  }, [data, error])
  const go = path => { moved.current = true; setDir(path) }
  const crumbs = dir ? dir.split('/') : []
  const here = data?.path || (dir ? `${item.path}/${dir}` : item.path)
  return <div className="library-dialog-backdrop" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }}>
    <section className="library-dialog" role="dialog" aria-modal="true" aria-label={item.title}>
      <header><span className="library-folder-badge" aria-hidden="true"><FolderIcon size={18} /></span><div><strong>{item.title}</strong><small title={here}>{here}</small></div><button ref={closeRef} type="button" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}>×</button></header>
      <nav className="library-dialog__crumbs" aria-label={zh ? '文件夹层级' : 'Folder levels'}>
        <button type="button" className="library-dialog__up" disabled={!dir} onClick={() => go(crumbs.slice(0, -1).join('/'))} title={zh ? '上一级' : 'Up one level'} aria-label={zh ? '上一级' : 'Up one level'}><ArrowLeftIcon size={14} /></button>
        <ol ref={crumbsRef}>
          {[item.title, ...crumbs].map((name, index) => <li key={index}>
            {index === crumbs.length ? <span aria-current="location">{name}</span> : <button type="button" onClick={() => go(crumbs.slice(0, index).join('/'))}>{name}</button>}
          </li>)}
        </ol>
      </nav>
      {error ? <p className="library-dialog__note" role="alert">{error}</p>
        : !data ? <p className="library-dialog__note" role="status">{zh ? '正在读取文件夹…' : 'Reading the folder…'}</p>
          : <ul ref={listRef} className="library-dialog__entries">
            {data.entries.map(entry => {
              const path = dir ? `${dir}/${entry.name}` : entry.name
              const file = entry.kind === 'file' ? folderFile(item, path, entry.size) : null
              const opened = Boolean(file) && file.id === openedId
              return <li key={entry.name}>
                <button type="button" className={opened ? 'is-open' : undefined} aria-current={opened ? 'true' : undefined} onClick={() => (file ? onPreview(file) : go(path))}>
                  {file ? <FileIcon size={15} className="is-file" /> : <FolderIcon size={15} />}<span>{entry.name}</span><small>{file ? (entry.size != null ? fileSize(entry.size) : '') : '›'}</small>
                </button>
              </li>
            })}
            {!data.entries.length && <li className="library-dialog__note">{zh ? '文件夹是空的。' : 'This folder is empty.'}</li>}
            {data.truncated && <li className="library-dialog__note">{zh ? '只显示前 200 项。' : 'Showing the first 200 entries.'}</li>}
          </ul>}
      <footer>
        {canRevealLocal() && <button type="button" onClick={() => revealLocalPath(here)}>{zh ? '在访达中显示' : 'Show in Finder'}</button>}
        <button type="button" className="is-primary" onClick={() => onUse(item)}>{zh ? '在新对话中使用' : 'Use in a new chat'}</button>
      </footer>
    </section>
  </div>
}

/** The library: outputs from chats and Build, plus (on the desktop) linked files and folders, by day or as a list. */
export default function LibraryView({ language = 'zh', isSidebarOpen = true, onToggleSidebar, onOpenConversation, onGenerateFromLibrary, t }) {
  const zh = language === 'zh'
  const text = (key, fallback) => (typeof t === 'function' ? t(key) : fallback)
  const desktop = canLinkLocal()
  const [mode, setMode] = useState(readMode)
  const [source, setSource] = useState('')
  // Pictures only: filters what is loaded; the calendar keeps counting everything.
  const [imagesOnly, setImagesOnly] = useState(false)
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState(() => new Map())
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [submission, setSubmission] = useState(null)
  const [preview, setPreview] = useState(null), [folder, setFolder] = useState(null), [adding, setAdding] = useState('')
  // Calendar
  const [month, setMonth] = useState(() => monthStart(new Date()))
  const [day, setDay] = useState(() => dayKey(Date.now()))
  const [counts, setCounts] = useState(() => new Map())
  const [dayItems, setDayItems] = useState(null)
  // List
  const [query, setQuery] = useState(''), [items, setItems] = useState(null), [cursor, setCursor] = useState(null), [loadingMore, setLoadingMore] = useState(false)
  const grid = useMemo(() => monthGrid(month), [month])
  const dayRef = useRef('')

  useEffect(() => { try { localStorage.setItem(MODE_KEY, mode) } catch { /* the default view is fine */ } }, [mode])

  useEffect(() => {
    if (mode !== 'calendar') return undefined
    const controller = new AbortController()
    getLibraryCalendar({ from: grid.from, to: grid.to, signal: controller.signal })
      .then(data => setCounts(new Map(data.days.map(entry => [entry.day, entry]))))
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message) })
    return () => controller.abort()
  }, [mode, grid, revision])

  useEffect(() => {
    if (mode !== 'calendar') return undefined
    const controller = new AbortController()
    const { from, to } = dayBounds(day)
    listLibrary({ from, to, source, limit: 100, signal: controller.signal }).then(data => {
      setDayItems(data.items)
      // Opening a day selects what it holds, ready to generate from.
      if (dayRef.current !== `${day}|${source}`) {
        dayRef.current = `${day}|${source}`
        setSelected(new Map(data.items.slice(0, MAX_LIBRARY_REFERENCES).map(item => [item.id, item])))
      }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message) })
    return () => controller.abort()
  }, [mode, day, source, revision])

  useEffect(() => {
    if (mode !== 'list') return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => {
      listLibrary({ q: query.trim(), source, limit: 50, signal: controller.signal })
        .then(data => { setItems(data.items); setCursor(data.nextCursor) })
        .catch(cause => { if (!controller.signal.aborted) setError(cause.message) })
    }, query ? 220 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [mode, query, source, revision])

  const switchMode = next => { setMode(next); setSelected(new Map()); dayRef.current = ''; setError('') }
  const loadMore = async () => {
    setLoadingMore(true)
    try { const data = await listLibrary({ q: query.trim(), source, limit: 50, before: cursor }); setItems(current => [...current, ...data.items]); setCursor(data.nextCursor) }
    catch (cause) { setError(cause.message) } finally { setLoadingMore(false) }
  }
  const toggle = item => setSelected(current => {
    const next = new Map(current)
    if (next.has(item.id)) next.delete(item.id); else next.set(item.id, item)
    return next
  })
  // A rename returns the item; a removal returns null.
  const changed = (item, removedId) => {
    if (item) {
      const swap = list => list?.map(value => value.id === item.id ? item : value)
      setItems(swap); setDayItems(swap)
      setSelected(current => current.has(item.id) ? new Map(current).set(item.id, item) : current)
    } else {
      setSelected(current => { const next = new Map(current); next.delete(removedId); return next })
      setRevision(value => value + 1)
    }
  }
  const generate = (template, chosen = [...selected.values()]) => {
    const scope = mode === 'calendar' && chosen.every(item => dayKey(item.createdAt) === day) ? dayScope(day, zh) : ''
    onGenerateFromLibrary?.({ items: chosen.map(libraryRef), prompt: (zh ? template.prompt.zh : template.prompt.en)(scope) })
  }
  const use = item => generate(GENERATE_TEMPLATES.at(-1), [item])
  const addLocal = async kind => {
    setAdding(kind); setError(''); setNotice('')
    try {
      const paths = await pickLocalPaths(kind)
      if (!paths?.length) return
      const { items: linked } = await linkLocalPaths(paths)
      setNotice(zh ? `已添加 ${linked.length} 项，记在今天。` : `Added ${linked.length} ${linked.length === 1 ? 'item' : 'items'} to today.`)
      setMonth(monthStart(new Date())); setDay(dayKey(Date.now())); dayRef.current = ''
      setRevision(value => value + 1)
    } catch (cause) { setError(cause.message) } finally { setAdding('') }
  }

  const rowProps = { zh, onSubmitWork: setSubmission, onToggle: toggle, onPreview: setPreview, onOpenFolder: setFolder, onOpenConversation, onUse: use, onChanged: changed, onError: setError }
  const groups = useMemo(() => {
    const map = new Map()
    for (const item of (items || []).filter(item => !imagesOnly || isImageItem(item))) { const key = dayKey(item.createdAt); map.set(key, [...(map.get(key) || []), item]) }
    return [...map]
  }, [items, imagesOnly])
  const shownDayItems = dayItems && imagesOnly ? dayItems.filter(isImageItem) : dayItems
  const today = dayKey(Date.now())
  const weekdays = zh ? ['一', '二', '三', '四', '五', '六', '日'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const countOf = entry => (entry ? (source ? entry[source] : entry.total) : 0)
  const tooMany = selected.size > MAX_LIBRARY_REFERENCES

  return (
    <div className="library">
      <header className="workspace-topbar">
        <SidebarMenuButton className="new-chat-view__menu" open={isSidebarOpen} onClick={onToggleSidebar} labelOpen={text('nav.collapseSidebar', 'Collapse sidebar')} labelClosed={text('chat.openList', 'Open conversation list')} />
        <span className="workspace-topbar__title">{zh ? '资料库' : 'Library'}</span>
      </header>
      <div className="library__scroll">
        <div className="library__head">
          <div>
            <h1>{zh ? '资料库' : 'Library'}</h1>
            <p>{zh ? `你在对话和 Build 里做出的作品会自动收进来${desktop ? '，也可以添加这台电脑上的文件和文件夹' : ''}。点开某一天，可以写学习回顾、做成展示，或者带进新对话接着做。` : `Work from your chats and Build sessions lands here on its own${desktop ? ', and you can add files and folders from this computer' : ''}. Open a day to write a reflection, make a showcase, or keep going in a new chat.`}</p>
          </div>
          {desktop && <div className="library__add">
            <button type="button" disabled={Boolean(adding)} onClick={() => addLocal('file')}><PlusIcon size={15} />{zh ? '添加文件' : 'Add files'}</button>
            <button type="button" disabled={Boolean(adding)} onClick={() => addLocal('folder')}><FolderIcon size={15} />{zh ? '添加文件夹' : 'Add a folder'}</button>
          </div>}
        </div>

        <div className="library__toolbar">
          <div className="library__modes" role="tablist" aria-label={zh ? '视图' : 'View'}>
            <button type="button" role="tab" aria-selected={mode === 'calendar'} onClick={() => switchMode('calendar')}><CalendarIcon size={15} />{zh ? '日历' : 'Calendar'}</button>
            <button type="button" role="tab" aria-selected={mode === 'list'} onClick={() => switchMode('list')}><ListIcon size={15} />{zh ? '列表' : 'List'}</button>
          </div>
          <div className="library__sources" role="group" aria-label={zh ? '来源' : 'Source'}>
            {['', ...SOURCES.filter(value => value !== 'local' || desktop)].map(value => <button key={value || 'all'} type="button" aria-pressed={source === value} onClick={() => setSource(value)}>{value ? <><i className={`library-dot is-${value}`} />{sourceLabel(value, zh)}</> : (zh ? '全部' : 'All')}</button>)}
          </div>
          <button type="button" className={`library__images${imagesOnly ? ' is-on' : ''}`} aria-pressed={imagesOnly} onClick={() => setImagesOnly(value => !value)}>{zh ? '只看图片' : 'Pictures only'}</button>
          {mode === 'list' && <label className="library__search"><SearchIcon size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={zh ? '搜索名称或文件位置' : 'Search names or locations'} aria-label={zh ? '搜索作品' : 'Search the library'} />{query && <button type="button" onClick={() => setQuery('')} aria-label={zh ? '清除搜索' : 'Clear search'}>×</button>}</label>}
        </div>

        {(error || notice) && <p className={`library__message${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>{error || notice}<button type="button" onClick={() => { setError(''); setNotice('') }} aria-label={zh ? '关闭提示' : 'Dismiss'}>×</button></p>}

        {mode === 'calendar' ? (
          <div className="library__calendar">
            <section className="library-month" aria-label={zh ? '月历' : 'Month'}>
              <header>
                <strong>{month.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'long' })}</strong>
                <div>
                  <button type="button" onClick={() => setMonth(value => new Date(value.getFullYear(), value.getMonth() - 1, 1))} aria-label={zh ? '上个月' : 'Previous month'}>‹</button>
                  <button type="button" onClick={() => { setMonth(monthStart(new Date())); setDay(today) }}>{zh ? '今天' : 'Today'}</button>
                  <button type="button" onClick={() => setMonth(value => new Date(value.getFullYear(), value.getMonth() + 1, 1))} aria-label={zh ? '下个月' : 'Next month'}>›</button>
                </div>
              </header>
              <div className="library-month__weekdays" aria-hidden="true">{weekdays.map(label => <span key={label}>{label}</span>)}</div>
              <div className="library-month__grid">
                {grid.days.map(date => {
                  const key = dayKey(date)
                  const entry = counts.get(key)
                  const count = countOf(entry)
                  const level = LEVELS.filter(min => count >= min).length
                  const outside = date.getMonth() !== month.getMonth()
                  return <button key={key} type="button" className={`library-day l${level}${outside ? ' is-outside' : ''}${key === today ? ' is-today' : ''}${key === day ? ' is-selected' : ''}`}
                    aria-pressed={key === day} aria-label={`${dayTitle(key, zh)}${zh ? `，${count} 项` : `, ${count} ${count === 1 ? 'item' : 'items'}`}`}
                    onClick={() => { setDay(key); if (outside) setMonth(monthStart(date)) }}>
                    <span className="library-day__date">{date.getDate()}</span>
                    {count > 0 && <span className="library-day__count">{count}</span>}
                    {entry && <span className="library-day__dots" aria-hidden="true">{SOURCES.filter(value => entry[value] && (!source || source === value)).map(value => <i key={value} className={`library-dot is-${value}`} />)}</span>}
                  </button>
                })}
              </div>
              <p className="library-month__legend" aria-hidden="true">{SOURCES.filter(value => value !== 'local' || desktop).map(value => <span key={value}><i className={`library-dot is-${value}`} />{sourceLabel(value, zh)}</span>)}</p>
            </section>
            <section className="library-dayview" aria-label={dayTitle(day, zh)}>
              <header>
                <div><strong>{dayTitle(day, zh)}</strong><small>{shownDayItems ? (zh ? `${shownDayItems.length} 项` : `${shownDayItems.length} ${shownDayItems.length === 1 ? 'item' : 'items'}`) : ''}</small></div>
                {shownDayItems?.length > 0 && <button type="button" onClick={() => setSelected(selected.size ? new Map() : new Map(shownDayItems.slice(0, MAX_LIBRARY_REFERENCES).map(item => [item.id, item])))}>{selected.size ? (zh ? '取消全选' : 'Clear') : (zh ? '全选' : 'Select all')}</button>}
              </header>
              {!shownDayItems ? <p className="library__empty" role="status">{zh ? '正在读取…' : 'Loading…'}</p>
                : !shownDayItems.length ? <p className="library__empty">{imagesOnly ? (zh ? '这一天没有图片。' : 'No pictures from this day.') : (zh ? '这一天还没有作品。' : 'Nothing from this day.')}</p>
                  : <ul className="library-items">{shownDayItems.map(item => <ItemRow key={item.id} item={item} checked={selected.has(item.id)} {...rowProps} />)}</ul>}
            </section>
          </div>
        ) : (
          <div className="library__list">
            {!items ? <p className="library__empty" role="status">{zh ? '正在读取…' : 'Loading…'}</p>
              : !groups.length ? <p className="library__empty">{query || source || imagesOnly ? (zh ? '没有找到匹配的作品。' : 'Nothing matches.') : (zh ? '资料库还是空的。开始一次对话或 Build，做出的作品会自动出现在这里。' : 'Your library is empty. Start a chat or a Build session and what you make shows up here.')}</p>
                : groups.map(([key, list]) => <section key={key} className="library-group">
                  <h2>{dayTitle(key, zh)}<small>{list.length}</small></h2>
                  <ul className="library-items">{list.map(item => <ItemRow key={item.id} item={item} checked={selected.has(item.id)} {...rowProps} />)}</ul>
                </section>)}
            {cursor && <button type="button" className="library__more" disabled={loadingMore} onClick={loadMore}>{loadingMore ? (zh ? '正在加载…' : 'Loading…') : (zh ? '加载更多' : 'Load more')}</button>}
          </div>
        )}
      </div>

      {selected.size > 0 && <aside className="library-generate" aria-label={zh ? '用选中的作品做新东西' : 'Make something from the selection'}>
        <span className="library-generate__count">{zh ? `已选 ${selected.size} 项` : `${selected.size} selected`}{tooMany && <small>{zh ? `一次最多 ${MAX_LIBRARY_REFERENCES} 项` : `Up to ${MAX_LIBRARY_REFERENCES} at a time`}</small>}</span>
        <div>{GENERATE_TEMPLATES.map(template => <button key={template.id} type="button" disabled={tooMany} className={template.id === 'summary' ? 'is-primary' : ''} onClick={() => generate(template)}>{zh ? template.title.zh : template.title.en}</button>)}</div>
        <button type="button" className="library-generate__clear" onClick={() => setSelected(new Map())} aria-label={zh ? '清除选择' : 'Clear selection'}>×</button>
      </aside>}

      {submission && <SubmitWork item={submission} zh={zh} onClose={() => setSubmission(null)} />}
      <FilePreview file={preview} onClose={() => setPreview(null)} language={language} className="file-preview-backdrop--library" />
      {folder && <FolderDialog key={folder.id} item={folder} zh={zh} openedId={preview?.id} onPreview={setPreview} onClose={() => setFolder(null)} onUse={item => { setFolder(null); use(item) }} />}
    </div>
  )
}
