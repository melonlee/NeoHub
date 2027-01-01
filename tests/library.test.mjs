import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApplication } from '../server/app.js'
import { openDatabase, releaseDatabase } from '../server/database.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const password = 'correct-horse-password'
const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: 'done' } }] }) }

// Each task archives page.html. A prompt starting with "revise" rewrites
// notes.md mid-task, like an agent editing its own output.
function recordingRuntime() {
  const seen = []
  return {
    seen,
    check: async () => ({ available: true }),
    async start(ctx) {
      const copies = {}
      try {
        const { readdir } = await import('node:fs/promises')
        for (const name of await readdir(join(ctx.inputDir, 'library'))) copies[name] = await readFile(join(ctx.inputDir, 'library', name), 'utf8')
      } catch { /* no library copies */ }
      seen.push({ prompt: ctx.prompt, copies })
      await writeFile(join(ctx.outputDir, 'page.html'), `<!doctype html><title>${ctx.prompt.split('\n')[0]}</title>`)
      if (ctx.prompt.startsWith('revise')) {
        await writeFile(join(ctx.outputDir, 'notes.md'), 'first draft')
        await ctx.emit('tool.completed', { id: 'tool-1', name: 'Write', isError: false })
        await writeFile(join(ctx.outputDir, 'notes.md'), 'second draft')
      }
      return { completion: Promise.resolve({ content: 'done' }), cancel: async () => {} }
    },
  }
}

