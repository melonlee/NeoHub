import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfig } from '../server/config.js'
import { createApplication } from '../server/app.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'

// Default: the real CCB process and sandbox, with a deterministic local model.
// --live explicitly runs the same task through the configured ModelCross model.
const live = process.argv.includes('--live')
const emptyFirst = !live && process.argv.includes('--empty-first')
const emptyAfterRead = !live && process.argv.includes('--empty-after-read')
let emptyInjected = false
const config = loadConfig({ env: { ...process.env, NEOHUB_DB: 'local' } })
const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-agent-smoke-'))
config.dataDir = dataDir
config.auth = { allowGuests: true, adminEmails: [] }
config.host = '127.0.0.1'
config.allowedHosts = []
config.port = 0
config.runtime.timeoutMs = 90_000
config.runtime.maxTurns = 6
config.maxModelCalls = 12
config.maxOutputTokens = 4096
const engine = createCcbRuntime(config.runtime)
let context
let primaryCalls = 0
const observed = []

function modelResponse(body, text, tool) {
  if (!body.stream) return new Response(JSON.stringify({ id: randomUUID(), object: 'chat.completion', choices: [{ index: 0,
    message: { role: 'assistant', content: tool ? null : text, ...(tool ? { tool_calls: [{ id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } : {}) },
    finish_reason: tool ? 'tool_calls' : 'stop',
  }], usage: { prompt_tokens: 20, completion_tokens: 10 } }), { headers: { 'content-type': 'application/json' } })
  const id = randomUUID()
  const frame = (choice) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: 'fixture-model', choices: [choice] })}\n\n`
  const output = tool
    ? frame({ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] }, finish_reason: null }) + frame({ index: 0, delta: {}, finish_reason: 'tool_calls' })
    : frame({ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }) + frame({ index: 0, delta: {}, finish_reason: 'stop' })
  return new Response(`${output}data: ${JSON.stringify({ id, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
}

const fixtureProvider = {
  models: async () => ({ data: [{ id: 'fixture-model' }], defaultModel: 'fixture-model' }),
  resolveModel: async () => 'fixture-model',
  async completion(body) {
    observed.push(body)
    if (!emptyInjected && ((emptyFirst && observed.length === 1) || (emptyAfterRead && primaryCalls === 1))) {
      emptyInjected = true
      return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    if (!(body.tools || []).some((tool) => tool.function?.name === 'Read')) return modelResponse(body, 'A file analysis task.')
    primaryCalls += 1
    assert.ok(body.tools.some((tool) => tool.function?.name === 'Write'), 'The runtime must expose Write')
    if (primaryCalls === 1) return modelResponse(body, '', { id: 'read-csv', name: 'Read', input: { file_path: join(context.inputDir, 'numbers.csv') } })
    if (primaryCalls === 2) {
      assert.ok(body.messages.some((message) => message.role === 'tool' && message.tool_call_id === 'read-csv'), 'Read result must return to the model')
      return modelResponse(body, '', { id: 'write-result', name: 'Write', input: { file_path: join(context.outputDir, 'result.json'), content: '{"total":42,"rows":3}\n' } })
    }
    assert.ok(body.messages.some((message) => message.role === 'tool' && message.tool_call_id === 'write-result'), 'Write result must return to the model')
    return modelResponse(body, '已读取 CSV，三条记录合计 42。结果已保存为 result.json。')
  },
}

let app
try {
  app = await createApplication(config, {
    runtime: { check: () => engine.check(), start(ctx) { context = ctx; return engine.start(ctx) } },
    ...(live ? {} : { provider: fixtureProvider }),
  })
  const base = await app.listen(0)
  const initial = await fetch(`${base}/api/runs`)
  const cookie = initial.headers.get('set-cookie').split(';')[0]
  const response = await fetch(`${base}/api/runs`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      conversationId: randomUUID(), idempotencyKey: randomUUID(),
      prompt: '请用 Read 工具读取附件 numbers.csv，计算 amount 列总和与数据行数，用 Write 工具在指定产物目录写入 result.json，内容为 {"total":数字,"rows":数字}。不要使用 Bash，不要联网，最后用一句中文告知结果。',
      files: [{ name: 'numbers.csv', contentBase64: Buffer.from('name,amount\nA,10\nB,20\nC,12\n').toString('base64') }],
    }),
  })
  const created = await response.json()
  assert.equal(response.status, 201, created.error?.message)
  let run
  const deadline = Date.now() + 100_000
  const deniedApprovals = new Set()
  do {
    run = await (await fetch(`${base}/api/runs/${created.id}`, { headers: { Cookie: cookie } })).json()
    for (const approval of run.approvals || []) {
      if (deniedApprovals.has(approval.id)) continue
      deniedApprovals.add(approval.id)
      await fetch(`${base}/api/runs/${run.id}/approvals/${approval.id}`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ behavior: 'deny' }) })
    }
    if (['completed', 'failed', 'cancelled'].includes(run.status)) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  assert.equal(run.status, 'completed', run.error || 'Smoke task timed out')
  assert.ok(run.tools.some((tool) => tool.name === 'Read' && !tool.isError), 'A real Read tool must execute')
  assert.ok(run.tools.some((tool) => tool.name === 'Write' && !tool.isError), 'A real Write tool must execute')
  const artifact = run.artifacts.find((file) => file.name === 'result.json')
  assert.ok(artifact, 'A downloadable result.json must be archived')
  const report = await (await fetch(`${base}${artifact.downloadUrl}`, { headers: { Cookie: cookie } })).json()
  assert.deepEqual(report, { total: 42, rows: 3 })
  if (!live) assert.equal(primaryCalls, 3)
  if (emptyFirst || emptyAfterRead) {
    assert.ok(emptyInjected)
    assert.equal(observed.length, 4, 'Only the empty model request should retry')
    assert.deepEqual(run.tools.map(tool => tool.name), ['Read', 'Write'], 'Recovery must not replay tools')
  }
  console.log(JSON.stringify({ mode: live ? 'ModelCross live' : 'local deterministic model + real CCB', status: run.status, model: run.model, tools: run.tools.map((tool) => tool.name), artifact: artifact.name, report, usage: run.usage }, null, 2))
} finally {
  await app?.close()
  await rm(dataDir, { recursive: true, force: true })
}
