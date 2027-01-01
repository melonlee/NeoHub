import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApplication } from '../server/app.js'
import { IMAGE_SIZES, createImageProvider, imageRequest, labelImage } from '../server/image-gen.js'
import { imagePeriod } from '../server/token-quota.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const password = 'correct-horse-password'
const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: 'done' } }] }) }

async function picture(width = 96, height = 128) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#3550a8'
  ctx.fillRect(0, 0, width, height)
  return canvas.encode('jpeg', 90)
}

test('drawing months follow Beijing time', () => {
  // 2026-10-31 20:00 UTC is already November 1st in Beijing.
  assert.deepEqual(imagePeriod(Date.parse('2026-10-31T20:00:00Z')), { start: '2026-10-31T16:00:00.000Z', end: '2026-11-30T16:00:00.000Z' })
  assert.deepEqual(imagePeriod(Date.parse('2026-10-31T15:59:59Z')), { start: '2026-09-30T16:00:00.000Z', end: '2026-10-31T16:00:00.000Z' })
})

test('every size meets gpt-image-2.5 constraints and HD needs Pro', () => {
  for (const entry of Object.values(IMAGE_SIZES)) {
    for (const size of Object.values(entry)) {
      const [width, height] = size.split('x').map(Number)
      assert.equal(width % 16, 0, size); assert.equal(height % 16, 0, size)
      assert.ok(width * height >= 655_360 && width * height <= 8_294_400, size)
      assert.ok(Math.max(width, height) <= 3840 && Math.max(width, height) / Math.min(width, height) <= 3, size)
    }
  }
  assert.equal(imageRequest({ prompt: '一只猫', ratio: '3:4' }).size, '1008x1344')
  assert.equal(imageRequest({ prompt: '一只猫', clarity: 'hd' }, { plan: 'pro' }).quality, 'high')
  assert.throws(() => imageRequest({ prompt: '一只猫', clarity: 'hd' }), { code: 'IMAGE_HD_PRO' })
  assert.throws(() => imageRequest({ prompt: '一只猫', count: 5 }), { code: 'INVALID_IMAGE_COUNT' })
  assert.throws(() => imageRequest({ prompt: '  ' }), { code: 'IMAGE_PROMPT_REQUIRED' })
  assert.match(imageRequest({ prompt: '一只猫', style: 'watercolor' }).providerPrompt, /水彩/)
})

test('pictures get the AIGC metadata record and nothing drawn on them', async () => {
  const source = await picture(1008, 1344)
  const labelled = labelImage(source, 'run-1')
  assert.equal(labelled.bytes[0], 0xff); assert.equal(labelled.bytes[1], 0xd8)
  const text = labelled.bytes.toString('utf8')
  assert.match(text, /TC260:AIGC/)
  assert.match(text, /"ProduceID":"run-1"/)
  // The picture data itself is unchanged: the record is a segment inserted after SOI.
  assert.deepEqual(labelled.bytes.subarray(labelled.bytes.length - source.length + 2), source.subarray(2))
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  assert.equal(labelImage(png).bytes, png)
})

test('the provider sends one OpenAI Images request and explains refusals', async () => {
  const bytes = await picture()
  const calls = []
  const ok = createImageProvider({ apiKey: 'key', baseUrl: 'https://images.example', fetchImpl: async (url, init) => {
    calls.push({ url, init })
    return Response.json({ data: [{ b64_json: bytes.toString('base64') }], usage: { total_tokens: 233 } })
  } })
  const result = await ok.generate({ model: 'gpt-image-2.5-flare', prompt: '猫', size: '1024x1024', quality: 'medium' })
  assert.deepEqual(result.bytes, bytes)
  assert.equal(calls[0].url, 'https://images.example/v1/images/generations')
  assert.equal(calls[0].init.headers.Authorization, 'Bearer key')
  const body = JSON.parse(calls[0].init.body)
  assert.deepEqual(body, { model: 'gpt-image-2.5-flare', prompt: '猫', size: '1024x1024', quality: 'medium', output_format: 'jpeg', output_compression: 92 })
  assert.equal('response_format' in body || 'n' in body || 'input_fidelity' in body, false)
  const blocked = createImageProvider({ apiKey: 'key', baseUrl: 'https://images.example', fetchImpl: async () => Response.json({ error: { code: 'moderation_blocked', message: 'safety system' } }, { status: 400 }) })
  await assert.rejects(blocked.generate({ prompt: 'x', size: '1024x1024', quality: 'medium' }), { code: 'IMAGE_BLOCKED' })
  await assert.rejects(createImageProvider({ apiKey: '', baseUrl: 'https://images.example' }).generate({}), { code: 'IMAGE_UNAVAILABLE' })
})

