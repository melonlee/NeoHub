import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WebSocket, WebSocketServer } from 'ws'
import { createApplication } from '../server/app.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const password = 'correct-horse-password'
const until = async (check, ms = 4000) => { for (let waited = 0; waited < ms && !check(); waited += 25) await pause(25) }

const ANSWER_TURN = [
  { type: 'conversation.item.input_audio_transcription.started' },
  { type: 'conversation.item.input_audio_transcription.delta', delta: '你好' },
  { type: 'conversation.item.input_audio_transcription.completed', text: '你好。' },
  { type: 'response.output_text.delta', delta: '你好，' },
  { type: 'response.output_text.delta', delta: '我在。' },
  { type: 'response.output_text.done' },
  { type: 'response.output_audio.started' },
  { type: 'response.output_audio.delta', delta: Buffer.alloc(4800, 7).toString('base64') },
  { type: 'response.output_audio.done' },
  { type: 'response.done', response: { usage: { total_tokens: 1000 } } },
]
const TASK_TURN = [
  { type: 'conversation.item.input_audio_transcription.started' },
  { type: 'conversation.item.input_audio_transcription.completed', text: '帮我做一个咖啡馆网页。' },
  { type: 'response.function_call_arguments.done', items: [{ id: 'item_1', type: 'function_call', call_id: 'call_1', name: 'start_task', arguments: JSON.stringify({ prompt: '做一个海边咖啡馆的单页网站' }) }] },
]

/** A stand-in for Seeduplex that records what it receives and plays one scripted turn. */
async function fakeSeeduplex(script) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(resolve => server.once('listening', resolve))
  const seen = { creates: [], appends: [], firstAppendAt: 0, other: [], events: [], socket: null }
  server.on('connection', socket => {
    seen.socket = socket
    socket.on('message', raw => {
      const event = JSON.parse(raw.toString())
      if (event.type === 'session.create') { seen.creates.push(event); socket.send(JSON.stringify({ type: 'session.created', session: { id: 'dialog-1' } })); return }
      if (event.type === 'input_audio_buffer.append') {
        seen.firstAppendAt ||= Date.now()
        seen.appends.push(Buffer.from(event.audio, 'base64'))
        if (seen.appends.length === 10) for (const value of script) socket.send(JSON.stringify(value))
        return
      }
      seen.other.push(event.type)
      seen.events.push(event)
      if (event.type === 'session.close') socket.send(JSON.stringify({ type: 'session.closed' }))
    })
  })
  return { server, seen, url: `ws://127.0.0.1:${server.address().port}` }
}

// Each Agent task writes one page into its output folder, like a real design run.
const runtime = {
  check: async () => ({ available: true }),
  async start(ctx) {
    await writeFile(join(ctx.outputDir, 'index.html'), `<!doctype html><title>${ctx.prompt.split('\n')[0]}</title>`)
    return { completion: Promise.resolve({ content: '做好了一个海边咖啡馆单页。包含菜单和地图。' }), cancel: async () => {} }
  },
}
// The summary request is recognisable by its system prompt; it reports 340 tokens of usage.
const SUMMARY = '做好了，一个海边咖啡馆单页，带菜单和地图。'
const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model',
  completion: async body => Response.json(/语音播报/.test(body.messages?.[0]?.content) ? { choices: [{ message: { content: SUMMARY } }], usage: { prompt_tokens: 300, completion_tokens: 40 } } : { choices: [{ message: { content: 'done' } }] }) }
const toolCall = (callId, name, args = {}) => ({ type: 'response.function_call_arguments.done', items: [{ call_id: callId, name, arguments: JSON.stringify(args) }] })

async function fixture(t, { apiKey = 'test-key', script = ANSWER_TURN, voiceTokens = 20_000, plan } = {}) {
  const upstream = await fakeSeeduplex(script)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-voice-')))
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'test', model: 'test-model' }, runtime: { timeoutMs: 5000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000, auth: { adminEmails: ['owner@example.com'], allowGuests: false }, quota: { proWeeklyVoiceTokens: voiceTokens }, voice: { apiKey, url: upstream.url, voice: 'test-voice' } }
  config.mysql = await testMysql()
  const app = await createApplication(config, { runtime, provider, connectVoiceUpstream: () => new WebSocket(upstream.url) })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); upstream.server.close(); await rm(root, { recursive: true, force: true }) })
  const call = async (path, { method = 'GET', body, cookie } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, body: await response.json().catch(() => null), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const owner = (await call('/api/auth/register', { method: 'POST', body: { email: 'owner@example.com', password } })).cookie
  let cookie = owner
  if (plan === 'free') {
    // The operator mints a free invite for a second, non-Pro account.
    const db = (await import('../server/database.js'))
    const handle = await db.openDatabase(config.dataDir)
    const [invite] = (await call('/api/admin/invites', { method: 'POST', body: { count: 1 }, cookie: owner })).body.invites
    handle.prepare("UPDATE invite_codes SET plan = 'free' WHERE code = ?").run(invite.code)
    cookie = (await call('/api/auth/register', { method: 'POST', body: { email: 'free@example.com', password, inviteCode: invite.code } })).cookie
  }
  const connect = (headers = { Cookie: cookie }) => new WebSocket(`${base.replace('http', 'ws')}/api/lab/voice`, { headers: { Origin: base, ...headers } })
  const session = () => {
    const socket = connect()
    const events = [], audio = []
    socket.on('message', (data, isBinary) => { if (isBinary) audio.push(data); else events.push(JSON.parse(data.toString())) })
    return { socket, events, audio, opened: new Promise(resolve => socket.once('open', resolve)) }
  }
  return { base, cookie, call, connect, session, upstream }
}

