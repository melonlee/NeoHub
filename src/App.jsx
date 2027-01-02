import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AutomationNotice } from './components/AutomationNotice'
import Sidebar from './components/Sidebar'
const ChatView = lazy(() => import('./components/ChatView'))
const NewChatView = lazy(() => import('./components/NewChatView'))
const SignUpView = lazy(() => import('./components/SignUpView'))
const AdminUsersView = lazy(() => import('./components/AdminUsersView'))
const AdminSidebar = lazy(() => import('./components/AdminSidebar'))
const VoiceLab = lazy(() => import('./components/VoiceLab'))
const LibraryView = lazy(() => import('./components/LibraryView'))
const LabGroups = lazy(() => import('./components/LabGroups'))
import { fetchAvailableModels, resolveSelectedModel } from './lib/modelClient'
import { applyRunEvent, cancelRun, createImageRun, createRun, getRun, deleteConversation, encodeFiles, getRuntimeHealth, isRunActive, listConversations, listConversationRuns, renameConversation, resolveApproval, subscribeRun } from './lib/agentClient'
import { AUTH_EXPIRED_EVENT, getCurrentUser, logoutAccount } from './lib/authClient'
import './components/account.css'
import { createTranslator, readBrowserLanguage } from './i18n'
import { localizedErrorMessage } from './lib/errorText'
import { isDesktop } from './lib/desktop'
import { readPermissionMode } from './lib/permissionMode'
import { NEW_CHAT_ID } from './data'
import { resolveConversationGroup } from './lib/conversationGroup'
import { stashLibraryDraft } from './lib/libraryClient'
import { useUsageAnalytics } from './lib/analytics'
import { buildLocked, markBuildTried } from './lib/buildIntro'
import { rememberReturnPath, takeReturnPath } from './lib/groupsClient'
import { isStaff } from './lib/capabilities'

function readWorkspaceLocation() {
  if (typeof window === 'undefined') return { view: 'new', conversationId: NEW_CHAT_ID }
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  const view = path === '/groups' || path.startsWith('/groups/') ? 'groups'
    : path === '/admin' || path.startsWith('/admin/') ? 'admin'
    : ['/library', '/login', '/signup', '/chat'].includes(path) ? path.slice(1) : 'new'
  const conversationId = new URLSearchParams(window.location.search).get('conversation')
  return {
    view,
    // Kept as written: which sections exist depends on the role, which is not
    // known yet here, so the console resolves it once the account has loaded.
    adminSection: view === 'admin' ? path.slice('/admin/'.length) : '',
    conversationId: view === 'new' ? NEW_CHAT_ID : /^[A-Za-z0-9_-]{1,128}$/.test(conversationId || '') ? conversationId : NEW_CHAT_ID,
  }
}

function ViewPlaceholder({ view, ...props }) {
  if (view === 'chat') {
    return <ChatView {...props} />
  }
  if (view === 'new') {
    return <NewChatView {...props} />
  }
  if (view === 'library') return <LibraryView {...props} />
  if (view === 'groups') return <LabGroups onWork={props.onGroupWork} language={props.language} user={props.user} onLogin={props.onLogin} isSidebarOpen={props.isSidebarOpen} onToggleSidebar={props.onToggleSidebar} />
  if (view === 'admin') return <AdminUsersView {...props} />
  return <SignUpView mode={view} {...props} />
}

const MODEL_STORAGE_KEY = 'neohub:selected-model'

function readStoredModel() {
  if (typeof window === 'undefined') return ''
  try {
    return String(window.localStorage.getItem(MODEL_STORAGE_KEY) || '').trim()
  } catch {
    return ''
  }
}

function persistModel(model) {
  if (typeof window === 'undefined') return
  try {
    if (model) window.localStorage.setItem(MODEL_STORAGE_KEY, model)
    else window.localStorage.removeItem(MODEL_STORAGE_KEY)
  } catch {
    // Private browsing or a blocked storage area should not break chat.
  }
}

