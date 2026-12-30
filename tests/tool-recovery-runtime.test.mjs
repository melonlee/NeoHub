import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'
import { createModelGateway, createModelProvider } from '../server/model-gateway.js'

test('real CCB recovers a partial Read after Write without replaying the completed write', {
  skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 30000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-tool-recovery-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const context = { runId: 'recover-tool-run', model: 'test-model', prompt: 'Write a file, read it, and report the result.' }
  for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir']) { context[key] = join(root, key); await mkdir(context[key]) }
  context.outputDir = join(context.workspaceDir, 'outputs'); await mkdir(context.outputDir)
  const file = join(context.outputDir, 'result.txt')
  const requests = [], events = [], diagnostics = []
  let serverError
  const upstream = createServer(async (req, res) => {
    try {
      let body = ''; for await (const bytes of req) body += bytes
      requests.push(JSON.parse(body))
      const step = requests.length
      assert.ok(step <= 4)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: `response-${step}`, model: 'test-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
      const tool = (id, name, args) => send({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }] })
      if (step === 1) tool('write-once', 'Write', JSON.stringify({ file_path: file, content: 'written exactly once' }))
      if (step === 2) { tool('abandoned-read', 'Read', '{"file_path":'); return }
      if (step === 3) {
        assert.deepEqual(requests[1], requests[2], 'retry retains the completed Write result')
        tool('read-once', 'Read', JSON.stringify({ file_path: file }))
      }
      if (step === 4) send({ role: 'assistant', content: 'File checked successfully.' })
      send({}, step < 4 ? 'tool_calls' : 'stop')
      res.end('data: [DONE]\n\n')
    } catch (error) { serverError = error; res.destroy() }
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => { upstream.closeAllConnections(); return new Promise(resolve => upstream.close(resolve)) })
  const provider = createModelProvider({ apiKey: 'fixture', baseUrl: `http://127.0.0.1:${upstream.address().port}`, timeoutMs: 300 })
  const gateway = await createModelGateway({ provider, retryDelayMs: 0 })
  t.after(() => gateway.close())
  context.gatewayUrl = gateway.url
  context.gatewayToken = gateway.issue({ runId: context.runId, model: context.model, durationMs: 25000, onDiagnostic: value => diagnostics.push(value) })
  context.emit = async (type, data) => { events.push({ type, data }) }
  const manifest = JSON.parse(await readFile(new URL('../.runtimes/ccb/manifest.json', import.meta.url), 'utf8'))
  const handle = await createCcbRuntime({ ...manifest, timeoutMs: 24000 }).start(context)
  t.after(() => handle.cancel())
  const result = await handle.completion.catch(error => { throw serverError || error })
  if (serverError) throw serverError
  assert.equal(result.content, 'File checked successfully.')
  assert.equal(requests.length, 4)
  assert.equal(await readFile(file, 'utf8'), 'written exactly once')
  assert.deepEqual(events.filter(event => event.type === 'tool.started').map(event => event.data.id), ['write-once', 'read-once'])
  assert.deepEqual(events.filter(event => event.type === 'tool.completed' && !event.data.isError).map(event => event.data.id), ['write-once', 'read-once'])
  assert.ok(!events.some(event => event.data.id === 'abandoned-read'))
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].code, 'MODEL_RESPONSE_TIMEOUT')
  assert.equal(diagnostics[0].willRetry, true)
  assert.equal(gateway.failure(context.gatewayToken), null)
})
