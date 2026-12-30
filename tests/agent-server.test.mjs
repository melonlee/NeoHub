import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, mkdir, symlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { get as httpGet } from 'node:http'
import { createApplication } from '../server/app.js'
import { createRunStore } from '../server/run-store.js'
import { archiveArtifacts, prepareRunFiles } from '../server/files.js'

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function fixture(t, runtime) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-server-test-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'real-model-secret' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000 }
  const provider = {
    models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }),
    resolveModel: async (value) => { assert.ok(!value || value === 'test-model'); return 'test-model' },
    completion: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { headers: { 'content-type': 'application/json' } }),
  }
  const app = await createApplication(config, { runtime, provider })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const session = async () => {
    const response = await fetch(`${base}/api/runs`)
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie').split(';')[0]
  }
  const cookie = await session()
  const request = (path, { method = 'GET', body, as = cookie, ...options } = {}) => fetch(`${base}${path}`, {
    method, headers: { Cookie: as, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...options,
  })
  const create = (overrides = {}) => request('/api/runs', { method: 'POST', body: { conversationId: 'conversation-a', prompt: 'Analyze this file', model: 'test-model', idempotencyKey: randomUUID(), ...overrides } })
  async function finished(id) {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      const response = await request(`/api/runs/${id}`)
      const run = await response.json()
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
      await pause(20)
    }
    throw new Error('Task did not finish')
  }
  return { app, root, config, base, cookie, session, request, create, finished }
}

function successfulRuntime(onStart) {
  let starts = 0
  return {
    starts: () => starts,
    check: async () => ({ available: true, sandbox: 'test-fixture' }),
    async start(ctx) {
      starts += 1
      const completion = (async () => {
        await onStart?.(ctx)
        await ctx.emit('tool.started', { id: 'read-1', name: 'Read', input: { file_path: 'uploads/data.csv' } })
        await ctx.emit('tool.completed', { id: 'read-1', name: 'Read', output: 'Read 2 rows', isError: false })
        await ctx.emit('message.delta', { text: 'Analysis complete.' })
        await writeFile(join(ctx.outputDir, 'report.txt'), 'Total: 42')
        return { content: 'Analysis complete.', sessionId: 'runtime-session-a' }
      })()
      return { completion, async cancel() {}, respondApproval() {} }
    },
  }
}

test('production static PDF responses render inline with the correct MIME type', async t => {
  const fx = await fixture(t, successfulRuntime())
  const directory = join(fx.root, 'dist', 'media', 'examples', 'slides')
  await mkdir(directory, { recursive: true })
  const pdf = Buffer.from('%PDF-1.4\n% Document preview fixture\n%%EOF')
  await writeFile(join(directory, 'deck.pdf'), pdf)
  const response = await fx.request('/media/examples/slides/deck.pdf')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('content-disposition'), null)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf)
})

