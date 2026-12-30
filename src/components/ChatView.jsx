import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BRAND } from '../brand'
import {
  CopyIcon,
  EditIcon,
  FeedbackIcon,
  SparkleIcon,
  SendIcon,
  PlusIcon,
  FolderIcon,
  LibraryIcon,
} from '../icons'
import userAvatar from '../assets/user-avatar.png'
import SidebarMenuButton from './SidebarMenuButton'
import { accountIdentity } from '../lib/accountIdentity'
import { getLibraryItem } from '../lib/libraryClient'
import MessageComposer from './MessageComposer'
import BuildMark from './BuildMark'
import { MODE_COPY, buildLabel } from '../lib/buildIntro'
import AgentActivity from './AgentActivity'
import ImageRun from './ImageRun'
import FilePreview, { FileCards } from './FilePreview'
import MarkdownContent from './MarkdownContent'
import ConversationOutline from './ConversationOutline'
import './chat-actions.css'
import './chat-agent-layout.css'

async function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    const result = navigator.clipboard.writeText(text)
    if (!result || typeof result.then !== 'function') throw new Error('Clipboard write failed')
    await result
    return
  }

  // The legacy fallback reports a boolean; never report success just because
  // the browser does not provide the Clipboard API.
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') throw new Error('Clipboard unavailable')
  const previousFocus = document.activeElement
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    if (!document.execCommand('copy')) throw new Error('Copy failed')
  } finally {
    textarea.remove()
    previousFocus?.focus?.()
  }
}

// Library items a message cited. A file or an output opens in the preview
// panel as it is now; a folder only names what the agent was pointed at.
function LibraryTags({ items, language, onPreview }) {
  const zh = language === 'zh'
  const [error, setError] = useState('')
  const open = async item => {
    setError('')
    try {
      const { item: value } = await getLibraryItem(item.id)
      onPreview({ ...value, name: value.name || value.title })
    } catch (failure) { setError(failure.message) }
  }
  return <div className="message-library-tags" aria-label={zh ? '从资料库带入的内容' : 'From your library'}>
    {items.map(item => item.kind === 'folder'
      ? <span key={item.id} title={item.title}><FolderIcon size={13} />{item.title}</span>
      : <button key={item.id} type="button" title={`${zh ? '在右侧打开' : 'Open beside the chat:'} ${item.title}`} onClick={() => open(item)}><LibraryIcon size={13} /><span>{item.title}</span></button>)}
    {error && <p className="message-library-tags__error" role="alert">{error}</p>}
  </div>
}

function UserMessage({ message, language, isEditing, onStartEdit, onCancelEdit, onEditMessage, accountName, t }) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  const [draft, setDraft] = useState(message.content)
  const [preview, setPreview] = useState(null)
  const editRef = useRef(null)
  const editButtonRef = useRef(null)

  useEffect(() => {
    if (!isEditing) return
    setDraft(message.content)
    editRef.current?.focus()
  }, [isEditing, message.content])

  const finishEditing = () => {
    onCancelEdit()
    requestAnimationFrame(() => editButtonRef.current?.focus())
  }

  const save = (event) => {
    event.preventDefault()
    if (!draft.trim() || typeof onEditMessage !== 'function') return
    onEditMessage(message.id, draft.trim())
    finishEditing()
  }

  return (
    <article className="transcript-message transcript-message--user" data-outline-turn={message.id}>
      <div className="message-heading">
        <img className="message-avatar" src={userAvatar} alt={accountName || text('nav.profile', 'You')} />
        {isEditing ? (
          <form className="message-editor" onSubmit={save}>
            <textarea
              ref={editRef}
              className="message-editor__input"
              aria-label={text('chat.editText', 'Edit message text')}
              value={draft}
              rows={3}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.isComposing || event.nativeEvent?.isComposing) return
                if (event.key === 'Escape') {
                  event.preventDefault()
                  finishEditing()
                } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  save(event)
                }
              }}
            />
            <div className="message-editor__actions">
              <button type="button" onClick={finishEditing}>{text('chat.cancel', 'Cancel')}</button>
              <button type="submit" disabled={!draft.trim()}>{text('chat.save', 'Save')}</button>
            </div>
          </form>
        ) : (
          <>
            <div className="message-heading__copy"><span className="message-heading__label">{text('chat.you', 'You')}</span><p className="message-heading__text">{message.content}</p><FileCards files={message.files} language={language} onPreview={setPreview} compact/><FilePreview file={preview} onClose={() => setPreview(null)} language={language}/>{message.skills?.length > 0 && <div className="message-skill-tags">{message.skills.map(skill => <span key={skill.id}>✧ {skill.name}</span>)}</div>}{message.library?.length > 0 && <LibraryTags items={message.library} language={language} onPreview={setPreview} />}
              <button ref={editButtonRef} type="button" className="message-edit" onClick={onStartEdit} disabled={message.agentTask || typeof onEditMessage !== 'function'} aria-label={text('chat.edit', 'Edit message')} title={text('chat.edit', 'Edit message')}>
                <EditIcon size={16} strokeWidth={1.65} />
              </button>
            </div>
          </>
        )}
      </div>
    </article>
  )
}

