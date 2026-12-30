import { WebSocket, WebSocketServer } from 'ws'
import { VOICE_PATH } from './voice-lab.js'

const TERMINAL = new Set(['run.completed', 'run.failed', 'run.cancelled'])

/**
 * Desktop Build voice. The window's voice socket is relayed to the cloud
 * (speech, the voice model and the voice allowance live there), marked as a
 * desktop session. The cloud then asks this app to run voice-started tasks
 * ('bridge.call'), which run here with the local agent and stay in local
 * history; their events stream back ('bridge.event') so the cloud can narrate
 * progress and project the files.
 */
export function createDesktopVoice({ identity, cloudUrl, token, tasks, publicRun }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  const target = () => { const url = new URL(VOICE_PATH, cloudUrl); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; return url.toString() }

  function reject(socket, status, code) {
    const body = JSON.stringify({ error: { code } })
    socket.write(`HTTP/1.1 ${status} Error\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
    socket.destroy()
  }

  function relay(client, userId, language) {
    const upstream = new WebSocket(target(), { headers: { Authorization: `Bearer ${token()}`, 'X-Fantasy-Bridge': '1', 'Accept-Language': language || 'en' }, maxPayload: 8 * 1024 * 1024 })
    const queued = []
    const unsubscribers = new Set()
    const toCloud = value => { if (upstream.readyState === WebSocket.OPEN) upstream.send(JSON.stringify(value)) }
    const toWindow = (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }) }

    async function call({ id, method, args = {} }) {
      try {
        let result
        if (method === 'start') {
          const run = await tasks().start(userId, args.conversationId, args.prompt)
          // Stream this task's events to the cloud with the run's latest state.
          const unsubscribe = tasks().subscribe(run.id, event => {
            toCloud({ type: 'bridge.event', runId: run.id, event: { type: event.type, data: event.data }, run: publicRun(tasks().get(userId, run.id)) })
            if (TERMINAL.has(event.type)) { unsubscribe(); unsubscribers.delete(unsubscribe) }
          })
          unsubscribers.add(unsubscribe)
          result = publicRun(run)
        } else if (method === 'cancel') result = publicRun(await tasks().cancel(userId, args.runId))
        else if (method === 'record') result = publicRun(await tasks().record(userId, args.conversationId, args.question, args.answer))
        else throw Object.assign(new Error('Unknown bridge call'), { status: 400 })
        toCloud({ type: 'bridge.reply', id, result })
      } catch (error) {
        toCloud({ type: 'bridge.reply', id, error: { message: error.status ? error.message : 'The task could not start on this Mac', status: error.status, code: error.code } })
      }
    }

    upstream.on('open', () => { for (const [data, isBinary] of queued.splice(0)) upstream.send(data, { binary: isBinary }) })
    upstream.on('message', (data, isBinary) => {
      if (!isBinary) {
        let message
        try { message = JSON.parse(data.toString()) } catch { /* not JSON: pass through */ }
        if (message?.type === 'bridge.call') { call(message); return }
      }
      toWindow(data, isBinary)
    })
    // A refused session (no Pro, allowance used up, busy) reaches the window as an error event.
    upstream.on('unexpected-response', (_req, res) => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('end', () => {
        let code = `UPSTREAM_${res.statusCode}`
        try { code = JSON.parse(body).error?.code || code } catch { /* keep the status code */ }
        toWindow(JSON.stringify({ type: 'error', code, message: '' }), false)
        client.close(1000)
      })
    })
    upstream.on('error', () => { toWindow(JSON.stringify({ type: 'error', code: 'CLOUD_UNREACHABLE', message: '' }), false); client.close(1000) })
    upstream.on('close', () => { if (client.readyState === WebSocket.OPEN) client.close(1000) })
    client.on('message', (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary })
      else if (upstream.readyState === WebSocket.CONNECTING) queued.push([data, isBinary])
    })
    client.on('close', () => {
      for (const unsubscribe of unsubscribers) unsubscribe()
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close()
    })
  }

  return {
    handleUpgrade(req, socket, head) {
      let pathname
      try { pathname = new URL(req.url, 'http://localhost').pathname } catch { pathname = '' }
      if (pathname !== VOICE_PATH) return false
      const session = identity.session(req, { setHeader() {}, getHeader() {}, appendHeader() {} })
      if (session.guest || !token()) { reject(socket, 401, 'UNAUTHENTICATED'); return true }
      wss.handleUpgrade(req, socket, head, client => relay(client, session.userId, req.headers['accept-language']))
      return true
    },
    close: async () => { for (const client of wss.clients) client.terminate(); wss.close() },
  }
}
