import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import MarkdownContent from './MarkdownContent'
import PreviewResizer from './PreviewResizer'
import { EyeIcon, FolderIcon, OpenExternalIcon } from '../icons'
import { apiJson } from '../lib/authClient.js'
import { canOpenLocal, canQuickLook, openLocalPath, quickLook } from '../lib/desktop.js'
import { canRevealLocal, revealLocalPath } from '../lib/libraryClient.js'
import { canExportDocument, exportMarkdown } from '../lib/documentExport.js'
import { editableDocument, sandboxDocument, serializeEditedDocument } from '../lib/preview-document.js'
import './file-preview.css'

// The Typora-style editor only loads when a desktop user opens a Markdown file.
const MarkdownEditor = lazy(() => import('./MarkdownEditor'))

export function fileSize(size = 0) {
  return size < 1024 ? `${size} B` : size < 1024 ** 2 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 ** 2).toFixed(1)} MB`
}

export function FileBadge({ name = '' }) {
  const ext = name.split('.').at(-1).slice(0, 5).toUpperCase()
  return <span className={`file-badge file-badge--${ext.toLowerCase()}`} aria-hidden="true"><svg viewBox="0 0 32 38" fill="none"><path d="M6 1h13l9 9v25a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z" fill="currentColor" opacity=".12"/><path d="M19 1v9h9" stroke="currentColor" opacity=".55"/></svg><span>{ext || 'FILE'}</span></span>
}

export function FileCards({ files = [], language = 'en', label, onPreview, compact = false }) {
  const [all, setAll] = useState(false)
  const zh = language === 'zh'
  if (!files.length) return null
  return <div className={`file-cards${compact ? ' file-cards--compact' : ''}`}>
    {label && <div className="file-cards__label">{label}</div>}
    <div className="file-cards__grid">{(all ? files : files.slice(0, 6)).map((file, i) => <div className="file-card" key={file.id || `${file.name}-${i}`}>
      <button type="button" className="file-card__open" onClick={() => onPreview?.(file)} disabled={!file.previewUrl} aria-label={`${zh ? '预览文件' : 'Preview file'} ${file.name}`}><FileBadge name={file.name}/><span className="file-card__copy"><strong title={file.name}>{file.name}</strong><small title={file.detail || undefined}>{file.detail || fileSize(file.size)}{file.status === 'failed' ? (zh ? ' · 解析失败' : ' · Parsing failed') : file.kind === 'image' ? (zh ? ' · 图片' : ' · Image') : ''}</small></span></button>
      {file.downloadUrl && <a className="file-card__download" href={file.downloadUrl} download={file.name} aria-label={`${zh ? '下载' : 'Download'} ${file.name}`}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg></a>}
    </div>)}</div>
    {files.length > 6 && <button className="file-cards__more" onClick={() => setAll(!all)}>{all ? (zh ? '收起' : 'Show less') : (zh ? `查看全部文件（${files.length}）` : `View all files (${files.length})`)}</button>}
  </div>
}

// Pictures, video, audio and PDFs stream from these same-origin file URLs (server/file-access.js);
// edits are saved back to the second form. A file inside a linked library folder adds its path.
const FILE_URL = String.raw`\/api\/(?:runs\/[a-f0-9-]{36}\/(?:artifacts|files)\/[A-Za-z0-9_-]{1,128}|library\/[a-f0-9-]{36}\/content)`
const FOLDER_FILE_URL = String.raw`\/api\/library\/[a-f0-9-]{36}\/content\?path=[A-Za-z0-9%._~-]{1,16384}`
const MEDIA_URL = new RegExp(`^(?:${FILE_URL}\\?|${FOLDER_FILE_URL}&)media=1$`)
const EDIT_URL = new RegExp(`^(?:${FILE_URL}|${FOLDER_FILE_URL})$`)
const IMAGE_DATA = /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/
const PDF_DATA = 'data:application/pdf;base64,'
const ASSET_URL = new RegExp(`^(?:${FILE_URL}\\?|${FOLDER_FILE_URL}&)asset=$`)

/**
 * A Markdown document's pictures named by relative path (`assets/a.png`) load
 * from beside the file; anything else (web addresses, absolute paths) is left
 * for the renderer to decide.
 */
export function documentAssets(data) {
  const base = ASSET_URL.test(data?.assetUrl || '') ? data.assetUrl : ''
  if (!base) return undefined
  return src => {
    const value = typeof src === 'string' ? src.trim() : ''
    return value && !/^(?:[a-z][a-z\d+.-]*:|\/|#|\\)/i.test(value) ? `${base}${encodeURIComponent(value)}` : ''
  }
}
const isOffice = name => /\.(?:docx?|xlsx?|pptx?|rtf|pages|numbers|key)$/i.test(name || '')

/**
 * A PDF in the browser's own viewer, which refuses sandboxed frames: the bytes
 * are fetched, checked to be a PDF and shown from a blob typed as one, so they
 * can never render as a page.
 */
function PdfFrame({ src, title, zh }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    setUrl(''); setFailed(false)
    fetch(src, { signal: controller.signal, credentials: 'same-origin' })
      .then(response => { if (!response.ok) throw new Error('PDF unavailable'); return response.blob() })
      .then(async blob => {
        const head = new TextDecoder().decode(await blob.slice(0, 1024).arrayBuffer())
        if (!head.includes('%PDF-')) throw new Error('Not a PDF')
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
        setUrl(objectUrl)
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [src])
  if (failed) return <p role="alert">{zh ? 'PDF 没能在这里打开，请用电脑上的应用打开。' : 'The PDF could not be read. Open it in its app.'}</p>
  if (!url) return <p role="status">{zh ? '正在载入 PDF…' : 'Loading the PDF…'}</p>
  return <iframe title={title} src={url} referrerPolicy="no-referrer" />
}

/** The rendered file itself: page, Office document, image, video, audio, PDF, Markdown or text. Shared with the lab projection. */
export function PreviewContent({ file, data, tab = 'preview', language = 'en' }) {
  const zh = language === 'zh'
  const source = data?.source ?? data?.text ?? data?.content
  const kind = data?.kind || (typeof source === 'string' ? 'text' : 'download')
  const media = MEDIA_URL.test(data?.mediaUrl || '') ? data.mediaUrl : ''
  if (tab === 'source' || kind === 'text') return <pre>{source}</pre>
  if (kind === 'markdown') return <MarkdownContent content={source} language={language} resolveImage={documentAssets(data)}/>
  if (['html', 'svg'].includes(kind)) return <iframe title={file.name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={sandboxDocument(data.text ?? source)} />
  // An Office document as macOS Quick Look renders it (server/office-preview.js).
  if (kind === 'office' && typeof data.html === 'string') return <iframe title={file.name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={sandboxDocument(data.html)} />
  if (kind === 'image' && (IMAGE_DATA.test(data.dataUrl || '') || media)) return <img src={IMAGE_DATA.test(data.dataUrl || '') ? data.dataUrl : media} alt={file.name}/>
  if (kind === 'video' && media) return <video src={media} controls preload="metadata" playsInline aria-label={file.name} />
  if (kind === 'audio' && media) return <div className="file-preview__audio"><FileBadge name={file.name}/><audio src={media} controls preload="metadata" aria-label={file.name} /></div>
  if (kind === 'pdf' && (media || data.dataUrl?.startsWith(PDF_DATA))) return <PdfFrame src={media || data.dataUrl} title={file.name} zh={zh} />
  if (isOffice(file.name) && data?.localPath) return <p>{zh ? '这个文件暂时不能在这里预览。可以点「快速查看」，或者用电脑上的应用打开编辑。' : 'This file cannot be shown here. Use Quick Look, or open it in its app to edit.'}</p>
  return <p>{zh ? '这种文件还不能在这里预览，下载后用电脑上的应用打开就能看。' : 'Download this file to open it in a compatible application.'}</p>
}

export const PREVIEW_URL =/^\/api\/(?:runs\/[^/]+\/(?:artifacts|files)\/[^/?]+\?preview=1|attachments\/[^/]+\/preview|library\/[a-f0-9-]{36}\/content\?(?:path=[A-Za-z0-9%._~-]{1,16384}&)?preview=1)$/

/** Native actions for a file on this Mac: Quick Look, its own app, and Finder. */
function LocalActions({ path, zh, onError }) {
  const open = async () => { if (await openLocalPath(path) === false) onError(zh ? '这台电脑上没有能打开这个文件的应用。' : 'No app on this Mac opens this file.') }
  return <div className="file-preview__local">
    {canQuickLook() && <button type="button" onClick={() => quickLook(path)} title={zh ? '快速查看' : 'Quick Look'} aria-label={zh ? '快速查看' : 'Quick Look'}><EyeIcon size={16}/></button>}
    {canOpenLocal() && <button type="button" onClick={open} title={zh ? '用电脑上的应用打开' : 'Open in its app'} aria-label={zh ? '用电脑上的应用打开' : 'Open in its app'}><OpenExternalIcon size={16}/></button>}
    {canRevealLocal() && <button type="button" onClick={() => revealLocalPath(path)} title={zh ? '在访达中显示' : 'Show in Finder'} aria-label={zh ? '在访达中显示' : 'Show in Finder'}><FolderIcon size={16}/></button>}
  </div>
}

function SourceEditor({ value, onChange, label }) {
  return <textarea className="file-editor__source" value={value} onChange={event => onChange(event.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-label={label} />
}

const FORMATS = [['bold', 'B', '加粗', 'Bold'], ['italic', 'I', '斜体', 'Italic'], ['underline', 'U', '下划线', 'Underline'], ['strikeThrough', 'S', '删除线', 'Strikethrough'], ['removeFormat', 'T̸', '清除格式', 'Clear formatting'], ['undo', '↶', '撤销', 'Undo'], ['redo', '↷', '重做', 'Redo']]

/**
 * A page edited where it is shown: designMode in a frame that runs no scripts
 * (sandboxed without allow-scripts). A page nobody touched reports its
 * original source, so opening it never rewrites the file.
 */
function HtmlVisualEditor({ value, onChange, onSave, zh, title }) {
  const [initial] = useState(value)
  const srcDoc = useMemo(() => editableDocument(initial), [initial])
  const frameRef = useRef(null), docRef = useRef(null), baselineRef = useRef(null)
  const changeRef = useRef(onChange), saveRef = useRef(onSave)
  changeRef.current = onChange
  saveRef.current = onSave
  const report = useCallback(() => {
    const doc = docRef.current
    if (!doc || baselineRef.current === null) return
    const html = serializeEditedDocument(doc, initial)
    changeRef.current(html === baselineRef.current ? initial : html)
  }, [initial])
  const load = () => {
    const doc = frameRef.current?.contentDocument
    if (!doc || docRef.current === doc) return
    docRef.current = doc
    doc.designMode = 'on'
    baselineRef.current = serializeEditedDocument(doc, initial)
    let frame = 0
    doc.addEventListener('input', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(report) })
    // Keys pressed in the frame never reach the page's own shortcuts.
    doc.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') { event.preventDefault(); report(); saveRef.current() }
    })
  }
  // The last keystrokes, read before the frame is taken out of the page.
  useLayoutEffect(() => () => report(), [report])
  const run = command => { docRef.current?.execCommand(command, false, null); report() }
  return <div className="file-editor__visual">
    <div className="file-editor__toolbar" role="toolbar" aria-label={zh ? '文字格式' : 'Formatting'}>
      {FORMATS.map(([command, glyph, zhLabel, enLabel]) => <button key={command} type="button" className={`is-${command}`} onMouseDown={event => event.preventDefault()} onClick={() => run(command)} title={zh ? zhLabel : enLabel} aria-label={zh ? zhLabel : enLabel}>{glyph}</button>)}
    </div>
    <iframe ref={frameRef} title={title} sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={srcDoc} onLoad={load} />
  </div>
}

const EDIT_TABS = { markdown: ['preview', 'source'], html: ['preview', 'visual', 'source'], svg: ['preview', 'source'] }

/**
 * Desktop: a Markdown, HTML or text file edited in the panel. Changes save to
 * the original file a moment after typing stops, on ⌘S, and when the panel
 * closes. A file changed elsewhere since it was opened is never overwritten
 * without asking.
 */
/** The desktop app's 导出: a Markdown document saved as PDF or Word. */
function ExportMenu({ markdown, name, resolveImage, zh }) {
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState('idle')
  const [saved, setSaved] = useState('')
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const away = event => { if (!ref.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  useEffect(() => {
    if (phase !== 'done' && phase !== 'error') return undefined
    const timer = setTimeout(() => setPhase('idle'), 6000)
    return () => clearTimeout(timer)
  }, [phase])
  const run = async format => {
    setOpen(false); setPhase('working')
    try {
      const result = await exportMarkdown({ markdown: markdown(), name, format, resolveImage })
      if (result?.path) { setSaved(result.path); setPhase('done') } else setPhase(result?.canceled ? 'idle' : 'error')
    } catch { setPhase('error') }
  }
  return <div className="file-export" ref={ref} onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false) } }}>
    <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={phase === 'working'} onClick={() => setOpen(value => !value)}>{phase === 'working' ? (zh ? '正在导出…' : 'Exporting…') : (zh ? '导出' : 'Export')}</button>
    {open && <div className="file-export__menu" role="menu">
      <button type="button" role="menuitem" onClick={() => run('pdf')}><strong>PDF</strong><small>{zh ? '排版和预览一致，适合打印和分享' : 'Looks like the preview; for printing and sharing'}</small></button>
      <button type="button" role="menuitem" onClick={() => run('docx')}><strong>Word</strong><small>{zh ? '.docx，可以继续在 Word 里修改' : '.docx, to keep editing in Word'}</small></button>
    </div>}
    {phase === 'done' && <div className="file-export__toast" role="status">{zh ? '已导出' : 'Exported'}{canRevealLocal() && <button type="button" onClick={() => revealLocalPath(saved)} aria-label={zh ? '在访达中显示导出的文件' : 'Show the exported file in Finder'}>{zh ? '在访达中显示' : 'Show in Finder'}</button>}</div>}
    {phase === 'error' && <div className="file-export__toast is-error" role="alert">{zh ? '导出失败，请重试' : 'Export failed. Try again.'}</div>}
  </div>
}

function FileEditor({ file, data, language, onSaved, onReload }) {
  const zh = language === 'zh'
  const original = data.source ?? data.text
  const tabs = EDIT_TABS[data.kind] || ['source']
  const [tab, setTab] = useState(tabs[0])
  const [draft, setDraft] = useState(original)
  const [saved, setSaved] = useState(original)
  const [phase, setPhase] = useState('idle') // idle | saving | error | conflict
  const [message, setMessage] = useState('')
  const [savedOnce, setSavedOnce] = useState(false)
  const [copied, setCopied] = useState(false)
  const state = useRef({ draft: original, saved: original, revision: data.revision, pending: null, discard: false })
  const dirty = draft !== saved
  const update = useCallback(value => {
    state.current.draft = value
    setDraft(value)
    setCopied(false)
    setPhase(current => (current === 'error' ? 'idle' : current))
  }, [])
  const save = useCallback(async ({ force = false } = {}) => {
    const current = state.current
    while (current.pending) await current.pending.catch(() => {})
    const content = current.draft
    if (content === current.saved && !force) return
    setPhase('saving')
    const request = apiJson(data.editUrl, { method: 'PUT', body: JSON.stringify({ content, baseRevision: current.revision, ...(force ? { force: true } : {}) }) })
    current.pending = request
    try {
      const result = await request
      current.revision = result.revision
      current.saved = content
      setSaved(content); setSavedOnce(true); setMessage(''); setPhase('idle')
      onSaved?.(result)
    } catch (error) {
      setMessage(error.message)
      setPhase(error.code === 'FILE_CHANGED' ? 'conflict' : 'error')
    } finally { if (current.pending === request) current.pending = null }
  }, [data.editUrl])
  useEffect(() => {
    if (!dirty || phase !== 'idle') return undefined
    const timer = setTimeout(() => save(), 1200)
    return () => clearTimeout(timer)
  }, [draft, dirty, phase, save])
  useEffect(() => {
    const keydown = event => { if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') { event.preventDefault(); save() } }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [save])
  useEffect(() => {
    // Closing the window: keepalive lets a small last save finish on its own.
    const leave = () => {
      const current = state.current
      if (current.discard || current.draft === current.saved) return
      fetch(data.editUrl, { method: 'PUT', keepalive: current.draft.length < 60_000, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: current.draft, baseRevision: current.revision }) }).catch(() => {})
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      // After the editors inside have handed over their last keystrokes.
      setTimeout(() => { if (!state.current.discard) save() }, 0)
    }
  }, [])
  const labels = { preview: zh ? '预览' : 'Preview', visual: zh ? '编辑' : 'Edit', source: tabs.length === 1 ? (zh ? '编辑' : 'Edit') : (zh ? '源文件' : 'Source') }
  const status = phase === 'saving' ? (zh ? '正在保存…' : 'Saving…')
    : phase === 'error' ? (zh ? '没有保存' : 'Not saved')
      : phase === 'conflict' ? (zh ? '文件已在别处修改' : 'Changed elsewhere')
        : dirty ? (zh ? '有未保存的修改' : 'Unsaved changes')
          : savedOnce ? (zh ? '已保存到原文件' : 'Saved to the file') : (zh ? '可以直接编辑' : 'Editable')
  const hint = tab === 'visual' ? (zh ? '编辑时，网页里的动画和按钮会暂停；想看效果请回到「预览」。修改会自动保存到原文件。' : 'Page scripts are paused while you edit; switch to Preview to see them run. Changes save to the original file.')
    : tab === 'preview' && data.kind === 'markdown' ? (zh ? '直接在文档里修改，停顿片刻后自动保存到原文件，⌘S 立即保存。输入 / 可插入标题、列表和表格。' : 'Edit right in the document. Changes save to the original file after a pause; ⌘S saves now. Type / for headings, lists and tables.')
      : tab === 'preview' ? (zh ? '预览里的网页可以正常点、正常动。改文字请切到「编辑」，改代码请切到「源文件」。' : 'The page runs as usual here. Switch to Edit to change its text, or Source for its code.')
        : (zh ? '修改会在停顿片刻后自动保存到原文件，⌘S 立即保存。' : 'Changes save to the original file after a pause; ⌘S saves now.')
  const label = `${zh ? '编辑' : 'Edit'} ${file.name}`
  return <>
    <nav aria-label={zh ? '编辑选项' : 'Editing options'}>
      {tabs.length > 1 && <div role="tablist">{tabs.map(value => <button key={value} role="tab" aria-selected={tab === value} onClick={() => setTab(value)}>{labels[value]}</button>)}</div>}
      <span className={`file-editor__status is-${phase === 'idle' ? (dirty ? 'dirty' : 'saved') : phase}`} role="status" aria-live="polite">{status}</span>
      <span/>
      <button type="button" className="file-editor__save" disabled={!dirty || phase === 'saving'} onClick={() => save()} title={zh ? '保存（⌘S）' : 'Save (⌘S)'}>{zh ? '保存' : 'Save'}</button>
      <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(state.current.draft); setCopied(true) } catch { /* the clipboard was refused */ } }}>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</button>
      {data.kind === 'markdown' && canExportDocument() && <ExportMenu markdown={() => state.current.draft} name={file.name} resolveImage={documentAssets(data)} zh={zh} />}
      {file.downloadUrl && <a href={file.downloadUrl} download={file.name}>{zh ? '下载' : 'Download'}</a>}
    </nav>
    {phase === 'conflict' && <div className="file-editor__alert" role="alert"><span>{message}</span><button type="button" onClick={() => { state.current.discard = true; onReload() }}>{zh ? '载入最新内容' : 'Load latest'}</button><button type="button" onClick={() => save({ force: true })}>{zh ? '覆盖保存' : 'Overwrite'}</button></div>}
    {phase === 'error' && <div className="file-editor__alert" role="alert"><span>{message}</span><button type="button" onClick={() => save()}>{zh ? '重试' : 'Retry'}</button></div>}
    <p className="file-preview__disclaimer" title={data.localPath || undefined}>{hint}</p>
    <div className={`file-preview__body file-editor__body is-${tab}`} role="tabpanel">
      {tab === 'source' ? <SourceEditor value={draft} onChange={update} label={label} />
        : tab === 'visual' ? <HtmlVisualEditor value={draft} onChange={update} onSave={save} zh={zh} title={label} />
          : data.kind === 'markdown' ? <Suspense fallback={<p role="status">{zh ? '正在打开编辑器…' : 'Opening the editor…'}</p>}><MarkdownEditor value={draft} onChange={update} language={language} label={label} resolveImage={documentAssets(data)} /></Suspense>
            : <iframe title={file.name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={sandboxDocument(draft === original && data.kind === 'html' ? data.text : draft)} />}
    </div>
  </>
}

export default function FilePreview({ file, onClose, language = 'en', className = '' }) {
  const zh = language === 'zh'
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('preview')
  const [copied, setCopied] = useState(false)
  const [reload, setReload] = useState(0)
  const [size, setSize] = useState(null)
  const [notice, setNotice] = useState('')
  const [modal, setModal] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  const previewToken = useRef(Symbol('file-preview'))
  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)')
    const change = () => setModal(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  const panelRef = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!file) return undefined
    setData(null); setError(''); setTab('preview'); setCopied(false); setSize(null); setNotice('')
    const controller = new AbortController()
    if (!PREVIEW_URL.test(file.previewUrl || '')) { setError(zh ? '这个文件还不能预览' : 'Preview unavailable'); return undefined }
    fetch(file.previewUrl, { signal: controller.signal, credentials: 'same-origin' }).then(async response => {
      const body = await response.json()
      if (!response.ok) throw new Error(body.error?.message || 'Preview failed')
      return body
    }).then(setData).catch(e => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [file?.id, file?.previewUrl, reload])
  useEffect(() => {
    if (!file) return undefined
    // A single workspace preview replaces an older open preview, including
    // previews owned by another message or the composer.
    const replace = event => { if (event.detail !== previewToken.current) closeRef.current() }
    document.addEventListener('fantasy-file-preview-open', replace)
    document.dispatchEvent(new CustomEvent('fantasy-file-preview-open', { detail: previewToken.current }))
    return () => document.removeEventListener('fantasy-file-preview-open', replace)
  }, [Boolean(file)])
  useEffect(() => {
    if (!file) return undefined
    const previous = document.activeElement
    const background = document.querySelector('.app-shell')
    const wasInert = background?.inert
    if (modal) {
      if (background) background.inert = true
      panelRef.current?.querySelector('button')?.focus()
    }
    const keydown = event => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current() }
      if (!modal || event.key !== 'Tab') return
      const nodes = [...panelRef.current.querySelectorAll('button:not([disabled]),a[href],iframe,[tabindex="0"]')].filter(el => el.offsetParent !== null)
      const first = nodes[0], last = nodes.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('keydown', keydown)
      if (modal && background) background.inert = wasInert
      if (modal || panelRef.current?.contains(document.activeElement)) previous?.focus?.()
    }
  }, [Boolean(file), modal])
  if (!file) return null
  const extractedSource = /\.(?:pdf|docx|xlsx)$/i.test(file.name || '')
  const source = data?.source ?? data?.text ?? data?.content
  const localPath = typeof data?.localPath === 'string' && data.localPath.startsWith('/') ? data.localPath : ''
  const editable = Boolean(data?.editable && EDIT_URL.test(data.editUrl || '') && typeof (data.source ?? data.text) === 'string')
  const office = isOffice(file.name) && localPath
  const openOffice = async () => { if (await openLocalPath(localPath) === false) setNotice(zh ? '这台电脑上没有能打开这个文件的应用。' : 'No app on this Mac opens this file.') }
  return createPortal(<div className={`file-preview-backdrop${modal ? ' file-preview-backdrop--modal' : ' file-preview-backdrop--docked'}${className ? ` ${className}` : ''}`} onPointerDown={event => { if (modal && event.target === event.currentTarget) onClose() }}>{!modal && <PreviewResizer zh={zh} />}<section ref={panelRef} className="file-preview" role={modal ? 'dialog' : 'complementary'} aria-modal={modal ? true : undefined} aria-label={`${zh ? '文件预览' : 'File preview'}: ${file.name}`}>
    <header><FileBadge name={file.name}/><div><strong>{file.name}</strong><small>{Number.isFinite(size ?? data?.size ?? file.size) ? fileSize(size ?? data?.size ?? file.size) : ''}</small></div>{localPath && <LocalActions path={localPath} zh={zh} onError={setNotice} />}<button onClick={onClose} aria-label={zh ? '关闭预览' : 'Close preview'}>×</button></header>
    {notice && <p className="file-preview__notice file-preview__notice--bar" role="alert">{notice}</p>}
    {editable ? <FileEditor key={`${file.id}:${data.revision}`} file={file} data={data} language={language} onSaved={result => setSize(result.size)} onReload={() => setReload(value => value + 1)} /> : <>
    <nav aria-label={zh ? '预览选项' : 'Preview options'}><div role="tablist"><button role="tab" aria-selected={tab === 'preview'} onClick={() => setTab('preview')}>{zh ? '预览' : 'Preview'}</button>{source != null && <button role="tab" aria-selected={tab === 'source'} onClick={() => setTab('source')}>{extractedSource ? (zh ? '提取文字' : 'Extracted text') : (zh ? '源文件' : 'Source')}</button>}</div><span/>{source != null && <button onClick={async () => { try { await navigator.clipboard.writeText(source); setCopied(true) } catch { setError(zh ? '复制失败' : 'Copy failed') } }}>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</button>}{office && canQuickLook() && <button onClick={() => quickLook(localPath)}>{zh ? '快速查看' : 'Quick Look'}</button>}{office && canOpenLocal() && <button className="file-preview__primary" onClick={openOffice}>{zh ? '用本地应用编辑' : 'Edit in its app'}</button>}{data?.kind === 'markdown' && typeof source === 'string' && canExportDocument() && <ExportMenu markdown={() => source} name={file.name} resolveImage={documentAssets(data)} zh={zh} />}{file.downloadUrl && <a href={file.downloadUrl} download={file.name}>{zh ? '下载' : 'Download'}</a>}</nav>
    <p className="file-preview__disclaimer">{office ? (zh ? '这是 macOS「快速查看」生成的预览，排版可能和 Office 里略有不同；要修改请用电脑上的应用打开。' : 'Rendered by macOS Quick Look, so layout may differ slightly from Office. Open it in its app to edit.') : zh ? '预览可能和原文件有些出入，以下载后的原文件为准。' : 'Preview is approximate. Download the original file for the exact result.'}</p>
    <div className="file-preview__body" role="tabpanel" tabIndex={0}>
      {error ? <p role="alert">{error}</p> : !data ? <p role="status">{zh ? '正在加载预览…' : 'Loading preview…'}</p> : <PreviewContent file={file} data={data} tab={tab} language={language} />}
      {data?.warning && <p className="file-preview__notice">{data.warning}</p>}
      {data?.truncated && <p className="file-preview__notice">{zh ? '文件太长，这里只显示了前面一部分；下载后可以看完整内容。' : 'Only the start of this file is shown. Download it to see the rest.'}</p>}
    </div>
    </>}
  </section></div>, document.body)
}