function AssistantMessage({ message, precedingUser, outlineId, onEditPrompt, onRegenerate, isGenerating, t, language, onApproval, onRetry, onEditImage, onRetryImage }) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  const [feedback, setFeedback] = useState(null)
  const [copyStatus, setCopyStatus] = useState('')
  const [isMoreOpen, setIsMoreOpen] = useState(false)
  const moreRef = useRef(null)
  const moreButtonRef = useRef(null)
  const copyTimerRef = useRef(null)
  const menuId = `response-options-${message.id}`

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), [])

  useEffect(() => {
    if (!isMoreOpen) return undefined
    const handlePointerDown = (event) => {
      if (!moreRef.current?.contains(event.target)) setIsMoreOpen(false)
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsMoreOpen(false)
        moreButtonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isMoreOpen])

  const handleCopy = async () => {
    window.clearTimeout(copyTimerRef.current)
    try {
      await copyText(message.content)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('error')
    }
    copyTimerRef.current = window.setTimeout(() => setCopyStatus(''), 3500)
  }

  return (
    <article className="transcript-message transcript-message--assistant" data-outline-turn={outlineId || undefined}>
      <div className="assistant-heading">
        <span className="assistant-heading__mark" aria-hidden="true"><img src={BRAND.mark} alt="" /></span>
        <span className="assistant-heading__name">{BRAND.name}</span>
        <span className="assistant-heading__role">{message.run?.model || (message.run?.origin === 'image' ? (language === 'zh' ? '绘画' : 'Draw') : '')}</span>
      </div>
      {!message.run && message.content && <MarkdownContent content={message.content} className={message.streaming ? 'is-streaming' : ''} language={language} />}
      {message.streaming && !message.content && !message.run && <div className="assistant-pending" aria-hidden="true"><span /><span /><span /></div>}
      {message.run && (message.run.origin === 'image'
        ? <ImageRun run={message.run} language={language} onEdit={onEditImage} onRetry={onRetryImage ? () => onRetryImage(message.run) : undefined} retryDisabled={isGenerating} />
        : <AgentActivity run={message.run} language={language} onApproval={onApproval} onRetry={onRetry} retryDisabled={isGenerating} />)}
      {message.streaming && !message.run && <div className="message-streaming" role="status"><span aria-hidden="true" />{message.content ? text('chat.writing', 'Writing your response…') : text('chat.thinking', 'Thinking it through…')}</div>}
      {!message.run && (message.stopped ? <div className="message-stopped" role="status">{text('chat.stopped', 'Generation stopped. You can continue whenever you’re ready.')}</div> : message.error && (
        <div className="message-error" role="alert"><span>{message.error}</span><button type="button" className="message-error__retry" disabled={isGenerating || message.run || message.agentTask || !onRegenerate} onClick={() => onRegenerate?.(message.id)}>{text('chat.tryAgain', 'Try again')}</button></div>
      ))}
      {!message.streaming && <div className="assistant-actions" role="group" aria-label={text('chat.actions', 'Message actions')}>
        <div className="assistant-actions__feedback">
          <button
            type="button"
            className={feedback === 'up' ? 'is-selected' : ''}
            onClick={() => setFeedback(feedback === 'up' ? null : 'up')}
            aria-label={text('chat.like', 'Like response')}
            aria-pressed={feedback === 'up'}
            title={text('chat.like', 'Like')}
          >
            <FeedbackIcon size={18} />
          </button>
          <span className="assistant-actions__divider" aria-hidden="true" />
          <button
            type="button"
            className={feedback === 'down' ? 'is-selected' : ''}
            onClick={() => setFeedback(feedback === 'down' ? null : 'down')}
            aria-label={text('chat.dislike', 'Dislike response')}
            aria-pressed={feedback === 'down'}
            title={text('chat.dislike', 'Dislike')}
          >
            <FeedbackIcon size={18} />
          </button>
          <span className="assistant-actions__divider" aria-hidden="true" />
          <button type="button" onClick={handleCopy} aria-label={text('chat.copy', 'Copy response')} title={copyStatus === 'copied' ? text('chat.copied', 'Copied') : copyStatus === 'error' ? text('chat.copyFailed', 'Copy failed') : text('chat.copy', 'Copy response')} className={copyStatus === 'copied' ? 'is-selected' : ''}>
            <CopyIcon size={18} />
          </button>
        </div>
        <div className="assistant-actions__more-wrap" ref={moreRef}>
          <button
            ref={moreButtonRef}
            type="button"
            className="assistant-actions__more"
            aria-label={text('chat.more', 'More response actions')}
            title={text('chat.moreTitle', 'More actions')}
            aria-expanded={isMoreOpen}
            aria-controls={menuId}
            onClick={() => setIsMoreOpen((open) => !open)}
          ><span aria-hidden="true">⋮</span></button>
          {isMoreOpen && (
            <div className="assistant-actions__menu" id={menuId}>
              <button type="button" onClick={() => { handleCopy(); setIsMoreOpen(false); moreButtonRef.current?.focus() }}><CopyIcon size={16} /> {text('chat.copy', 'Copy response')}</button>
              {precedingUser && !precedingUser.agentTask && onEditPrompt && <button type="button" onClick={() => { setIsMoreOpen(false); onEditPrompt(precedingUser.id) }}><EditIcon size={16} /> {text('chat.editPrompt', 'Edit prompt')}</button>}
            </div>
          )}
        </div>
        <span className={`assistant-actions__status${copyStatus === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite">
          {copyStatus === 'copied' ? text('chat.copied', 'Copied') : copyStatus === 'error' ? text('chat.copyFailed', 'Could not copy. Select the response text to copy it.') : ''}
        </span>
        {!message.run && !message.agentTask && <button type="button" className="assistant-actions__regenerate" onClick={() => onRegenerate?.(message.id)} disabled={isGenerating || message.streaming || typeof onRegenerate !== 'function'} aria-label={text('chat.regenerate', 'Regenerate response')} title={text('chat.regenerate', 'Regenerate response')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 7a7 7 0 0 1 11.7-1L20 9M4 15l2.2 3A7 7 0 0 0 17.9 17" /></svg>
          <span>{text('chat.regenerate', 'Regenerate')}</span>
        </button>}
      </div>}
    </article>
  )
}

// Shown while an existing conversation's history loads, so it never flashes the new-chat screen.
function TranscriptLoading({ t }) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  return (
    <div className="chat-view__loading" role="status" aria-label={text('chat.loadingHistory', 'Loading conversation…')}>
      <span className="chat-view__loading-bubble" />
      <span className="chat-view__loading-heading" />
      <span /><span /><span />
    </div>
  )
}

function EmptyTranscript({ onFocusComposer, t }) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  return (
    <div className="chat-view__empty">
      <div className="chat-view__empty-icon"><SparkleIcon size={26} /></div>
      <h1>{text('chat.emptyTitle', 'What can I help with?')}</h1>
      <p>{text('chat.emptyCopy', 'Ask anything, or start with one of your conversations.')}</p>
      <button type="button" onClick={onFocusComposer}>{text('chat.start', 'Start a conversation')} <SendIcon size={15} /></button>
    </div>
  )
}

export default function ChatView({
  user,
  activeConversation,
  conversationTitle = 'Your conversation',
  activeMessages = [],
  onSendMessage,
  onApproval,
  onRetry,
  language,
  historyLoading,
  agentError,
  isDemoConversation = false,
  onEditMessage,
  onRegenerate,
  isGenerating = false,
  onStopGeneration,
  isSidebarOpen = true,
  onToggleSidebar,
  t,
  model = '',
  models = [],
  modelLoading = false,
  onModelChange,
  onNewChat,
  onOpenLab,
  contextWindow = 200_000,
}) {
  const text = (key, fallback) => typeof t === 'function' ? t(key) : fallback
  const composerRef = useRef(null)
  // 改这里: the picture the next drawing request changes; cleared when the conversation changes.
  const [imageReference, setImageReference] = useState(null)
  useEffect(() => { setImageReference(null) }, [activeConversation])
  const retryImage = run => onSendMessage?.(run.prompt, [], { conversationId: run.conversationId, image: {
    ratio: run.image?.ratio, clarity: run.image?.clarity, count: run.image?.count, style: run.image?.style,
    ...(run.image?.reference ? { reference: { runId: run.image.reference.runId, artifactId: run.image.reference.artifactId } } : {}),
  } })
  // How full the agent's context is: the latest model call in this conversation.
  const contextUsed = useMemo(() => {
    for (let index = activeMessages.length - 1; index >= 0; index -= 1) {
      const tokens = activeMessages[index]?.run?.context?.tokens
      if (Number.isSafeInteger(tokens)) return tokens
    }
    return null
  }, [activeMessages])
  const scrollRef = useRef(null)
  const transcriptRef = useRef(null)
  const [editingMessageId, setEditingMessageId] = useState(null)
  const previousTranscriptRef = useRef(null)
  const followLatestRef = useRef(true)
  const scrollIntentRef = useRef({ direction: 0, expiresAt: 0, touchY: null })
  const [showJump, setShowJump] = useState(false)
  const hasMessages = activeMessages.length > 0

  const jumpToLatest = () => {
    followLatestRef.current = true
    const scroll = scrollRef.current
    if (scroll) scroll.scrollTop = scroll.scrollHeight
    setShowJump(false)
  }

  const markScrollIntent = (direction) => {
    followLatestRef.current = false
    scrollIntentRef.current = { ...scrollIntentRef.current, direction, expiresAt: Date.now() + 600 }
  }

  const handleScroll = (event) => {
    const scroll = scrollRef.current
    if (!scroll) return
    const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80
    // Layout changes and disclosure collapse must not take reading control
    // back from the user. Only an explicit downward gesture can resume it.
    if (event && scrollIntentRef.current.direction > 0 && scrollIntentRef.current.expiresAt > Date.now() && nearBottom) followLatestRef.current = true
    setShowJump(!nearBottom)
  }

  useEffect(() => {
    const previous = previousTranscriptRef.current
    const changedConversation = previous?.conversation !== activeConversation
    const lastUser = activeMessages.filter((message) => message.role === 'user').at(-1)
    const newlySent = lastUser?.id?.startsWith('user-') && (changedConversation || lastUser.id !== previous?.lastUser)
    previousTranscriptRef.current = { conversation: activeConversation, lastUser: lastUser?.id }
    if (changedConversation) {
      followLatestRef.current = true
      setEditingMessageId(null)
    }
    const frame = requestAnimationFrame(() => {
      if (changedConversation || newlySent || followLatestRef.current) jumpToLatest()
      else handleScroll()
      if (newlySent) composerRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [activeConversation, activeMessages])

  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return undefined
    const observer = new ResizeObserver(() => {
      if (followLatestRef.current) jumpToLatest()
      else handleScroll()
    })
    observer.observe(scroll)
    // The viewport's height stays fixed while streamed text and disclosures grow.
    if (transcriptRef.current) observer.observe(transcriptRef.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="chat-view chat-view--agent">
      <header className="workspace-topbar workspace-topbar--no-upgrade">
        <SidebarMenuButton open={isSidebarOpen} onClick={onToggleSidebar} labelOpen={text('nav.collapseSidebar', 'Collapse sidebar')} labelClosed={text('chat.openList', 'Open conversation list')} />
        <div className="workspace-topbar__copy"><h1 className="workspace-topbar__title">{conversationTitle}</h1><span className="workspace-topbar__subtitle">{isDemoConversation ? (language === 'zh' ? '示例对话 · 发一条消息，就会开始你自己的对话' : 'Example conversation · Send a message to start your own') : text('chat.spaceSubtitle', 'Your space to think things through')}</span></div>
      {onOpenLab && <button type="button" className="workspace-topbar__lab" onClick={onOpenLab} aria-label={buildLabel(language === 'zh')} title={buildLabel(language === 'zh')}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" /></svg><span>Build<small>{MODE_COPY.build.tagline[language === 'zh' ? 'zh' : 'en']}</small></span><BuildMark user={user} /></button>}
      {onNewChat && <button type="button" className="workspace-topbar__new" onClick={onNewChat} aria-label={text('nav.newChat', 'New chat')}><PlusIcon size={18} strokeWidth={1.8} /></button>}
      </header>
      {agentError && <div className="agent-history-error" role="alert">{agentError}</div>}
      <div className="chat-view__scroll" ref={scrollRef} onScroll={handleScroll}
        onWheel={(event) => { if (event.deltaY) markScrollIntent(Math.sign(event.deltaY)) }}
        onTouchStart={(event) => { scrollIntentRef.current.touchY = event.touches[0]?.clientY ?? null }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY
          if (y == null || scrollIntentRef.current.touchY == null) return
          const direction = Math.sign(scrollIntentRef.current.touchY - y)
          if (direction) markScrollIntent(direction)
          scrollIntentRef.current.touchY = y
        }}
        onPointerDown={(event) => { if (event.target === scrollRef.current) markScrollIntent(0) }}
        onKeyDown={(event) => {
          if (event.target.closest('button, a, input, textarea, select')) return
          if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) markScrollIntent(-1)
          if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) markScrollIntent(1)
        }}>
        <div className="chat-view__transcript" ref={transcriptRef} onPointerDownCapture={(event) => {
          if (event.target.closest('.agent-step__row, .agent-process__toggle')) followLatestRef.current = false
        }} onKeyDownCapture={(event) => {
          if (['Enter', ' '].includes(event.key) && event.target.closest('.agent-step__row, .agent-process__toggle')) followLatestRef.current = false
        }}>
          {hasMessages ? activeMessages.map((message, index) => (
            message.role === 'user'
              ? <UserMessage t={t} language={language} accountName={accountIdentity(user).title} message={message} key={`${activeConversation}-${message.id}`} isEditing={editingMessageId === message.id} onStartEdit={() => setEditingMessageId(message.id)} onCancelEdit={() => setEditingMessageId(null)} onEditMessage={isGenerating ? undefined : onEditMessage} />
              : <AssistantMessage t={t} language={language} onApproval={onApproval} onRetry={onRetry} onEditImage={setImageReference} onRetryImage={retryImage} message={message} key={`${activeConversation}-${message.id}`} outlineId={activeMessages[index - 1]?.role === 'user' ? undefined : message.id} precedingUser={activeMessages[index - 1]?.role === 'user' ? activeMessages[index - 1] : null} onEditPrompt={!isGenerating && onEditMessage ? setEditingMessageId : undefined} onRegenerate={onRegenerate} isGenerating={isGenerating} />
          )) : historyLoading ? <TranscriptLoading t={t} /> : <EmptyTranscript t={t} onFocusComposer={() => composerRef.current?.focus()} />}
        </div>
      </div>
      <ConversationOutline messages={activeMessages} scrollRef={scrollRef} transcriptRef={transcriptRef} resetKey={activeConversation} language={language} onBeforeJump={() => { followLatestRef.current = false }} />
      <div className="chat-view__composer-wrap">
        {showJump && <button type="button" className="chat-view__jump" onClick={jumpToLatest} aria-label={text('chat.jumpLatest', 'Jump to latest message')}><span aria-hidden="true">↓</span> {text('chat.backLatest', 'Back to latest')}</button>}
        <MessageComposer t={t} language={language} disabled={historyLoading} inputRef={composerRef} resetKey={activeConversation} onSend={onSendMessage} imageReference={imageReference} onClearImageReference={() => setImageReference(null)} isStreaming={isGenerating} onStop={onStopGeneration} model={model} models={models} modelLoading={modelLoading} onModelChange={onModelChange} context={contextUsed == null ? null : { used: contextUsed, limit: contextWindow }} />
      </div>
    </div>
  )
}
