import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createModelGateway, createModelProvider } from '../server/model-gateway.js'

async function fixture(t, handler, timeoutMs = 250) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  return createModelProvider({ apiKey: 'fixture-key', baseUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs })
}

test('ongoing model output can exceed the response inactivity timeout', async t => {
  const provider = await fixture(t, async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (let index = 0; index < 12 && !res.destroyed; index++) {
      res.write(`data: ${index}\n\n`)
      await delay(50)
    }
    res.end('data: [DONE]\n\n')
  })
  const response = await provider.completion({ stream: true, messages: [] }, new AbortController().signal)
  const text = await response.text()
  assert.match(text, /data: 11/)
  assert.ok(text.endsWith('data: [DONE]\n\n'))
})

test('a stalled model body times out and closes its upstream connection', async t => {
  let closed
  const connectionClosed = new Promise(resolve => { closed = resolve })
  const provider = await fixture(t, (_req, res) => {
    res.once('close', closed)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: first\n\n')
  })
  const response = await provider.completion({ stream: true, messages: [] }, new AbortController().signal)
  await assert.rejects(response.text(), { name: 'TimeoutError' })
  await connectionClosed
})

test('caller cancellation still closes an actively streaming model response', async t => {
  let closed
  const connectionClosed = new Promise(resolve => { closed = resolve })
  const provider = await fixture(t, async (_req, res) => {
    res.once('close', closed)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    while (!res.destroyed) { res.write('data: progress\n\n'); await delay(30) }
  })
  const controller = new AbortController()
  const response = await provider.completion({ stream: true, messages: [] }, controller.signal)
  const body = response.text()
  controller.abort()
  await assert.rejects(body, { name: 'AbortError' })
  await connectionClosed
})

test('ending body iteration early closes the upstream without an AbortError', { timeout: 3000 }, async t => {
  let closed
  const connectionClosed = new Promise(resolve => { closed = resolve })
  const provider = await fixture(t, (_req, res) => {
    res.once('close', closed)
    res.writeHead(503, { 'Content-Type': 'text/plain' })
    res.write('x'.repeat(5000))
  })
  const response = await provider.completion({ messages: [] }, new AbortController().signal)
  assert.equal(response.status, 503)
  for await (const chunk of response.body) {
    assert.ok(chunk.byteLength > 0)
    break
  }
  await connectionClosed
})

test('large unfinished error bodies retain the busy classification and retry', { timeout: 3000 }, async t => {
  let requests = 0
  const diagnostics = []
  const provider = await fixture(t, (_req, res) => {
    requests++
    res.writeHead(503, { 'Content-Type': 'text/plain' })
    res.write('x'.repeat(5000))
  })
  const gateway = await createModelGateway({ provider, retryDelayMs: 0 })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'cancel-error-body', model: 'test-model', durationMs: 5000, onDiagnostic: value => diagnostics.push(value) })
  const response = await fetch(`${gateway.url}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'test' }], stream: true }),
  })
  assert.equal(response.status, 502)
  assert.equal((await response.json()).error.code, 'MODEL_SERVICE_BUSY')
  assert.equal(requests, 3)
  assert.deepEqual(diagnostics.map(value => [value.code, value.willRetry]), [
    ['MODEL_SERVICE_BUSY', true],
    ['MODEL_SERVICE_BUSY', true],
    ['MODEL_SERVICE_BUSY', false],
  ])
})

test('garbage collection cannot disable the stalled-response deadline', { timeout: 6000 }, async () => {
  // AbortSignal.any keeps weak references to its source signals in Node 20.
  // The provider must keep its own deadline alive after fetch returns headers.
  const source = `
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createModelProvider } from ${JSON.stringify(new URL('../server/model-gateway.js', import.meta.url).href)};
let markClosed;
const connectionClosed = new Promise(resolve => { markClosed = resolve });
const server = createServer((_req, res) => {
  res.once('close', markClosed);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: first\\n\\n');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const provider = createModelProvider({ apiKey: 'fixture-key', baseUrl: 'http://127.0.0.1:' + server.address().port, timeoutMs: 250 });
const collect = setInterval(() => global.gc(), 20);
try {
  const response = await provider.completion({ stream: true, messages: [] }, new AbortController().signal);
  await assert.rejects(response.text(), { name: 'TimeoutError' });
  await connectionClosed;
  console.log('deadline survived garbage collection');
} finally {
  clearInterval(collect);
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
`
  // The process-level limit only fails a hanging regression; it never aborts
  // the request or supplies the TimeoutError required by the child assertion.
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', '--input-type=module', '-e', source], { timeout: 5000 })
  assert.match(stdout, /deadline survived garbage collection/)
})