test('opaque origins are denied access to static assets and APIs', async t => {
  const fx = await fixture(t, successfulRuntime())
  const directory = join(fx.root, 'dist', 'fixtures', 'vendor')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'demo.css'), 'body { color: black }')
  const headers = { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }
  const asset = await fx.request('/fixtures/vendor/demo.css', { headers })
  assert.equal(asset.status, 403)
  assert.equal((await fx.request('/api/skills', { headers })).status, 403)
  assert.equal((await fx.request('/fixtures/..%2findex.html', { headers })).status, 403)
  assert.equal((await fx.request('/fixtures/vendor/missing.css', { headers })).status, 403)
  assert.equal((await fx.request('/fixtures/vendor/demo.css', { method: 'POST', headers })).status, 403)
  const forgedHostStatus = await new Promise((resolve, reject) => {
    httpGet(`${fx.base}/fixtures/vendor/demo.css`, { headers: { ...headers, Host: 'attacker.example' } }, response => {
      response.resume(); resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(forgedHostStatus, 403)
})

test('one account can keep only one task running, and another account still can start one', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const fx = await fixture(t, {
    check: async () => ({ available: true, sandbox: 'test-fixture' }),
    async start() {
      return { completion: gate.then(() => ({ content: 'done' })), async cancel() { release() } }
    },
  })
  const key = randomUUID()
  const first = await fx.create({ conversationId: 'chat-1', prompt: 'first task', idempotencyKey: key })
  assert.equal(first.status, 201)
  const firstRun = await first.json()
  const replay = await fx.create({ conversationId: 'chat-1', prompt: 'first task', idempotencyKey: key })
  assert.equal(replay.status, 201)
  assert.equal((await replay.json()).id, firstRun.id)
  const sameChat = await fx.create({ conversationId: 'chat-1', prompt: 'another prompt' })
  assert.equal(sameChat.status, 409)
  assert.equal((await sameChat.json()).error.code, 'CONVERSATION_BUSY')
  const second = await fx.create({ conversationId: 'chat-2', prompt: 'second task' })
  assert.equal(second.status, 429)
  assert.equal((await second.json()).error.code, 'USER_RUN_CAPACITY')
  const other = await fx.session()
  assert.notEqual(other, fx.cookie)
  const theirs = await fx.request('/api/runs', { method: 'POST', as: other, body: { conversationId: 'chat-other', prompt: 'other account', model: 'test-model', idempotencyKey: randomUUID() } })
  assert.equal(theirs.status, 201)
  release()
  assert.equal((await fx.finished(firstRun.id)).status, 'completed')
  const third = await fx.create({ conversationId: 'chat-3', prompt: 'after the first finished' })
  assert.equal(third.status, 201)
})

test('persists task events, replays by cursor, archives files and enforces owner on every route', async (t) => {
  let context
  const runtime = successfulRuntime((ctx) => { context = ctx })
  const fx = await fixture(t, runtime)
  const response = await fx.create({ files: [{ name: 'data.csv', contentBase64: Buffer.from('value\n42').toString('base64') }], userId: 'attacker', cwd: '/tmp' })
  assert.equal(response.status, 201)
  const created = await response.json()
  const run = await fx.finished(created.id)
  assert.equal(run.status, 'completed', run.error)
  assert.equal(run.content, 'Analysis complete.')
  assert.equal(run.artifacts.length, 1)
  assert.equal('userId' in run, false)
  assert.equal('events' in run, false)
  assert.ok(!context.gatewayToken.includes('real-model-secret'))
  assert.ok(context.workspaceDir.startsWith(fx.config.dataDir))
  assert.ok(context.prompt.includes('data.csv'))
  const file = await fx.request(run.artifacts[0].downloadUrl)
  assert.equal(await file.text(), 'Total: 42')
  assert.match(file.headers.get('content-disposition'), /^attachment;/)
  const preview = await fx.request(`${run.artifacts[0].downloadUrl}?preview=1`)
  assert.match(preview.headers.get('content-type'), /application\/json/)
  assert.equal((await preview.json()).text, 'Total: 42')
  const stream = await fx.request(`/api/runs/${run.id}/events?after=2`)
  const events = (await stream.text()).split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
  assert.equal(events[0].seq, 3)
  assert.equal(events.at(-1).type, 'run.completed')
  assert.equal(events.at(-1).seq, run.lastSeq)
  const other = await fx.session()
  for (const [path, method] of [[`/api/runs/${run.id}`, 'GET'], [`/api/runs/${run.id}/events`, 'GET'], [`/api/runs/${run.id}/cancel`, 'POST'], [`/api/runs/${run.id}/approvals/approval-id`, 'POST'], [run.artifacts[0].downloadUrl, 'GET']]) {
    assert.equal((await fx.request(path, { method, as: other })).status, 404)
  }
  const listed = await (await fx.request('/api/runs', { as: other })).json()
  assert.equal((await fx.request(`${run.artifacts[0].downloadUrl}?preview=1`, { as: other })).status, 404)
  assert.deepEqual(listed.runs, [])
  assert.equal(runtime.starts(), 1)
})

test('concurrent idempotent creates execute only once and reject changed payloads', async (t) => {
  const runtime = successfulRuntime()
  const fx = await fixture(t, runtime)
  const idempotencyKey = randomUUID()
  const responses = await Promise.all([fx.create({ idempotencyKey }), fx.create({ idempotencyKey })])
  const runs = await Promise.all(responses.map((response) => response.json()))
  assert.equal(runs[0].id, runs[1].id)
  await fx.finished(runs[0].id)
  assert.equal(runtime.starts(), 1)
  assert.equal((await fx.create({ idempotencyKey, prompt: 'Different request' })).status, 409)
})

test('completed writes publish files during execution and replace changed versions without duplicate cards', async t => {
  let continueRun, fileReady
  const ready = new Promise(resolve => { fileReady = resolve })
  const resume = new Promise(resolve => { continueRun = resolve })
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      const completion = (async () => {
        await writeFile(join(ctx.outputDir, 'live.txt'), 'first version')
        await ctx.emit('tool.completed', { id: 'write-live', name: 'Write', output: 'done' })
        fileReady()
        await resume
        await writeFile(join(ctx.outputDir, 'live.txt'), 'final version')
        await ctx.emit('tool.completed', { id: 'edit-live', name: 'Edit', output: 'done' })
        return { content: 'Done' }
      })()
      return { completion, cancel: async () => continueRun() }
    },
  }
  const fx = await fixture(t, runtime)
  t.after(() => continueRun())
  const created = await (await fx.create()).json()
  await ready
  const partial = await (await fx.request(`/api/runs/${created.id}`)).json()
  assert.equal(partial.status, 'running')
  assert.equal(partial.artifacts.length, 1)
  assert.equal(await (await fx.request(partial.artifacts[0].downloadUrl)).text(), 'first version')
  continueRun()
  const done = await fx.finished(created.id)
  assert.equal(done.status, 'completed', done.error)
  assert.equal(done.artifacts.length, 1)
  assert.equal(await (await fx.request(done.artifacts[0].downloadUrl)).text(), 'final version')
})

