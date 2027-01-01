import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WebSocket, WebSocketServer } from 'ws'
import { createApplication } from '../server/app.js'

const password = 'correct-horse-password'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const until = async (check, ms = 8000) => { for (let waited = 0; waited < ms && !check(); waited += 25) await pause(25) }

// Seeduplex stand-in: after a few audio frames, the user "asks" for a page and the model calls start_task.
async function fakeSeeduplex() {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(resolve => server.once('listening', resolve))
  const seen = { events: [] }
  server.on('connection', socket => {
    let frames = 0
    socket.on('message', raw => {
      const event = JSON.parse(raw.toString())
      seen.events.push(event)
      if (event.type === 'session.create') socket.send(JSON.stringify({ type: 'session.created', session: { id: 'd1' } }))
      if (event.type === 'input_audio_buffer.append' && ++frames === 5) {
        socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', text: '帮我做一个网页。' }))
        socket.send(JSON.stringify({ type: 'response.function_call_arguments.done', items: [{ call_id: 'call_1', name: 'start_task', arguments: JSON.stringify({ prompt: '做一个咖啡馆网页' }) }] }))
      }
    })
  })
  return { server, seen, url: `ws://127.0.0.1:${server.address().port}` }
}

test('desktop Build voice: the cloud speaks, the task runs on the Mac and stays in local history', async t => {
  const upstream = await fakeSeeduplex()
  const cloudRoot = await realpath(await mkdtemp(join(tmpdir(), 'voice-cloud-')))
  const cloudRuns = []
  const cloudRuntime = { check: async () => ({ available: true }), start: async (ctx) => { cloudRuns.push(ctx.prompt); return { completion: Promise.resolve({ content: 'cloud ran it' }), cancel: async () => {} } } }
  const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model', completion: async () => Response.json({ choices: [{ message: { content: '做好了，一个咖啡馆网页。' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) }
  const cloud = await createApplication({ mysql: await testMysql(), root: cloudRoot, dataDir: join(cloudRoot, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { adminEmails: ['owner@example.com'], allowGuests: false }, voice: { apiKey: 'k', url: upstream.url, voice: 'v' } }, { runtime: cloudRuntime, provider, connectVoiceUpstream: () => new WebSocket(upstream.url) })
  const cloudBase = await cloud.listen(0)
  t.after(async () => { await cloud.close(); upstream.server.close(); await rm(cloudRoot, { recursive: true, force: true }) })
  const post = (path, body) => fetch(`${cloudBase}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.json())
  await post('/api/auth/register', { email: 'owner@example.com', password })
  const { token, user } = await post('/api/client/login', { email: 'owner@example.com', password })

  // The desktop's agent writes the page into its local output folder.
  const localRuns = []
  const localModes = []
  const localRuntime = { check: async () => ({ available: true }), async start(ctx) { localRuns.push(ctx.prompt); localModes.push(ctx.permissionMode); await writeFile(join(ctx.outputDir, 'index.html'), '<title>cafe</title>'); return { completion: Promise.resolve({ content: '做好了。' }), cancel: async () => {} } } }
  const localRoot = await realpath(await mkdtemp(join(tmpdir(), 'voice-desktop-')))
  const local = await createApplication({ root: localRoot, dataDir: join(localRoot, 'data'), host: '127.0.0.1', port: 0, model: { model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 2, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { allowGuests: false }, cloud: { url: cloudBase, token } }, { runtime: localRuntime })
  const localBase = await local.listen(0)
  t.after(async () => { await local.close(); await rm(localRoot, { recursive: true, force: true }) })
  const cookie = `neohub_session=${local.desktopSession(user)}`

  const socket = new WebSocket(`${localBase.replace('http', 'ws')}/api/lab/voice`, { headers: { Cookie: cookie, Origin: localBase } })
  const events = []
  socket.on('message', (data, isBinary) => { if (!isBinary) events.push(JSON.parse(data.toString())) })
  await new Promise(resolve => socket.once('open', resolve))
  await until(() => events.some(event => event.type === 'ready'))
  const { conversationId } = events.find(event => event.type === 'ready')
  socket.send(Buffer.alloc(640 * 6, 1))
  await until(() => events.some(event => event.type === 'task.done'), 15_000)

  const done = events.find(event => event.type === 'task.done')
  assert.equal(done?.status, 'completed', JSON.stringify(events.map(event => event.type)))
  assert.deepEqual(done.files.map(file => file.name), ['index.html'])
  assert.deepEqual(localRuns, ['做一个咖啡馆网页'], 'the task ran on the Mac')
  assert.deepEqual(localModes, ['auto'], 'voice cannot show approval cards, so only risky commands wait')
  assert.deepEqual(cloudRuns, [], '…not in the cloud')
  assert.ok(!events.some(event => String(event.type).startsWith('bridge.')), 'bridge traffic never reaches the window')
  // The spoken request and the task are local history, and the file previews from the local server.
  const runs = await fetch(`${localBase}/api/conversations/${conversationId}/runs`, { headers: { Cookie: cookie } }).then(response => response.json())
  assert.deepEqual((runs.runs || runs).map(run => run.prompt), ['帮我做一个网页。', '做一个咖啡馆网页'])
  const preview = await fetch(`${localBase}${done.files[0].previewUrl}`, { headers: { Cookie: cookie } })
  assert.equal(preview.status, 200)
  await until(() => upstream.seen.events.some(event => event.type === 'speech_text_buffer.commit'))
  assert.match(upstream.seen.events.find(event => event.type === 'speech_text_buffer.commit').text, /咖啡馆/, 'the cloud announces the result')
  socket.close()
})
