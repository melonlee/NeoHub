import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { access, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSkillService } from '../server/skills.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'

function nativeCatalogs(messages) {
  const text = messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n').replaceAll('\\n', '\n')
  return [...text.matchAll(/The following skills are available for use with the Skill tool:([\s\S]*?)<\/system-reminder>/g)]
    .map(match => [...match[1].matchAll(/^- ([a-z0-9-]+): /gm)].map(entry => entry[1]).sort())
}

test('native CCB resume refreshes the current skill catalog and preserves actual user and tool history', {
  skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 60000,
}, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-skill-catalog-resume-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const manifest = JSON.parse(await readFile(new URL('../.runtimes/ccb/manifest.json', import.meta.url), 'utf8'))
  // Exercise migration from the original bundle when it is retained locally;
  // a fresh installation still verifies the same cross-run catalog change.
  const legacyEntry = new URL('../.runtimes/ccb/source/dist/cli-node.js', import.meta.url)
  const hasLegacy = await access(legacyEntry).then(() => true, () => false)
  const legacyArgs = hasLegacy ? [fileURLToPath(legacyEntry)] : manifest.args
  const context = {
    runId: 'catalog-original-run', model: 'test-model', gatewayToken: 'catalog-test-token', emit: async () => {},
    prompt: 'catalog-history-user-marker: Documentation mentions use-artifacts as an example. Load the selected presentation skill.',
  }
  for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir']) {
    context[key] = path.join(root, key)
    await mkdir(context[key])
  }
  context.outputDir = path.join(context.workspaceDir, 'outputs')
  await mkdir(context.outputDir)
  const service = await createSkillService(root)
  const catalog = await service.list('catalog-user')
  Object.assign(context, await service.materialize(context, await service.resolveForRun('catalog-user', [catalog.find(skill => skill.name === 'frontend-slides').id])))
  const requests = []
  let gatewayError
  const gateway = createServer(async (request, response) => {
    try {
      let body = ''; for await (const chunk of request) body += chunk
      requests.push(JSON.parse(body))
      const step = requests.length
      const skill = step === 1 ? 'frontend-slides' : step === 3 ? 'data-storytelling' : null
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const base = { id: `catalog-${step}`, object: 'chat.completion.chunk', created: 1, model: 'test-model' }
      const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`)
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', ...(skill
        ? { tool_calls: [{ index: 0, id: `catalog-tool-${step}`, type: 'function', function: { name: 'Skill', arguments: JSON.stringify({ skill }) } }] }
        : { content: step === 2 ? 'catalog-history-assistant-marker' : 'Current skill loaded after resume.' }) }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: skill ? 'tool_calls' : 'stop' }] })
      response.end('data: [DONE]\n\n')
    } catch (error) { gatewayError = error; response.writeHead(500); response.end(error.message) }
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => gateway.close(resolve)))
  context.gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`
  const first = await (await createCcbRuntime({ ...manifest, args: legacyArgs, timeoutMs: 25000 }).start(context)).completion
  assert.equal(first.content, 'catalog-history-assistant-marker')
  assert.equal(requests.length, 2)
  const previousCatalog = nativeCatalogs(requests[0].messages)[0]
  assert.ok(previousCatalog.includes('copywriting'))
  if (hasLegacy) assert.ok(previousCatalog.includes('use-artifacts'), 'the legacy baseline must reproduce the bundled catalog leak')

  await service.update('catalog-user', catalog.find(skill => skill.name === 'copywriting').id, { enabled: false })
  context.runId = 'catalog-resumed-run'
  context.resumeSessionId = first.sessionId
  context.prompt = 'Resume the task and load the selected data storytelling skill.'
  Object.assign(context, await service.materialize(context, await service.resolveForRun('catalog-user', [catalog.find(skill => skill.name === 'data-storytelling').id])))
  const events = []
  context.emit = async (type, data) => { events.push({ type, data }) }
  const resumed = await (await createCcbRuntime({ ...manifest, timeoutMs: 25000 }).start(context)).completion
  if (gatewayError) throw gatewayError
  assert.equal(resumed.content, 'Current skill loaded after resume.')
  assert.equal(requests.length, 4)
  assert.deepEqual(nativeCatalogs(requests[2].messages), [['data-storytelling', 'frontend-slides']], 'resume must announce only the current catalog once')
  const history = JSON.stringify(requests[2].messages)
  assert.match(history, /catalog-history-user-marker/)
  assert.match(history, /Documentation mentions use-artifacts as an example/)
  assert.match(history, /catalog-history-assistant-marker/)
  assert.match(history, /Viewport Fitting Requirements/, 'the actual loaded frontend-slides instructions must remain in history')
  assert.ok(requests[2].messages.some(message => message.role === 'tool' && message.tool_call_id === 'catalog-tool-1'), 'the actual Skill result must remain paired with its call')
  const loaded = events.find(event => event.type === 'tool.completed' && event.data.name === 'Skill')
  assert.ok(loaded && !loaded.data.isError, JSON.stringify(loaded))
})
