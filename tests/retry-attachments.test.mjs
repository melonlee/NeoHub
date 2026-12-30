import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../server/app.js'

const supported = process.platform === 'darwin'
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-retry-inputs-'))
  const contexts = [], inputs = []
  const runtime = {
    check: async () => ({ available: true }),
    async start(context) {
      contexts.push(context)
      const index = contexts.length
      return { cancel: async () => {}, respondApproval: async () => {}, completion: (async () => {
        inputs.push(await readFile(join(context.inputDir, 'data.csv')))
        if (index === 1) throw new Error('Deliberate first task failure')
        await context.emit('message.delta', { text: 'Retried with original input.' })
        return { content: 'Retried with original input.' }
      })() }
    },
  }
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'private-fixture-key' }, runtime: { timeoutMs: 10_000 }, maxConcurrentRuns: 4 }
  const provider = { models: async () => ({ data: [{ id: 'original-model' }, { id: 'selected-model' }], defaultModel: 'original-model' }), resolveModel: async value => value || 'original-model', completion: async () => { throw new Error('Model calls are not needed for this fixture') } }
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const identity = async () => (await fetch(`${base}/api/runs`)).headers.get('set-cookie').split(';')[0]
  const cookie = await identity()
  const request = (path, { body, as = cookie, method = body ? 'POST' : 'GET', signal } = {}) => fetch(`${base}${path}`, { method, signal, headers: { Cookie: as, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const create = body => request('/api/runs', { body: { prompt: 'Analyze original attachment', conversationId: 'original-conversation', model: 'original-model', idempotencyKey: randomUUID(), ...body } })
  async function finished(id) {
    // The endpoint replays an already-finished run or waits for its terminal
    // event. Preparation and archive helpers may contend with other test files;
    // their startup latency is not part of the retry contract under test.
    const response = await request(`/api/runs/${id}/events`, { signal: AbortSignal.timeout(60_000) })
    assert.equal(response.status, 200)
    const events = [...(await response.text()).matchAll(/^data: (.+)$/gm)].map(match => JSON.parse(match[1]))
    const terminal = events.at(-1)
    assert.ok(['run.completed', 'run.failed', 'run.cancelled'].includes(terminal?.type), 'event stream ended without a terminal run event')
    const run = await (await request(`/api/runs/${id}`)).json()
    assert.equal(run.status, terminal.type.slice('run.'.length))
    return run
  }
  return { app, root, request, identity, create, finished, contexts, inputs }
}

test('failed legacy tasks retry original sandboxed bytes, current model and idempotency without dropping attachments', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const content = Buffer.from(`name,value\n${'entry,42\n'.repeat(150_000)}`)
  const response = await fx.create({ files: [{ name: 'data.csv', contentBase64: content.toString('base64') }] })
  assert.equal(response.status, 201)
  const source = await fx.finished((await response.json()).id)
  assert.equal(source.status, 'failed')
  assert.deepEqual(source.files, [{ name: 'data.csv', size: content.length }])
  const request = { conversationId: source.conversationId, prompt: source.prompt, model: 'selected-model', retryOf: source.id, idempotencyKey: randomUUID() }
  const [first, second] = await Promise.all([fx.request('/api/runs', { body: request }), fx.request('/api/runs', { body: request })])
  assert.equal(first.status, 201); assert.equal(second.status, 201)
  const retried = await first.json(); assert.equal((await second.json()).id, retried.id)
  const complete = await fx.finished(retried.id)
  assert.equal(complete.status, 'completed', complete.error)
  assert.equal(complete.retryOf, source.id)
  assert.equal(complete.model, 'selected-model')
  assert.deepEqual(complete.files, source.files)
  assert.equal(fx.contexts.length, 2)
  assert.notEqual(fx.contexts[0].inputDir, fx.contexts[1].inputDir)
  assert.deepEqual(fx.inputs, [content, content])
  assert.match(fx.contexts[1].prompt, /data\.csv/)
  await rm(join(fx.contexts[0].inputDir, 'data.csv'))
  const repeated = await fx.request('/api/runs', { body: request })
  assert.equal(repeated.status, 201); assert.equal((await repeated.json()).id, retried.id)
  const missing = await fx.request('/api/runs', { body: { ...request, idempotencyKey: randomUUID() } })
  assert.equal(missing.status, 409)
  assert.equal((await missing.json()).error.code, 'RETRY_ATTACHMENTS_UNAVAILABLE')
  assert.equal(fx.contexts.length, 2)
})

test('retry source is restricted to its owner and conversation and cannot mix attachment sources', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const created = await (await fx.create({ files: [{ name: 'data.csv', contentBase64: Buffer.from('a,42').toString('base64') }] })).json()
  const source = await fx.finished(created.id)
  const body = { retryOf: source.id, conversationId: source.conversationId, prompt: source.prompt, idempotencyKey: randomUUID() }
  assert.equal((await fx.request('/api/runs', { body, as: await fx.identity() })).status, 404)
  assert.equal((await fx.request('/api/runs', { body: { ...body, conversationId: 'other-conversation' } })).status, 409)
  const mixed = await fx.request('/api/runs', { body: { ...body, files: [{ name: 'replacement.csv', contentBase64: 'eA==' }] } })
  assert.equal(mixed.status, 400); assert.equal((await mixed.json()).error.code, 'MIXED_RETRY_ATTACHMENTS')
  const mixedIds = await fx.request('/api/runs', { body: { ...body, attachmentIds: [randomUUID()] } })
  assert.equal(mixedIds.status, 400); assert.equal((await mixedIds.json()).error.code, 'MIXED_RETRY_ATTACHMENTS')
  assert.equal(fx.contexts.length, 1)
})

