import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createSkillService } from '../server/skills.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'
import { createModelGateway, createModelProvider } from '../server/model-gateway.js'

test('native slide skill survives slow tool argument streaming and writes the complete HTML once', {
  skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 40000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-slow-skill-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = { runId: 'slow-slide-run', model: 'test-model', prompt: 'Use frontend-slides to create an HTML presentation about Agent Loop.' }
  for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir']) { context[key] = join(root, key); await mkdir(context[key]) }
  context.outputDir = join(context.workspaceDir, 'outputs'); await mkdir(context.outputDir)
  const service = await createSkillService(root)
  Object.assign(context, await service.materialize(context, await service.resolveForRun('slow-user', ['builtin-frontend-slides'])))
  const file = join(context.outputDir, 'agent-loop.html')
  const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Agent Loop</title><main><h1>Agent Loop</h1><p>观察 → 决策 → 行动 → 反馈</p></main><script>document.documentElement.dataset.ready="yes"</script></html>'
  const requests = [], events = [], diagnostics = []
  let serverError, streamedFor = 0
  const upstream = createServer(async (req, res) => {
    try {
      let body = ''; for await (const chunk of req) body += chunk
      const input = JSON.parse(body); requests.push(input)
      const step = requests.length
      assert.ok(step <= 3, 'the gateway must not replay any part of a streamed tool call')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta, finish_reason = null, usage) => res.write(`data: ${JSON.stringify({ id: `slow-${step}`, object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`)
      if (step === 1) {
        send({ role: 'assistant', tool_calls: [{ index: 0, id: 'skill-1', type: 'function', function: { name: 'Skill', arguments: '{"skill":"frontend-slides"}' } }] })
      } else if (step === 2) {
        assert.match(JSON.stringify(input.messages), /Viewport Fitting Requirements/)
        send({ role: 'assistant', tool_calls: [{ index: 0, id: 'write-1', type: 'function', function: { name: 'Write', arguments: '' } }] })
        const args = JSON.stringify({ file_path: file, content: html })
        const size = Math.ceil(args.length / 40), start = Date.now()
        for (let offset = 0; offset < args.length; offset += size) {
          if (res.destroyed) throw new Error('slow model response was cut off')
          send({ tool_calls: [{ index: 0, function: { arguments: args.slice(offset, offset + size) } }] })
          await delay(180)
        }
        streamedFor = Date.now() - start
      } else send({ role: 'assistant', content: 'HTML presentation saved.' })
      send({}, step < 3 ? 'tool_calls' : 'stop', { prompt_tokens: 100, completion_tokens: 50 })
      res.end('data: [DONE]\n\n')
    } catch (error) { serverError = error; res.destroy() }
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)) })
  const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: `http://127.0.0.1:${upstream.address().port}`, timeoutMs: 800 })
  const gateway = await createModelGateway({ provider })
  t.after(() => gateway.close())
  context.gatewayUrl = gateway.url
  context.gatewayToken = gateway.issue({ runId: context.runId, model: context.model, durationMs: 35000, onDiagnostic: d => diagnostics.push(d) })
  context.emit = async (type, data) => { events.push({ type, data }) }
  const manifest = JSON.parse(await readFile(new URL('../.runtimes/ccb/manifest.json', import.meta.url), 'utf8'))
  const handle = await createCcbRuntime({ ...manifest, timeoutMs: 30000, idleTimeoutMs: 5000 }).start(context)
  t.after(() => handle.cancel())
  const result = await handle.completion.catch(error => { throw serverError || error })
  if (serverError) throw serverError
  assert.ok(streamedFor > 5000, `stream lasted ${streamedFor}ms`)
  assert.equal(result.content, 'HTML presentation saved.')
  assert.equal(requests.length, 3)
  assert.deepEqual(diagnostics, [])
  assert.equal(await readFile(file, 'utf8'), html)
  assert.deepEqual(events.filter(e => e.type === 'tool.started').map(e => e.data.name), ['Skill', 'Write'])
  assert.equal(events.filter(e => e.type === 'tool.completed' && e.data.name === 'Write' && !e.data.isError).length, 1)
  assert.ok(events.filter(e => e.type === 'tool.input.delta' && e.data.name === 'Write').length > 20)
})
