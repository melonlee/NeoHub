// The desktop app's local server, started by the Electron main process as a
// plain Node child (better-sqlite3 and canvas are built for Node, not Electron).
//
// Reads one JSON line on stdin:
//   { cloudUrl, dataDir, workspaceRoot, token?, user?, runtime? }
// Prints JSON lines on stdout:
//   { ready: true, url, session? }      listening (session: a window cookie when signed in)
//   { auth: { token, user } | null }    signed in or out from the app's own pages
// Conversations, runs and files stay on this Mac; the account, allowance,
// and groups are the cloud's (see server/cloud-proxy.js).
import { mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { loadConfig } from './config.js'
import { createApplication } from './app.js'

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const line = await new Promise((resolve) => createInterface({ input: process.stdin }).once('line', resolve))
const { cloudUrl, token, user, dataDir, workspaceRoot, runtime = {} } = JSON.parse(line)
await mkdir(workspaceRoot, { recursive: true })
// The device has its own runtime, and gets all provider access via the signed-in server.
const base = loadConfig({ env: { ...process.env, NEOHUB_DB: 'local', LLMKEY: '', llmkey: '', MODEL_CROSS_KEY: '', IMAGE_API_KEY: '', SEEDUPLEX_API_KEY: '' } })
const config = {
  ...base, intelligence: {},
  dataDir, workspaceRoot, host: '127.0.0.1', port: 0,
  cloud: { url: cloudUrl, token: token || '', onAuth: auth => send({ auth }) },
  // Nothing provider-side lives on the desktop: no model key, no voice key.
  model: { ...base.model, apiKey: '' },
  voice: { ...base.voice, apiKey: '' },
  auth: { ...base.auth, allowGuests: false },
  // The agent works on the user's own files: whole-disk reads, writes in the home folder.
  runtime: { ...base.runtime, ...runtime, hostAccess: true },
  allowedOrigins: [], allowedHosts: [],
}
const application = await createApplication(config)
const url = await application.listen(0)
send({ ready: true, url, ...(token && user ? { session: application.desktopSession(user) } : {}) })

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await application.close()
  process.exit(0)
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
// The Electron parent went away: stop rather than linger.
process.stdin.once('end', stop)
