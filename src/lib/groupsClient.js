import { apiJson } from './authClient'
import { localizedErrorMessage } from './errorText'

const base = slug => `/api/groups/${encodeURIComponent(slug)}`
const send = (method, input) => ({ method, body: JSON.stringify(input || {}) })

/** Fields, the letter their rooms are numbered with, and their names. */
export const GROUP_FIELDS = ['ai', 'quant', 'sports', 'making', 'language', 'life']
export const FIELD_CODES = { ai: 'A', quant: 'Q', sports: 'S', making: 'C', language: 'L', life: 'H' }
export const FIELD_LABELS = {
  zh: { ai: 'AI', quant: '量化', sports: '运动', making: '创作', language: '语言', life: '生活' },
  en: { ai: 'AI', quant: 'Quant', sports: 'Sports', making: 'Making', language: 'Languages', life: 'Life' },
}

// The offset lets the server count "today" in the viewer's own time zone.
export const listGroups = ({ signal } = {}) => apiJson(`/api/groups?offset=${new Date().getTimezoneOffset()}`, { signal, notifyUnauthorized: false })
export const applyGroup = input => apiJson('/api/groups', send('POST', input))
export const getGroup = (slug, { invite, signal } = {}) => apiJson(`${base(slug)}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`, { signal, notifyUnauthorized: false })
export const updateGroup = (slug, input) => apiJson(base(slug), send('PATCH', input))
export const resetInvite = slug => apiJson(`${base(slug)}/invite`, send('POST'))
export const joinGroup = (slug, invite) => apiJson(`${base(slug)}/members`, send('POST', invite ? { invite } : {}))
export const leaveGroup = slug => apiJson(`${base(slug)}/members/me`, { method: 'DELETE' })
export const setMemberRole = (slug, userId, role) => apiJson(`${base(slug)}/members/${encodeURIComponent(userId)}`, send('PATCH', { role }))
export const removeMember = (slug, userId) => apiJson(`${base(slug)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' })
export const olderMessages = (slug, before, { signal } = {}) => apiJson(`${base(slug)}/messages?before=${before}`, { signal })
export const sendMessage = (slug, input) => apiJson(`${base(slug)}/messages`, send('POST', input))
export const deleteMessage = (slug, id) => apiJson(`${base(slug)}/messages/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const collectMessage = (slug, id) => apiJson(`${base(slug)}/messages/${encodeURIComponent(id)}/collect`, send('POST'))
export const shareExchange = (slug, pairId) => apiJson(`${base(slug)}/shares/${encodeURIComponent(pairId)}`, send('POST'))
export const getShelf = (slug, { signal } = {}) => apiJson(`${base(slug)}/resources`, { signal, notifyUnauthorized: false })
export const getResource = (slug, id, { signal, chunks = [] } = {}) => {
  const query = new URLSearchParams(chunks.map(n => ['chunk', String(n)]))
  return apiJson(`${base(slug)}/resources/${encodeURIComponent(id)}${chunks.length ? '?' + query : ''}`, { signal, notifyUnauthorized: false })
}
export const addResource = (slug, input) => apiJson(`${base(slug)}/resources`, send('POST', input))
export const updateResource = (slug, id, input) => apiJson(`${base(slug)}/resources/${encodeURIComponent(id)}`, send('PATCH', input))
export const removeResource = (slug, id) => apiJson(`${base(slug)}/resources/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const installGroupSkill = (slug, id) => apiJson(`${base(slug)}/resources/${encodeURIComponent(id)}/install`, send('POST'))
export const addSection = (slug, title) => apiJson(`${base(slug)}/sections`, send('POST', { title }))
export const updateSection = (slug, id, input) => apiJson(`${base(slug)}/sections/${encodeURIComponent(id)}`, send('PATCH', input))
export const removeSection = (slug, id) => apiJson(`${base(slug)}/sections/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const listAdminGroups = ({ status = 'pending', q = '', page = 1, signal } = {}) => apiJson(`/api/admin/lab-groups?${new URLSearchParams({ status, q, page: String(page) })}`, { signal })
/** input: { action: 'approve' | 'reject' | 'archive' | 'restore', note? } */
export const reviewGroup = (id, input) => apiJson(`/api/admin/lab-groups/${encodeURIComponent(id)}`, send('PATCH', input))

/**
 * Follows a group's event stream. Reconnects from the newest change it has seen,
 * so nothing is missed across a dropped connection. Returns a function that stops it.
 */
export function subscribeGroup(slug, after, onEvent) {
  let cursor = Number(after) || 0
  let stopped = false
  let controller = null
  const run = async () => {
    let delay = 1000
    while (!stopped) {
      controller = new AbortController()
      try {
        const response = await fetch(`${base(slug)}/events?after=${cursor}`, { credentials: 'same-origin', headers: { Accept: 'text/event-stream' }, signal: controller.signal })
        if ([401, 403, 404].includes(response.status)) { onEvent({ type: 'closed', status: response.status }); return }
        if (!response.ok || !response.body) throw new Error(`events ${response.status}`)
        delay = 1000
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let end
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
            if (!data) continue
            let event
            try { event = JSON.parse(data) } catch { continue }
            if (event.rev) cursor = Math.max(cursor, event.rev)
            onEvent(event)
          }
        }
      } catch { /* reconnect below unless stopped */ }
      if (stopped) return
      await new Promise(resolve => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, 15_000)
    }
  }
  run()
  return () => { stopped = true; controller?.abort() }
}

const RETURN_KEY = 'neohub:return-to'
/** A visitor who signs up from a group comes back to it; only group paths are kept. */
export function rememberReturnPath(path) {
  try { window.sessionStorage.setItem(RETURN_KEY, path) } catch { /* storage may be unavailable */ }
}
export function takeReturnPath() {
  try {
    const path = window.sessionStorage.getItem(RETURN_KEY) || ''
    window.sessionStorage.removeItem(RETURN_KEY)
    return /^\/groups(\/|\?|$)/.test(path) ? path : ''
  } catch { return '' }
}

/** The server words failures in Chinese; ERROR_TEXT_EN gives English readers the same meaning by code. */
export function groupError(error, language) {
  const text = localizedErrorMessage(error, language === 'en' ? 'en' : 'zh')
  return text || (language === 'en' ? 'That did not go through. Try again in a moment.' : '没有成功，请稍后再试。')
}

export function groupAction(slug, path, input) {
  return apiJson(base(slug) + '/' + path, input === undefined ? {} : send('POST', input))
}
