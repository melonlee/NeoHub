import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CloseIcon, SendIcon } from '../icons'
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES } from '../lib/agentClient'
import { ATTACHMENT_ACCEPT, prepareAttachment } from '../lib/attachmentClient'
import FilePreview, { FileBadge, fileSize } from './FilePreview'
import ComposerModelPicker from './ComposerModelPicker'
import ComposerSkills from './ComposerSkills'
import ComposerPermissions from './ComposerPermissions'
import { isDesktop } from '../lib/desktop'
import LibraryPicker, { LibraryItemIcon } from './LibraryPicker'
import { skillDisplay } from '../lib/skillDisplay'
import { DrawOptions, DrawToggle, drawHint, readDrawSettings, readDrawing, saveDrawing, useImageUsage } from './ComposerDraw'
import './message-composer.css'

// On touch keyboards Enter inserts a line break; sending uses the send button.
const touchInput = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

const compactTokens = value => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M` : value >= 1000 ? `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k` : String(value))

/** How full the agent's context window is: a small ring, with the numbers on hover or focus. */
function ContextMeter({ used, limit, zh }) {
  const share = Math.min(1, used / limit)
  const percent = Math.round(share * 100)
  const circumference = 2 * Math.PI * 8
  const level = share >= 0.9 ? ' is-full' : share >= 0.7 ? ' is-high' : ''
  return (
    <span className={`composer-context${level}`} tabIndex={0} aria-label={zh ? `这段对话的记忆已用 ${percent}%，${compactTokens(used)} / ${compactTokens(limit)} token` : `Conversation memory ${percent}% used, ${compactTokens(used)} of ${compactTokens(limit)} tokens`}>
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        <circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth="2.4" />
        <circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeDasharray={`${Math.max(share * circumference, 0.01)} ${circumference}`} transform="rotate(-90 11 11)" />
      </svg>
      <span className="composer-context__card" role="tooltip">
        <span><b>{zh ? '对话记忆：' : 'Conversation memory:'}</b><em>{zh ? `${percent}% 已使用` : `${percent}% used`}</em></span>
        <span><small>{zh ? '用量（token）' : 'Usage (tokens)'}</small><code>{compactTokens(used)} / {compactTokens(limit)}</code></span>
        {share >= 0.7 && <small className="composer-context__hint">{zh ? '快满时，NeoHub 会把较早的内容压缩成摘要，细节可能记不全。换个话题时，开个新对话更清楚。' : 'Near the limit, earlier turns are condensed into a summary and some details may be lost. For a new topic, start a new chat.'}</small>}
      </span>
    </span>
  )
}

export default function MessageComposer({ onSend, onStop, isStreaming = false, submitting = false, disabled = false, initialValue = '', initialSkillIds, initialLibraryItems, groupName, inputRef, resetKey, t, language = 'en', model = '', models = [], modelLoading = false, onModelChange, conversationId, capabilities = {}, context = null, imageReference = null, onClearImageReference }) {
  const zh = language === 'zh'
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  const hintId = useId(), textareaRef = useRef(null), fileInputRef = useRef(null), entriesRef = useRef([]), draftRevision = useRef(0), sendingRef = useRef(false), dragDepth = useRef(0)
  const [value, setValue] = useState(initialValue), [entries, setEntries] = useState([]), [error, setError] = useState(''), [dragging, setDragging] = useState(false), [sending, setSending] = useState(false), [selectedSkills, setSelectedSkills] = useState(() => initialSkillIds || []), [skills, setSkills] = useState([]), [preview, setPreview] = useState(null), [libraryItems, setLibraryItems] = useState(() => initialLibraryItems || [])
  // 画图: the switch, the remembered choices, and (from 改这里) the picture to change.
  // The switch lives for the browser tab, so it stays on when the first send moves a new chat into its own view.
  const [drawing, setDrawingState] = useState(readDrawing), [drawSettings, setDrawSettings] = useState(readDrawSettings)
  const setDrawing = on => { setDrawingState(on); saveDrawing(on) }
  const images = useImageUsage(drawing)
  const hd = Boolean(images?.hd)
  const drawCount = imageReference ? 1 : drawSettings.count
  useEffect(() => { if (imageReference) { setDrawing(true); textareaRef.current?.focus() } }, [imageReference])
  const setAttachments = fn => { const next = typeof fn === 'function' ? fn(entriesRef.current) : fn; entriesRef.current = next; setEntries(next) }
  const clearAttachments = () => { for (const item of entriesRef.current) { item.controller?.abort(); if (item.localPreview) URL.revokeObjectURL(item.localPreview) } setAttachments([]) }
  const initialSkillsRef = useRef(initialSkillIds), initialLibraryRef = useRef(initialLibraryItems)
  initialSkillsRef.current = initialSkillIds
  initialLibraryRef.current = initialLibraryItems
  // A reset (and the first mount) returns to the starting draft, including any preselected Skill and library items.
  useEffect(() => { draftRevision.current += 1; setValue(initialValue); clearAttachments(); setError(''); setSelectedSkills(initialSkillsRef.current || []); setLibraryItems(initialLibraryRef.current || []) }, [resetKey, initialValue])
  useEffect(() => () => { for (const item of entriesRef.current) { item.controller?.abort(); if (item.localPreview) URL.revokeObjectURL(item.localPreview) } }, [])
  const resize = () => { if (textareaRef.current) { textareaRef.current.style.height = 'auto'; textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 220)}px` } }
  useLayoutEffect(resize, [value])
  useEffect(() => { if (!textareaRef.current || typeof ResizeObserver === 'undefined') return undefined; let width = 0; const observer = new ResizeObserver(items => { const next = items[0]?.contentRect.width; if (next !== width) { width = next; resize() } }); observer.observe(textareaRef.current); return () => observer.disconnect() }, [])
  const updateEntry = (key, update) => setAttachments(current => current.map(item => item.key === key ? { ...item, ...update } : item))
  const prepare = async entry => {
    updateEntry(entry.key, { status: 'uploading', error: '' })
    try { const result = await prepareAttachment(entry.file, { conversationId, signal: entry.controller.signal, onUpdate: data => { if (!entry.controller.signal.aborted && data[0]) updateEntry(entry.key, data[0]) } }); if (!entry.controller.signal.aborted) updateEntry(entry.key, result) }
    catch (e) { if (!entry.controller.signal.aborted) updateEntry(entry.key, { status: 'failed', error: e.message }) }
  }
  const addFiles = incoming => {
    if (disabled || sendingRef.current || capabilities.attachments === false) return
    const files = Array.from(incoming || []); if (!files.length) return
    const current = entriesRef.current
    if (files.length + current.length > MAX_UPLOAD_FILES || [...current, ...files].reduce((sum, item) => sum + item.size, 0) > MAX_UPLOAD_BYTES) { setError(zh ? '最多添加 5 个文件，总计不超过 8 MB。' : 'Attach up to 5 files, 8 MB total.'); return }
    if (new Set([...current, ...files].map(item => item.name)).size !== current.length + files.length) { setError(zh ? '有两个文件同名，改个名字再添加。' : 'Two files share a name. Rename one and add it again.'); return }
    const next = files.map(file => ({ key: crypto.randomUUID(), name: file.name, size: file.size, mime: file.type, kind: file.type.startsWith('image/') ? 'image' : 'text', status: 'uploading', file, controller: new AbortController(), localPreview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '' }))
    setAttachments([...current, ...next]); setError(''); draftRevision.current += 1; next.forEach(prepare)
  }
  const remove = key => { const entry = entriesRef.current.find(item => item.key === key); entry?.controller?.abort(); if (entry?.localPreview) URL.revokeObjectURL(entry.localPreview); setAttachments(current => current.filter(item => item.key !== key)); draftRevision.current += 1; setError('') }
  const preparing = entries.some(item => ['uploading', 'parsing'].includes(item.status)), failed = entries.some(item => item.status === 'failed')
  const submit = async () => {
    if (drawing ? !value.trim() : (!value.trim() && !entries.length && !libraryItems.length)) return
    if (disabled || isStreaming || sendingRef.current || submitting || preparing || failed || typeof onSend !== 'function') return
    const revision = draftRevision.current, next = value.trim()
    sendingRef.current = true; setSending(true); setError('')
    try {
      const result = drawing
        ? await onSend(next, [], { image: { ratio: drawSettings.ratio, clarity: hd ? drawSettings.clarity : 'standard', count: drawCount, style: drawSettings.style,
          ...(imageReference ? { reference: { runId: imageReference.runId, artifactId: imageReference.artifactId } } : {}) } })
        : await onSend(next, entries.map(({ file, controller, localPreview, key, ...metadata }) => metadata), { skillIds: selectedSkills, libraryItems })
      if (result === false) return
      if (drawing && imageReference) onClearImageReference?.()
      if (revision === draftRevision.current) { setValue(''); clearAttachments(); setSelectedSkills([]); setLibraryItems([]) }
      textareaRef.current?.focus()
    } catch (e) { setError(e.message || (zh ? '没发出去，再试一次。' : 'Your message didn’t send. Try again.')) }
    finally { sendingRef.current = false; setSending(false) }
  }
  const statusLabel = entry => entry.status === 'uploading' ? (zh ? '正在上传…' : 'Uploading…') : entry.status === 'parsing' ? (zh ? '正在读取内容…' : 'Reading…') : entry.status === 'failed' ? (zh ? '读取失败' : 'Couldn’t read') : entry.truncated ? (zh ? '已就绪 · 内容太长，只读了一部分' : 'Ready · too long, partly read') : entry.kind === 'image' ? (zh ? '图片已就绪' : 'Image ready') : (zh ? '已就绪' : 'Ready')
  return <>
    <form className={`message-composer agent-composer${dragging ? ' is-dragging' : ''}${drawing ? ' is-drawing' : ''}`} onSubmit={event => { event.preventDefault(); submit() }} onDragEnter={event => { if (!event.dataTransfer.types.includes('Files')) return; event.preventDefault(); dragDepth.current += 1; setDragging(true) }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } }} onDragLeave={event => { event.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }} onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); addFiles(event.dataTransfer.files) }}>
      {dragging && <div className="composer-drop-overlay">{zh ? '松开以添加附件' : 'Drop files to attach'}</div>}
      {groupName && initialValue && value.startsWith(initialValue) && (
        <div className="composer-library-chips">
          <span className="composer-library-chip">
            <strong>{groupName}</strong>
            <button type="button" disabled={sending} aria-label={zh ? '移除小组摘录' : 'Remove group excerpt'}
              onClick={() => { draftRevision.current += 1; setValue(value.slice(initialValue.length).trimStart()) }}>×</button>
          </span>
        </div>
      )}
      {libraryItems.length > 0 && <div className="composer-library-chips" aria-label={zh ? '从资料库带入的内容' : 'From your library'}>{libraryItems.map(item => <span key={item.id} className="composer-library-chip" title={item.title}><LibraryItemIcon item={item}/><strong>{item.title}</strong><button type="button" disabled={sending} aria-label={`${zh ? '移除' : 'Remove'} ${item.title}`} onClick={() => { draftRevision.current += 1; setLibraryItems(current => current.filter(value => value.id !== item.id)) }}>×</button></span>)}</div>}
      {entries.length > 0 && <div className="composer-attachments" aria-label={zh ? '消息附件' : 'Message attachments'}>{entries.map(entry => <div key={entry.key} className={`composer-attachment${entry.kind === 'image' ? ' composer-attachment--image' : ''}${entry.status === 'failed' ? ' is-failed' : ''}`} title={entry.error || entry.warning || entry.name}>
        <button type="button" className="composer-attachment__preview" disabled={!entry.previewUrl || entry.status !== 'ready'} aria-label={`${zh ? '预览' : 'Preview'} ${entry.name}`} onClick={() => setPreview(entry)}>{entry.localPreview ? <img src={entry.localPreview} alt=""/> : <FileBadge name={entry.name}/>}<span><strong>{entry.name}</strong><small>{fileSize(entry.size)} · {statusLabel(entry)}{entry.warning ? ' ⚠' : ''}</small></span></button>
        <button type="button" className="composer-attachment__remove" disabled={sending} aria-label={`${zh ? '移除' : 'Remove'} ${entry.name}`} onClick={() => remove(entry.key)}>×</button>{['uploading','parsing'].includes(entry.status) && <span className="composer-attachment__progress" role="status" aria-label={statusLabel(entry)}/>} {entry.status === 'failed' && <button type="button" className="composer-attachment__retry" onClick={() => { entry.controller = new AbortController(); prepare(entry) }}>{zh ? '重试' : 'Retry'}</button>}
      </div>)}</div>}
      {selectedSkills.length > 0 && <div className="composer-selected-skills">{selectedSkills.map(id => { const skill = skills.find(item => item.id === id); const label = skillDisplay(skill || { id }, language).name; return <span key={id}><span aria-hidden="true">✧</span>{label}<button type="button" aria-label={`${zh ? '移除技能' : 'Remove skill'} ${skill?.name || id}`} onClick={() => { draftRevision.current += 1; setSelectedSkills(current => current.filter(item => item !== id)) }}>×</button></span> })}</div>}
      {drawing && imageReference && <div className="composer-image-reference"><img src={imageReference.src} alt="" /><span>{zh ? '在这张图上修改' : 'Changing this picture'}</span><button type="button" disabled={sending} aria-label={zh ? '不在这张图上改' : 'Stop changing this picture'} onClick={() => onClearImageReference?.()}>×</button></div>}
      <div className="message-composer__row"><textarea ref={element => { textareaRef.current = element; if (inputRef) inputRef.current = element }} className="message-composer__input" value={value} onChange={event => { draftRevision.current += 1; setValue(event.target.value) }} onPaste={event => { const files = Array.from(event.clipboardData?.files || []); if (files.length) { event.preventDefault(); addFiles(files) } }} onKeyDown={event => { if (event.isComposing || event.nativeEvent?.isComposing) return; if (event.key === 'Enter' && !event.shiftKey && !touchInput()) { event.preventDefault(); submit() } }} enterKeyHint={touchInput() ? 'enter' : 'send'} placeholder={drawing ? (imageReference ? (zh ? '说说要怎么改：换颜色、加东西、改背景…' : 'Say what to change: colours, something to add, the background…') : (zh ? '描述你想画的画面：画什么、在哪里、想要什么感觉…' : 'Describe the picture: what is in it, where, and how it should feel…')) : (zh ? '说说你想做什么，也可以加上文件一起…' : 'Say what you want to make, or add files to work with…')} rows={1} disabled={disabled || sending || submitting} aria-label={text('composer.message', 'Message')} aria-describedby={hintId}/></div>
      {drawing && <DrawOptions settings={imageReference ? { ...drawSettings, count: 1 } : drawSettings} onChange={setDrawSettings} hd={hd} disabled={disabled || sending || submitting} zh={zh} />}
      {error && <p className="composer-inline-error" role="alert">{error}</p>}
      <div className="message-composer__bar"><div className="composer-toolbar-left"><input ref={fileInputRef} type="file" accept={ATTACHMENT_ACCEPT} multiple hidden onChange={event => { addFiles(event.target.files); event.target.value = '' }}/>{!drawing && capabilities.attachments !== false && <button type="button" className="composer-tool-button composer-attach-button" disabled={disabled || sending || submitting} onClick={() => fileInputRef.current?.click()} title={zh ? '添加文件（最多 5 个，总计 8 MB）' : 'Add files (up to 5, 8 MB total)'} aria-label={zh ? '添加附件' : 'Add attachments'}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 5v14M5 12h14"/></svg></button>}{!drawing && capabilities.library !== false && <LibraryPicker language={language} selected={libraryItems} onChange={next => { draftRevision.current += 1; setLibraryItems(next) }} disabled={disabled || sending || submitting}/>}{!drawing && capabilities.skills !== false && <ComposerSkills language={language} selected={selectedSkills} onSelectionChange={next => { draftRevision.current += 1; setSelectedSkills(next) }} onSkillsChange={setSkills} disabled={disabled || sending || submitting}/>}{!drawing && isDesktop && <ComposerPermissions language={language} disabled={disabled}/>}{capabilities.image !== false && <DrawToggle on={drawing} zh={zh} disabled={disabled || sending || submitting} onChange={on => { setDrawing(on); setError(''); if (!on) onClearImageReference?.() }}/>}</div>
        <div className="composer-toolbar-right">{!drawing && context && context.limit > 0 && <ContextMeter used={context.used} limit={context.limit} zh={zh} />}{drawing
          ? <span className="composer-image-model">{zh ? '绘画' : 'Image'}</span>
          : <ComposerModelPicker models={models} model={model} loading={modelLoading} onChange={onModelChange} language={language} disabled={disabled || sending || submitting}/>}<button className={`message-composer__send${isStreaming ? ' message-composer__send--stop' : ''}`} type={isStreaming ? 'button' : 'submit'} disabled={disabled || (!isStreaming && (sending || submitting || preparing || failed || (drawing ? !value.trim() || (images && drawCount > images.remaining) : (!value.trim() && !entries.length && !libraryItems.length)) || typeof onSend !== 'function'))} onClick={isStreaming ? onStop : undefined} aria-label={isStreaming ? text('composer.stop', 'Stop generating') : text('composer.send', 'Send message')} title={preparing ? (zh ? '附件还在准备' : 'Attachments still preparing') : isStreaming ? text('composer.stop', 'Stop generating') : text('composer.send', 'Send message')}>{isStreaming ? <CloseIcon size={16}/> : sending || submitting ? <span className="composer-spinner"/> : <SendIcon size={18} strokeWidth={1.8}/>}</button></div>
      </div>
    </form>
    <div className="message-composer__hint" id={hintId}><span>{drawing ? drawHint(images, drawCount, zh) : preparing ? (zh ? '附件还在准备，好了就能发送。' : 'Attachments are still preparing. You can send when they’re ready.') : isStreaming ? text('composer.draft', 'You can draft your next message while I write.') : text('composer.mistakes', 'AI can make mistakes. Check important details.')}</span><span className="message-composer__keyboard">{text('composer.enter', 'Enter to send · Shift ↵ for a new line')}</span></div>
    <FilePreview file={preview} onClose={() => setPreview(null)} language={language}/>
  </>
}
