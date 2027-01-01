import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { loadConfig } from '../server/config.js'
import { createLocalIdentity } from '../server/identity.js'

async function readSecret() {
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding('utf8')
    let value = ''
    for await (const chunk of process.stdin) {
      value += chunk
      if (value.length > 130) throw new Error('密码过长。')
    }
    return value.replace(/\r?\n$/, '')
  }
  const output = new Writable({ write(chunk, encoding, done) { done() } })
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const controller = new AbortController()
  rl.on('SIGINT', () => controller.abort())
  try {
    process.stderr.write('管理员密码（8–128 个字符，不回显） ')
    return await rl.question('', { signal: controller.signal })
  } finally {
    rl.close()
    process.stderr.write('\n')
  }
}

try {
  if (process.argv.length !== 3) throw new Error('npm run admin:init -- you@example.com')
  const config = loadConfig()
  const password = await readSecret()
  const identity = await createLocalIdentity(config.dataDir, { ...config.auth, mysql: config.mysql })
  try {
    const result = await identity.bootstrapAdmin(process.argv[2], password)
    console.log(result.created ? '管理员已创建，请登录 NeoHub。' : '管理员已存在，密码未更改。')
  } finally { await identity.close() }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
