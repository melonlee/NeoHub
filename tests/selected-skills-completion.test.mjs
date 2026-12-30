import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../server/app.js'

test('task completion requires successful execution of every explicitly selected skill', { skip: process.platform !== 'darwin', timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-selected-skills-'))
  let behavior, starts = 0
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      starts++
      const completion = (async () => {
        for (const [index, invocation] of behavior.calls.entries()) {
          const id = `skill-${index}`
          await ctx.emit('tool.started', { id, name: 'Skill', input: { skill: invocation.name } })
          await ctx.emit('tool.completed', { id, name: 'Skill', isError: invocation.failed || false, output: invocation.failed ? 'Skill unavailable' : 'Skill loaded' })
        }
        // A failed completion check must preserve existing deliverables and
        // must never restart the runtime to repeat side-effecting tools.
        await writeFile(join(ctx.outputDir, 'report.txt'), 'A deliverable already exists.')
        await ctx.emit('message.delta', { text: 'Model claims success.' })
        return { sessionId: 'selected-skills-session', content: 'Model claims success.' }
      })()
      return { completion, async cancel() {}, async respondApproval() {} }
    },
  }
  const app = await createApplication({ root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: {}, runtime: { timeoutMs: 10000 }, maxConcurrentRuns: 4 }, {
    runtime,
    provider: { models: async () => ({ data: [{ id: 'fixture' }], defaultModel: 'fixture' }), resolveModel: async () => 'fixture' },
  })
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const base = await app.listen(0)
  const cookie = (await fetch(`${base}/api/runs`)).headers.get('set-cookie').split(';')[0]
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
  const cases = [
    { label: 'ignores selected Skill', selected: ['copywriting'], calls: [], missing: ['copywriting'] },
    { label: 'selected Skill fails', selected: ['copywriting'], calls: [{ name: 'copywriting', failed: true }], missing: ['copywriting'] },
    { label: 'uses a different Skill', selected: ['copywriting'], calls: [{ name: 'data-storytelling' }], missing: ['copywriting'] },
    { label: 'omits one of two selected Skills', selected: ['copywriting', 'data-storytelling'], calls: [{ name: 'copywriting' }], missing: ['data-storytelling'] },
    { label: 'successfully loads all selected Skills', selected: ['copywriting', 'data-storytelling'], calls: [{ name: 'copywriting' }, { name: 'data-storytelling' }], missing: [] },
    { label: 'accepts the runtime-supported slash and whitespace syntax', selected: ['copywriting'], calls: [{ name: ' /copywriting ' }], missing: [] },
    { label: 'automatic discovery does not require every enabled Skill', selected: [], calls: [], missing: [] },
  ]
  for (const scenario of cases) await t.test(scenario.label, async () => {
    behavior = scenario
    const before = starts
    const response = await fetch(`${base}/api/runs`, { method: 'POST', headers, body: JSON.stringify({
      conversationId: randomUUID(), idempotencyKey: randomUUID(), model: 'fixture', prompt: scenario.label,
      skillIds: scenario.selected.map(name => `builtin-${name}`),
    }) })
    assert.equal(response.status, 201, await response.clone().text())
    const { id } = await response.json()
    // Completion is signalled by the actual terminal SSE event. This test is
    // about completion requirements, not how quickly sandbox helpers start
    // when the entire native-runtime suite runs concurrently.
    const events = await (await fetch(`${base}/api/runs/${id}/events`, { headers })).text()
    const run = await (await fetch(`${base}/api/runs/${id}`, { headers })).json()
    assert.equal(starts - before, 1, 'validation must not replay the task')
    assert.equal(run.status, scenario.missing.length ? 'failed' : 'completed')
    assert.equal(run.content, 'Model claims success.')
    const artifact = run.artifacts.find(file => file.name === 'report.txt')
    assert.ok(artifact, 'existing artifacts remain downloadable')
    assert.equal(await (await fetch(`${base}${artifact.downloadUrl}`, { headers })).text(), 'A deliverable already exists.')
    if (scenario.missing.length) {
      for (const name of scenario.missing) assert.ok(run.error.includes(name))
      assert.match(events, /SELECTED_SKILL_NOT_EXECUTED/)
      assert.doesNotMatch(events, /"type":"run.completed"/)
    }
  })
})
