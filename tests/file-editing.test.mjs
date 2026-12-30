import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strToU8, zipSync } from 'fflate'
import { createApplication } from '../server/app.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const password = 'correct-horse-password'
const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: 'done' } }] }) }
const CLIP = Buffer.from('0123456789abcdef')

// Each task writes a note, a page and a short clip into its outputs.
const runtime = {
  check: async () => ({ available: true }),
  async start(ctx) {
    await writeFile(join(ctx.outputDir, 'notes.md'), '# Notes\n\nfirst draft\n')
    await writeFile(join(ctx.outputDir, 'page.html'), '<!doctype html><html><head><title>Page</title></head><body><h1>Hello</h1></body></html>')
    await writeFile(join(ctx.outputDir, 'clip.mp4'), CLIP)
    return { completion: Promise.resolve({ content: 'done' }), cancel: async () => {} }
  },
}

async function fixture(t, { desktop = false, agent = runtime } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-file-editing-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    auth: { adminEmails: ['operator@example.com'], allowGuests: false }, ...(desktop ? { cloud: { url: 'http://127.0.0.1:9', token: 'desktop-token' } } : {}) }
  const app = await createApplication(config, { runtime: agent, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const call = async (path, { method = 'GET', body, as, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(as ? { Cookie: as } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const buffer = Buffer.from(await response.arrayBuffer())
    let parsed = buffer.toString('utf8')
    try { parsed = JSON.parse(parsed) } catch { /* not JSON */ }
    return { status: response.status, body: parsed, buffer, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  let as
  if (desktop) as = `neohub_session=${app.desktopSession({ id: randomUUID(), email: 'desk@example.com', displayName: 'Desk', plan: 'pro' })}`
  else as = (await call('/api/auth/register', { method: 'POST', body: { email: 'operator@example.com', password } })).cookie
  const work = async () => {
    const created = await call('/api/runs', { method: 'POST', body: { conversationId: `chat-${randomUUID()}`, prompt: 'write things', model: 'test-model', idempotencyKey: `run-${randomUUID()}` }, as })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
      const run = (await call(`/api/runs/${created.body.id}`, { as })).body
      if (['completed', 'failed', 'cancelled'].includes(run.status)) { assert.equal(run.status, 'completed', run.error); return run }
      await pause(10)
    }
    throw new Error('run timeout')
  }
  return { root, call, work, as }
}

const file = (run, name) => {
  const artifact = run.artifacts.find(item => item.name === name)
  return { ...artifact, url: `/api/runs/${run.id}/artifacts/${artifact.id}` }
}

test('desktop: an output edited in the preview is saved to the conversation folder and the archive', async t => {
  const fx = await fixture(t, { desktop: true })
  const run = await fx.work()
  const notes = file(run, 'notes.md')
  const preview = (await fx.call(`${notes.url}?preview=1`, { as: fx.as })).body
  assert.equal(preview.kind, 'markdown')
  assert.equal(preview.editable, true)
  assert.equal(preview.editUrl, notes.url)
  assert.match(preview.localPath, /outputs/)
  assert.equal(await readFile(preview.localPath, 'utf8'), '# Notes\n\nfirst draft\n')

  // A stale revision is refused; the current one saves.
  const stale = await fx.call(notes.url, { method: 'PUT', body: { content: 'nope', baseRevision: 'stale' }, as: fx.as })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.error.code, 'FILE_CHANGED')
  const saved = await fx.call(notes.url, { method: 'PUT', body: { content: '# Notes\n\nsecond draft\n', baseRevision: preview.revision }, as: fx.as })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.size, 22)
  assert.notEqual(saved.body.revision, preview.revision)
  assert.equal(await readFile(preview.localPath, 'utf8'), '# Notes\n\nsecond draft\n')
  assert.equal((await fx.call(notes.url, { as: fx.as })).body, '# Notes\n\nsecond draft\n')
  assert.equal(file((await fx.call(`/api/runs/${run.id}`, { as: fx.as })).body, 'notes.md').size, 22)
  assert.equal((await fx.call('/api/library', { as: fx.as })).body.items.find(item => item.title === 'notes.md').size, 22)

  // An edit made in another app shows up, and saving over it needs `force`.
  await writeFile(preview.localPath, '# Notes\n\nedited in Typora\n')
  const reloaded = (await fx.call(`${notes.url}?preview=1`, { as: fx.as })).body
  assert.equal(reloaded.text, '# Notes\n\nedited in Typora\n')
  assert.equal((await fx.call(notes.url, { method: 'PUT', body: { content: 'mine', baseRevision: saved.body.revision }, as: fx.as })).status, 409)
  assert.equal((await fx.call(notes.url, { method: 'PUT', body: { content: 'mine', baseRevision: saved.body.revision, force: true }, as: fx.as })).status, 200)
  assert.equal(await readFile(preview.localPath, 'utf8'), 'mine')

  // With the folder copy gone the archive answers, and a save puts the file back.
  await rm(preview.localPath)
  const archived = (await fx.call(`${notes.url}?preview=1`, { as: fx.as })).body
  assert.equal(archived.text, 'mine')
  assert.equal(archived.localPath, undefined)
  assert.equal((await fx.call(notes.url, { method: 'PUT', body: { content: 'restored', baseRevision: archived.revision }, as: fx.as })).status, 200)
  assert.equal(await readFile(preview.localPath, 'utf8'), 'restored')

  // HTML is editable too; a clip is not, but it streams with ranges.
  assert.equal((await fx.call(`${file(run, 'page.html').url}?preview=1`, { as: fx.as })).body.editable, true)
  const clip = file(run, 'clip.mp4')
  const clipPreview = (await fx.call(`${clip.url}?preview=1`, { as: fx.as })).body
  assert.equal(clipPreview.kind, 'video')
  assert.equal(clipPreview.mediaUrl, `${clip.url}?media=1`)
  assert.equal(clipPreview.editable, undefined)
  assert.equal((await fx.call(clip.url, { method: 'PUT', body: { content: 'x', baseRevision: '' }, as: fx.as })).status, 415)
  const whole = await fx.call(clipPreview.mediaUrl, { as: fx.as })
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'video/mp4')
  assert.equal(whole.headers.get('accept-ranges'), 'bytes')
  const part = await fx.call(clipPreview.mediaUrl, { as: fx.as, headers: { Range: 'bytes=2-5' } })
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('content-range'), `bytes 2-5/${CLIP.length}`)
  assert.equal(part.buffer.toString(), '2345')
  assert.equal((await fx.call(`${file(run, 'notes.md').url}?media=1`, { as: fx.as })).status, 415)
})