async function fixture(t, { desktop = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-library-test-')))
  const runtime = recordingRuntime()
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    auth: { adminEmails: ['operator@example.com'], allowGuests: false }, ...(desktop ? { cloud: { url: 'http://127.0.0.1:9', token: 'desktop-token' } } : {}) }
  config.mysql = desktop ? undefined : await testMysql()
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const call = async (path, { method = 'GET', body, as, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(as ? { Cookie: as } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await response.text()
    let parsed = null
    try { parsed = JSON.parse(text) } catch { parsed = text }
    return { status: response.status, body: parsed, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  let accounts
  if (desktop) {
    const user = { id: randomUUID(), email: 'desk@example.com', displayName: 'Desk', plan: 'pro' }
    accounts = { alice: `neohub_session=${app.desktopSession(user)}` }
  } else {
    const admin = (await call('/api/auth/register', { method: 'POST', body: { email: 'operator@example.com', password } })).cookie
    const enroll = async name => {
      const [invite] = (await call('/api/admin/invites', { method: 'POST', body: { count: 1 }, as: admin })).body.invites
      return (await call('/api/auth/register', { method: 'POST', body: { email: `${name}@example.com`, displayName: name, password, inviteCode: invite.code } })).cookie
    }
    accounts = { alice: await enroll('alice'), bob: await enroll('bob') }
  }
  const start = async (as, body) => call('/api/runs', { method: 'POST', body: { conversationId: `chat-${randomUUID()}`, model: 'test-model', idempotencyKey: `run-${randomUUID()}`, ...body }, as })
  const finish = async (as, id) => {
    for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
      const run = (await call(`/api/runs/${id}`, { as })).body
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
      await pause(10)
    }
    throw new Error('run timeout')
  }
  const work = async (as, body) => {
    const created = await start(as, body)
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const run = await finish(as, created.body.id)
    assert.equal(run.status, 'completed', run.error)
    return run
  }
  return { root, dataDir: config.dataDir, call, work, start, runtime, ...accounts }
}

test('outputs join the library as tasks archive them, newer versions replace older ones', async t => {
  const fx = await fixture(t)
  const run = await fx.work(fx.alice, { prompt: 'revise the notes' })
  const { items, nextCursor } = (await fx.call('/api/library', { as: fx.alice })).body
  assert.equal(nextCursor, null)
  assert.deepEqual(items.map(item => item.title).sort(), ['notes.md', 'page.html'])
  const notes = items.find(item => item.title === 'notes.md')
  assert.equal(notes.kind, 'artifact')
  assert.equal(notes.source, 'chat')
  assert.equal(notes.runId, run.id)
  assert.equal(notes.conversationId, run.conversationId)
  // One item per output name, pointing at the latest content.
  assert.equal(notes.downloadUrl, run.artifacts.find(file => file.name === 'notes.md').downloadUrl)
  assert.equal((await fx.call(notes.downloadUrl, { as: fx.alice })).body, 'second draft')
  assert.equal((await fx.call(notes.previewUrl, { as: fx.alice })).body.kind, 'markdown')

  // Nobody else sees it.
  assert.deepEqual((await fx.call('/api/library', { as: fx.bob })).body.items, [])
  assert.equal((await fx.call(`/api/library/${notes.id}`, { as: fx.bob })).status, 404)
  assert.equal((await fx.call(`/api/library/${notes.id}`, { method: 'PATCH', body: { title: 'Mine now' }, as: fx.bob })).status, 404)
  assert.equal((await fx.call('/api/library'))?.status, 401)
})

test('list filters, pages, renames and removes; the calendar counts days in the viewer’s time zone', async t => {
  const fx = await fixture(t)
  const first = await fx.work(fx.alice, { prompt: 'Landing page' })
  await fx.work(fx.alice, { prompt: 'Dashboard' })
  const all = (await fx.call('/api/library', { as: fx.alice })).body.items
  assert.equal(all.length, 2)

  const page1 = (await fx.call('/api/library?limit=1', { as: fx.alice })).body
  assert.equal(page1.items.length, 1)
  const page2 = (await fx.call(`/api/library?limit=1&before=${page1.nextCursor}`, { as: fx.alice })).body
  assert.equal(page2.items.length, 1)
  assert.equal(page2.nextCursor, null)
  assert.notEqual(page1.items[0].id, page2.items[0].id)
  assert.equal((await fx.call('/api/library?before=nonsense!', { as: fx.alice })).status, 400)
  assert.equal((await fx.call('/api/library?kind=photo', { as: fx.alice })).status, 400)
  assert.equal((await fx.call('/api/library?source=build', { as: fx.alice })).body.items.length, 0)
  assert.equal((await fx.call('/api/library?kind=artifact&source=chat', { as: fx.alice })).body.items.length, 2)

  const renamed = await fx.call(`/api/library/${all[0].id}`, { method: 'PATCH', body: { title: '  Launch  page ' }, as: fx.alice })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.item.title, 'Launch  page')
  assert.equal((await fx.call(`/api/library/${all[0].id}`, { method: 'PATCH', body: { title: '' }, as: fx.alice })).status, 400)
  assert.equal((await fx.call('/api/library?q=launch', { as: fx.alice })).body.items.length, 1)
  assert.equal((await fx.call('/api/library?q=%25', { as: fx.alice })).body.items.length, 0, 'LIKE wildcards are literal')

  // Items written late in the UTC evening belong to the next day east of UTC.
  const db = await openDatabase(fx.dataDir)
  t.after(() => releaseDatabase(fx.dataDir))
  db.prepare("UPDATE library_items SET created_at = '2026-10-28T20:00:00.000Z' WHERE id = ?").run(all[0].id)
  db.prepare("UPDATE library_items SET created_at = '2026-10-28T10:00:00.000Z' WHERE id = ?").run(all[1].id)
  const range = 'from=2026-10-01T00:00:00.000Z&to=2026-11-01T00:00:00.000Z'
  assert.deepEqual((await fx.call(`/api/library/calendar?${range}&offset=0`, { as: fx.alice })).body.days, [{ day: '2026-10-28', total: 2, chat: 2, build: 0, local: 0 }])
  assert.deepEqual((await fx.call(`/api/library/calendar?${range}&offset=480`, { as: fx.alice })).body.days.map(day => [day.day, day.total]), [['2026-10-28', 1], ['2026-10-29', 1]])
  assert.equal((await fx.call('/api/library/calendar?from=2020-01-01T00:00:00Z&to=2026-01-01T00:00:00Z', { as: fx.alice })).status, 400)
  assert.equal((await fx.call(`/api/library/calendar?${range}&offset=9999`, { as: fx.alice })).status, 400)
  assert.equal((await fx.call('/api/library?from=2026-10-28T12:00:00.000Z&to=2026-10-29T00:00:00.000Z', { as: fx.alice })).body.items.length, 1)

  // Removing hides the item, never the output; deleting the conversation hides its outputs.
  assert.equal((await fx.call(`/api/library/${all[1].id}`, { method: 'DELETE', as: fx.alice })).status, 200)
  assert.equal((await fx.call(`/api/library/${all[1].id}`, { as: fx.alice })).status, 404)
  assert.equal((await fx.call(all[1].downloadUrl, { as: fx.alice })).status, 200)
  assert.equal((await fx.call(`/api/conversations/${first.conversationId}`, { method: 'DELETE', as: fx.alice })).status, 200)
  assert.deepEqual((await fx.call('/api/library', { as: fx.alice })).body.items.filter(item => item.runId === first.id), [])
})

test('a task copies referenced outputs into its workspace, keeps the references, and retries reuse them', async t => {
  const fx = await fixture(t)
  await fx.work(fx.alice, { prompt: 'Landing page' })
  const [page] = (await fx.call('/api/library', { as: fx.alice })).body.items

  const derived = await fx.work(fx.alice, { prompt: 'Summarize that day', libraryItemIds: [page.id] })
  const seen = fx.runtime.seen.at(-1)
  assert.deepEqual(seen.copies, { 'page.html': '<!doctype html><title>Landing page</title>' })
  assert.match(seen.prompt, /Library items the user selected/)
  assert.match(seen.prompt, /library\/page\.html/)
  assert.deepEqual(derived.library, [{ id: page.id, kind: 'artifact', title: 'page.html' }])

  // The new output remembers where it came from.
  const output = (await fx.call('/api/library', { as: fx.alice })).body.items.find(item => item.runId === derived.id)
  assert.deepEqual(output.derivedFrom, [{ id: page.id, kind: 'artifact', title: 'page.html' }])

  // Only the prompt may be omitted when library items are attached.
  const bare = await fx.work(fx.alice, { prompt: '', libraryItemIds: [page.id] })
  assert.equal(bare.prompt, '请分析所附文件。')

  const retried = await fx.work(fx.alice, { prompt: 'Summarize that day', retryOf: derived.id, conversationId: derived.conversationId })
  assert.deepEqual(retried.library, derived.library)
  assert.deepEqual(fx.runtime.seen.at(-1).copies, seen.copies)
  assert.equal((await fx.start(fx.alice, { prompt: 'again', retryOf: derived.id, conversationId: derived.conversationId, libraryItemIds: [page.id] })).status, 400)

  for (const libraryItemIds of [['not-an-id'], [page.id, page.id], Array.from({ length: 11 }, () => randomUUID())]) {
    assert.equal((await fx.start(fx.alice, { prompt: 'bad', libraryItemIds })).status, 400, JSON.stringify(libraryItemIds))
  }
  assert.equal((await fx.start(fx.bob, { prompt: 'steal', libraryItemIds: [page.id] })).status, 404)
})

test('the website library holds outputs only: no local paths', async t => {
  const fx = await fixture(t)
  await fx.work(fx.alice, { prompt: 'Landing page' })
  const note = join(fx.root, 'note.md')
  await writeFile(note, 'hello')
  assert.equal((await fx.call('/api/library/local', { method: 'POST', body: { paths: [note] }, as: fx.alice })).status, 404)

  // Even a local item that somehow exists cannot be sent to a server-side task.
  const db = await openDatabase(fx.dataDir)
  t.after(() => releaseDatabase(fx.dataDir))
  const { user_id: userId } = db.prepare("SELECT user_id FROM library_items LIMIT 1").get()
  const id = randomUUID()
  db.prepare("INSERT INTO library_items (id, user_id, kind, source, title, local_path, created_at, updated_at) VALUES (?, ?, 'file', 'local', 'note.md', ?, ?, ?)").run(id, userId, note, new Date().toISOString(), new Date().toISOString())
  const refused = await fx.start(fx.alice, { prompt: 'read it', libraryItemIds: [id] })
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error.code, 'LIBRARY_LOCAL_UNAVAILABLE')
})

test('desktop: files and folders are linked by path, read in place and refused once they move', async t => {
  const fx = await fixture(t, { desktop: true })
  const folder = join(fx.root, 'Research')
  await mkdir(join(folder, 'drafts'), { recursive: true })
  await writeFile(join(folder, 'plan.md'), '# Plan')
  await writeFile(join(folder, '.hidden'), 'secret')
  const note = join(fx.root, 'note.md')
  await writeFile(note, '# Note\n\nhello')

  const linked = await fx.call('/api/library/local', { method: 'POST', body: { paths: [folder, note] }, as: fx.alice })
  assert.equal(linked.status, 201, JSON.stringify(linked.body))
  const [folderItem, noteItem] = linked.body.items
  assert.equal(folderItem.kind, 'folder')
  assert.equal(folderItem.source, 'local')
  assert.equal(folderItem.path, folder)
  assert.equal(noteItem.kind, 'file')
  assert.equal(noteItem.size, 13)
  // Linking again returns the same items.
  assert.deepEqual((await fx.call('/api/library/local', { method: 'POST', body: { paths: [note] }, as: fx.alice })).body.items.map(item => item.id), [noteItem.id])
  assert.equal((await fx.call('/api/library?source=local', { as: fx.alice })).body.items.length, 2)

  assert.equal((await fx.call('/api/library/local', { method: 'POST', body: { paths: ['relative/path'] }, as: fx.alice })).status, 400)
  assert.equal((await fx.call('/api/library/local', { method: 'POST', body: { paths: [join(fx.root, 'nothing-here')] }, as: fx.alice })).status, 409)
  const privateData = await fx.call('/api/library/local', { method: 'POST', body: { paths: [join(fx.dataDir, 'fantasy.sqlite')] }, as: fx.alice })
  assert.equal(privateData.status, 400)
  assert.equal(privateData.body.error.code, 'LIBRARY_PATH_PRIVATE')

  const entries = (await fx.call(`/api/library/${folderItem.id}/entries`, { as: fx.alice })).body
  assert.deepEqual(entries.entries.map(entry => [entry.name, entry.kind]), [['drafts', 'folder'], ['plan.md', 'file']])
  assert.equal((await fx.call(`/api/library/${noteItem.id}/content?preview=1`, { as: fx.alice })).body.kind, 'markdown')
  assert.equal((await fx.call(`/api/library/${noteItem.id}/content`, { as: fx.alice })).body, '# Note\n\nhello')
  assert.equal((await fx.call(`/api/library/${folderItem.id}/content`, { as: fx.alice })).status, 404)

  // Local items are named in the prompt, not copied.
  const run = await fx.work(fx.alice, { prompt: 'Compare these', libraryItemIds: [folderItem.id, noteItem.id] })
  const seen = fx.runtime.seen.at(-1)
  assert.deepEqual(seen.copies, {})
  assert.ok(seen.prompt.includes(`- Folder on this computer: ${folder}`))
  assert.ok(seen.prompt.includes(`- File on this computer: ${note}`))
  assert.deepEqual(run.library.map(item => item.kind), ['folder', 'file'])

  assert.equal(noteItem.missing, false)
  await rename(note, join(fx.root, 'moved.md'))
  assert.equal((await fx.call(`/api/library/${noteItem.id}`, { as: fx.alice })).body.item.missing, true)
  const refused = await fx.start(fx.alice, { prompt: 'Again', libraryItemIds: [noteItem.id] })
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error.code, 'LIBRARY_PATH_MISSING')
  assert.equal((await fx.call(`/api/library/${noteItem.id}/content?preview=1`, { as: fx.alice })).status, 409)

  // Removing a local item keeps the file and lets the path be linked again on a new day.
  assert.equal((await fx.call(`/api/library/${folderItem.id}`, { method: 'DELETE', as: fx.alice })).status, 200)
  assert.equal((await readFile(join(folder, 'plan.md'), 'utf8')), '# Plan')
  const relinked = (await fx.call('/api/library/local', { method: 'POST', body: { paths: [folder] }, as: fx.alice })).body.items[0]
  assert.notEqual(relinked.id, folderItem.id)
})

