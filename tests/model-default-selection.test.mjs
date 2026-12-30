import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelProvider } from '../server/model-gateway.js'
import { fetchAvailableModels, resolveSelectedModel } from '../src/lib/modelClient.js'

function providerFor(ids, model = '') {
  return createModelProvider({
    apiKey: 'fixture-key', baseUrl: 'https://models.invalid', model,
    fetchImpl: async () => Response.json({ data: ids.map(id => ({ id })) }),
  })
}

test('an unconfigured provider prefers a general-purpose model over catalog ordering', async () => {
  const ids = ['codex-auto-review', 'gpt-5.5', 'gpt-6-sol', 'gpt-6.1-sol']
  const provider = providerFor(ids)
  const catalog = await provider.models()
  assert.equal(catalog.defaultModel, 'gpt-6.1-sol')
  assert.deepEqual(catalog.data.map(item => item.id), ids, 'default selection does not hide explicitly selectable models')
  assert.equal(await provider.resolveModel(), 'gpt-6.1-sol')
  assert.equal(await provider.resolveModel('gpt-5.5'), 'gpt-5.5')
  assert.equal(await provider.models(), catalog, 'the safe catalog remains cached')
})

test('an unconfigured provider uses another known general-purpose model when available', async () => {
  assert.equal((await providerFor(['codex-auto-review', 'unknown-chat', 'gpt-6-sol']).models()).defaultModel, 'gpt-6-sol')
  assert.equal((await providerFor(['codex-auto-review', 'unknown-chat', 'gpt-5.6-sol']).models()).defaultModel, 'gpt-5.6-sol')
})

test('unknown ordinary catalogs keep their existing first-model fallback', async () => {
  assert.equal(await providerFor(['custom-chat', 'another-chat']).resolveModel(), 'custom-chat')
  assert.equal(await providerFor(['codex-auto-review', 'custom-chat']).resolveModel(), 'custom-chat')
})

test('an internal-only catalog does not silently become the product default', async () => {
  const provider = providerFor(['codex-auto-review'])
  assert.equal((await provider.models()).defaultModel, null)
  await assert.rejects(() => provider.resolveModel(), error => error.code === 'MODEL_UNAVAILABLE')
  assert.equal(await provider.resolveModel('codex-auto-review'), 'codex-auto-review', 'an explicit selection remains compatible')
})

test('explicit server configuration still takes precedence, including unlisted aliases', async () => {
  for (const model of ['codex-auto-review', 'configured-alias']) {
    const provider = providerFor(['gpt-6.1-sol'], model)
    assert.equal((await provider.models()).defaultModel, model)
    assert.equal(await provider.resolveModel(), model)
  }
})

test('the browser migrates an old automatically saved internal model to the gateway default', () => {
  const models = [{ id: 'codex-auto-review' }, { id: 'gpt-6-sol' }, { id: 'gpt-6.1-sol' }]
  assert.equal(resolveSelectedModel('codex-auto-review', models, 'gpt-6.1-sol'), 'gpt-6.1-sol')
  assert.equal(resolveSelectedModel('gpt-6-sol', models, 'gpt-6.1-sol'), 'gpt-6-sol', 'ordinary user preferences remain selected')
  assert.equal(resolveSelectedModel('codex-auto-review', models, 'codex-auto-review'), 'codex-auto-review', 'an explicit server default remains supported')
})

test('the browser does not fall back to an internal model without a gateway default', () => {
  assert.equal(resolveSelectedModel('codex-auto-review', [{ id: 'codex-auto-review' }, { id: 'custom-chat' }], null), 'custom-chat')
  assert.equal(resolveSelectedModel('', [{ id: 'codex-auto-review' }], null), '')
})

test('a null gateway default survives fetching an internal-only catalog', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'codex-auto-review' }], defaultModel: null }))
  const result = await fetchAvailableModels()
  assert.equal(result.defaultModel, null)
  assert.equal(resolveSelectedModel('codex-auto-review', result.models, result.defaultModel), '')
})

test('an older gateway without a default does not promote an internal model in the browser', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'codex-auto-review' }, { id: 'custom-chat' }] }))
  const result = await fetchAvailableModels()
  assert.equal(result.defaultModel, 'custom-chat')
})

test('the platform allowlist trims the catalog, keeps its order and rejects other models', async () => {
  const catalog = ['gpt-5.4', 'gpt-5.6-sol', 'gpt-image-1', 'gpt-6.1-sol', 'codex-auto-review']
  const provider = createModelProvider({ apiKey: 'k', baseUrl: 'https://models.test', allowedModels: ['gpt-6.1-sol', 'gpt-5.6-sol', 'not-upstream'], fetchImpl: async () => Response.json({ data: catalog.map(id => ({ id })) }) })
  const list = await provider.models()
  assert.deepEqual(list.data.map(item => item.id), ['gpt-6.1-sol', 'gpt-5.6-sol'])
  assert.equal(list.defaultModel, 'gpt-6.1-sol')
  assert.equal(await provider.resolveModel('gpt-5.6-sol'), 'gpt-5.6-sol')
  await assert.rejects(provider.resolveModel('gpt-5.4'), { code: 'MODEL_UNAVAILABLE' })
})

test('config offers the two sol models by default and the full catalog with *', async () => {
  const { loadConfig } = await import('../server/config.js')
  assert.deepEqual(loadConfig({ env: {} }).model.allowedModels, ['gpt-6.1-sol', 'gpt-5.6-sol'])
  assert.equal(loadConfig({ env: { FANTASY_MODELS: '*' } }).model.allowedModels, null)
  assert.deepEqual(loadConfig({ env: { FANTASY_MODELS: 'a, b' } }).model.allowedModels, ['a', 'b'])
})