export function AppShell() {
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches
  ))
  const [view, setView] = useState(() => readWorkspaceLocation().view)
  const [adminSection, setAdminSection] = useState(() => readWorkspaceLocation().adminSection)
  const [activeConversation, setActiveConversation] = useState(() => readWorkspaceLocation().conversationId)
  // The whole site follows the browser: Chinese for a Chinese browser, English for everything else.
  const [language] = useState(readBrowserLanguage)
  const t = useMemo(() => createTranslator(language), [language])
  const [selectedModel, setSelectedModel] = useState(readStoredModel)
  const [availableModels, setAvailableModels] = useState([])
  const [contextWindow, setContextWindow] = useState(200_000)
  const [modelLoading, setModelLoading] = useState(false)
  const [agentError, setAgentError] = useState('')
  const [runtimeError, setRuntimeError] = useState('')
  const [user, setUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authError, setAuthError] = useState('')
  const [authNotice, setAuthNotice] = useState('')
  const [authRevision, setAuthRevision] = useState(0)
  const [loggingOut, setLoggingOut] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [conversationLoading, setConversationLoading] = useState(false)
  const [conversationError, setConversationError] = useState('')
  const [conversationCursor, setConversationCursor] = useState(null)
  const [conversationRevision, setConversationRevision] = useState(0)
  const [olderLoading, setOlderLoading] = useState(false)
  const [runCursors, setRunCursors] = useState({})
  const [conversationRecords, setConversationRecords] = useState([])
  const [messagesByConversation, setMessagesByConversation] = useState({})
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => (
    typeof window === 'undefined' || !window.matchMedia('(max-width: 900px)').matches
  ))
  // Lab mode overlay: 'closed' | 'open' | 'closing' (the exit transition is still playing).
  const [demo, setDemo] = useState(false)
  const [groupBrief, setGroupBrief] = useState('')
  const [labPhase, setLabPhase] = useState('closed')
  const [labExitRequest, setLabExitRequest] = useState(0)
  const isLabOpen = labPhase !== 'closed'
  const buildViews = view === 'new' || view === 'chat'
  useEffect(() => { if (!buildViews) setLabPhase('closed') }, [buildViews])
  // Tasks started by voice that were still running when the lab closed, and what came of them.
  const [pendingLabTasks, setPendingLabTasks] = useState([])
  const [labNotice, setLabNotice] = useState(null)
  const [unreadConversations, setUnreadConversations] = useState(() => new Set())
  const [newChatRevision, setNewChatRevision] = useState(0)
  const generationAbortRef = useRef(new Map())
  const contentRef = useRef(null)
  const sessionEpochRef = useRef(0)
  const requestsRef = useRef(new Set())
  const conversationPageRef = useRef(false)
  const olderPageRef = useRef(false)
  const routeRef = useRef({ view, activeConversation })
  routeRef.current = { view, activeConversation }
  const isAuthView = ['login', 'signup'].includes(view)
  const previewGroups = !isDesktop && !user && view === 'groups'
  const workspaceActive = Boolean(user && !isAuthView)
  const chatActive = workspaceActive && ['chat', 'new'].includes(view)

  const clearAccountState = useCallback(() => {
    sessionEpochRef.current += 1
    for (const controller of generationAbortRef.current.values()) controller.abort()
    generationAbortRef.current.clear()
    for (const controller of requestsRef.current) controller.abort()
    requestsRef.current.clear()
    conversationPageRef.current = false
    olderPageRef.current = false
    setConversationRecords([])
    setMessagesByConversation({})
    setConversationCursor(null)
    setRunCursors({})
    setHistoryLoading(false)
    setConversationLoading(false)
    setOlderLoading(false)
    setConversationError('')
    setAgentError('')
    setRuntimeError('')
    setAvailableModels([])
  }, [])

  // `target` is the conversation id for chat views and the section slug for the
  // admin console, which is the only view that keeps a second level in the URL.
  const navigateWorkspace = useCallback((nextView, target) => {
    const section = nextView === 'admin' ? (target || 'analytics') : ''
    const path = nextView === 'chat'
      ? (target && target !== NEW_CHAT_ID ? `/chat?conversation=${encodeURIComponent(target)}` : '/chat')
      : nextView === 'admin' ? `/admin/${section}` : `/${nextView}`
    if (`${window.location.pathname}${window.location.search}` !== path) window.history.pushState({}, '', path)
    setView(nextView)
    setAdminSection(section)
    if (nextView !== 'admin' && target) setActiveConversation(target)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setAuthLoading(true)
    setAuthError('')
    getCurrentUser({ signal: controller.signal }).then(({ user: currentUser, demo: isDemo }) => {
      if (controller.signal.aborted) return
      clearAccountState()
      setDemo(Boolean(isDemo))
      setUser(currentUser || null)
    }).catch(error => {
      if (!controller.signal.aborted) setAuthError(error.message)
    }).finally(() => { if (!controller.signal.aborted) setAuthLoading(false) })
    return () => controller.abort()
  }, [authRevision, clearAccountState])

  useEffect(() => {
    const expired = () => {
      clearAccountState()
      setUser(null)
      setAuthNotice(language === 'zh' ? '登录已过期，请重新登录。' : 'Your session expired. Please log in again.')
      navigateWorkspace('login')
    }
    window.addEventListener(AUTH_EXPIRED_EVENT, expired)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, expired)
  }, [clearAccountState, language, navigateWorkspace])

  useEffect(() => {
    if (authLoading || authError || previewGroups) return
    if (!user && !isAuthView) {
      if (view === 'groups') rememberReturnPath(window.location.pathname + window.location.search)
      navigateWorkspace('login')
    }
    else if (user && isAuthView) navigateWorkspace('new', NEW_CHAT_ID)
    else if (user && view === 'admin' && !isStaff(user.role)) navigateWorkspace('new', NEW_CHAT_ID)
  }, [authLoading, authError, previewGroups, user, isAuthView, view, navigateWorkspace])

  const handleAuthenticated = useCallback((nextUser) => {
    clearAccountState()
    setUser(nextUser)
    setAuthNotice('')
    // A visitor who signed up from a interest group goes back to that group.
    const back = takeReturnPath()
    if (back) { window.history.pushState({}, '', back); setView('groups') } else navigateWorkspace('new', NEW_CHAT_ID)
    setIsSidebarOpen(!isMobile)
  }, [clearAccountState, isMobile, navigateWorkspace])

  const handleLogout = useCallback(async () => {
    if (loggingOut) return
    setLoggingOut(true)
    try {
      await logoutAccount()
      clearAccountState()
      setUser(null)
      setAuthNotice('')
      setIsSidebarOpen(false)
      navigateWorkspace('login')
    } catch (error) {
      if (error.status === 401) {
        clearAccountState()
        setUser(null)
        setAuthNotice('')
        setIsSidebarOpen(false)
        navigateWorkspace('login')
      } else {
        setAgentError(error.message)
      }
    } finally { setLoggingOut(false) }
  }, [clearAccountState, loggingOut, navigateWorkspace])

  useEffect(() => {
    const handlePopState = () => {
      const next = readWorkspaceLocation()
      setView(next.view)
      setAdminSection(next.adminSection)
      if (['chat', 'new'].includes(next.view)) setActiveConversation(next.conversationId)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    persistModel(selectedModel)
  }, [selectedModel])

  // Website page views and web-workspace activity for the admin dashboard.
  useUsageAnalytics({ view, user })

  useLayoutEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  }, [language])

  useEffect(() => {
    if (!chatActive) {
      setModelLoading(false)
      return undefined
    }
    const controller = new AbortController()
    setModelLoading(true)
    fetchAvailableModels({ signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        const models = Array.isArray(result.models) ? result.models : []
        setAvailableModels(models)
        if (result.contextWindow) setContextWindow(result.contextWindow)
        setSelectedModel((current) => resolveSelectedModel(current, models, result.defaultModel))
      })
      .catch((error) => {
        if (error?.name === 'AbortError' || controller.signal.aborted) return
        setAvailableModels([])
      })
      .finally(() => {
        if (!controller.signal.aborted) setModelLoading(false)
      })
    return () => controller.abort()
  }, [chatActive])

  const handleCloseSidebar = useCallback(() => {
    setIsSidebarOpen(false)
    requestAnimationFrame(() => {
      document.querySelector('.chat-view__menu, .new-chat-view__menu')?.focus({ preventScroll: true })
    })
  }, [])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return undefined
    const updateHeight = () => {
      if (viewport.scale === 1) {
        document.documentElement.style.setProperty('--workspace-height', `${viewport.height}px`)
      }
    }
    updateHeight()
    viewport.addEventListener('resize', updateHeight)
    return () => {
      viewport.removeEventListener('resize', updateHeight)
      document.documentElement.style.removeProperty('--workspace-height')
    }
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)')
    const handleChange = (event) => {
      setIsMobile(event.matches)
      setIsSidebarOpen(!event.matches)
    }
    setIsMobile(media.matches)
    setIsSidebarOpen(!media.matches)
    media.addEventListener?.('change', handleChange)
    return () => media.removeEventListener?.('change', handleChange)
  }, [])

  useEffect(() => {
    const content = contentRef.current
    if (!content) return undefined
    const inert = isMobile && isSidebarOpen && !isAuthView
    content.inert = inert
    if (inert) content.setAttribute('aria-hidden', 'true')
    else content.removeAttribute('aria-hidden')
    return () => {
      content.inert = false
      content.removeAttribute('aria-hidden')
    }
  }, [isMobile, isSidebarOpen, isAuthView])

  useEffect(() => {
    if (!isMobile || !isSidebarOpen || isAuthView) return undefined
    const sidebar = document.querySelector('.sidebar')
    const closeButton = sidebar?.querySelector('.sidebar__close')
    closeButton?.focus()
    const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        handleCloseSidebar()
        return
      }
      if (event.key !== 'Tab' || !sidebar) return
      const focusable = Array.from(sidebar.querySelectorAll(focusableSelector)).filter((element) => element.offsetParent !== null)
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isMobile, isSidebarOpen, isAuthView, handleCloseSidebar])

  // Swiping left on the open drawer (or its backdrop) closes it. Opening stays
  // on the menu button: iOS reserves the left-edge swipe for browser back.
  useEffect(() => {
    if (!isMobile || !isSidebarOpen || isAuthView) return undefined
    let start = null
    const onStart = (event) => {
      if (event.touches.length !== 1 || !event.target.closest?.('.sidebar, .sidebar-backdrop')) { start = null; return }
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY }
    }
    const onEnd = (event) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      start = null
      if (dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.5) handleCloseSidebar()
    }
    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchend', onEnd)
    }
  }, [isMobile, isSidebarOpen, isAuthView, handleCloseSidebar])

  const handleNewChat = useCallback(() => {
    setNewChatRevision((revision) => revision + 1)
    setMessagesByConversation((current) => ({ ...current, [NEW_CHAT_ID]: [] }))
    navigateWorkspace('new', NEW_CHAT_ID)
    if (isMobile) setIsSidebarOpen(false)
  }, [isMobile, navigateWorkspace])

  const handleSelectConversation = useCallback((conversationOrId) => {
    const id = typeof conversationOrId === 'string' ? conversationOrId : conversationOrId?.id
    const conversation = conversationRecords.find((record) => record.id === id)
    if (!conversation) return
    navigateWorkspace('chat', conversation.id)
    if (isMobile) setIsSidebarOpen(false)
  }, [conversationRecords, isMobile, navigateWorkspace])

  // Leaving lab mode lands in the voice conversation, if anything was said or made.
  const handleOpenLab = useCallback((brief = '') => {
    setGroupBrief(typeof brief === 'string' ? brief : '')
    if (view !== 'new' && view !== 'chat') navigateWorkspace('new', NEW_CHAT_ID)
    setLabPhase('open')
    // Every Build entry stops showing its "not tried yet" dot from here on.
    markBuildTried(user?.id)
    if (isMobile) setIsSidebarOpen(false)
  }, [isMobile, navigateWorkspace, view, user?.id])

  const handleCloseLab = useCallback((conversationId) => {
    // Keep the overlay mounted while the reverse transition plays.
    setGroupBrief('')
    setLabPhase('closing')
    window.setTimeout(() => setLabPhase(phase => (phase === 'closing' ? 'closed' : phase)), 620)
    if (!conversationId) return
    // The list does not know the new conversation yet: refresh it and open the conversation directly.
    setConversationRevision(value => value + 1)
    navigateWorkspace('chat', conversationId)
  }, [navigateWorkspace])

  useEffect(() => {
    if (!pendingLabTasks.length) return undefined
    const timer = setInterval(() => {
      for (const pending of pendingLabTasks) {
        getRun(pending.runId).then(run => {
          if (!['completed', 'failed', 'cancelled'].includes(run.status)) return
          setPendingLabTasks(list => list.filter(item => item.runId !== pending.runId))
          setLabNotice({ ...pending, status: run.status, files: (run.artifacts || []).length })
          setUnreadConversations(set => new Set(set).add(pending.conversationId))
          setConversationRevision(value => value + 1)
        }).catch(() => {})
      }
    }, 5000)
    return () => clearInterval(timer)
  }, [pendingLabTasks])
  useEffect(() => {
    if (!labNotice) return undefined
    const timer = setTimeout(() => setLabNotice(null), 15000)
    return () => clearTimeout(timer)
  }, [labNotice])
  // Opening a conversation marks its finished voice task as seen.
  useEffect(() => {
    if (view === 'chat' && unreadConversations.has(activeConversation)) setUnreadConversations(set => { const next = new Set(set); next.delete(activeConversation); return next })
  }, [view, activeConversation, unreadConversations])

  const handleRenameConversation = useCallback(async (id, title) => {
    const nextTitle = typeof title === 'string' ? title.trim() : ''
    if (!nextTitle) return
    const controller = new AbortController()
    const epoch = sessionEpochRef.current
    requestsRef.current.add(controller)
    try {
      await renameConversation(id, nextTitle, { signal: controller.signal })
      if (epoch !== sessionEpochRef.current || controller.signal.aborted) return
      setConversationRecords(current => current.map(conversation => conversation.id === id ? { ...conversation, title: nextTitle } : conversation))
    } catch (error) { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setConversationError(error.message) }
    finally { requestsRef.current.delete(controller) }
  }, [])

  const handleDeleteConversation = useCallback(async (id) => {
    if (generationAbortRef.current.has(id)) {
      setAgentError(language === 'zh' ? '这个对话还有任务在进行，先停止它再删除。' : 'Stop the active task before deleting this conversation.')
      return
    }
    const controller = new AbortController()
    const epoch = sessionEpochRef.current
    requestsRef.current.add(controller)
    try {
      await deleteConversation(id, { signal: controller.signal })
      if (epoch !== sessionEpochRef.current || controller.signal.aborted) return
      setConversationRecords(current => current.filter(conversation => conversation.id !== id))
      setMessagesByConversation(current => { const next = { ...current }; delete next[id]; return next })
      setRunCursors(current => { const next = { ...current }; delete next[id]; return next })
      if (routeRef.current.activeConversation === id) navigateWorkspace('new', NEW_CHAT_ID)
    } catch (error) { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setConversationError(error.message) }
    finally { requestsRef.current.delete(controller) }
  }, [language, navigateWorkspace])

  const handleOpenProfile = useCallback(() => {
    navigateWorkspace(user ? 'new' : 'login', NEW_CHAT_ID)
    setIsSidebarOpen(!isMobile)
  }, [isMobile, navigateWorkspace, user])
  const handleOpenLibrary = useCallback(() => {
    navigateWorkspace('library')
    if (isMobile) setIsSidebarOpen(false)
  }, [isMobile, navigateWorkspace])
  const handleOpenGroups = useCallback(() => {
    navigateWorkspace('groups')
    if (isMobile) setIsSidebarOpen(false)
  }, [isMobile, navigateWorkspace])
  // From the library: a fresh chat holding the chosen items and a starting prompt.
  const handleGenerateFromLibrary = useCallback(({ items, prompt, groupName }) => {
    stashLibraryDraft({ items, prompt, groupName })
    setNewChatRevision((revision) => revision + 1)
    setMessagesByConversation((current) => ({ ...current, [NEW_CHAT_ID]: [] }))
    window.history.pushState({}, '', '/new?library=1')
    setView('new')
    setActiveConversation(NEW_CHAT_ID)
  }, [])
  const handleToggleSidebar = useCallback(() => {
    setIsSidebarOpen((open) => !open)
  }, [])

  const handleModelChange = useCallback((nextModel) => {
    setSelectedModel(typeof nextModel === 'string' ? nextModel.trim() : '')
  }, [])

  useEffect(() => {
    if (!workspaceActive) {
      for (const controller of generationAbortRef.current.values()) controller.abort()
      generationAbortRef.current.clear()
    }
    return () => {
      for (const controller of generationAbortRef.current.values()) controller.abort()
      generationAbortRef.current.clear()
    }
  }, [workspaceActive, user?.id])

  const showRun = useCallback((run, assistantId) => {
    setMessagesByConversation((current) => {
      const messages = current[run.conversationId] || []
      const assistant = {
        id: assistantId || `assistant-${run.id}`, role: 'assistant', content: run.content || '',
        run, streaming: isRunActive(run), stopped: run.status === 'cancelled',
        error: run.status === 'failed' ? (localizedErrorMessage(typeof run.error === 'object' ? run.error : { code: run.errorCode, message: run.error }, language) || 'Task failed') : undefined,
      }
      const existing = messages.find((message) => message.run?.id === run.id || message.id === assistantId)
      const next = existing ? messages.map((message) => message === existing ? { ...assistant, id: existing.id } : message) : [
        ...messages,
        { id: `user-${run.id}`, role: 'user', content: run.prompt, files: run.files, skills: run.skills, library: run.library, agentTask: true },
        assistant,
      ]
      return { ...current, [run.conversationId]: next }
    })
    setConversationRecords((current) => {
      if (current.some((record) => record.id === run.conversationId)) return current
      const updatedAt = new Date().toISOString()
      return [{ id: run.conversationId, title: (run.prompt || 'Agent task').slice(0, 34), updatedAt, group: resolveConversationGroup({ updatedAt }) }, ...current]
    })
  }, [])

  const watchRun = useCallback((snapshot, assistantId) => {
    if (!isRunActive(snapshot)) return
    const controller = new AbortController()
    controller.runId = snapshot.id
    generationAbortRef.current.get(snapshot.conversationId)?.abort()
    generationAbortRef.current.set(snapshot.conversationId, controller)
    const epoch = sessionEpochRef.current
    let run = snapshot
    let paintFrame = null
    const publish = (immediate = false) => {
      if (controller.signal.aborted || epoch !== sessionEpochRef.current) return
      if (immediate) {
        if (paintFrame !== null) cancelAnimationFrame(paintFrame)
        paintFrame = null
        showRun(run, assistantId)
      } else if (paintFrame === null) {
        // Preserve every event, but render at most once per animation frame.
        paintFrame = requestAnimationFrame(() => { paintFrame = null; if (!controller.signal.aborted && epoch === sessionEpochRef.current) showRun(run, assistantId) })
      }
    }
    void subscribeRun(run.id, {
      after: run.lastSeq || 0,
      signal: controller.signal,
      onEvent: (event) => { run = { ...applyRunEvent(run, event), livePlayback: true }; publish(!isRunActive(run)) },
      onConnectionChange: (connection) => { run = { ...run, connection }; publish() },
    }).catch((error) => {
      if (controller.signal.aborted || epoch !== sessionEpochRef.current) return
      setAgentError(error.message)
      // Losing access to the stream does not imply the background task stopped.
      run = { ...run, connection: 'reconnecting' }
      publish(true)
    }).finally(() => {
      if (paintFrame !== null) cancelAnimationFrame(paintFrame)
      if ((!isRunActive(run) || controller.signal.aborted) && generationAbortRef.current.get(run.conversationId) === controller) generationAbortRef.current.delete(run.conversationId)
    })
  }, [showRun])

  useEffect(() => {
    if (!chatActive) return undefined
    const controller = new AbortController()
    getRuntimeHealth({ signal: controller.signal }).then(({ runtime }) => {
      if (!controller.signal.aborted) setRuntimeError(runtime?.available === false ? (runtime.reason || 'Agent runtime is not ready') : '')
    }).catch(error => { if (!controller.signal.aborted) setRuntimeError(error.message) })
    return () => controller.abort()
  }, [chatActive, user?.id])

  useEffect(() => {
    if (!workspaceActive) return undefined
    const controller = new AbortController()
    const epoch = sessionEpochRef.current
    setConversationLoading(true)
    listConversations({ signal: controller.signal }).then(({ conversations: records = [], nextCursor }) => {
      if (controller.signal.aborted || epoch !== sessionEpochRef.current) return
      setConversationRecords(records)
      setConversationCursor(nextCursor || null)
      setConversationError('')
    }).catch(error => { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setConversationError(error.message) })
      .finally(() => { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setConversationLoading(false) })
    return () => controller.abort()
  }, [workspaceActive, user?.id, conversationRevision])

  const handleLoadMoreConversations = useCallback(async () => {
    if (!conversationCursor || conversationPageRef.current) return
    conversationPageRef.current = true
    const epoch = sessionEpochRef.current
    const controller = new AbortController()
    requestsRef.current.add(controller)
    setConversationLoading(true)
    try {
      const { conversations: records = [], nextCursor } = await listConversations({ before: conversationCursor, signal: controller.signal })
      if (epoch !== sessionEpochRef.current || controller.signal.aborted) return
      setConversationRecords(current => [...current, ...records.filter(record => !current.some(existing => existing.id === record.id))])
      setConversationCursor(nextCursor || null)
      setConversationError('')
    } catch (error) { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setConversationError(error.message) }
    finally { requestsRef.current.delete(controller); if (epoch === sessionEpochRef.current) { conversationPageRef.current = false; setConversationLoading(false) } }
  }, [conversationCursor])

  const mergeHistory = useCallback((conversationId, runs) => {
    setMessagesByConversation(current => {
      const known = new Map()
      for (const message of current[conversationId] || []) if (message.run) known.set(message.run.id, message.run)
      for (const run of runs) {
        const previous = known.get(run.id)
        if (!previous || (previous.lastSeq || 0) <= (run.lastSeq || 0)) known.set(run.id, run)
      }
      const messages = [...known.values()].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id.localeCompare(b.id)).flatMap(run => [
        { id: `user-${run.id}`, role: 'user', content: run.prompt, files: run.files, skills: run.skills, library: run.library, agentTask: true },
        { id: `assistant-${run.id}`, role: 'assistant', content: run.content || '', run, streaming: isRunActive(run), stopped: run.status === 'cancelled', error: run.status === 'failed' ? (localizedErrorMessage(typeof run.error === 'object' ? run.error : { code: run.errorCode, message: run.error }, language) || 'Task failed') : undefined },
      ])
      return { ...current, [conversationId]: messages }
    })
    for (const run of runs) if (isRunActive(run) && !generationAbortRef.current.has(run.conversationId)) watchRun(run)
  }, [watchRun])

  useEffect(() => {
    if (!chatActive || activeConversation === NEW_CHAT_ID) { setHistoryLoading(false); return undefined }
    const controller = new AbortController()
    const epoch = sessionEpochRef.current
    setHistoryLoading(true)
    setOlderLoading(false)
    olderPageRef.current = false
    listConversationRuns(activeConversation, { signal: controller.signal }).then(({ runs = [], nextCursor }) => {
      if (controller.signal.aborted || epoch !== sessionEpochRef.current) return
      mergeHistory(activeConversation, runs)
      setRunCursors(current => ({ ...current, [activeConversation]: nextCursor || null }))
      setAgentError('')
    }).catch(error => { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setAgentError(error.message) })
      .finally(() => { if (!controller.signal.aborted && epoch === sessionEpochRef.current) setHistoryLoading(false) })
    return () => controller.abort()
  }, [chatActive, activeConversation, user?.id, mergeHistory])

  const handleLoadOlder = useCallback(async () => {
    const cursor = runCursors[activeConversation]
    if (!cursor || olderPageRef.current || historyLoading) return
    olderPageRef.current = true
    const epoch = sessionEpochRef.current
    const controller = new AbortController()
    requestsRef.current.add(controller)
    setOlderLoading(true)
    try {
      const { runs = [], nextCursor } = await listConversationRuns(activeConversation, { before: cursor, signal: controller.signal })
      if (epoch !== sessionEpochRef.current || controller.signal.aborted || routeRef.current.activeConversation !== activeConversation || !['chat', 'new'].includes(routeRef.current.view)) return
      mergeHistory(activeConversation, runs)
      setRunCursors(current => ({ ...current, [activeConversation]: nextCursor || null }))
    } catch (error) { if (!controller.signal.aborted && epoch === sessionEpochRef.current && routeRef.current.activeConversation === activeConversation) setAgentError(error.message) }
    finally { requestsRef.current.delete(controller); if (epoch === sessionEpochRef.current && routeRef.current.activeConversation === activeConversation) { olderPageRef.current = false; setOlderLoading(false) } }
  }, [activeConversation, runCursors, historyLoading, mergeHistory])

  const handleStopGeneration = useCallback(async () => {
    const subscription = generationAbortRef.current.get(activeConversation)
    if (!subscription) return
    if (!subscription.runId) { subscription.stopRequested = true; return }
    try { await cancelRun(subscription.runId) }
    catch (error) { setAgentError(error.message) }
  }, [activeConversation])

  const handleSendMessage = useCallback(async (content, files = [], options = {}) => {
    const libraryItemIds = options.retryOf ? [] : (options.libraryItems || []).map(item => item.id)
    const text = (typeof content === 'string' ? content.trim() : '') || (files.length || libraryItemIds.length ? (language === 'zh' ? '请分析所附文件。' : 'Please analyze the attached files.') : '')
    const requestConversation = options.conversationId || activeConversation
    if (!user || !text || historyLoading || generationAbortRef.current.has(requestConversation)) return false
    const targetConversation = !options.retryOf && requestConversation === NEW_CHAT_ID ? `conversation-${crypto.randomUUID()}` : requestConversation
    const pending = new AbortController()
    const epoch = sessionEpochRef.current
    generationAbortRef.current.set(requestConversation, pending)
    setAgentError('')
    try {
      const prepared = files.filter(file => file.id)
      const raw = files.filter(file => !file.id)
      // 画图 sends the description with its size and count; the server answers with a run like any task.
      const run = options.image
        ? await createImageRun({ conversationId: targetConversation, prompt: text, ...options.image, idempotencyKey: crypto.randomUUID() }, { signal: pending.signal })
        : await createRun({ conversationId: targetConversation, prompt: text, model: selectedModel || undefined,
          ...(options.retryOf ? { retryOf: options.retryOf } : prepared.length ? { attachmentIds: prepared.map(file => file.id) } : { files: await encodeFiles(raw) }),
          skillIds: options.skillIds || [], ...(libraryItemIds.length ? { libraryItemIds } : {}), ...(isDesktop ? { permissionMode: readPermissionMode() } : {}), idempotencyKey: crypto.randomUUID(),
        }, { signal: pending.signal })
      if (pending.signal.aborted || epoch !== sessionEpochRef.current) return false
      generationAbortRef.current.delete(requestConversation)
      if (['chat', 'new'].includes(routeRef.current.view) && routeRef.current.activeConversation === requestConversation) navigateWorkspace('chat', targetConversation)
      setRuntimeError('')
      showRun(run)
      watchRun(run)
      return run
    } catch (error) {
      generationAbortRef.current.delete(requestConversation)
      if (pending.signal.aborted || epoch !== sessionEpochRef.current) return false
      setAgentError(error.code === 'USER_RUN_CAPACITY'
        ? (language === 'zh' ? '你还有一个任务在进行，等它结束再开始新的。' : error.message)
        : error.message)
      throw error
    }
  }, [activeConversation, historyLoading, user, selectedModel, showRun, watchRun, language, navigateWorkspace])

  const handleRetryRun = useCallback(async (run) => {
    if (generationAbortRef.current.has(run.conversationId)) return false
    return handleSendMessage(run.prompt, [], { retryOf: run.id, conversationId: run.conversationId, skillIds: (run.skills || []).map(skill => skill.id) })
  }, [handleSendMessage])

  const handleEditMessage = useCallback((id, content) => {
    const nextContent = typeof content === 'string' ? content.trim() : ''
    if (!nextContent || generationAbortRef.current.has(activeConversation)) return
    setMessagesByConversation((current) => ({
      ...current,
      [activeConversation]: (current[activeConversation] || []).map((message) => (
        message.id === id && message.role === 'user' && !message.agentTask ? { ...message, content: nextContent } : message
      )),
    }))
  }, [activeConversation])

  const activeMessages = useMemo(() => messagesByConversation[activeConversation] || [], [messagesByConversation, activeConversation])
  const sharedProps = {
    view,
    user,
    language,
    t,
    activeConversation,
    conversationTitle: conversationRecords.find((record) => record.id === activeConversation)?.title || t('new.title'),
    activeMessages,
    messagesByConversation,
    isSidebarOpen,
    isGenerating: activeMessages.some((message) => message.streaming),
    onStopGeneration: handleStopGeneration,
    conversations: conversationRecords,
    onNewChat: handleNewChat,
    onOpenHome: handleNewChat,
    onSelectConversation: handleSelectConversation,
    onOpenProfile: handleOpenProfile,
    onLogin: handleOpenProfile,
    onAuthenticated: handleAuthenticated,
    onAuthModeChange: navigateWorkspace,
    authNotice,
    onLogout: handleLogout,
    loggingOut,
    adminSection,
    onOpenAdmin: (section) => { navigateWorkspace('admin', typeof section === 'string' ? section : ''); if (isMobile) setIsSidebarOpen(false) },
    // An unknown or forbidden slug lands on a section the account can open; the
    // address is corrected in place so Back still leaves the console.
    onAdminSectionResolved: (slug) => {
      if (window.location.pathname !== `/admin/${slug}`) window.history.replaceState({}, '', `/admin/${slug}`)
      setAdminSection(slug)
    },
    conversationLoading,
    conversationError,
    hasMoreConversations: Boolean(conversationCursor),
    onLoadMoreConversations: handleLoadMoreConversations,
    onRetryConversations: () => setConversationRevision(value => value + 1),
    hasOlderMessages: Boolean(runCursors[activeConversation]),
    olderLoading,
    onLoadOlderMessages: handleLoadOlder,
    onOpenLibrary: handleOpenLibrary,
    onOpenGroups: handleOpenGroups,
    onGenerateFromLibrary: handleGenerateFromLibrary,
    onGroupWork: (prompt, build, groupName) => {
      if (build) handleOpenLab(prompt)
      else handleGenerateFromLibrary({ items: [], prompt, groupName })
      if (isMobile) setIsSidebarOpen(false)
    },
    // A library item's conversation may not be in the loaded page of the sidebar list.
    onOpenConversation: (id) => { navigateWorkspace('chat', id); if (isMobile) setIsSidebarOpen(false) },
    onOpenLab: handleOpenLab,
    labOpen: labPhase === 'open',
    unreadConversations,
    // The sidebar's Chat switch asks the lab to leave the same way Esc does.
    onExitLab: () => setLabExitRequest(value => value + 1),
    onSendMessage: handleSendMessage,
    onToggleSidebar: handleToggleSidebar,
    onRenameConversation: handleRenameConversation,
    onDeleteConversation: handleDeleteConversation,
    onEditMessage: handleEditMessage,
    onRegenerate: undefined,
    onApproval: resolveApproval,
    onRetry: handleRetryRun,
    historyLoading,
    agentError: agentError || (runtimeError ? `${language === 'zh' ? 'NeoHub 暂时还不能开始工作：' : 'The AI can’t start working yet: '}${runtimeError}` : ''),
    isDemoConversation: false,
    model: selectedModel,
    models: availableModels,
    contextWindow,
    modelLoading,
    onModelChange: handleModelChange,
  }

  const sidebarVisible = !isAuthView && isSidebarOpen
  if (authLoading || authError) return <div className="account-loading" role="status">{authError || (language === 'zh' ? '正在加载账号…' : 'Loading your account…')}{authError && <button type="button" onClick={() => setAuthRevision(value => value + 1)}>{language === 'zh' ? '重试' : 'Retry'}</button>}</div>
  if (previewGroups) return (
    <main style={{ height: '100dvh', overflow: 'auto' }}>
      <Suspense fallback={null}><LabGroups language={language} mode="public" onLogin={handleOpenProfile} /></Suspense>
    </main>
  )
  if ((!user && !isAuthView) || (user && isAuthView) || (view === 'admin' && !isStaff(user?.role))) return <div className="account-loading" role="status">{language === 'zh' ? '正在跳转…' : 'Redirecting…'}</div>
  return (
    <main className={`app-shell app-shell--${view} ${labPhase === 'open' && buildViews ? 'app-shell--lab' : ''} ${isMobile && isSidebarOpen ? 'app-shell--sidebar-open' : ''}`} data-view={view} data-mobile={isMobile ? 'true' : 'false'}>
      {demo && <div className="demo-badge">{language === 'zh' ? '本机演示 · 预设回复和图片' : 'Local demo · Scripted replies and images'}</div>}
      <a href="#chat-content" className="skip-to-chat">{t('chat.skip')}</a>
      {isMobile && isSidebarOpen && !isAuthView && <button type="button" className="sidebar-backdrop" onClick={handleCloseSidebar} aria-label={t('nav.closeList')} />}
      {/* The console brings its own left column, so the whole sidebar is swapped
          rather than nested; everything around it (drawer, backdrop) is unchanged. */}
      {sidebarVisible && (view === 'admin'
        ? <Suspense fallback={null}><AdminSidebar {...sharedProps} isMobile={isMobile} onCloseSidebar={handleCloseSidebar} onBackToWorkspace={() => navigateWorkspace('new', NEW_CHAT_ID)} /></Suspense>
        : <Sidebar {...sharedProps} isMobile={isMobile} onCloseSidebar={handleCloseSidebar} />)}
      <section ref={contentRef} id="chat-content" tabIndex={-1} className="app-shell__content">
        <Suspense fallback={<div className="account-loading" role="status">{language === 'zh' ? '正在加载…' : 'Loading…'}</div>}><ViewPlaceholder key={view === 'new' ? `new-${newChatRevision}` : ['library', 'admin', 'groups'].includes(view) ? view : `${view}-${activeConversation}`} {...sharedProps} /></Suspense>
        {user&&<AutomationNotice key={user.id} user={user} zh={language==='zh'}/>}
        {isLabOpen && user && (view === 'new' || view === 'chat') && <Suspense fallback={null}><VoiceLab key={user.id} brief={groupBrief} language={language} onClose={handleCloseLab} onTaskPending={task => setPendingLabTasks(list => [...list.filter(item => item.runId !== task.runId), task])} closing={labPhase === 'closing'} exitRequest={labExitRequest} locked={buildLocked(user)} /></Suspense>}
        {/* A light leak sweeping the whole content area; re-keyed so it plays on entry and on exit. */}
        {labNotice && (
          <aside className={`lab-notice is-${labNotice.status}`} role="status">
            <i aria-hidden="true" />
            <div>
              <strong>{labNotice.status === 'completed' ? (language === 'zh' ? 'Build 的任务做好了' : 'Your Build task is done') : labNotice.status === 'failed' ? (language === 'zh' ? 'Build 的任务没有完成' : 'Your Build task failed') : (language === 'zh' ? 'Build 的任务已停止' : 'Your Build task stopped')}</strong>
              <span title={labNotice.prompt}>{labNotice.prompt}</span>
            </div>
            <button type="button" onClick={() => { navigateWorkspace('chat', labNotice.conversationId); setLabNotice(null) }}>{language === 'zh' ? '查看' : 'Open'}</button>
            <button type="button" className="lab-notice__close" onClick={() => setLabNotice(null)} aria-label={language === 'zh' ? '关闭提示' : 'Dismiss'}>×</button>
          </aside>
        )}
        {isLabOpen && buildViews && <div key={labPhase} className={`lab-leak is-${labPhase}`} aria-hidden="true" />}
      </section>
    </main>
  )
}

export default function App() {
  return <AppShell />
}
