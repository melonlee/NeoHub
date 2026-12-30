import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyTimelineEvent } from '../src/lib/runTimeline.js'
import { applyRunEvent } from '../src/lib/agentClient.js'
import { createRunStore } from '../server/run-store.js'

const event = (seq, type, data = {}) => ({ seq, runId: 'run-1', type, timestamp: `2026-10-16T08:00:${String(seq).padStart(2, '0')}.000Z`, data })
const project = (events) => events.reduce(applyTimelineEvent, [])

test('interleaved model, thinking, tool parameters and text preserve first appearance order', () => {
  const events = [
    event(1, 'model.request.started', { id: 'model-call-1', model: 'configured-model', attempt: 1 }),
    event(2, 'thinking.delta', { blockId: 'a:0', text: 'Check ' }),
    event(3, 'thinking.delta', { blockId: 'a:0', text: 'the file.' }),
    event(4, 'thinking.completed', { blockId: 'a:0' }),
    event(5, 'message.delta', { blockId: 'a:1', text: 'Reading it.' }),
    event(6, 'tool.input.delta', { id: 'read-1', name: 'Read', text: '{"path":' }),
    event(7, 'tool.input.delta', { id: 'read-1', text: '"input.txt"}' }),
    event(8, 'model.request.completed', { id: 'model-call-1', durationMs: 70 }),
    event(9, 'tool.started', { id: 'read-1', name: 'Read', input: { path: 'input.txt' } }),
    event(10, 'tool.completed', { id: 'read-1', output: 'hello' }),
    event(11, 'model.request.started', { id: 'model-call-2', model: 'configured-model' }),
    event(12, 'message.delta', { blockId: 'b:0', text: 'The file says hello.' }),
    event(13, 'model.request.completed', { id: 'model-call-2' }),
    event(14, 'run.completed', { content: 'Reading it.The file says hello.' }),
  ]
  const timeline = project(events)
  assert.deepEqual(timeline.map((node) => node.type), ['model', 'thinking', 'text', 'tool', 'model', 'text'])
  assert.equal(timeline[1].text, 'Check the file.')
  assert.equal(timeline[1].startedAt, events[1].timestamp)
  assert.equal(timeline[1].finishedAt, events[3].timestamp)
  assert.equal(timeline[2].finishedAt, events[5].timestamp)
  assert.equal(timeline[3].inputText, '{"path":"input.txt"}')
  assert.deepEqual(timeline[3].input, { path: 'input.txt' })
  assert.equal(timeline[3].output, 'hello')
  assert.equal(timeline[3].startedAt, events[5].timestamp)
  assert.equal(timeline[0].durationMs, 70)
  assert.ok(timeline.every((node) => node.status === 'completed'))
})

test('legacy text is split at tool and model boundaries and terminal result is not duplicated', () => {
  const timeline = project([
    event(1, 'message.delta', { text: 'Let me ' }),
    event(2, 'message.delta', { text: 'check.' }),
    event(3, 'tool.started', { id: 't', name: 'Read' }),
    event(4, 'tool.completed', { id: 't', output: 'data' }),
    event(5, 'message.delta', { text: 'Found data.' }),
    event(6, 'model.request.started', { id: 'm' }),
    event(7, 'model.request.completed', { id: 'm' }),
    event(8, 'message.delta', { text: 'All done.' }),
    event(9, 'run.completed', { content: 'Let me check.Found data.All done.' }),
  ])
  assert.deepEqual(timeline.filter((node) => node.type === 'text').map((node) => node.text), ['Let me check.', 'Found data.', 'All done.'])
  assert.equal(new Set(timeline.map((node) => node.id)).size, timeline.length)
  assert.equal(project([event(1, 'run.completed', { content: 'Legacy final result' })])[0].text, 'Legacy final result')
})

test('model retries remain separate attempts with diagnosis and no raw payloads', () => {
  const timeline = project([
    event(1, 'model.request.started', { id: 'm1', attempt: 1, call: 1, transport: 'streaming' }),
    event(2, 'model.request.failed', { id: 'm1', code: 'MODEL_STREAM_EMPTY', willRetry: true, retryMode: 'nonstreaming', retryDelayMs: 1000, upstream: { status: 200 }, raw: 'private request' }),
    event(3, 'model.request.started', { id: 'm2', attempt: 2, call: 1, transport: 'nonstreaming' }),
    event(4, 'model.request.completed', { id: 'm2', durationMs: 100 }),
    event(5, 'message.delta', { text: 'Recovered' }),
    event(6, 'run.completed'),
  ])
  assert.deepEqual(timeline.map((node) => node.status), ['failed', 'completed', 'completed'])
  assert.equal(timeline[0].willRetry, true)
  assert.equal(timeline[0].retryMode, 'nonstreaming')
  assert.equal(timeline[0].raw, undefined)
  assert.equal(timeline[1].attempt, 2)
})

