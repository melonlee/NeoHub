import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { writeFile, rename, rm, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createModelProvider } from '../server/model-gateway.js'
import { loadConfig } from '../server/config.js'

async function check(model) {
  const result = await createModelProvider({ ...model, timeoutMs: 10000 }).models()
  if (!result.data.some(m => m.id === model.model)) throw new Error('model')
  console.log('✓ 模型列表及所选模型可用 / Found model in catalog. Generation not tested.')
}
async function configure() {
  if (process.argv.includes('--check')) return check(loadConfig().model)
  if (!process.stdin.isTTY) throw new Error('terminal')
  const prompt = async (label, hidden=false) => {
    const output = hidden ? new Writable({ write(_, _encoding, cb) { cb() } }) : process.stdout
    const rl = createInterface({ input: process.stdin, output, terminal:true, historySize:0 })
    if (hidden) process.stdout.write(label)
    const abort = new AbortController()
    rl.on('SIGINT', () => abort.abort())
    try { return (await rl.question(hidden ? '' : label, { signal: abort.signal })).trim() }
    finally { rl.close(); if (hidden) console.log() }
  }
  const local = 'http://127.0.0.1:11434/v1'
  const base = await prompt('模型服务地址 / Base URL ['+local+'] ') || local
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('url')
  const model = await prompt('模型 ID / Model ID ')
  const format = await prompt('API [1] Chat Completions [2] Responses ')
  const key = await prompt('密钥 / LLMKEY (hidden, local Ollama: ollama) ',true)
  if (!model || !key || /[\r\n"\0]/.test(base+model+key) || /[,\s*]/.test(model) || !['','1','2'].includes(format)) throw new Error('config')
  if (await prompt('向此地址发送密钥以验证模型？ / Check catalog at '+url.origin+'? [y/N] ') !== 'y') return
  await check({ apiKey:key, baseUrl:base, model })
  const file = '.env.local'
  const before = await readFile(file,'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return '' })
  const fields = { LLM_PROVIDER:base === local && key === 'ollama' && format !== '2' ? 'ollama' : 'compatible', LLM_BASE_URL:base, LLM_MODEL:model, LLMKEY:key, LLM_API_FORMAT:format==='2'?'responses':'chat-completions', NEOHUB_MODELS:model }
  if (await prompt('替换模型配置并限定为此模型？ / Save this model only to .env.local? [y/N] ') !== 'y') return
  const lines = before.split(/\r?\n/).filter(s => !/^\s*(?:export\s+)?(llmkey|LLMKEY|LLM_PROVIDER|LLM_BASE_URL|LLM_MODEL|LLM_API_FORMAT|NEOHUB_MODELS|FANTASY_MODELS)\s*=/.test(s))
  for (const [name,value] of Object.entries(fields)) lines.push(name+'="'+value+'"')
  if (!before) lines.push('NEOHUB_ALLOW_GUESTS=0')
  const tmp = file+'.'+randomUUID()
  try {
    await writeFile(tmp,lines.join('\n')+'\n',{mode:0o600,flag:'wx'})
    await rename(tmp,file)
  } finally { await rm(tmp,{force:true}) }
  console.log('已保存，请重启服务 / Saved. Restart the service.')
}
configure().catch(() => {
  console.error('配置未完成。请检查终端、地址、密钥、模型 ID 和网络。 / Check terminal, URL, key, model ID and connectivity.')
  process.exitCode = 1
})
