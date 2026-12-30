import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplication } from '../server/app.js'

// The sign-up page ships a 15 MB video, so the static layer is asserted on both
// paths: small hashed bundles are cached and pre-compressed, while large media
// is streamed with range support instead of being buffered per request.
const BIG = 5 * 1024 * 1024

async function fixture(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-static-')))
  await mkdir(join(root, 'dist', 'assets'), { recursive: true })
  await mkdir(join(root, 'dist', 'media', 'auth'), { recursive: true })
  await writeFile(join(root, 'dist', 'index.html'), '<!doctype html><title>lab</title>')
  await writeFile(join(root, 'dist', 'assets', 'index-A1b2C3d4e5.js'), `export const build = "${'x'.repeat(4096)}"\n`)
  const media = Buffer.alloc(BIG)
  for (let index = 0; index < BIG; index += 1) media[index] = index % 251
  await writeFile(join(root, 'dist', 'media', 'auth', 'intro.mp4'), media)
  await writeFile(join(root, 'dist', 'media', 'auth', 'small.mp4'), media.subarray(0, 1024))
  const app = await createApplication({
    root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'k' }, ...options,
    runtime: { timeoutMs: 1000 }, maxConcurrentRuns: 1, maxModelCalls: 1, maxTokens: 100, maxOutputTokens: 10,
  }, {
    runtime: { check: async () => ({ available: true, mode: 'test-fixture' }) },
    provider: { models: async () => ({ data: [], defaultModel: 'm' }), resolveModel: async () => 'm' },
  })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  return { base, media, get: (path, options = {}) => fetch(`${base}${path}`, options) }
}

test('hashed bundles are pre-compressed, cached immutably and revalidate with 304', async t => {
  const { get } = await fixture(t)
  const asset = await get('/assets/index-A1b2C3d4e5.js', { headers: { 'Accept-Encoding': 'br' } })
  assert.equal(asset.status, 200)
  assert.equal(asset.headers.get('content-encoding'), 'br')
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal(asset.headers.get('vary'), 'Accept-Encoding')
  const etag = asset.headers.get('etag')
  assert.ok(etag)
  assert.ok(Number(asset.headers.get('content-length')) < 4096, 'the compressed body must be smaller than the source')
  const plain = await get('/assets/index-A1b2C3d4e5.js', { headers: { 'Accept-Encoding': 'identity' } })
  assert.equal(plain.headers.get('content-encoding'), null)
  assert.equal((await get('/assets/index-A1b2C3d4e5.js', { headers: { 'If-None-Match': etag } })).status, 304)
  const html = await get('/')
  assert.equal(html.status, 200)
  assert.equal(html.headers.get('cache-control'), 'no-cache')
})

test('large media streams with range support and is never compressed or buffered whole', async t => {
  const { get, media } = await fixture(t)
  const head = await get('/media/auth/intro.mp4', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  assert.equal(head.headers.get('content-type'), 'video/mp4')
  assert.equal(head.headers.get('content-encoding'), null)
  assert.equal(Number(head.headers.get('content-length')), BIG)
  assert.equal((await head.arrayBuffer()).byteLength, 0, 'HEAD must not send a body')
  const etag = head.headers.get('etag')
  assert.ok(etag)

  const ranged = await get('/media/auth/intro.mp4', { headers: { Range: 'bytes=1048576-1048675' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('content-range'), `bytes 1048576-1048675/${BIG}`)
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), media.subarray(1_048_576, 1_048_676))

  const suffix = await get('/media/auth/intro.mp4', { headers: { Range: 'bytes=-64' } })
  assert.equal(suffix.status, 206)
  assert.equal(suffix.headers.get('content-range'), `bytes ${BIG - 64}-${BIG - 1}/${BIG}`)
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), media.subarray(BIG - 64))

  const open = await get('/media/auth/intro.mp4', { headers: { Range: 'bytes=5242800-' } })
  assert.equal(open.status, 206)
  assert.equal(open.headers.get('content-range'), `bytes 5242800-${BIG - 1}/${BIG}`)

  const beyond = await get('/media/auth/intro.mp4', { headers: { Range: `bytes=${BIG}-` } })
  assert.equal(beyond.status, 416)
  assert.equal(beyond.headers.get('content-range'), `bytes */${BIG}`)

  // An unknown range unit is ignored rather than refused, and a stale If-Range
  // falls back to the full body so a player never stitches mismatched bytes.
  assert.equal((await get('/media/auth/intro.mp4', { headers: { Range: 'items=0-10' } })).status, 200)
  assert.equal((await get('/media/auth/intro.mp4', { headers: { Range: 'bytes=0-10', 'If-Range': '"stale"' } })).status, 200)
  assert.equal((await get('/media/auth/intro.mp4', { headers: { 'If-None-Match': etag } })).status, 304)

  const whole = await get('/media/auth/intro.mp4')
  assert.equal(whole.status, 200)
  assert.equal((await whole.arrayBuffer()).byteLength, BIG)
})


test('small optimized videos retain byte-range playback support', async t => {
  const { get, media } = await fixture(t)
  const response = await get('/media/auth/small.mp4', { headers: { Range: 'bytes=64-127' } })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 64-127/1024')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), media.subarray(64, 128))
})

test('published pages accept external navigation while APIs and embedded requests stay protected', async t => {
  const { get, base } = await fixture(t, { allowedHosts: ['127.0.0.1'] })
  // node:http preserves Sec-Fetch-Mode; fetch would overwrite it with cors.
  const { get: httpGet } = await import('node:http')
  const headers = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }
  const status = (path, extra = {}) => new Promise((resolve, reject) => {
    httpGet(base + path, { headers: { ...headers, ...extra } }, res => { res.resume(); resolve(res.statusCode) }).on('error', reject)
  })
  assert.equal(await status('/'), 200)
  assert.equal(await status('/login'), 200)
  assert.equal(await status('/api/auth/me'), 403)
  assert.equal(await status('/', { 'Sec-Fetch-Dest': 'iframe' }), 403)
  assert.equal(await status('/', { 'Sec-Fetch-Mode': 'cors' }), 403)
  assert.equal((await get('/api/auth/login', { method: 'POST', headers, body: '{}' })).status, 403)
})

test('only workspace, authentication, group and admin routes use the app shell', async t => {
  const { get } = await fixture(t)
  for (const path of ['/', '/new', '/chat?conversation=abc', '/login', '/signup', '/library', '/groups', '/groups/project', '/admin', '/admin/groups']) {
    assert.equal((await get(path)).status, 200, path)
  }
  for (const path of ['/arena', '/learn', '/lab', '/achievements', '/judges', '/wall', '/researchers', '/pricing', '/open', '/download', '/media/arena/old.pdf']) {
    assert.equal((await get(path)).status, 404, path)
  }
})
