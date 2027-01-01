import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BRAND } from '../brand'
import BrandLockup from './BrandLockup'
import BuildMark from './BuildMark'
import { ChatIcon, PlusIcon, SearchIcon, UserIcon, TrashIcon, EditIcon, CloseIcon, LibraryIcon } from '../icons'
import { accountIdentity } from '../lib/accountIdentity'
import { formatExactTokens, watchAccountUsage } from '../lib/accountUsage'
import { MODE_COPY, buildLabel, buildLocked, markModeIntroSeen, modeIntroSeen } from '../lib/buildIntro'
import { resolveConversationGroup } from '../lib/conversationGroup'
import { isStaff } from '../lib/capabilities'

function AccountUsage({ language }) {
  const zh = language === 'zh'
  const [usage, setUsage] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => watchAccountUsage({ onUsage: next => { setUsage(next); setFailed(false) }, onError: () => setFailed(true) }), [])
  if (failed) return <p className="sidebar__usage is-error" role="status">{zh ? '额度暂时读取不到，稍后再看' : 'Your allowance can’t be loaded right now. Check back shortly.'}</p>
  if (!usage) return <p className="sidebar__usage" role="status">{zh ? '正在读取额度…' : 'Loading your allowance…'}</p>
  return <AccountUsageDetails usage={usage} language={language} />
}