test('the website previews outputs read-only and plays media, but does not save', async t => {
  const fx = await fixture(t)
  const run = await fx.work()
  const notes = file(run, 'notes.md')
  const preview = (await fx.call(`${notes.url}?preview=1`, { as: fx.as })).body
  assert.equal(preview.kind, 'markdown')
  assert.equal(preview.editable, undefined)
  assert.equal(preview.localPath, undefined)
  assert.equal((await fx.call(notes.url, { method: 'PUT', body: { content: 'x', baseRevision: preview.revision }, as: fx.as })).status, 404)
  // A Markdown output's pictures are the task's other outputs; nothing outside them.
  assert.equal(preview.assetUrl, `${notes.url}?asset=`)
  const asset = await fx.call(`${preview.assetUrl}clip.mp4`, { as: fx.as })
  assert.equal(asset.headers.get('content-type'), 'video/mp4')
  assert.equal(asset.buffer.toString(), CLIP.toString())
  for (const href of ['../clip.mp4', 'missing.png', 'https%3A%2F%2Fexample.com%2Fa.png']) assert.equal((await fx.call(`${preview.assetUrl}${href}`, { as: fx.as })).status, 404, href)
  const clip = (await fx.call(`${file(run, 'clip.mp4').url}?preview=1`, { as: fx.as })).body
  assert.equal(clip.kind, 'video')
  assert.equal((await fx.call(clip.mediaUrl, { as: fx.as })).buffer.toString(), CLIP.toString())
})

test('desktop: a linked local file is edited in place; linked media streams from disk', async t => {
  const fx = await fixture(t, { desktop: true })
  const note = join(fx.root, 'note.md')
  const movie = join(fx.root, 'trip.mov')
  await writeFile(note, '# Note\n\nhello')
  await writeFile(movie, CLIP)
  const { items: [noteItem, movieItem] } = (await fx.call('/api/library/local', { method: 'POST', body: { paths: [note, movie] }, as: fx.as })).body
  const url = `/api/library/${noteItem.id}/content`
  const preview = (await fx.call(`${url}?preview=1`, { as: fx.as })).body
  assert.equal(preview.editable, true)
  assert.equal(preview.editUrl, url)
  assert.equal(preview.localPath, note)
  const saved = await fx.call(url, { method: 'PUT', body: { content: '# Note\n\nhello again', baseRevision: preview.revision }, as: fx.as })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(await readFile(note, 'utf8'), '# Note\n\nhello again')
  assert.equal((await fx.call(`/api/library/${noteItem.id}`, { as: fx.as })).body.item.size, 19)
  assert.equal((await fx.call(url, { method: 'PUT', body: { content: 'again', baseRevision: preview.revision }, as: fx.as })).body.error.code, 'FILE_CHANGED')

  const media = (await fx.call(`/api/library/${movieItem.id}/content?preview=1`, { as: fx.as })).body
  assert.equal(media.kind, 'video')
  assert.equal(media.mime, 'video/quicktime')
  assert.equal(media.localPath, movie)
  const part = await fx.call(media.mediaUrl, { as: fx.as, headers: { Range: 'bytes=10-' } })
  assert.equal(part.status, 206)
  assert.equal(part.buffer.toString(), 'abcdef')
  assert.equal((await fx.call(`/api/library/${movieItem.id}/content`, { method: 'PUT', body: { content: 'x', baseRevision: '' }, as: fx.as })).status, 415)
  assert.equal((await fx.call(`/api/library/${noteItem.id}/content?media=1`, { as: fx.as })).status, 415)
})