test('desktop: a linked folder is browsed level by level, and the files inside it preview, stream and save in place', async t => {
  const fx = await fixture(t, { desktop: true })
  const folder = join(fx.root, 'Flow Tech')
  await mkdir(join(folder, 'assets', 'icons'), { recursive: true })
  await writeFile(join(folder, 'README.md'), '# Readme')
  await writeFile(join(folder, 'assets', 'notes (draft).md'), '# Draft')
  await writeFile(join(folder, 'assets', 'book.pdf'), '%PDF-1.4\n% a tiny document\n%%EOF\n')
  await writeFile(join(folder, 'assets', 'server.log'), Buffer.alloc(21 * 1024 * 1024, 'a'))
  await writeFile(join(folder, 'assets', '.secret'), 'hidden')
  await symlink(fx.dataDir, join(folder, 'app-data'))
  const note = join(fx.root, 'note.md')
  await writeFile(note, '# Note')
  const [item, noteItem] = (await fx.call('/api/library/local', { method: 'POST', body: { paths: [folder, note] }, as: fx.alice })).body.items
  const base = `/api/library/${item.id}`
  const entry = path => `${base}/content?path=${encodeURIComponent(path).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`

  const top = (await fx.call(`${base}/entries`, { as: fx.alice })).body
  assert.equal(top.dir, '')
  assert.deepEqual(top.entries.map(value => [value.name, value.kind]), [['app-data', 'folder'], ['assets', 'folder'], ['README.md', 'file']])
  const assets = (await fx.call(`${base}/entries?path=assets`, { as: fx.alice })).body
  assert.equal(assets.path, join(folder, 'assets'))
  assert.equal(assets.dir, 'assets')
  assert.deepEqual(assets.entries.map(value => value.name), ['icons', 'book.pdf', 'notes (draft).md', 'server.log'])
  assert.deepEqual((await fx.call(`${base}/entries?path=assets%2Ficons`, { as: fx.alice })).body.entries, [])

  // Only paths inside the folder, never hidden ones, never the app's own data behind a link.
  for (const path of ['..', 'assets/../..', '/etc', 'assets//icons', 'assets/.secret', '.']) {
    assert.equal((await fx.call(`${base}/entries?path=${encodeURIComponent(path)}`, { as: fx.alice })).status, 400, path)
  }
  assert.equal((await fx.call(`${base}/entries?path=nothing`, { as: fx.alice })).body.error.code, 'LIBRARY_ENTRY_NOT_FOUND')
  assert.equal((await fx.call(`${base}/entries?path=README.md`, { as: fx.alice })).status, 404)
  assert.equal((await fx.call(`${base}/content?path=assets&preview=1`, { as: fx.alice })).status, 404)
  assert.equal((await fx.call(`${base}/entries?path=app-data`, { as: fx.alice })).body.error.code, 'LIBRARY_PATH_PRIVATE')
  assert.equal((await fx.call(`/api/library/${noteItem.id}/content?path=README.md&preview=1`, { as: fx.alice })).status, 404)
  assert.equal((await fx.call(`/api/library/${noteItem.id}/entries`, { as: fx.alice })).status, 404)

  // A Markdown file inside opens editable and saves over the original.
  const markdown = (await fx.call(`${entry('assets/notes (draft).md')}&preview=1`, { as: fx.alice })).body
  assert.equal(markdown.kind, 'markdown')
  assert.equal(markdown.localPath, join(folder, 'assets', 'notes (draft).md'))
  assert.equal(markdown.editable, true)
  assert.equal(markdown.editUrl, entry('assets/notes (draft).md'))
  assert.match(markdown.editUrl, /^\/api\/library\/[a-f0-9-]{36}\/content\?path=[A-Za-z0-9%._~-]+$/)
  const saved = await fx.call(markdown.editUrl, { method: 'PUT', body: { content: '# Final', baseRevision: markdown.revision }, as: fx.alice })
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  assert.equal(await readFile(join(folder, 'assets', 'notes (draft).md'), 'utf8'), '# Final')
  assert.equal((await fx.call(markdown.editUrl, { method: 'PUT', body: { content: '# Stale', baseRevision: markdown.revision }, as: fx.alice })).status, 409)
  assert.equal((await fx.call(markdown.editUrl, { as: fx.alice })).body, '# Final')
  assert.equal((await fx.call(`/api/library/${item.id}`, { as: fx.alice })).body.item.size, null)

  // PDFs stream from the file instead of riding in the JSON, with ranges.
  const pdf = (await fx.call(`${entry('assets/book.pdf')}&preview=1`, { as: fx.alice })).body
  assert.equal(pdf.kind, 'pdf')
  assert.equal(pdf.dataUrl, undefined)
  assert.equal(pdf.mediaUrl, `${entry('assets/book.pdf')}&media=1`)
  const streamed = await fx.call(pdf.mediaUrl, { as: fx.alice })
  assert.equal(streamed.headers.get('content-type'), 'application/pdf')
  assert.match(streamed.body, /^%PDF-1\.4/)
  const range = await fx.call(pdf.mediaUrl, { as: fx.alice, headers: { Range: 'bytes=0-3' } })
  assert.equal(range.status, 206)
  assert.equal(range.body, '%PDF')
  assert.equal((await fx.call(`${entry('README.md')}&media=1`, { as: fx.alice })).status, 415)

  // Past the old 20 MB limit: a long log previews (truncated) and downloads whole.
  const log = (await fx.call(`${entry('assets/server.log')}&preview=1`, { as: fx.alice })).body
  assert.equal(log.kind, 'text')
  assert.equal(log.truncated, true)
  assert.equal(log.editable, undefined)
  const download = await fx.call(entry('assets/server.log'), { as: fx.alice })
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-length'), String(21 * 1024 * 1024))
  assert.equal(download.body.length, 21 * 1024 * 1024)
})

