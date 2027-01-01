import { loadRuntimeModule } from './agent/runtime-module.js'
import { loadConfig } from './config.js'
import { createApplication } from './app.js'

const config = loadConfig()
const runtime = await loadRuntimeModule(process.env.NEOHUB_RUNTIME_MODULE)
const application = await createApplication(config,{ runtime })
const address = await application.listen()
console.log(`NeoHub local server: ${address}`)
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await application.close()
  process.exitCode = 0
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