const refusal = socket => new Promise(resolve => socket.once('unexpected-response', (_req, res) => resolve(res.statusCode)))

test('the voice socket relays audio at real-time pace, maps events and charges the voice allowance', async t => {
  const fx = await fixture(t)
  const { socket, events, audio, opened } = fx.session()
  await opened
  await until(() => events.some(event => event.type === 'ready'))
  const ready = events.find(event => event.type === 'ready')
  assert.match(ready.conversationId, /^voice-/)
  assert.deepEqual(ready.voice, { limit: 20_000, used: 0, remaining: 20_000, resetsAt: ready.voice.resetsAt })
  const create = fx.upstream.seen.creates[0].session
  assert.equal(create.audio.output.voice, 'test-voice')
  assert.deepEqual(create.tools.map(tool => tool.name), ['start_task', 'task_status', 'cancel_task', 'open_file', 'close_file'])

  socket.send(Buffer.alloc(640 * 3, 1))
  await until(() => events.some(event => event.type === 'turn.done'))
  // Ten frames took about 200 ms of wall time: paced, not a burst.
  assert.ok(Date.now() - fx.upstream.seen.firstAppendAt >= 150)
  assert.ok(fx.upstream.seen.appends.every(frame => frame.length === 640), 'every upstream frame is 20 ms')
  // Silence keeps the stream alive until the microphone has audio; then exactly its three frames go up.
  assert.equal(fx.upstream.seen.appends.filter(frame => frame[0] === 1).length, 3, 'microphone audio is forwarded frame by frame')
  assert.deepEqual(events.filter(event => event.type !== 'ready').map(event => event.type),
    ['user.start', 'user.partial', 'user.final', 'reply.delta', 'reply.delta', 'reply.done', 'audio.start', 'audio.done', 'turn.done'])
  assert.equal(Buffer.concat(audio).length, 4800, 'reply audio arrives as binary PCM')
  assert.deepEqual(events.find(event => event.type === 'turn.done').voice, { limit: 20_000, used: 1000, remaining: 19_000 })

  const usage = (await fx.call('/api/account/usage', { cookie: fx.cookie })).body
  assert.equal(usage.voice.used, 1000, 'voice turns use the voice allowance')
  assert.equal(usage.weekly.used, 0, '…not the model allowance')

  // The spoken exchange is kept as a conversation in the workspace.
  const conversation = (await fx.call(`/api/conversations/${ready.conversationId}/runs`, { cookie: fx.cookie })).body
  const turn = (conversation.runs || conversation).find(run => run.prompt === '你好。')
  assert.equal(turn?.content, '你好，我在。')

  socket.send(JSON.stringify({ type: 'mute' }))
  socket.send(JSON.stringify({ type: 'cancel' }))
  await until(() => fx.upstream.seen.other.includes('response.cancel'))
  assert.ok(fx.upstream.seen.other.includes('input_audio_mute.commit'))
  socket.send(JSON.stringify({ type: 'close' }))
  await new Promise(resolve => socket.once('close', resolve))
  await until(() => fx.upstream.seen.other.includes('session.close'))
  assert.ok(fx.upstream.seen.other.includes('session.close'), 'Seeduplex gets a graceful session.close')
})