// The agent reads and edits files on this Mac; each tool call names its path.
function localAgent(paths) {
  return {
    check: async () => ({ available: true }),
    async start(ctx) {
      const tool = async (id, name, input, isError = false) => {
        await ctx.emit('tool.started', { id, name, input })
        await ctx.emit('tool.completed', { id, name, output: isError ? 'denied' : 'ok', isError })
      }
      await tool('call_read', 'Read', { file_path: paths.source })
      await tool('call_shot', 'Read', { file_path: paths.shot })
      await writeFile(paths.note, '# Plan\n\nedited by the agent\n')
      await tool('call_edit', 'Edit', { file_path: paths.note, old_string: 'first', new_string: 'edited by the agent' })
      await tool('call_denied', 'Write', { file_path: paths.note, content: 'x' }, true)
      await tool('call_relative', 'Write', { file_path: 'plan.md', content: 'x' })
      await tool('call_bash', 'Bash', { command: 'cat plan.md', file_path: paths.note })
      return { completion: Promise.resolve({ content: 'done' }), cancel: async () => {} }
    },
  }
}

test('desktop: a file the agent read or changed on this Mac opens and saves through its tool call', async t => {
  const paths = {}
  const fx = await fixture(t, { desktop: true, agent: localAgent(paths) })
  Object.assign(paths, { note: join(fx.root, 'plan.md'), source: join(fx.root, 'source.txt'), shot: join(fx.root, 'shot.png') })
  await writeFile(paths.note, '# Plan\n\nfirst\n')
  await writeFile(paths.source, 'facts')
  await writeFile(paths.shot, CLIP)
  const run = await fx.work()
  const url = `/api/runs/${run.id}/files/call_edit`
  const preview = (await fx.call(`${url}?preview=1`, { as: fx.as })).body
  assert.equal(preview.kind, 'markdown')
  assert.equal(preview.text, '# Plan\n\nedited by the agent\n')
  assert.equal(preview.localPath, paths.note)
  assert.equal(preview.editable, true)
  assert.equal(preview.editUrl, url)
  assert.equal(preview.assetUrl, `${url}?asset=`)
  assert.equal((await fx.call(`${preview.assetUrl}shot.png`, { as: fx.as })).buffer.toString(), CLIP.toString(), 'its pictures load from beside it')
  const saved = await fx.call(url, { method: 'PUT', body: { content: '# Plan\n\nmine\n', baseRevision: preview.revision }, as: fx.as })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(await readFile(paths.note, 'utf8'), '# Plan\n\nmine\n')
  assert.equal((await fx.call(url, { method: 'PUT', body: { content: 'x', baseRevision: preview.revision }, as: fx.as })).body.error.code, 'FILE_CHANGED')

  // A file it only read opens too; pictures stream from disk.
  assert.equal((await fx.call(`/api/runs/${run.id}/files/call_read?preview=1`, { as: fx.as })).body.text, 'facts')
  const shot = (await fx.call(`/api/runs/${run.id}/files/call_shot?preview=1`, { as: fx.as })).body
  assert.equal(shot.kind, 'image')
  assert.equal((await fx.call(shot.mediaUrl, { as: fx.as })).buffer.toString(), CLIP.toString())

  // Failed calls, relative paths, other tools and unknown calls name nothing; a vanished file is gone.
  for (const id of ['call_denied', 'call_relative', 'call_bash', 'call_unknown']) assert.equal((await fx.call(`/api/runs/${run.id}/files/${id}?preview=1`, { as: fx.as })).status, 404, id)
  await rm(paths.source)
  assert.equal((await fx.call(`/api/runs/${run.id}/files/call_read?preview=1`, { as: fx.as })).status, 404)
})

