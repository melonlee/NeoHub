import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase, releaseDatabase } from '../server/database.js'
import { createTokenQuota } from '../server/token-quota.js'
import { createModelGateway, createModelProvider } from '../server/model-gateway.js'

for (const scenario of ['exact', 'missing', 'interrupted', 'timeout', 'cancelled', 'undispatched', 'revoked-before-dispatch', 'invalid-responses', 'missing-key', 'invalid-endpoint']) {
  test(`account quota and run budget agree for ${scenario} requests`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'fantasy-model-quota-'))
    const db = await openDatabase(dir, await testMysql())
    t.after(async () => { releaseDatabase(dir); await rm(dir, { recursive: true, force: true }) })
    const now = new Date().toISOString()
    db.prepare('INSERT INTO users (id,email,display_name,plan,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run('pro', 'pro@example.invalid', 'Pro', 'pro', now, now)
    const quota = createTokenQuota(db, { weeklyTokens: 600 })
    const events = []
    let dispatched = 0, token
    const preflight = ['invalid-responses', 'missing-key', 'invalid-endpoint'].includes(scenario)
    const provider = preflight ? createModelProvider({ apiKey: scenario === 'missing-key' ? '' : 'fixture',
      baseUrl: scenario === 'invalid-endpoint' ? 'not a url' : 'https://fixture.invalid', apiFormat: 'responses',
      fetchImpl: async () => { dispatched += 1; throw new Error('preflight must not fetch') },
    }) : {
      async completion() {
        dispatched += 1
        if (scenario === 'undispatched') throw Object.assign(new Error('fixture'), { requestDispatched: false })
        if (scenario === 'timeout') throw new DOMException('fixture timeout', 'TimeoutError')
        if (scenario === 'cancelled') { gateway.revoke(token); throw new DOMException('fixture cancel', 'AbortError') }
        if (scenario === 'interrupted') return new Response('data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n', { headers: { 'content-type': 'text/event-stream' } })
        return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          ...(scenario === 'exact' ? { usage: { prompt_tokens: 10, completion_tokens: 3 } } : {}) })
      },
    }
    const gateway = await createModelGateway({ maxCalls: 1, maxTokens: 600, maxOutputTokens: 1000, provider })
    t.after(() => gateway.close())
    const issue = () => gateway.issue({ runId: scenario, model: 'fixture', durationMs: 10000,
      onReserve: ({ amount }) => quota.reserve('pro', amount),
      onSettle: (reservation, measured) => quota.settle(reservation, measured.totalTokens),
      onRelease: reservation => quota.release(reservation),
      onUsage: event => events.push(event),
      onRequest: type => { if (scenario === 'revoked-before-dispatch' && type === 'model.request.started') gateway.revoke(token) },
    })
    const request = async () => {
      const response = await fetch(gateway.url + '/chat/completions', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'hi' }],
          ...(scenario === 'invalid-responses' ? { response_format: { type: 'unsupported' } } : {}),
        }),
      })
      await response.text()
      return response.status
    }
    token = issue()
    if (scenario === 'interrupted') await assert.rejects(request)
    else assert.equal(await request(), ['exact', 'missing'].includes(scenario) ? 200 : scenario === 'revoked-before-dispatch' ? 401 : scenario === 'invalid-responses' ? 400 : scenario === 'missing-key' ? 503 : 502)

    if (preflight) assert.equal(dispatched, 0)
    if (scenario === 'revoked-before-dispatch') assert.equal(dispatched, 0)
    const expected = preflight || scenario === 'undispatched' || scenario === 'revoked-before-dispatch' ? 0 : scenario === 'exact' ? 13 : 600
    assert.equal(events.at(-1)?.cumulativeTokens ?? 0, expected)
    assert.equal(quota.usage('pro').weekly.used, expected, 'the account must persist the same charge as the run budget')
    assert.equal(quota.usage('pro').weekly.remaining, 600 - expected)
    assert.equal(db.prepare('SELECT tokens_used FROM users WHERE id = ?').get('pro').tokens_used, expected)
    // A fresh run must not reset an exhausted account allowance.
    if (expected === 600) {
      token = issue()
      assert.equal(await request(), 402)
      assert.equal(dispatched, 1, 'an exhausted account cannot dispatch another model call')
    }
  })
}

test('a transient quota database failure is retried with the same reservation and never strands a hold', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fantasy-model-quota-retry-'))
  const db = await openDatabase(dir, await testMysql())
  t.after(async () => { releaseDatabase(dir); await rm(dir, { recursive: true, force: true }) })
  const now = new Date().toISOString()
  db.prepare('INSERT INTO users (id,email,display_name,plan,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('pro', 'pro@example.invalid', 'Pro', 'pro', now, now)
  const quota = createTokenQuota(db, { weeklyTokens: 600 })
  let attempts = 0
  const trigger = db.dialect === 'mysql'
    ? "CREATE TRIGGER fail_once BEFORE INSERT ON token_usage_periods FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'temporary write failure'"
    : "CREATE TRIGGER fail_once BEFORE INSERT ON token_usage_periods BEGIN SELECT RAISE(ABORT, 'temporary write failure'); END"
  const provider = { completion: async () => Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3 } }) }
  const gateway = await createModelGateway({ maxCalls: 1, maxTokens: 600, maxOutputTokens: 1000, provider })
  t.after(() => gateway.close())
  const token = gateway.issue({ runId: 'quota-retry', model: 'fixture', durationMs: 10000,
    onReserve: ({ amount }) => quota.reserve('pro', amount),
    onSettle: (reservation, measured) => {
      attempts += 1
      if (attempts === 1) db.exec(trigger)
      try { quota.settle(reservation, measured.totalTokens) } finally { if (attempts === 1) db.exec('DROP TRIGGER fail_once') }
    },
    onRelease: reservation => quota.release(reservation),
  })
  const response = await fetch(gateway.url + '/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: false }) })
  assert.equal(response.status, 503, 'the model request remains failed when accounting needed a retry')
  assert.equal(attempts, 2)
  assert.deepEqual([quota.usage('pro').weekly.used, quota.usage('pro').weekly.reserved], [13, 0])
})