test('a spoken request becomes an Agent task: the tool result goes back, files arrive and completion is announced', async t => {
  const fx = await fixture(t, { script: TASK_TURN })
  const { socket, events, opened } = fx.session()
  await opened
  await until(() => events.some(event => event.type === 'ready'))
  const { conversationId } = events.find(event => event.type === 'ready')
  await until(() => events.some(event => event.type === 'task.done'), 10_000)

  const reply = fx.upstream.seen.events.find(event => event.type === 'conversation.item.create')
  assert.equal(reply.items[0].call_id, 'call_1', 'the tool result answers the same call')
  assert.equal(reply.items[0].role, 'tool')
  assert.match(reply.items[0].content[0].text, /任务已经开始/)
  const started = events.find(event => event.type === 'task.started')
  assert.equal(started.prompt, '做一个海边咖啡馆的单页网站')
  const done = events.find(event => event.type === 'task.done')
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.files.map(file => file.name), ['index.html'])
  assert.match(done.files[0].previewUrl, /^\/api\/runs\/[a-f0-9-]+\/artifacts\/[^/]+\?preview=1$/)
  await until(() => fx.upstream.seen.events.some(event => event.type === 'speech_text_buffer.commit'))
  const announcement = fx.upstream.seen.events.find(event => event.type === 'speech_text_buffer.commit')
  assert.equal(announcement.text, `${SUMMARY}要打开看看吗？`, 'a short spoken summary is read, not the Markdown reply')
  assert.equal(done.summary, SUMMARY)
  const usage = (await fx.call('/api/account/usage', { cookie: fx.cookie })).body
  assert.equal(usage.weekly.used, 340, 'the summary is charged to the weekly model allowance')
  await until(() => events.some(event => event.type === 'announce'))
  assert.equal(events.find(event => event.type === 'announce').text, announcement.text, 'the caption matches what is said')

  // History: the spoken request first, then the Agent task, in one conversation.
  const runs = (await fx.call(`/api/conversations/${conversationId}/runs`, { cookie: fx.cookie })).body
  const list = runs.runs || runs
  assert.deepEqual(list.map(run => [run.prompt, run.status]), [['帮我做一个咖啡馆网页。', 'completed'], ['做一个海边咖啡馆的单页网站', 'completed']])
  // Build outputs are filed in the library as Build's.
  assert.deepEqual((await fx.call('/api/library', { cookie: fx.cookie })).body.items.map(item => [item.title, item.source]), [['index.html', 'build']])

  // "Open it" projects the main file; "what did you make" gets the result; "close it" dismisses.
  const replies = () => fx.upstream.seen.events.filter(event => event.type === 'conversation.item.create').map(event => event.items[0])
  fx.upstream.seen.socket.send(JSON.stringify(toolCall('call_2', 'open_file')))
  await until(() => events.some(event => event.type === 'projection.open'))
  assert.equal(events.find(event => event.type === 'projection.open').file.name, 'index.html')
  fx.upstream.seen.socket.send(JSON.stringify(toolCall('call_3', 'task_status')))
  await until(() => replies().some(item => item.call_id === 'call_3'))
  assert.match(replies().find(item => item.call_id === 'call_3').content[0].text, /海边咖啡馆单页/, 'the assistant can answer questions about the result')
  fx.upstream.seen.socket.send(JSON.stringify(toolCall('call_4', 'close_file')))
  await until(() => events.some(event => event.type === 'projection.close'))
  fx.upstream.seen.socket.send(JSON.stringify(toolCall('call_5', 'close_file')))
  await until(() => replies().some(item => item.call_id === 'call_5'))
  assert.match(replies().find(item => item.call_id === 'call_5').content[0].text, /没有正在投影/)
  socket.close()
})

test('open_file prefers the page and honours a named file', async () => {
  const { pickFile } = await import('../server/voice-lab.js')
  const files = [{ name: 'notes.md' }, { name: 'hero.png' }, { name: 'site/index.html' }]
  assert.equal(pickFile(files).name, 'site/index.html')
  assert.equal(pickFile(files, '图').name, 'site/index.html', 'an unmatched name falls back to the main file')
  assert.equal(pickFile(files, 'HERO').name, 'hero.png')
  assert.equal(pickFile([]), null)
})

test('the voice socket refuses anonymous, duplicate, free-plan and unconfigured sessions', async t => {
  const fx = await fixture(t)
  assert.equal(await refusal(fx.connect({})), 401)
  assert.equal(await refusal(fx.connect({ Cookie: fx.cookie, Origin: 'https://evil.example' })), 403)
  const first = fx.connect()
  await new Promise(resolve => first.once('open', resolve))
  assert.equal(await refusal(fx.connect()), 429, 'one lab session per account')
  first.close()

  const free = await fixture(t, { plan: 'free' })
  assert.equal(await refusal(free.connect()), 402, 'lab voice is a Pro benefit')
  const spent = await fixture(t, { voiceTokens: 0 })
  assert.equal(await refusal(spent.connect()), 402, 'an exhausted voice allowance blocks new sessions')
  const bare = await fixture(t, { apiKey: '' })
  assert.equal(await refusal(bare.connect()), 503)
})

test('Build attaches a reviewed group excerpt to file tasks only', async t => {
  const fx = await fixture(t, { script: TASK_TURN })
  const { socket, events, opened } = fx.session()
  await opened
  socket.send(JSON.stringify({ type: 'task.excerpt', text: 'private gallery guideline' }))
  await until(() => events.some(e => e.type === 'task.done'), 10000)
  assert.match(events.find(e => e.type === 'task.started').prompt, /private gallery guideline/)
  assert.doesNotMatch(JSON.stringify(fx.upstream.seen.creates), /private gallery guideline/)
  assert.doesNotMatch(JSON.stringify(fx.upstream.seen.events), /private gallery guideline/)
  socket.close()
})
