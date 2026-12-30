import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createSkillService } from '../server/skills.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'

test('native CCB invokes all three builtin skills, reads original references, and writes an artifact', { skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 60000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-builtin-ccb-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const manifest = JSON.parse(await readFile(new URL('../.runtimes/ccb/manifest.json', import.meta.url), 'utf8'))
  const context = { runId: 'builtin-native-run', model: 'test-model', gatewayToken: 'builtin-test-token', prompt: 'Use the selected presentation, data storytelling and copywriting skills, inspect their references, and save the report.' }
  for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir']) {
    context[key] = path.join(root, key)
    await mkdir(context[key])
  }
  context.outputDir = path.join(context.workspaceDir, 'outputs')
  await mkdir(context.outputDir)
  const service = await createSkillService(root)
  const catalog = await service.list('native-user')
  Object.assign(context, await service.materialize(context, await service.resolveForRun('native-user', catalog.map(skill => skill.id))))
  const deck = context.skills.find(skill => skill.name === 'frontend-slides')
  const writing = context.skills.find(skill => skill.name === 'copywriting')
  const output = path.join(context.outputDir, 'builtin-skill-report.md')
  const calls = [
    ...catalog.map(skill => ({ name: 'Skill', arguments: { skill: skill.name } })),
    { name: 'Read', arguments: { file_path: path.join(deck.path, 'STYLE_PRESETS.md') } },
    { name: 'Read', arguments: { file_path: path.join(writing.path, 'references/copy-frameworks.md') } },
    { name: 'Write', arguments: { file_path: output, content: '# Builtin skill verification\n\nPresentation, data storytelling, and copywriting instructions loaded with original references.\n' } },
  ]
  const requests = [], events = []
  let handle, gatewayError
  const gateway = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    try {
      const input = JSON.parse(body)
      requests.push(input)
      assert.equal(input.model, 'test-model')
      assert.ok(input.tools.some(tool => tool.function.name === 'Skill'))
      for (const skill of catalog) assert.ok(JSON.stringify(input.messages).includes(skill.name))
      assert.doesNotMatch(JSON.stringify(input), /use-artifacts|SearchExtraTools|ExecuteExtraTool/, 'CCB must not advertise its unavailable bundled artifact skill')
      const listing = input.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n')
        .match(/The following skills are available for use with the Skill tool:([\s\S]*?)<\/system-reminder>/)?.[1]
      assert.ok(listing, 'missing native Skill discovery list')
      const advertisedNames = [...listing.replaceAll('\\n', '\n').matchAll(/^- ([a-z0-9-]+): /gm)].map(match => match[1])
      assert.deepEqual(advertisedNames.sort(), catalog.map(skill => skill.name).sort(), 'discovery must match the enabled catalog exactly')
      const call = calls[requests.length - 1]
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const base = { id: `builtin-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: 'test-model' }
      const send = value => response.write(`data: ${JSON.stringify(value)}\n\n`)
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', ...(call ? { tool_calls: [{ index: 0, id: `builtin-tool-${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] } : { content: 'All builtin skills verified.' }) }, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })
      response.end('data: [DONE]\n\n')
    } catch (error) { gatewayError = error; response.writeHead(500); response.end(error.message) }
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => gateway.close(resolve)))
  context.gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`
  context.emit = async (type, data) => {
    events.push({ type, data })
    if (type === 'approval.required') setImmediate(() => void handle.respondApproval(data.id, 'allow'))
  }
  handle = await createCcbRuntime({ ...manifest, timeoutMs: 50000 }).start(context)
  const result = await handle.completion.catch(error => { throw gatewayError || error })
  if (gatewayError) throw gatewayError
  assert.equal(result.content, 'All builtin skills verified.')
  assert.equal(requests.length, calls.length + 1)
  assert.deepEqual(events.filter(event => event.type === 'tool.started').map(event => event.data.name), calls.map(call => call.name))
  const completed = events.filter(event => event.type === 'tool.completed')
  assert.equal(completed.length, calls.length)
  assert.ok(completed.every(event => !event.data.isError), JSON.stringify(completed.filter(event => event.data.isError)))
  assert.match(JSON.stringify(requests[1].messages), /Viewport Fitting Requirements/)
  assert.match(JSON.stringify(requests[2].messages), /Setup → Conflict → Resolution/)
  assert.match(JSON.stringify(requests[3].messages), /expert conversion copywriter/)
  assert.match(await readFile(output, 'utf8'), /Presentation, data storytelling, and copywriting/)
})