test('a picture that downloads too slowly is reported as a timeout', async () => {
  // Headers arrive at once; the body never finishes, as on a throttled network.
  const stalled = createImageProvider({ apiKey: 'key', baseUrl: 'https://images.example', timeoutMs: 50, fetchImpl: async (url, init) => ({
    ok: true, status: 200,
    json: () => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  }) })
  // AbortSignal.timeout does not keep the process alive on its own.
  const alive = setTimeout(() => {}, 5000)
  await assert.rejects(stalled.generate({ prompt: '猫', size: '1024x1024', quality: 'medium' }), { code: 'IMAGE_TIMEOUT' })
  clearTimeout(alive)
  const refused = createImageProvider({ apiKey: 'key', baseUrl: 'https://images.example', fetchImpl: async () => { throw new TypeError('fetch failed') } })
  await assert.rejects(refused.generate({ prompt: '猫', size: '1024x1024', quality: 'medium' }), { code: 'IMAGE_UNREACHABLE' })
})

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-image-test-')))
  const bytes = await picture()
  const drawn = []
  const imageProvider = {
    configured: true,
    generate: async options => { drawn.push({ mode: 'generate', ...options }); if (options.prompt.includes('fail')) throw Object.assign(new Error('这张图没有画成，请再试一次。'), { status: 502, code: 'IMAGE_FAILED' }); return { bytes } },
    edit: async options => { drawn.push({ mode: 'edit', ...options }); return { bytes } },
  }
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    image: { model: 'gpt-image-2.5-flare', editModel: 'gpt-image-2.5-sunburst' }, quota: { freeWeeklyImages: 3, proMonthlyImages: 3 },
    auth: { adminEmails: ['operator@example.com'], allowGuests: false } }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime: { check: async () => ({ available: true }), start: async () => ({ completion: Promise.resolve({ content: '' }), cancel: async () => {} }) }, provider, imageProvider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const call = async (path, { method = 'GET', body, as, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(as ? { Cookie: as } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    let parsed = null
    try { parsed = JSON.parse(text) } catch { parsed = text }
    return { status: response.status, body: parsed, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const admin = (await call('/api/auth/register', { method: 'POST', body: { email: 'operator@example.com', password } })).cookie
  const [invite] = (await call('/api/admin/invites', { method: 'POST', body: { count: 1 }, as: admin })).body.invites
  const alice = (await call('/api/auth/register', { method: 'POST', body: { email: 'alice@example.com', displayName: 'alice', password, inviteCode: invite.code } })).cookie
  const finish = async id => {
    for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
      const run = (await call(`/api/runs/${id}`, { as: alice })).body
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
      await pause(10)
    }
    throw new Error('run timeout')
  }
  const draw = body => call('/api/images', { method: 'POST', body: { conversationId: `chat-${randomUUID()}`, idempotencyKey: `img-${randomUUID()}`, ...body }, as: alice })
  return { call, alice, draw, finish, drawn }
}

test('drawing runs save labelled pictures to the conversation and library and count them against the allowance', async t => {
  const fx = await fixture(t)
  const created = await fx.draw({ prompt: '一只小猫在天文台看星空', ratio: '3:4', count: 2, style: 'watercolor' })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.equal(created.body.origin, 'image')
  assert.equal(created.body.image.size, '1008x1344')
  const run = await fx.finish(created.body.id)
  assert.equal(run.status, 'completed', run.error)
  assert.deepEqual(run.artifacts.map(file => file.name).sort(), ['一只小猫在天文台看星空-AI生成-1.jpg', '一只小猫在天文台看星空-AI生成-2.jpg'])
  assert.equal(fx.drawn.length, 2)
  assert.equal(fx.drawn[0].size, '1008x1344')
  assert.equal(fx.drawn[0].model, 'gpt-image-2.5-flare')
  assert.match(fx.drawn[0].prompt, /水彩/)
  const library = (await fx.call('/api/library', { as: fx.alice })).body
  assert.equal(library.items.filter(item => /AI生成/.test(item.title)).length, 2)
  const usage = (await fx.call('/api/account/usage', { as: fx.alice })).body
  assert.equal(usage.images.used, 2)
  assert.equal(usage.images.limit, 3)
  // An invite code arrives on Free: pictures are counted by the week and HD is Pro only.
  assert.deepEqual([usage.images.cadence, usage.images.hd], ['week', false])

  // 改这里: one picture, drawn from the chosen one with the editing model at its shape.
  const edit = await fx.draw({ conversationId: run.conversationId, prompt: '把天空换成黄昏', reference: { runId: run.id, artifactId: run.artifacts[0].id } })
  assert.equal(edit.status, 201, JSON.stringify(edit.body))
  const edited = await fx.finish(edit.body.id)
  assert.equal(edited.status, 'completed', edited.error)
  assert.equal(fx.drawn.at(-1).mode, 'edit')
  assert.equal(fx.drawn.at(-1).model, 'gpt-image-2.5-sunburst')
  assert.equal(fx.drawn.at(-1).size, '1008x1344')
  assert.ok(Buffer.isBuffer(fx.drawn.at(-1).image.bytes))

  // The allowance is used up (3 of 3).
  const over = await fx.draw({ prompt: '再画一张' })
  assert.equal(over.status, 402)
  assert.equal(over.body.error.code, 'IMAGE_QUOTA_EXCEEDED')
})

test('a picture that fails is not counted', async t => {
  const fx = await fixture(t)
  const created = await fx.draw({ prompt: 'please fail' })
  const run = await fx.finish(created.body.id)
  assert.equal(run.status, 'failed')
  assert.equal(run.errorCode, 'IMAGE_FAILED')
  assert.equal((await fx.call('/api/account/usage', { as: fx.alice })).body.images.used, 0)
})

test('the desktop draws one picture at a time through the cloud, counted against the account', async t => {
  const fx = await fixture(t)
  const { token } = (await fx.call('/api/client/login', { method: 'POST', body: { email: 'alice@example.com', password } })).body
  const auth = { Authorization: `Bearer ${token}` }
  const drawn = await fx.call('/api/client/v1/images', { method: 'POST', headers: auth, body: { mode: 'generate', prompt: '一只猫', size: '1536x864' } })
  assert.equal(drawn.status, 200, JSON.stringify(drawn.body))
  assert.ok(Buffer.from(drawn.body.data[0].b64_json, 'base64').length > 100)
  assert.equal(fx.drawn.at(-1).quality, 'medium')
  assert.equal((await fx.call('/api/client/v1/images', { method: 'POST', headers: auth, body: { mode: 'generate', prompt: '猫', size: '999x999' } })).body.error.code, 'INVALID_IMAGE_SIZE')
  assert.equal((await fx.call('/api/client/v1/images', { method: 'POST', body: { mode: 'generate', prompt: '猫', size: '1024x1024' } })).status, 401)
  assert.equal((await fx.call('/api/account/usage', { as: fx.alice })).body.images.used, 1)
})