test('the migration files earlier outputs under the day their task finished, Build tasks as build', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-library-migrate-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'data')
  let db = await openDatabase(dataDir)
  db.exec("DROP TABLE library_items; DELETE FROM schema_migrations WHERE name = '2026-10-29-library'")
  const now = '2026-10-20T08:00:00.000Z'
  db.prepare("INSERT INTO users (id, display_name, created_at, updated_at) VALUES ('u1', 'U', ?, ?)").run(now, now)
  db.prepare("INSERT INTO conversations (user_id, id, title, created_at, updated_at) VALUES ('u1', 'c1', 't', ?, ?)").run(now, now)
  const snapshot = (artifacts, finishedAt) => JSON.stringify({ status: 'completed', artifacts, ...(finishedAt ? { finishedAt } : {}) })
  const insertRun = db.prepare("INSERT INTO runs (id, user_id, conversation_id, status, created_at, updated_at, idempotency_key, snapshot_json) VALUES (?, 'u1', 'c1', 'completed', ?, ?, ?, ?)")
  insertRun.run('r1', now, '2026-10-20T09:00:00.000Z', 'chat-key', snapshot([{ id: 'a1', name: 'site/index.html', size: 10 }], '2026-10-21T01:00:00.000Z'))
  insertRun.run('r2', now, '2026-10-22T09:00:00.000Z', 'voice-123', snapshot([{ id: 'a2', name: 'deck.pptx', size: 20 }]))
  insertRun.run('r3', now, now, 'chat-2', snapshot([]))
  releaseDatabase(dataDir)

  db = await openDatabase(dataDir)
  t.after(() => releaseDatabase(dataDir))
  const rows = db.prepare('SELECT run_id, kind, source, title, artifact_name, artifact_id, size, created_at FROM library_items ORDER BY run_id').all()
  assert.deepEqual(rows, [
    { run_id: 'r1', kind: 'artifact', source: 'chat', title: 'index.html', artifact_name: 'site/index.html', artifact_id: 'a1', size: 10, created_at: '2026-10-21T01:00:00.000Z' },
    { run_id: 'r2', kind: 'artifact', source: 'build', title: 'deck.pptx', artifact_name: 'deck.pptx', artifact_id: 'a2', size: 20, created_at: '2026-10-22T09:00:00.000Z' },
  ])
})
