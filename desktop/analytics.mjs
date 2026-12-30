// Usage reporting for the admin dashboard (server/analytics.js). The app keeps
// one random install id in its data folder and tells the cloud when it opens
// and, every five minutes, whether someone used this Mac since the last time.
// The account token goes along when signed in, so active installs can be told
// apart from active accounts. Nothing about files, chats or prompts is sent.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ACTIVE_EVERY_MS = 5 * 60_000
const INSTALL_ID = /^[A-Za-z0-9_-]{16,64}$/

/**
 * idleSeconds(): seconds since the last keyboard or mouse input (Electron's powerMonitor).
 * token(): the signed-in account's token, or '' when signed out.
 */
export function createUsageReporter({ cloudUrl, dataDir, version, arch, token, idleSeconds }) {
  let installId = null
  let timer = null

  async function id() {
    if (installId) return installId
    const file = join(dataDir, 'install-id')
    try {
      const stored = (await readFile(file, 'utf8')).trim()
      if (INSTALL_ID.test(stored)) return (installId = stored)
    } catch { /* first launch */ }
    installId = randomUUID().replaceAll('-', '')
    await mkdir(dataDir, { recursive: true }).catch(() => {})
    await writeFile(file, installId, { mode: 0o600 }).catch(() => {})
    return installId
  }

  async function send(kind) {
    try {
      const account = token()
      await fetch(`${cloudUrl}/api/analytics/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': `FantasyAI-Desktop/${version}`, ...(account ? { Authorization: `Bearer ${account}` } : {}) },
        body: JSON.stringify({ surface: 'desktop', kind, visitor: await id(), version, arch }),
        signal: AbortSignal.timeout(10_000),
      })
    } catch { /* offline: this one is simply not counted */ }
  }

  return {
    start() {
      if (timer) return
      void send('open')
      timer = setInterval(() => { if (idleSeconds() < ACTIVE_EVERY_MS / 1000) void send('active') }, ACTIVE_EVERY_MS)
      timer.unref?.()
    },
    stop() { clearInterval(timer); timer = null },
  }
}