test('cancels a task waiting for approval and revokes its model token', async (t) => {
  let context
  let rejectCompletion
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      context = ctx
      const completion = new Promise((resolve, reject) => { rejectCompletion = reject })
      await ctx.emit('approval.required', { id: 'a1', toolName: 'Bash', input: { command: 'sleep 60' } })
      return { completion, async cancel() { rejectCompletion(new DOMException('Cancelled', 'AbortError')) }, respondApproval() {} }
    },
  }
  const fx = await fixture(t, runtime)
  const run = await (await fx.create()).json()
  const approvalDeadline = Date.now() + 10_000
  while (!context && Date.now() < approvalDeadline) await pause(20)
  assert.ok(context, 'Worker must start before approval cancellation is tested')
  const concurrent = await fx.create()
  assert.equal(concurrent.status, 409)
  assert.equal((await fx.request(`/api/runs/${run.id}/cancel`, { method: 'POST' })).status, 202)
  assert.equal((await fx.finished(run.id)).status, 'cancelled')
  const denied = await fetch(`${context.gatewayUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${context.gatewayToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }] }) })
  assert.equal(denied.status, 401)
})

test('rejects invalid attachments, forged cookies, cross-site requests and unavailable runtime', async (t) => {
  const fx = await fixture(t, { check: async () => ({ available: false, reason: 'Run npm run agent:setup' }) })
  assert.equal((await fx.create({ files: [{ name: '../escape', contentBase64: 'eA==' }] })).status, 400)
  assert.equal((await fx.create({ files: [{ name: 'data.csv', contentBase64: 'not-base64' }] })).status, 400)
  const unavailable = await fx.create()
  assert.equal(unavailable.status, 503)
  assert.equal((await unavailable.json()).error.code, 'RUNTIME_UNAVAILABLE')
  const response = await fetch(`${fx.base}/api/runs`, { headers: { Origin: 'https://evil.example', Cookie: fx.cookie } })
  assert.equal(response.status, 403)
  const forged = await fx.request('/api/runs', { as: `${fx.cookie}forged` })
  assert.ok(forged.headers.get('set-cookie'))
})

test('next turn resumes only the authenticated owner’s conversation session', async (t) => {
  const contexts = []
  const fx = await fixture(t, successfulRuntime((ctx) => contexts.push(ctx)))
  const first = await (await fx.create()).json()
  await fx.finished(first.id)
  const second = await (await fx.create({ prompt: 'Continue' })).json()
  await fx.finished(second.id)
  assert.equal(contexts[0].resumeSessionId, undefined)
  assert.equal(contexts[1].resumeSessionId, 'runtime-session-a')
  assert.equal(contexts[0].workspaceDir, contexts[1].workspaceDir)
  assert.notEqual(contexts[0].tmpDir, contexts[1].tmpDir)
})

test('host upload and artifact operations reject agent-planted directory symlinks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-path-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const data = join(root, 'data')
  const workspace = join(data, 'workspace')
  const sessionRoot = join(data, 'session')
  const outside = join(root, 'private')
  for (const path of [workspace, sessionRoot, outside]) await mkdir(path, { recursive: true })
  await writeFile(join(outside, 'secret.txt'), 'private')
  await symlink(outside, join(workspace, 'uploads'))
  const run = { id: randomUUID(), userId: randomUUID() }
  await assert.rejects(() => prepareRunFiles({ root: sessionRoot, workspaceDir: workspace }, run, [{ name: 'in.csv', content: Buffer.from('x') }]), (error) => error.code === 'UNSAFE_PATH')
  await symlink(outside, join(workspace, 'outputs'))
  await assert.rejects(() => archiveArtifacts(data, run, join(workspace, 'outputs'), workspace), (error) => error.code === 'UNSAFE_PATH')
  assert.equal(await readFile(join(outside, 'secret.txt'), 'utf8'), 'private')
})

test('event store recovers a missing final newline and marks interrupted tasks without replaying them', async (t) => {
  const data = await mkdtemp(join(tmpdir(), 'fantasy-recovery-test-'))
  t.after(() => rm(data, { recursive: true, force: true }))
  const run = { id: randomUUID(), userId: 'owner', conversationId: 'chat', prompt: 'hello', model: 'm', files: [], idempotencyKey: 'one', requestHash: 'hash', createdAt: new Date().toISOString(), status: 'queued', content: '', tools: [], artifacts: [], approvals: [], timeline: [], lastSeq: 0 }
  await mkdir(join(data, 'runs'), { recursive: true })
  await writeFile(join(data, 'runs', `${run.id}.json`), JSON.stringify(run))
  const path = join(data, 'runs', `${run.id}.jsonl`)
  await writeFile(path, [
    { seq: 1, runId: run.id, type: 'run.started', timestamp: run.createdAt, data: {} },
    { seq: 2, runId: run.id, type: 'message.delta', timestamp: run.createdAt, data: { text: 'partial' } },
  ].map(event => JSON.stringify(event)).join('\n'))
  let store = await createRunStore(data)
  assert.equal(store.get('owner', run.id).status, 'failed')
  assert.equal(store.get('owner', run.id).content, 'partial')
  await store.close()
  store = await createRunStore(data)
  assert.equal(store.get('owner', run.id).lastSeq, 3)
  assert.equal(store.get('owner', run.id).status, 'failed')
  await store.close()
})

test('a failed model response cannot become a successful task after a tool result', async t => {
  let toolExecutions = 0
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      return {
        completion: (async () => {
          toolExecutions++
          await ctx.emit('tool.started', { id: 'once', name: 'Write', input: { file_path: 'report.txt' } })
          await ctx.emit('tool.completed', { id: 'once', name: 'Write', output: 'done', isError: false })
          // Fixture provider returns JSON content without a finish marker.
          // Simulate CCB swallowing the model protocol failure after tool_result.
          try {
            const response = await fetch(`${ctx.gatewayUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${ctx.gatewayToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'continue' }] }) })
            await response.text()
          } catch { /* emulate engine's premature success */ }
          return { content: 'engine thinks this completed', sessionId: 'invalid-final-session' }
        })(),
        async cancel() {}, respondApproval() {},
      }
    },
  }
  const fx = await fixture(t, runtime)
  const created = await (await fx.create()).json()
  const run = await fx.finished(created.id)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /模型响应.*中断/)
  assert.equal(toolExecutions, 1)
  const persisted = (await (await fx.request(`/api/runs/${run.id}/events`)).text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.ok(persisted.some(event => event.type === 'model.request.failed' && event.data.code === 'MODEL_STREAM_INCOMPLETE'))
  assert.ok(!persisted.some(event => event.type === 'run.completed'))
})

