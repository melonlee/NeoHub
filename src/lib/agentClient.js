export const MAX_UPLOAD_FILES = 5
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
export const isRunActive = (run) => ['queued', 'running', 'waiting_approval'].includes(run?.status)

import { apiJson as api, notifyAuthExpired } from './authClient.js'
import { notifyAccountUsageChanged } from './accountUsage.js'
import { localizedErrorMessage } from './errorText.js'
import { readBrowserLanguage } from '../i18n.js'

export const getRuntimeHealth = ({ signal } = {}) => api('/api/health', { signal })
export const listRuns = ({ signal } = {}) => api('/api/runs', { signal })
export const listConversations = ({ limit = 30, before, signal } = {}) => api(`/api/conversations?${new URLSearchParams({ limit: String(limit), ...(before ? { before } : {}) })}`, { signal })
export const listConversationRuns = (id, { limit = 30, before, signal } = {}) => api(`/api/conversations/${encodeURIComponent(id)}/runs?${new URLSearchParams({ limit: String(limit), ...(before ? { before } : {}) })}`, { signal })
export const renameConversation = (id, title, { signal } = {}) => api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }), signal })
export const deleteConversation = (id, { signal } = {}) => api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE', signal })
export const getRun = (id, { signal } = {}) => api(`/api/runs/${encodeURIComponent(id)}`, { signal })
export const cancelRun = (id) => api(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' })
export const resolveApproval = (runId, id, behavior) => api(`/api/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ behavior }) })

export async function createRun(input, { signal } = {}) {
  const body = JSON.stringify({ ...input, idempotencyKey: input.idempotencyKey || crypto.randomUUID() })
  // The same key is reused if the response is lost after the server accepted the task.
  for (let attempt = 0; ; attempt += 1) {
    try { return await api('/api/runs', { method: 'POST', body, signal }) }
    catch (error) {
      if (signal?.aborted || error.name === 'AbortError' || (error.status && error.status < 500) || attempt >= 1) throw error
    }
  }
}

/** 画图: one drawing request, answered with a run that streams like any other task. */
export async function createImageRun(input, { signal } = {}) {
  const body = JSON.stringify({ ...input, idempotencyKey: input.idempotencyKey || crypto.randomUUID() })
  for (let attempt = 0; ; attempt += 1) {
    try { return await api('/api/images', { method: 'POST', body, signal }) }
    catch (error) {
      if (signal?.aborted || error.name === 'AbortError' || (error.status && error.status < 500) || attempt >= 1) throw error
    }
  }
}

export async function encodeFiles(files) {
  const list = Array.from(files || [])
  if (list.length > MAX_UPLOAD_FILES || list.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_BYTES) throw new Error(readBrowserLanguage() === 'zh' ? '最多 5 个文件，总计 8 MB' : 'Upload up to 5 files, 8 MB total')
  return Promise.all(list.map(async (file) => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
    return { name: file.name, contentBase64: btoa(binary) }
  }))
}

const upsert = (items = [], item) => items.some((entry) => entry.id === item.id) ? items.map((entry) => entry.id === item.id ? { ...entry, ...item } : entry) : [...items, item]
export function applyRunEvent(run, event) {
  if (event.runId !== run.id || !Number.isSafeInteger(event.seq) || event.seq <= (run.lastSeq || 0)) return run
  const data = event.data || {}
  const next = { ...run, lastSeq: event.seq, updatedAt: event.timestamp, timeline: applyTimelineEvent(run.timeline, event) }
  switch (event.type) {
    case 'run.started': next.status = 'running'; next.startedAt = event.timestamp; break
    case 'message.delta': next.content = `${run.content || ''}${data.text || ''}`; break
    case 'tool.started': next.tools = upsert(run.tools, { ...data, status: 'running' }); break
    case 'tool.completed': next.tools = upsert(run.tools, { ...data, status: data.isError ? 'failed' : 'completed' }); break
    case 'approval.required': next.approvals = upsert(run.approvals, data); next.status = 'waiting_approval'; break
    case 'approval.resolved': next.approvals = (run.approvals || []).filter((item) => item.id !== data.id); next.status = next.approvals.length ? 'waiting_approval' : 'running'; break
    case 'artifact.created': {
      const index = (run.artifacts || []).findIndex(file => file.name === data.name || file.id === data.id)
      next.artifacts = index < 0 ? [...(run.artifacts || []), data] : run.artifacts.map((file, i) => i === index ? data : file)
      break
    }
    case 'usage.updated': next.usage = data; break
    case 'model.request.completed': if (data.usage && Number.isSafeInteger(data.usage.inputTokens)) next.context = { tokens: data.usage.inputTokens + (data.usage.outputTokens || 0), model: data.model }; break
    case 'run.completed': next.status = 'completed'; if (typeof data.content === 'string') next.content = data.content; next.approvals = []; break
    case 'run.failed': next.status = 'failed'; next.error = localizedErrorMessage(data, readBrowserLanguage()) || 'Task failed'; next.approvals = []; break
    case 'run.cancelled': next.status = 'cancelled'; next.approvals = []; break
    default: break
  }
  if (!isRunActive(next)) {
    next.finishedAt = event.timestamp
    next.tools = (next.tools || []).map((tool) => tool.status === 'running' ? { ...tool, status: 'interrupted' } : tool)
  }
  return next
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

// Aborting a subscription only disconnects the browser. Task cancellation is explicit.
export async function subscribeRun(id, { after = 0, signal, onEvent, onConnectionChange, retryDelay = 500 } = {}) {
  let cursor = after
  let failures = 0
  while (!signal?.aborted) {
    let reader
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(id)}/events?after=${cursor}`, { credentials: 'same-origin', signal, headers: { Accept: 'text/event-stream' } })
      if (!response.ok) {
        const error = new Error(`Event connection failed (${response.status})`)
        error.status = response.status
        if (response.status === 401) notifyAuthExpired()
        throw error
      }
      if (!response.body) throw new Error('Event streaming is unavailable')
      onConnectionChange?.('connected')
      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (!signal?.aborted) {
        const { done, value } = await reader.read()
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
        buffer = buffer.replace(/\r\n/g, '\n')
        let boundary
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')
          if (!data) continue
          const event = JSON.parse(data)
          if (event.runId !== id || !Number.isSafeInteger(event.seq) || event.seq <= cursor) continue
          onEvent?.(event)
          if (['model.request.started', 'usage.updated', 'run.completed', 'run.failed', 'run.cancelled'].includes(event.type)) notifyAccountUsageChanged()
          cursor = event.seq
          failures = 0
          if (['run.completed', 'run.failed', 'run.cancelled'].includes(event.type)) return
        }
        if (done) break
      }
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') return
      if ([401, 403, 404].includes(error.status)) throw error
    } finally {
      await reader?.cancel().catch(() => {})
    }
    if (signal?.aborted) return
    onConnectionChange?.('reconnecting')
    await delay(Math.min(retryDelay * 2 ** Math.min(failures++, 5), 15000), signal)
  }
}
import { applyTimelineEvent } from './runTimeline.js'
