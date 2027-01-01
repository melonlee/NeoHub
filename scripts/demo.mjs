import { startDemo } from '../examples/starlight/demo.js'

const key = process.argv[2] || 'starlight'
const demo = await startDemo(key)
console.log(`NeoHub · ${key}
${demo.url}/login
Email     ${demo.email}
Password  ${demo.password}
本机临时演示。模型和绘画为预设，语音未连接。Ctrl+C 清除演示数据。
Local only. Scripted model and images, no voice. Ctrl+C removes demo data.`)
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await demo.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
