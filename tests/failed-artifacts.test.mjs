import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../server/app.js'

async function fixture(t, runtime) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-failed-artifacts-'))
  const app = await createApplication({ root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0,
    model: { apiKey: 'fixture-secret' }, runtime: { timeoutMs: 2000 }, maxConcurrentRuns: 2,
    maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000 }, {
    runtime,
    provider: { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async () => 'test-model' },
  })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const session = await fetch(`${base}/api/runs`)
  const cookie = session.headers.get('set-cookie').split(';')[0]
  const request = (path, body) => fetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: {
    Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const create = async () => {
    const response = await request('/api/runs', { conversationId: 'chat', prompt: 'Create a file', model: 'test-model', idempotencyKey: randomUUID() })
    assert.equal(response.status, 201)
    return response.json()
  }
  const finished = async id => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const run = await (await request(`/api/runs/${id}`)).json()
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('Run did not finish')
  }
  return { request, create, finished }
}

test('explicit cancellation does not publish existing output artifacts', async t => {
  let signalReady
  const ready = new Promise(resolve => { signalReady = resolve })
  const fx = await fixture(t, {
    check: async () => ({ available: true }),
    async start(ctx) {
      let rejectCompletion
      const completion = new Promise((resolve, reject) => { rejectCompletion = reject })
      await writeFile(join(ctx.outputDir, 'partial.txt'), 'partial output')
      signalReady()
      return { completion, async cancel() { rejectCompletion(new DOMException('Cancelled', 'AbortError')) }, respondApproval() {} }
    },
  })
  const created = await fx.create()
  await ready
  const response = await fx.request(`/api/runs/${created.id}/cancel`, {})
  assert.equal(response.status, 202)
  const run = await fx.finished(created.id)
  assert.equal(run.status, 'cancelled')
  assert.deepEqual(run.artifacts, [])
})
