import React, { useEffect, useRef, useState } from 'react'
import { FolderIcon, LibraryIcon } from '../icons'
import { FileBadge, fileSize } from './FilePreview'
import { dayKey, libraryRef, listLibrary, MAX_LIBRARY_REFERENCES } from '../lib/libraryClient'
import './library.css'

export const sourceLabel = (source, zh) => ({ chat: zh ? '对话' : 'Chat', build: 'Build', local: zh ? '本机' : 'This Mac' }[source] || source)

export const isImageItem = item => item.kind !== 'folder' && /\.(?:jpe?g|png|webp|gif)$/i.test(item.name || item.title || '')
/** Pictures drawn with 画图 carry 「AI生成」 in their file name, like the mark on the picture. */
export const isGeneratedImage = item => isImageItem(item) && /AI生成/.test(item.name || item.title || '')

export function LibraryItemIcon({ item }) {
  if (item.kind === 'folder') return <span className="library-folder-badge" aria-hidden="true"><FolderIcon size={18} /></span>
  // Pictures show themselves; the media URL streams the same file the preview opens.
  if (isImageItem(item) && item.downloadUrl && !item.missing) return <img className="library-thumb" src={`${item.downloadUrl}${item.downloadUrl.includes('?') ? '&' : '?'}media=1`} alt="" loading="lazy" />
  return <FileBadge name={item.name || item.title} />
}

/** The composer's way into the library: pick up to ten items to send with the next message. */
export default function LibraryPicker({ language, selected = [], onChange, disabled }) {
  const zh = language === 'zh'
  const root = useRef(null), trigger = useRef(null), search = useRef(null)
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [items, setItems] = useState([]), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const close = (restoreFocus = false) => { setOpen(false); setQuery(''); if (restoreFocus) trigger.current?.focus() }

  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    // Typing settles before the search goes out.
    const timer = setTimeout(() => {
      setLoading(true); setError('')
      listLibrary({ q: query.trim(), limit: 40, signal: controller.signal })
        .then(data => setItems(data.items || []))
        .catch(cause => { if (!controller.signal.aborted) setError(cause.message) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }, query ? 220 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [open, query])
  useEffect(() => {
    if (!open) return undefined
    const outside = event => { if (!root.current?.contains(event.target)) close() }
    document.addEventListener('pointerdown', outside)
    if (!window.matchMedia?.('(pointer: coarse)').matches) search.current?.focus()
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  const chosen = new Set(selected.map(item => item.id))
  const toggle = item => {
    if (chosen.has(item.id)) onChange(selected.filter(value => value.id !== item.id))
    else if (selected.length < MAX_LIBRARY_REFERENCES) onChange([...selected, libraryRef(item)])
  }
  const today = dayKey(Date.now())
  const when = value => {
    const date = new Date(value)
    return dayKey(date) === today ? date.toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false }) : date.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' })
  }

  return <div ref={root} className="composer-library" onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); close(true) } }}>
    <button ref={trigger} type="button" className="composer-tool-button composer-library__trigger" disabled={disabled} aria-expanded={open} aria-haspopup="dialog" aria-label={zh ? '从资料库添加' : 'Add from library'} title={zh ? '从资料库添加' : 'Add from library'} onClick={() => open ? close() : setOpen(true)}>
      <LibraryIcon size={17} strokeWidth={1.6} />{selected.length > 0 && <small>{selected.length}</small>}
    </button>
    {open && <section className="composer-popover composer-library__popover" role="dialog" aria-label={zh ? '资料库' : 'Library'}>
      <header><strong>{zh ? '资料库' : 'Library'}</strong><span>{zh ? `已选 ${selected.length}/${MAX_LIBRARY_REFERENCES}` : `${selected.length}/${MAX_LIBRARY_REFERENCES} selected`}</span><button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={() => close(true)}>×</button></header>
      <input ref={search} className="composer-search" placeholder={zh ? '搜索作品…' : 'Search the library…'} aria-label={zh ? '搜索作品' : 'Search the library'} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="composer-library__list" aria-busy={loading}>
        {error ? <p className="composer-empty" role="alert">{error}</p>
          : !items.length && !loading ? <p className="composer-empty">{query ? (zh ? '没有找到匹配的作品。' : 'Nothing matches that search.') : (zh ? '资料库还是空的。在对话或 Build 里做出的作品会自动收进来。' : 'Your library is empty. Work from chats and Build lands here on its own.')}</p>
            : items.map(item => <label key={item.id} className={`composer-library__item${chosen.has(item.id) ? ' is-selected' : ''}`}>
              <input type="checkbox" checked={chosen.has(item.id)} disabled={!chosen.has(item.id) && selected.length >= MAX_LIBRARY_REFERENCES} onChange={() => toggle(item)} />
              <LibraryItemIcon item={item} />
              <span><strong title={item.path || item.name}>{item.title}</strong><small>{sourceLabel(item.source, zh)} · {when(item.createdAt)}{item.size != null ? ` · ${fileSize(item.size)}` : ''}</small></span>
            </label>)}
      </div>
      <footer className="composer-popover__foot">{zh ? '选中的作品会复制一份给 NeoHub 用；电脑上的文件和文件夹直接在原位置读取，不会复制。' : 'Selected work is copied for the AI to use; files and folders on your computer are read where they are, never copied.'}</footer>
    </section>}
  </div>
}