/** A usage bar with how much of it is used, as a percentage beside it. */
function UsageMeter({ used, limit, voice = false }) {
  const percent = limit ? Math.min(100, (used / limit) * 100) : 0
  const label = percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`
  return (
    <div className="sidebar__usage-meter">
      <div className={`sidebar__usage-bar${voice ? ' is-voice' : ''}`} aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>
      <span>{label}</span>
    </div>
  )
}

export function AccountUsageDetails({ usage, language }) {
  const zh = language === 'zh'
  const { weekly, bonus } = usage
  const resets = new Date(weekly.resetsAt).toLocaleString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  const available = usage.available ?? weekly.remaining + bonus.remaining
  const reserved = (weekly.reserved || 0) + (bonus.reserved || 0)
  return (
    <div className="sidebar__usage" role="status">
      <div className="sidebar__usage-row">
        <span title={zh ? 'token 是 AI 读写文字的计量单位，提问和生成作品都会消耗' : 'Tokens measure how much text the AI reads and writes; asking and building both use them'}>{zh ? '本周已用 / 上限（token）' : 'This week used / limit (tokens)'}</span>
        <strong>{formatExactTokens(weekly.used, language)} / {formatExactTokens(weekly.limit, language)}</strong>
      </div>
      <UsageMeter used={weekly.used + (weekly.reserved || 0)} limit={weekly.limit} />
      <div className="sidebar__usage-row"><span>{zh ? '本周额度剩余' : 'Left this week'}</span><strong>{formatExactTokens(weekly.remaining, language)}</strong></div>
      <div className="sidebar__usage-row">
        <span>{zh ? '奖励额度剩余' : 'Bonus left'}</span>
        <strong title={`${zh ? '奖励余额' : 'Bonus balance'} ${formatExactTokens(bonus.balance, language)}`}>{formatExactTokens(bonus.remaining, language)}</strong>
      </div>
      <div className="sidebar__usage-row"><span>{zh ? '一共还能用' : 'Total left'}</span><strong>{formatExactTokens(available, language)}</strong></div>
      {/* Lab-mode voice is its own weekly pool (a Pro benefit), not part of the totals above. */}
      {usage.voice && <div className="sidebar__usage-voice">
        <div className="sidebar__usage-row">
          <span>{zh ? 'Build 语音 · 本周' : 'Build voice · this week'}</span>
          <strong>{usage.voice.limit ? `${formatExactTokens(usage.voice.used, language)} / ${formatExactTokens(usage.voice.limit, language)}` : (zh ? '需创作者权限' : 'Creator access required')}</strong>
        </div>
        {usage.voice.limit > 0 && <UsageMeter used={usage.voice.used} limit={usage.voice.limit} voice />}
      </div>}
      {reserved > 0 && <small>{zh ? `进行中的任务先预留了 ${formatExactTokens(reserved, language)}，已从剩余里扣除，结束后按实际用量结算` : `${formatExactTokens(reserved, language)} is held for a task in progress and settled at the actual amount when it ends`}</small>}
      <small>{zh ? `每 7 天重置一次，下次：${resets}` : `Resets every 7 days. Next: ${resets}`}</small>
      {/* Drawing is counted in pictures, apart from tokens: weekly on Free, per calendar month on Pro. */}
      {usage.images && (() => {
        const weeklyImages = usage.images.cadence === 'week'
        return <div className="sidebar__usage-voice">
          <div className="sidebar__usage-row">
            <span>{zh ? (weeklyImages ? '画图 · 本周' : '画图 · 本月') : (weeklyImages ? 'Drawing · this week' : 'Drawing · this month')}</span>
            <strong>{zh ? `${usage.images.used} / ${usage.images.limit} 张` : `${usage.images.used} / ${usage.images.limit}`}</strong>
          </div>
          {usage.images.limit > 0 && <UsageMeter used={usage.images.used + (usage.images.reserved || 0)} limit={usage.images.limit} voice />}
          <small>{zh ? `${weeklyImages ? '每 7 天重置' : '下个月 1 号重置'}${usage.images.hd ? '' : '，高清需创作者权限'}` : `${weeklyImages ? 'Resets every 7 days' : 'Resets on the 1st'}${usage.images.hd ? '' : '. HD requires creator access'}`}</small>
        </div>
      })()}
    </div>
  )
}

function ConversationRow({ conversation, active, unread = false, onSelectConversation, onRenameConversation, onDeleteConversation, t }) {
  const text = (key, fallback, values) => typeof t === 'function' ? t(key, values) : fallback
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(conversation.title)
  const inputRef = useRef(null)
  const renameButtonRef = useRef(null)

  useEffect(() => {
    if (editing) {
      setValue(conversation.title)
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing, conversation.title])

  const closeRename = () => {
    setEditing(false)
    requestAnimationFrame(() => renameButtonRef.current?.focus())
  }

  const saveRename = () => {
    const next = value.trim()
    if (next && next !== conversation.title) onRenameConversation?.(conversation.id, next)
    closeRename()
  }

  if (editing) {
    return (
      <div className={`sidebar__conversation ${active ? 'is-active' : ''}`} role="group" aria-label={text('nav.rename', `Rename ${conversation.title}`)}>
        <form className="sidebar__conversation-rename" onSubmit={(event) => { event.preventDefault(); saveRename() }}>
          <input
            ref={inputRef}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeRename()
              }
            }}
            aria-label={text('nav.newName', `New name for ${conversation.title}`, { title: conversation.title })}
            maxLength={80}
          />
          <button type="submit" aria-label={text('nav.saveName', 'Save conversation name')} title={text('nav.saveName', 'Save name')}>✓</button>
          <button type="button" onClick={closeRename} aria-label={text('nav.cancelRename', 'Cancel rename')} title={text('nav.cancelRename', 'Cancel rename')}>×</button>
        </form>
      </div>
    )
  }

  return (
    <div className={`sidebar__conversation ${active ? 'is-active' : ''}`} role="group" aria-label={conversation.title}>
      <button
        type="button"
        className="sidebar__conversation-main"
        onClick={() => onSelectConversation(conversation)}
        aria-current={active ? 'page' : undefined}
        title={conversation.title}
      >
        <ChatIcon size={17} strokeWidth={1.8} />
        <span>{conversation.title}</span>
        {unread && <i className="sidebar__unread" aria-label={text('nav.unread', 'New result')} />}
      </button>
      {active && (
        <div className="sidebar__row-actions">
          <button
            ref={renameButtonRef}
            type="button"
            className="sidebar__row-action"
            onClick={() => setEditing(true)}
            aria-label={text('nav.rename', `Rename ${conversation.title}`)}
            title={text('nav.rename', 'Rename conversation')}
          >
            <EditIcon size={16} />
          </button>
          <button
            type="button"
            className="sidebar__row-action"
            onClick={() => onDeleteConversation?.(conversation.id)}
            aria-label={text('nav.delete', `Delete ${conversation.title}`)}
            title={text('nav.delete', 'Delete conversation')}
          >
            <TrashIcon size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

function LogoutIcon({ size = 17 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M10 7V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M4 12h11M12 8.5 15.5 12 12 15.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ChevronIcon({ size = 16 }) {
  return (
    <svg className="sidebar__account-chevron" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m6 14 6-6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function Sidebar({
  conversations = [],
  activeConversation,
  onNewChat,
  onOpenHome,
  onOpenLab,
  onExitLab,
  labOpen = false,
  unreadConversations = new Set(),
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenProfile,
  onLogout,
  loggingOut = false,
  onOpenGroups,
  onOpenLibrary,
  view,
  onOpenAdmin,
  user,
  language = 'zh',
  isMobile = false,
  onCloseSidebar,
  t,
}) {
  const text = (key, fallback, values) => typeof t === 'function' ? t(key, values) : fallback
  const zh = language === 'zh'
  const account = accountIdentity(user)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cleared, setCleared] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [introDismissed, setIntroDismissed] = useState(false)
  const searchButtonRef = useRef(null)
  const accountMenuRef = useRef(null)
  const accountButtonRef = useRef(null)
  const introRef = useRef(null)
  const locked = buildLocked(user)
  const tagline = mode => MODE_COPY[mode].tagline[zh ? 'zh' : 'en']
  const detail = mode => MODE_COPY[mode].detail[zh ? 'zh' : 'en']
  const chatTitle = `Chat · ${tagline('chat')}${zh ? '：' : ' — '}${detail('chat')}`
  // Shown once per account on this browser, the first time the switch is on screen.
  const showIntro = Boolean(user?.email && onOpenLab) && !labOpen && !introDismissed && !modeIntroSeen(user.id)
  const dismissIntro = useCallback(() => {
    setIntroDismissed(true)
    markModeIntroSeen(user?.id)
  }, [user?.id])

  useEffect(() => {
    if (!showIntro) return undefined
    // Any click elsewhere (the switch itself included) means the hint has done its job.
    const handleKeyDown = (event) => { if (event.key === 'Escape') dismissIntro() }
    const handlePointerDown = (event) => { if (!introRef.current?.contains(event.target)) dismissIntro() }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [showIntro, dismissIntro])

  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
    searchButtonRef.current?.focus()
  }

  useEffect(() => {
    if (!user) setAccountMenuOpen(false)
  }, [user])

  useEffect(() => {
    if (!accountMenuOpen) return undefined
    const menu = accountMenuRef.current
    menu?.querySelector('[role="menuitem"]:not([disabled])')?.focus()
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setAccountMenuOpen(false)
      accountButtonRef.current?.focus()
    }
    const handlePointerDown = (event) => {
      if (!accountMenuRef.current?.contains(event.target)) setAccountMenuOpen(false)
    }
    document.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [accountMenuOpen])

  const handleAccountMenuKeyDown = (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(accountMenuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])
    if (!items.length) return
    const index = items.indexOf(document.activeElement)
    const nextIndex = event.key === 'ArrowDown'
      ? (index + 1) % items.length
      : (index - 1 + items.length) % items.length
    items[nextIndex]?.focus()
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return conversations
    return conversations.filter(({ title }) => title.toLowerCase().includes(needle))
  }, [conversations, query])

  const grouped = useMemo(() => {
    const buckets = { today: [], last7: [], earlier: [] }
    for (const conversation of filtered) {
      const group = resolveConversationGroup(conversation)
      if (group === 'today') buckets.today.push(conversation)
      else if (group === 'last-7-days') buckets.last7.push(conversation)
      else buckets.earlier.push(conversation)
    }
    return buckets
  }, [filtered])

  const hasConversations = !cleared && (grouped.today.length > 0 || grouped.last7.length > 0 || grouped.earlier.length > 0)
  const handleClear = () => { setCleared(true); setQuery('') }
  const handleRestore = () => { setCleared(false); setQuery('') }
  const handleStartNewChat = () => {
    // A fresh chat is a useful way to recover after clearing the local list;
    // let its first message appear immediately when the parent creates it.
    setCleared(false)
    setQuery('')
    setSearchOpen(false)
    onNewChat?.()
  }

  return (
    <aside id="conversation-sidebar" className={`sidebar ${isMobile ? 'sidebar--drawer' : ''}`} role={isMobile ? 'dialog' : undefined} aria-label={`${BRAND.name} conversations`} aria-modal={isMobile ? 'true' : undefined}>
      {isMobile && (
        <button type="button" className="sidebar__close" onClick={onCloseSidebar} aria-label={text('nav.closeList', 'Close conversation list')} title={text('nav.closeList', 'Close conversation list')}>
          <CloseIcon size={19} />
        </button>
      )}
      <div className="sidebar__brand">
        <a href="/" className="sidebar__brand-link" aria-label={zh ? `${BRAND.name} 首页` : `${BRAND.name} home`} onClick={event => {
          if (!onOpenHome || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          onOpenHome()
        }}><BrandLockup language={language} /></a>
      </div>
      <div className="sidebar__actions">
        {/* Chat / Build switch: only switches modes, each side says what it is for. New chat has its own button. */}
        <div className={`sidebar__mode${labOpen ? ' is-lab' : ''}`} role="radiogroup" aria-label={zh ? '工作模式' : 'Mode'}>
          <span className="sidebar__mode-thumb" aria-hidden="true" />
          <button type="button" role="radio" aria-checked={!labOpen} className="sidebar__mode-option" onClick={labOpen ? onExitLab : view === 'new' || view === 'chat' ? undefined : handleStartNewChat} title={chatTitle}>
            <strong>Chat</strong>
            <small>{tagline('chat')}</small>
          </button>
          {onOpenLab && (
            <button type="button" role="radio" aria-checked={labOpen} className="sidebar__mode-option" onClick={labOpen ? undefined : onOpenLab} title={`${buildLabel(zh)}${locked ? (zh ? '（需创作者权限）' : ' (Creator)') : ''}`}>
              <strong>Build</strong>
              <small>{tagline('build')}</small>
              <BuildMark user={user} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="sidebar__icon-button"
          onClick={handleStartNewChat}
          disabled={labOpen}
          aria-label={text('nav.newChat', 'New chat')}
          title={labOpen ? (zh ? '退出 Build 后可新建对话' : 'Leave Build to start a new chat') : text('nav.newChat', 'New chat')}
        >
          <PlusIcon size={19} strokeWidth={1.9} />
        </button>
        <button
          ref={searchButtonRef}
          type="button"
          className={`sidebar__search-button ${searchOpen ? 'is-active' : ''}`}
          onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
          aria-label={searchOpen ? text('nav.closeSearch', 'Close conversation search') : text('nav.search', 'Search conversations')}
          aria-expanded={searchOpen}
          aria-controls="conversation-search"
          title={searchOpen ? text('nav.closeSearch', 'Close search') : text('nav.search', 'Search conversations')}
        >
          {searchOpen ? <CloseIcon size={19} /> : <SearchIcon size={20} />}
        </button>
        {showIntro && (
          <div ref={introRef} className="sidebar__mode-intro" role="dialog" aria-labelledby="mode-intro-title">
            <strong id="mode-intro-title">{zh ? '两种工作方式，随时切换' : 'Two ways to work, switch any time'}</strong>
            <dl>
              <div><dt>Chat<span>{tagline('chat')}</span></dt><dd>{detail('chat')}</dd></div>
              <div><dt>Build<span>{tagline('build')}</span>{locked && <sup className="build-mark build-mark--pro">{zh ? '创作者' : 'Creator'}</sup>}</dt><dd>{detail('build')}</dd></div>
            </dl>
            <div className="sidebar__mode-intro-actions">
              <button type="button" onClick={dismissIntro}>{zh ? '知道了' : 'Got it'}</button>
              {!locked && <button type="button" className="is-primary" onClick={() => { dismissIntro(); onOpenLab() }}>{zh ? '试试 Build' : 'Try Build'}</button>}
            </div>
          </div>
        )}
      </div>
      {searchOpen && (
        <div className="sidebar__search-field" id="conversation-search">
          <SearchIcon size={16} />
          <input
            autoFocus
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeSearch()
              }
            }}
            placeholder={text('nav.searchPlaceholder', 'Search conversations')}
            aria-label={text('nav.search', 'Search conversations')}
          />
          {query && <button type="button" onClick={() => setQuery('')} aria-label={text('nav.clearSearch', 'Clear search')}><CloseIcon size={14} /></button>}
        </div>
      )}

      {/* Destinations and the list header stay pinned above the history; on short windows they scroll with it (CSS). */}
      <div className="sidebar__scroll">
        <div className="sidebar__pinned">
          {!searchOpen && (
            <nav className="sidebar__menu" aria-label={zh ? '功能入口' : 'Explore'}>
              {user?.email && onOpenGroups && (
                <button type="button" className={`sidebar__menu-item${view === 'groups' ? ' is-active' : ''}`} aria-current={view === 'groups' ? 'page' : undefined} title={zh ? '兴趣小组：和同样感兴趣的人一起学，资料架加随时能问的助教' : 'Interest groups: learn with others, with a shared shelf and an assistant'} onClick={onOpenGroups}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 21V9l9-5 9 5v12" /><path d="M9 21v-6h6v6" /><path d="M9 11h.01M15 11h.01" /></svg>
                  <span>{zh ? '兴趣小组' : 'Interest Groups'}</span>
                </button>
              )}
              {user && onOpenLibrary && (
                <button type="button" className={`sidebar__menu-item${view === 'library' ? ' is-active' : ''}`} aria-current={view === 'library' ? 'page' : undefined} onClick={onOpenLibrary}>
                  <LibraryIcon size={18} />
                  <span>{zh ? '资料库' : 'Library'}</span>
                </button>
              )}
              {isStaff(user?.role) && (
                <button type="button" className={`sidebar__menu-item${view === 'admin' ? ' is-active' : ''}`} aria-current={view === 'admin' ? 'page' : undefined} onClick={onOpenAdmin}>
                  <UserIcon size={18} />
                  <span>{text('nav.admin', 'User admin')}</span>
                </button>
              )}
            </nav>
          )}
          <div className="sidebar__list-header">
            <span>{query.trim() ? `${filtered.length} ${text(filtered.length === 1 ? 'nav.result' : 'nav.results', 'results')}` : text('nav.yourConversations', 'Your conversations')}</span>
            <button type="button" onClick={cleared ? handleRestore : handleClear} disabled={!cleared && conversations.length === 0}>{cleared ? text('nav.restoreAll', 'Restore all') : text('nav.clearList', 'Clear list')}</button>
          </div>
        </div>

        <nav className="sidebar__conversation-list" aria-label={text('nav.history', 'Conversation history')}>
          {hasConversations ? (
            <>
              {grouped.today.length > 0 && <div className="sidebar__group-label">{text('nav.today', 'Today')}</div>}
              {grouped.today.map((conversation) => <ConversationRow key={conversation.id} t={t} conversation={conversation} active={conversation.id === activeConversation} unread={unreadConversations.has(conversation.id)} onSelectConversation={onSelectConversation} onRenameConversation={onRenameConversation} onDeleteConversation={onDeleteConversation} />)}
              {grouped.last7.length > 0 && <div className="sidebar__group-label">{text('nav.previous7', 'Previous 7 days')}</div>}
              {grouped.last7.map((conversation) => <ConversationRow key={conversation.id} t={t} conversation={conversation} active={conversation.id === activeConversation} unread={unreadConversations.has(conversation.id)} onSelectConversation={onSelectConversation} onRenameConversation={onRenameConversation} onDeleteConversation={onDeleteConversation} />)}
              {grouped.earlier.length > 0 && <div className="sidebar__group-label">{text('nav.earlier', 'Earlier')}</div>}
              {grouped.earlier.map((conversation) => <ConversationRow key={conversation.id} t={t} conversation={conversation} active={conversation.id === activeConversation} unread={unreadConversations.has(conversation.id)} onSelectConversation={onSelectConversation} onRenameConversation={onRenameConversation} onDeleteConversation={onDeleteConversation} />)}
            </>
          ) : (
            <div className="sidebar__empty" role="status">
              <span className="sidebar__empty-icon">{query ? <SearchIcon size={22} /> : <ChatIcon size={22} />}</span>
              <strong>{cleared ? text('nav.clearTitle', 'Your list is clear') : query ? text('nav.noResults', 'No conversations found') : text('nav.freshStart', 'A fresh start')}</strong>
              <p>{cleared ? text('nav.restoreCopy', 'Your chats are still here. Restore your list whenever you need it.') : query ? text('nav.noResultsCopy', 'Try a different title or clear your search.') : text('nav.freshStartCopy', 'Start a conversation and find it here when you need it.')}</p>
              {cleared
                ? <button type="button" onClick={handleRestore}>{text('nav.restoreChats', 'Restore conversations')}</button>
                : query
                  ? <button type="button" onClick={() => setQuery('')}>Clear search</button>
                  : <button type="button" onClick={handleStartNewChat}>{text('nav.startNew', 'Start a new chat')}</button>}
            </div>
          )}
        </nav>
      </div>

      <div className="sidebar__footer">
        {user ? (
          <div className="sidebar__account" ref={accountMenuRef}>
            {accountMenuOpen && (
              <div
                className="sidebar__account-menu"
                id="account-menu"
                role="menu"
                aria-label={text('nav.accountMenu', 'Account menu')}
                onKeyDown={handleAccountMenuKeyDown}
              >
                <AccountUsage key={user.id} language={language} />
                <button
                  type="button"
                  role="menuitem"
                  onClick={onLogout}
                  disabled={loggingOut || typeof onLogout !== 'function'}
                  aria-busy={loggingOut}
                >
                  <LogoutIcon />
                  <span>{loggingOut ? text('nav.loggingOut', 'Logging out…') : text('nav.logout', 'Log out')}</span>
                </button>
              </div>
            )}
            <button
              ref={accountButtonRef}
              type="button"
              className="sidebar__account-trigger"
              onClick={() => setAccountMenuOpen((open) => !open)}
              aria-expanded={accountMenuOpen}
              aria-haspopup="menu"
              aria-controls={accountMenuOpen ? 'account-menu' : undefined}
            >
              <span className="sidebar__avatar-wrap">
                <span className="sidebar__avatar" aria-hidden="true">{account.initials}</span>
                <span className={`sidebar__plan-badge${user.plan === 'pro' ? '' : ' is-free'}`}>{user.plan === 'pro' ? (zh ? '创作者' : 'Creator') : (zh ? '成员' : 'Member')}</span>
              </span>
              <span className="account-user">
                <strong title={account.title}>{account.title || text('nav.account', 'Account')}</strong>
                {account.showEmail && <small title={account.email}>{account.email}</small>}
              </span>
              <ChevronIcon />
            </button>
          </div>
        ) : (
          <button type="button" className="sidebar__footer-button" onClick={onOpenProfile}>
            <UserIcon size={19} />
            <span>{text('signup.login', 'Log in')}</span>
          </button>
        )}
      </div>
    </aside>
  )
}
