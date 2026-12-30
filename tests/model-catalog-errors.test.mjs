import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplication } from '../server/app.js'
import { createModelProvider } from '../server/model-gateway.js'

const privateDetail = 'catalog-fixture-private-detail'
const failures = [
  ['fetch TypeError', () => { throw new TypeError(`fetch failed: ${privateDetail}`) }],
  ['fetch TimeoutError', () => { throw new DOMException(`request timeout: ${privateDetail}`, 'TimeoutError') }],
  ['invalid upstream JSON', () => new Response(`<html>${privateDetail}</html>`, { headers: { 'content-type': 'application/json' } })],
]

for (const [name, fail] of failures) test(`model catalog ${name} returns safe 502 through listing and task creation`, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-catalog-errors-'))
  const requests = []
  let healthy = false, started = false
  const provider = createModelProvider({
    apiKey: 'catalog-fixture-key', baseUrl: 'https://catalog-fixture.invalid', model: 'configured-model',
    fetchImpl: async url => {
      requests.push(url)
      return healthy ? Response.json({ data: [{ id: 'listed-model' }] }) : fail()
    },
  })
  const app = await createApplication({
    root: dataDir, dataDir, host: '127.0.0.1', port: 0,
    model: { apiKey: 'catalog-fixture-key' }, runtime: { timeoutMs: 1000 },
    maxConcurrentRuns: 1, maxModelCalls: 1, maxTokens: 1000, maxOutputTokens: 100,
  }, { provider, runtime: {
    check: async () => ({ available: true }),
    start: async () => { started = true; throw new Error('The runtime must not start without a model catalog') },
  } })
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }) })
  const base = await app.listen(0)
  for (const [route, options] of [
    ['/api/models', {}],
    ['/api/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: 'catalog-error', prompt: 'Hello', idempotencyKey: randomUUID() }) }],
  ]) {
    const response = await fetch(base + route, options)
    assert.equal(response.status, 502, `${route} must distinguish an upstream catalog failure from an internal server error`)
    const body = await response.json()
    assert.equal(body.error.code, 'MODEL_LIST_FAILED')
    assert.match(body.error.message, /模型列表.*再试/)
    assert.doesNotMatch(JSON.stringify(body), /catalog-fixture|fetch failed|request timeout|SyntaxError|TypeError/)
  }
  assert.equal(requests.length, 2, 'each caller makes one upstream request without an automatic retry')
  assert.equal(started, false)
  healthy = true
  const catalog = await provider.models()
  assert.equal(catalog.defaultModel, 'configured-model')
  assert.deepEqual(catalog.data, [{ id: 'listed-model' }])
  assert.equal(await provider.resolveModel(), 'configured-model')
  assert.equal(await provider.models(), catalog, 'successful model catalogs retain the existing cache behavior')
  assert.equal(requests.length, 3)
})