test('the website opens no files by tool call', async t => {
  const paths = {}
  const fx = await fixture(t, { agent: localAgent(paths) })
  Object.assign(paths, { note: join(fx.root, 'plan.md'), source: join(fx.root, 'source.txt'), shot: join(fx.root, 'shot.png') })
  await writeFile(paths.note, '# Plan\n\nfirst\n')
  const run = await fx.work()
  assert.equal((await fx.call(`/api/runs/${run.id}/files/call_edit?preview=1`, { as: fx.as })).status, 404)
  assert.equal((await fx.call(`/api/runs/${run.id}/files/call_edit`, { method: 'PUT', body: { content: 'x', baseRevision: '' }, as: fx.as })).status, 404)
})

test('desktop: a linked document shows the pictures, styles and scripts beside it, and nothing outside its folder', async t => {
  const fx = await fixture(t, { desktop: true })
  const folder = join(fx.root, 'Flow-Tech')
  await mkdir(join(folder, 'assets', 'ep06'), { recursive: true })
  await writeFile(join(folder, 'assets', 'ep06', '02-habitat.png'), CLIP)
  await writeFile(join(folder, 'assets', 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await writeFile(join(folder, 'style.css'), 'h1 { color: rgb(1, 2, 3) }')
  await writeFile(join(folder, 'app.js'), 'window.ready = 42')
  await writeFile(join(folder, '06-fullstack-infra.md'), '# Infra\n\n![Habitat](assets/ep06/02-habitat.png)\n')
  await writeFile(join(folder, 'page.html'), '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="app.js"></script></head><body><h1>Hi</h1><img src="assets/ep06/02-habitat.png"></body></html>')
  await writeFile(join(fx.root, 'secret.png'), CLIP)
  const { items: [doc, page] } = (await fx.call('/api/library/local', { method: 'POST', body: { paths: [join(folder, '06-fullstack-infra.md'), join(folder, 'page.html')] }, as: fx.as })).body

  const preview = (await fx.call(`/api/library/${doc.id}/content?preview=1`, { as: fx.as })).body
  assert.equal(preview.kind, 'markdown')
  assert.equal(preview.assetUrl, `/api/library/${doc.id}/content?asset=`)
  const picture = await fx.call(`${preview.assetUrl}${encodeURIComponent('assets/ep06/02-habitat.png')}`, { as: fx.as })
  assert.equal(picture.status, 200)
  assert.equal(picture.headers.get('content-type'), 'image/png')
  assert.equal(picture.buffer.toString(), CLIP.toString())
  const svg = await fx.call(`${preview.assetUrl}assets%2Fdiagram.svg`, { as: fx.as })
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml')
  assert.match(svg.headers.get('content-security-policy'), /sandbox/)
  assert.equal((await fx.call(`${preview.assetUrl}..%2Fsecret.png`, { as: fx.as })).status, 404, 'outside the folder')
  assert.equal((await fx.call(`${preview.assetUrl}assets%2Fmissing.png`, { as: fx.as })).status, 404)
  assert.equal((await fx.call(`${preview.assetUrl}style.css`, { as: fx.as })).status, 415, 'only pictures, video and audio')

  const html = (await fx.call(`/api/library/${page.id}/content?preview=1`, { as: fx.as })).body
  assert.match(html.text, /rgb\(1, 2, 3\)/)
  assert.match(html.text, /window\.ready = 42/)
  assert.match(html.text, /data:image\/png;base64,/)
  assert.equal(html.warning, undefined)
  assert.equal(html.source, await readFile(join(folder, 'page.html'), 'utf8'), 'the file itself is untouched')
})

// A minimal Word document: enough for Quick Look to render its text.
function wordDocument(text) {
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  }
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)]))))
}

test('desktop: Office documents preview as macOS renders them', { skip: process.platform !== 'darwin' && 'Quick Look is macOS only' }, async t => {
  const fx = await fixture(t, { desktop: true })
  const path = join(fx.root, 'brief.docx')
  await writeFile(path, wordDocument('Quarterly brief for the library'))
  const { items: [item] } = (await fx.call('/api/library/local', { method: 'POST', body: { paths: [path] }, as: fx.as })).body
  const preview = (await fx.call(`/api/library/${item.id}/content?preview=1`, { as: fx.as })).body
  assert.equal(preview.kind, 'office')
  assert.equal(preview.localPath, path)
  assert.match(preview.html, /Quarterly brief for the library/)
  assert.doesNotMatch(preview.html, /<script\b[^>]*\bsrc=/i, 'Apple’s own scripts are dropped')
  assert.equal(preview.editable, undefined)
})