test('legacy retry refuses linked files, linked input directories and changed input bytes', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const content = 'original bytes'
  const source = await fx.finished((await (await fx.create({ files: [{ name: 'data.csv', contentBase64: Buffer.from(content).toString('base64') }] })).json()).id)
  const foreign = join(fx.root, 'foreign'); await mkdir(foreign)
  await writeFile(join(foreign, 'data.csv'), 'private secret')
  const inputDir = fx.contexts[0].inputDir
  const retry = async () => {
    const response = await fx.create({ retryOf: source.id })
    assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'RETRY_ATTACHMENTS_UNAVAILABLE')
    assert.equal(fx.contexts.length, 1)
  }
  await rm(join(inputDir, 'data.csv'))
  await symlink(join(foreign, 'data.csv'), join(inputDir, 'data.csv'))
  await retry()
  await rm(join(inputDir, 'data.csv'))
  await writeFile(join(inputDir, 'data.csv'), `${content} changed`)
  await retry()
  await rm(inputDir, { recursive: true })
  await symlink(foreign, inputDir)
  await retry()
  assert.equal(await readFile(join(foreign, 'data.csv'), 'utf8'), 'private secret')
})

test('prepared attachment retries reuse authorized attachment IDs through the same retry contract', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const content = 'name,value\nprepared,42'
  const uploaded = await fx.request('/api/attachments', { body: { files: [{ name: 'data.csv', contentBase64: Buffer.from(content).toString('base64') }] } })
  assert.equal(uploaded.status, 202)
  let file = (await uploaded.json()).attachments[0]
  while (file.status === 'parsing') { await new Promise(resolve => setTimeout(resolve, 25)); file = await (await fx.request(`/api/attachments/${file.id}`)).json() }
  assert.equal(file.status, 'ready')
  const source = await fx.finished((await (await fx.create({ attachmentIds: [file.id] })).json()).id)
  assert.equal(source.status, 'failed')
  const response = await fx.create({ retryOf: source.id, model: 'selected-model' })
  assert.equal(response.status, 201)
  const retried = await fx.finished((await response.json()).id)
  assert.equal(retried.status, 'completed', retried.error)
  assert.equal(retried.files[0].id, file.id)
  assert.deepEqual(fx.inputs.map(input => input.toString()), [content, content])
  assert.equal(await readFile(join(fx.contexts[1].inputDir, `__attachment_${file.id}.txt`), 'utf8'), content)
})
