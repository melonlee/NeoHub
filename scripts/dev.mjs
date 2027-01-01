import { loadRuntimeModule } from '../server/agent/runtime-module.js'
import { spawn } from 'node:child_process'
import { createApplication } from '../server/app.js'
import { loadConfig } from '../server/config.js'

/** `npm run dev -- --port 5174` moves Vite; the API must then accept requests from that origin too. */
function vitePort(args) {
  const index = args.findIndex(arg => arg === '--port' || arg.startsWith('--port='))
  const value = index < 0 ? '' : args[index].startsWith('--port=') ? args[index].slice(7) : args[index + 1]
  return /^\d{2,5}$/.test(value || '') ? value : null
}

const config = loadConfig()
const port = vitePort(process.argv.slice(2))
if (port) config.allowedOrigins = [...config.allowedOrigins, `http://127.0.0.1:${port}`, `http://localhost:${port}`]
const runtime = await loadRuntimeModule(process.env.NEOHUB_RUNTIME_MODULE)
const application = await createApplication(config,{ runtime })
const address = await application.listen()
console.log(`Agent API: ${address}`)
const viteEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MYSQL_')))
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', ...process.argv.slice(2)], {
  cwd: config.root, stdio: 'inherit', env: { ...viteEnv, FANTASY_API_URL: address },
})
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  vite.kill('SIGTERM')
  await application.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
vite.once('error', async () => { await stop(); process.exitCode = 1 })
vite.once('exit', async (code) => { await stop(); process.exitCode = code || 0 })
