import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../server/config.js'
import { DEFAULT_FREE_WEEKLY_IMAGES, DEFAULT_FREE_WEEKLY_TOKENS, DEFAULT_PRO_WEEKLY_TOKENS } from '../server/token-quota.js'

test('Pro defaults to five hundred million weekly tokens and rejects invalid quota configuration', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-quota-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(DEFAULT_PRO_WEEKLY_TOKENS, 500_000_000)
  assert.equal(loadConfig({ root, env: {} }).quota.proWeeklyTokens, 500_000_000)
  assert.equal(loadConfig({ root, env: { FANTASY_PRO_WEEKLY_TOKENS: '5000000' } }).quota.proWeeklyTokens, 5_000_000)
  for (const value of ['-1', '1.5', 'unlimited', '1000000000001']) {
    assert.throws(() => loadConfig({ root, env: { FANTASY_PRO_WEEKLY_TOKENS: value } }), /FANTASY_PRO_WEEKLY_TOKENS/)
  }
})

test('free members default to one hundred million weekly tokens and five pictures a week', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-free-quota-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(DEFAULT_FREE_WEEKLY_TOKENS, 100_000_000)
  assert.equal(DEFAULT_FREE_WEEKLY_IMAGES, 5)
  const config = loadConfig({ root, env: {} })
  assert.equal(config.quota.freeWeeklyTokens, 100_000_000)
  assert.equal(config.quota.freeWeeklyImages, 5)
  assert.equal(loadConfig({ root, env: { FANTASY_FREE_WEEKLY_TOKENS: '0' } }).quota.freeWeeklyTokens, 0)
  assert.equal(loadConfig({ root, env: { FANTASY_FREE_WEEKLY_IMAGES: '12' } }).quota.freeWeeklyImages, 12)
  // Out-of-range picture counts fall back instead of throwing, matching the other `number()` settings.
  assert.equal(loadConfig({ root, env: { FANTASY_FREE_WEEKLY_IMAGES: '-1' } }).quota.freeWeeklyImages, 5)
  for (const value of ['-1', '1.5', 'unlimited', '1000000000001']) {
    assert.throws(() => loadConfig({ root, env: { FANTASY_FREE_WEEKLY_TOKENS: value } }), /FANTASY_FREE_WEEKLY_TOKENS/)
  }
})

test('each account runs one task at a time unless the limit is raised', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(loadConfig({ root, env: {} }).maxConcurrentRunsPerUser, 1)
  assert.equal(loadConfig({ root, env: { FANTASY_MAX_CONCURRENT_RUNS_PER_USER: '2' } }).maxConcurrentRunsPerUser, 2)
  assert.equal(loadConfig({ root, env: { FANTASY_MAX_CONCURRENT_RUNS_PER_USER: '0' } }).maxConcurrentRunsPerUser, 1)
})

test('long artifact tasks have separate default overall and idle deadlines', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = loadConfig({ root, env: {} })
  assert.equal(config.runtime.timeoutMs, 30 * 60_000)
  assert.equal(config.runtime.idleTimeoutMs, 5 * 60_000)
})

test('explicit overall deadline remains independent of the idle deadline', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = loadConfig({ root, env: { FANTASY_RUN_TIMEOUT_MS: '90000', FANTASY_RUN_IDLE_TIMEOUT_MS: '10000' } })
  assert.equal(config.runtime.timeoutMs, 90_000)
  assert.equal(config.runtime.idleTimeoutMs, 10_000)
})

test('model reasoning preserves the provider default when unset', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(loadConfig({ root, env: {} }).model.reasoningEffort, undefined)
})

test('server reasoning configuration accepts supported effort values', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const value of ['low', 'medium', 'high']) {
    assert.equal(loadConfig({ root, env: { MODEL_CROSS_REASONING_EFFORT: value } }).model.reasoningEffort, value)
  }
})

test('unsupported reasoning configuration preserves the provider default', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const value of ['', 'none', 'xhigh', 'invalid']) {
    assert.equal(loadConfig({ root, env: { MODEL_CROSS_REASONING_EFFORT: value } }).model.reasoningEffort, undefined)
  }
})

test('model API format preserves Chat Completions by default', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(loadConfig({ root, env: {} }).model.apiFormat, 'chat-completions')
})

test('model API format accepts explicit protocol overrides', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const value of ['chat-completions', 'responses']) {
    assert.equal(loadConfig({ root, env: { MODEL_CROSS_API_FORMAT: value } }).model.apiFormat, value)
  }
})

test('unsupported model API formats preserve Chat Completions', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fantasy-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const value of ['', 'auto', 'chat', 'invalid']) {
    assert.equal(loadConfig({ root, env: { MODEL_CROSS_API_FORMAT: value } }).model.apiFormat, 'chat-completions')
  }
})

test('self-hosted keys require an explicit model and image service', () => {
  const root = os.tmpdir()
  assert.throws(() => loadConfig({ root, env: { MODEL_CROSS_KEY: 'fixture' } }), /MODEL_CROSS_URL/)
  assert.throws(() => loadConfig({ root, env: { IMAGE_API_KEY: 'fixture' } }), /IMAGE_API_URL/)
  const { model, image } = loadConfig({ root, env: {} })
  assert.equal(model.baseUrl, '')
  assert.equal(image.baseUrl, '')
})

test('LLMKEY works with the documented endpoint, model and allowlist', () => {
  const env = { LLM_BASE_URL: 'https://llm.example/v1', LLM_MODEL: 'demo', FANTASY_MODELS: 'demo,other' }
  for (const key of ['LLMKEY', 'llmkey']) {
    const { model } = loadConfig({ root: os.tmpdir(), env: { ...env, [key]: 'fixture' } })
    assert.equal(model.apiKey, 'fixture')
    assert.equal(model.baseUrl, env.LLM_BASE_URL)
    assert.equal(model.model, env.LLM_MODEL)
    assert.deepEqual(model.allowedModels, ['demo', 'other'])
  }
})

test('new and legacy provider credentials never cross endpoints', () => {
  const config = env => loadConfig({ root: os.tmpdir(), env }).model
  const old = { MODEL_CROSS_URL: 'https://legacy.example', MODEL_CROSS_KEY: 'old', MODEL_CROSS_MODEL: 'previous' }
  assert.equal(config(old).apiKey, 'old')
  assert.throws(() => config({ ...old, LLMKEY: 'new' }), /LLM_BASE_URL/)
  const current = { ...old, LLM_BASE_URL: 'https://new.example' }
  assert.equal(config(current).apiKey, '')
  assert.equal(config({ ...current, LLMKEY: 'new' }).apiKey, 'new')
  assert.equal(config({ ...current, LLMKEY: 'new' }).model, '')
  assert.equal(config({ ...current, llmkey: 'other', LLMKEY: '' }).apiKey, '')
})