test('failed tools retain their error while unfinished nodes are interrupted on failure or cancellation', () => {
  for (const terminal of ['run.failed', 'run.cancelled']) {
    const timeline = project([
      event(1, 'tool.started', { id: 'bad', name: 'Bash' }),
      event(2, 'tool.completed', { id: 'bad', isError: true, output: 'Exit 1' }),
      event(3, 'tool.input.delta', { id: 'pending', name: 'Write', text: '{' }),
      event(4, 'model.request.started', { id: 'm' }),
      event(5, 'thinking.delta', { blockId: 'thought', text: 'Still working' }),
      event(6, terminal),
    ])
    assert.deepEqual(timeline.map((node) => node.status), ['failed', 'interrupted', 'interrupted', 'interrupted'])
    assert.equal(timeline[0].output, 'Exit 1')
    assert.equal(timeline[1].finishedAt, event(6).timestamp)
  }
  const completed = project([event(1, 'tool.started', { id: 'pending' }), event(2, 'message.delta', { text: 'Done' }), event(3, 'run.completed')])
  assert.deepEqual(completed.map((node) => node.status), ['interrupted', 'completed'])
})

test('explicit block IDs update in place without mutating an earlier projection', () => {
  const initial = project([event(1, 'thinking.delta', { blockId: 'a', text: 'One' })])
  Object.freeze(initial[0])
  Object.freeze(initial)
  const updated = applyTimelineEvent(initial, event(2, 'thinking.delta', { blockId: 'a', text: ' two' }))
  assert.equal(initial[0].text, 'One')
  assert.equal(updated[0].text, 'One two')
  assert.equal(updated[0].startedAt, initial[0].startedAt)
  assert.equal(updated.length, 1)
  const different = applyTimelineEvent(updated, event(3, 'thinking.delta', { blockId: 'b', text: 'Other block' }))
  assert.equal(different.length, 2)
  assert.equal(different[0].status, 'completed')
})

test('stored history, server snapshots and client replay share one projection and timestamps', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'fantasy-timeline-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = await createRunStore(directory)
  const run = await store.create({ userId: 'owner', conversationId: 'c', prompt: 'test', model: 'configured', files: [] })
  let client = store.public(run)
  const inputs = [
    ['run.started', {}],
    ['model.request.started', { id: 'model-call-1' }],
    ['thinking.delta', { blockId: 'first:0', text: 'Plan' }],
    ['thinking.completed', { blockId: 'first:0' }],
    ['message.delta', { text: 'Reading' }],
    ['tool.started', { id: 't', name: 'Read', input: { path: 'f' } }],
    ['model.request.completed', { id: 'model-call-1' }],
    ['tool.completed', { id: 't', output: 'x' }],
    ['message.delta', { text: 'Done' }],
    ['run.completed', { content: 'ReadingDone' }],
  ]
  for (const [type, data] of inputs) {
    const emitted = await store.emit(run, type, data)
    client = applyRunEvent(client, emitted)
    assert.deepEqual(client.timeline, store.public(run).timeline)
    assert.equal(applyRunEvent(client, emitted), client)
  }
  const reopened = await createRunStore(directory)
  const restored = reopened.public(reopened.get('owner', run.id))
  assert.deepEqual(restored.timeline, client.timeline)
  assert.equal(restored.startedAt, client.startedAt)
  assert.equal(restored.finishedAt, client.finishedAt)
  assert.equal(restored.updatedAt, client.updatedAt)
  assert.equal(restored.events, undefined)
})

test('server restart interrupts persisted active timeline nodes without replaying tools', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'fantasy-timeline-restart-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = await createRunStore(directory)
  const run = await store.create({ userId: 'owner', conversationId: 'c', prompt: 'test', model: 'configured', files: [] })
  await store.emit(run, 'run.started')
  await store.emit(run, 'tool.started', { id: 'write', name: 'Write' })
  const reopened = await createRunStore(directory)
  const restored = reopened.public(reopened.get('owner', run.id))
  assert.equal(restored.status, 'failed')
  assert.equal(restored.timeline.length, 1)
  assert.equal(restored.timeline[0].status, 'interrupted')
})
