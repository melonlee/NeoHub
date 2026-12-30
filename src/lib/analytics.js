import { useEffect } from 'react'
import { isDesktop } from './desktop'

// Website and web-workspace usage for the admin dashboard (server/analytics.js).
// A visitor is a random id kept in this browser; nothing about the person, their
// chats or their files is sent. The desktop app reports from its main process
// instead (desktop/analytics.mjs), so its pages send nothing.
const ENDPOINT = '/api/analytics/events'
const VISITOR_KEY = 'neohub_visitor'
const VISIT_KEY = 'neohub_visit_at'
const VISIT_IDLE_MS = 30 * 60_000
const ACTIVE_EVERY_MS = 5 * 60_000
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']

// Read once at load: later navigation rewrites the address, and the referrer
// and campaign tags belong to the page the visit started on.
const landing = typeof window === 'undefined' ? null : { referrer: document.referrer, params: new URLSearchParams(window.location.search) }

function randomId() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

let memoryVisitor = ''
function visitorId() {
  try {
    let id = localStorage.getItem(VISITOR_KEY)
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id || '')) { id = randomId(); localStorage.setItem(VISITOR_KEY, id) }
    return id
  } catch { return (memoryVisitor ||= randomId()) }
}

// A visit is one browsing session in a tab: it starts with the first page and
// ends after half an hour without one. Only its first page carries the source.
let memoryVisitAt = 0
function startsVisit() {
  const now = Date.now()
  let last = memoryVisitAt
  try { last = Number(sessionStorage.getItem(VISIT_KEY)) || 0; sessionStorage.setItem(VISIT_KEY, String(now)) } catch { /* kept in memory */ }
  memoryVisitAt = now
  return now - last > VISIT_IDLE_MS
}

function send(event) {
  if (isDesktop || typeof window === 'undefined') return
  try {
    fetch(ENDPOINT, {
      method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...event, visitor: visitorId() }),
    }).catch(() => {})
  } catch { /* statistics never get in the way */ }
}

let lastPage = { path: '', at: 0 }
export function trackPageview(path = window.location.pathname) {
  // React may run the same effect twice in a row; one page is one view.
  if (lastPage.path === path && Date.now() - lastPage.at < 1000) return
  lastPage = { path, at: Date.now() }
  const entry = startsVisit()
  const params = landing?.params
  send({
    kind: 'pageview', path, entry,
    ...(entry ? { referrer: landing?.referrer || '', utm: { source: params?.get('utm_source') || '', campaign: params?.get('utm_campaign') || '' } } : {}),
  })
}

let workspaceOpened = false
/**
 * Website pages count as page views; the signed-in web workspace sends one
 * "open" per page load and an "active" every five minutes while the tab is
 * visible and someone has used it since the last one.
 */
export function useUsageAnalytics({ view, user }) {
  const authPage = view === 'login' || view === 'signup'
  const sitePage = !isDesktop && authPage && view
  useEffect(() => { if (sitePage) trackPageview(window.location.pathname) }, [sitePage])

  const working = !isDesktop && !authPage && Boolean(user)
  useEffect(() => {
    if (!working) return undefined
    if (!workspaceOpened) { workspaceOpened = true; send({ surface: 'web', kind: 'open' }) }
    let usedAt = Date.now()
    const used = () => { usedAt = Date.now() }
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, used, { passive: true })
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - usedAt < ACTIVE_EVERY_MS) send({ surface: 'web', kind: 'active' })
    }, ACTIVE_EVERY_MS)
    return () => {
      clearInterval(timer)
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, used)
    }
  }, [working])
}
