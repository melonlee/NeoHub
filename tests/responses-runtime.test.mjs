import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { loadConfig } from '../server/config.js'
import { createApplication } from '../server/app.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'
import { createModelProvider } from '../server/model-gateway.js'

test('native Responses completes a real CCB builtin slide skill, preserves tool history, and archives HTML', {
  skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 45000,
}, async t => {
  const config = loadConfig({ env: { ...process.env, NEOHUB_DB: 'local' } })
  config.dataDir = await mkdtemp(join(tmpdir(), 'fantasy-responses-runtime-'))
  config.port = 0
  config.model = { apiKey: 'responses-fixture-key', baseUrl: 'https://responses-fixture.invalid', apiFormat: 'responses' }
  config.runtime.timeoutMs = 30000
  config.runtime.maxTurns = 6
  const model = 'responses-selected-model'
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent Loop</title><main><h1>Agent Loop</h1><p>观察 → 决策 → 行动 → 反馈</p></main><script>document.documentElement.dataset.ready="yes"</script></html>'
  const finalText = 'Agent Loop HTML 已生成并检查。'
  const usageByCall = [
    { input_tokens: 0, output_tokens: 7, total_tokens: 7 },
    { input_tokens: 31, output_tokens: 0, total_tokens: 31 },
    { input_tokens: 17, output_tokens: 11, total_tokens: 28 },
    { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  ]
  const requests = []
  let context, providerError
  const engine = createCcbRuntime(config.runtime)
  const provider = createModelProvider({ ...config.model, fetchImpl: async (url, options) => {
    try {
      assert.equal(new URL(url).origin, 'https://responses-fixture.invalid')
      if (new URL(url).pathname === '/v1/models') {
        return Response.json({ data: [{ id: model }] })
      }
      assert.equal(new URL(url).pathname, '/v1/responses')
      assert.equal(options.method, 'POST')
      assert.equal(typeof options.body, 'string', 'Responses requests must contain a serialized payload')
      const body = JSON.parse(options.body)
      requests.push(body)
      const step = requests.length
      assert.ok(step <= 4, 'completed tool calls must not be replayed')
      assert.equal(body.model, model, 'protocol conversion must preserve the selected model')
      assert.equal(body.stream, true)
      assert.ok(Array.isArray(body.input))
      assert.equal(body.messages, undefined)
      assert.ok(body.tools.some(tool => tool.type === 'function' && tool.name === 'Skill'))
      assert.ok(body.tools.some(tool => tool.type === 'function' && tool.name === 'Write'))
      for (let prior = 1; prior < step; prior++) {
        const calls = body.input.filter(item => item.type === 'function_call' && item.call_id === `native-call-${prior}`)
        const outputs = body.input.filter(item => item.type === 'function_call_output' && item.call_id === `native-call-${prior}`)
        assert.equal(calls.length, 1, `history retains call ${prior} exactly once`)
        assert.equal(outputs.length, 1, `history retains result ${prior} exactly once`)
        assert.ok(body.input.indexOf(calls[0]) < body.input.indexOf(outputs[0]))
        assert.notEqual(calls[0].call_id, `native-item-${prior}`, 'item id must not replace the tool call id')
      }
      if (step > 1) assert.match(JSON.stringify(body.input), /Viewport Fitting Requirements/, 'the complete builtin skill must reach native Responses')
      if (step === 4) {
        const readResult = body.input.find(item => item.type === 'function_call_output' && item.call_id === 'native-call-3')
        assert.match(readResult.output, /观察 → 决策 → 行动 → 反馈/, 'the actual Read result must return through Responses history')
      }
      const file = join(context.outputDir, 'agent-loop.html')
      const call = [
        { name: 'Skill', arguments: { skill: 'frontend-slides' } },
        { name: 'Write', arguments: { file_path: file, content: html } },
        { name: 'Read', arguments: { file_path: file } },
      ][step - 1]
      const responseBase = { id: `native-response-${step}`, object: 'response', model }
      const frames = [{ type: 'response.created', response: { ...responseBase, status: 'in_progress', output: [] } }]
      let output
      if (call) {
        const item = { type: 'function_call', id: `native-item-${step}`, call_id: `native-call-${step}`, name: call.name, arguments: JSON.stringify(call.arguments), status: 'completed' }
        frames.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } })
        const middle = Math.ceil(item.arguments.length / 2)
        for (const delta of [item.arguments.slice(0, middle), item.arguments.slice(middle)]) {
          frames.push({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta })
        }
        frames.push({ type: 'response.function_call_arguments.done', output_index: 0, item_id: item.id, arguments: item.arguments })
        frames.push({ type: 'response.output_item.done', output_index: 0, item })
        output = [item]
      } else {
        const item = { type: 'message', id: `native-item-${step}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: finalText, annotations: [] }] }
        frames.push({ type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } })
        frames.push({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: finalText })
        frames.push({ type: 'response.output_item.done', output_index: 0, item })
        output = [item]
      }
      frames.push({ type: 'response.completed', response: { ...responseBase, status: 'completed', output, usage: usageByCall[step - 1] } })
      return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
    } catch (error) { providerError = error; throw error }
  } })
  const app = await createApplication(config, { provider, runtime: {
    check: () => engine.check(),
    start(value) { context = value; return engine.start(value) },
  } })
  t.after(async () => { await app.close(); await rm(config.dataDir, { recursive: true, force: true }) })
  const base = await app.listen(0)
  const session = await fetch(`${base}/api/runs`)
  const headers = { Cookie: session.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' }
  const created = await fetch(`${base}/api/runs`, { method: 'POST', headers, body: JSON.stringify({
    conversationId: randomUUID(), idempotencyKey: randomUUID(), model,
    prompt: 'Use frontend-slides to create an Agent Loop HTML presentation, then Read it to verify the saved file.',
    skillIds: ['builtin-frontend-slides'],
  }) })
  let run = await created.json()
  if (providerError) throw providerError
  assert.equal(created.status, 201, JSON.stringify(run))
  const deadline = Date.now() + 35000
  while (!['completed', 'failed', 'cancelled'].includes(run.status) && Date.now() < deadline) {
    await delay(30)
    run = await (await fetch(`${base}/api/runs/${run.id}`, { headers })).json()
  }
  if (providerError) throw providerError
  assert.equal(run.status, 'completed', run.error)
  assert.equal(run.model, model)
  assert.equal(run.content, finalText)
  assert.equal(requests.length, 4)
  assert.deepEqual(run.tools.map(tool => tool.name), ['Skill', 'Write', 'Read'])
  assert.ok(run.tools.every(tool => tool.status === 'completed' && !tool.isError))
  assert.equal(run.tools.filter(tool => tool.name === 'Write').length, 1)
  assert.equal(run.artifacts.length, 1)
  assert.equal(run.artifacts[0].name, 'agent-loop.html')
  const archived = await fetch(`${base}${run.artifacts[0].downloadUrl}`, { headers })
  assert.equal(archived.status, 200)
  assert.equal(await archived.text(), html)
  assert.equal(await readFile(join(context.outputDir, 'agent-loop.html'), 'utf8'), html)
  const events = (await (await fetch(`${base}/api/runs/${run.id}/events`, { headers })).text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  const usages = events.filter(event => event.type === 'usage.updated').map(event => event.data)
  assert.deepEqual(usages.map(usage => [usage.inputTokens, usage.outputTokens, usage.totalTokens]), [[0, 7, 7], [31, 0, 31], [17, 11, 28], [0, 0, 0]])
  assert.ok(usages.every(usage => usage.source === 'modelcross' && !usage.estimated && !usage.cumulativeEstimated))
  assert.equal(run.usage.modelCalls, 4)
  assert.equal(run.usage.cumulativeTokens, 66)
  assert.equal(events.filter(event => event.type === 'tool.completed' && event.data.name === 'Write').length, 1)
  assert.equal(events.filter(event => event.type === 'model.request.failed').length, 0)
})