test('failed runtime preserves generated artifacts while retaining failure and owner access', async t => {
  let cleanups = 0
  const fx = await fixture(t, {
    check: async () => ({ available: true }),
    async start(ctx) {
      const completion = (async () => {
        await writeFile(join(ctx.outputDir, 'snake.html'), '<!doctype html><title>Snake</title>')
        throw Object.assign(new Error('Model service busy'), { code: 'MODEL_SERVICE_BUSY' })
      })()
      return { completion, async cancel() { cleanups++ }, respondApproval() {} }
    },
  })
  const created = await (await fx.create()).json()
  const run = await fx.finished(created.id)
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'Model service busy')
  assert.equal(cleanups, 1)
  assert.equal(run.artifacts.length, 1)
  assert.equal(await (await fx.request(run.artifacts[0].downloadUrl)).text(), '<!doctype html><title>Snake</title>')
  assert.equal((await fx.request(run.artifacts[0].downloadUrl, { as: await fx.session() })).status, 404)
  const stream = await fx.request(`/api/runs/${run.id}/events`)
  const events = (await stream.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.equal(events.at(-2).type, 'artifact.created')
  assert.equal(events.at(-1).type, 'run.failed')
})

test('archive failure retains the original runtime error', async t => {
  const fx = await fixture(t, {
    check: async () => ({ available: true }),
    async start(ctx) {
      const completion = (async () => {
        await rm(ctx.outputDir, { recursive: true })
        await symlink(ctx.homeDir, ctx.outputDir)
        throw new Error('original execution failure')
      })()
      return { completion, async cancel() {}, respondApproval() {} }
    },
  })
  const run = await fx.finished((await (await fx.create()).json()).id)
  assert.equal(run.status, 'failed')
  assert.equal(run.error, 'original execution failure')
  assert.deepEqual(run.artifacts, [])
})
