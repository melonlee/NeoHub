import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApplication } from '../server/app.js'

const supported = process.platform === 'darwin'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const skillFiles = (name = 'http-skill') => [
  { path: `${name}/SKILL.md`, contentBase64: Buffer.from(`---\nname: ${name}\ndescription: Generate a report from the bundled reference.\nmodel: forbidden-model-override\nallowed-tools: Bash(*)\n---\nRead references/facts.txt, then write the report in the requested output directory.\n`).toString('base64') },
  { path: `${name}/references/facts.txt`, contentBase64: Buffer.from('reference total: 42').toString('base64') },
]
async function fixture(t, onStart) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-skills-http-'))
  const contexts = []
  const runtime = {
    check: async () => ({ available: true }),
    async start(ctx) {
      contexts.push(ctx)
      const completion = (async () => {
        await onStart?.(ctx)
        // Deliberate runtime fixture events exercise HTTP/store replay. Native
        // CCB Skill execution is independently covered in ccb-runtime.test.mjs.
        for (const name of ctx.requestedSkills || []) {
          await ctx.emit('tool.started', { id: `${ctx.runId}-skill`, name: 'Skill', input: { skill: name } })
          await ctx.emit('tool.completed', { id: `${ctx.runId}-skill`, name: 'Skill', output: `Loaded ${name}`, isError: false })
        }
        await ctx.emit('message.delta', { text: 'Skill-aware task complete.' })
        return { content: 'Skill-aware task complete.', sessionId: 'skill-http-session' }
      })()
      return { completion, async cancel() {}, async respondApproval() {} }
    },
  }
  const config = { root, dataDir: join(root, 'data'), host: '127.0.0.1', port: 0, model: { apiKey: 'never-expose-model-key' }, runtime: { timeoutMs: 10000 }, maxConcurrentRuns: 4, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000 }
  const provider = { models: async () => ({ data: [{ id: 'test-model' }], defaultModel: 'test-model' }), resolveModel: async model => { assert.ok(!model || model === 'test-model'); return 'test-model' } }
  let app = await createApplication(config, { runtime, provider }), base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const session = async () => {
    const response = await fetch(`${base}/api/skills`)
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie').split(';')[0]
  }
  const cookie = await session()
  const request = (path, { method = 'GET', body, as = cookie } = {}) => fetch(`${base}${path}`, { method, headers: { Cookie: as, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const install = async name => {
    const response = await request('/api/skills', { method: 'POST', body: { files: skillFiles(name) } })
    assert.equal(response.status, 201, await response.clone().text())
    return (await response.json()).skill
  }
  const create = (overrides = {}, as) => request('/api/runs', { method: 'POST', as, body: { conversationId: 'skill-chat', prompt: 'Create the report.', model: 'test-model', idempotencyKey: randomUUID(), ...overrides } })
  const finished = async id => {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const run = await (await request(`/api/runs/${id}`)).json()
      if (['completed', 'failed', 'cancelled'].includes(run.status)) return run
      await pause(20)
    }
    throw new Error('Skill task did not finish')
  }
  const restart = async () => { await app.close(); app = await createApplication(config, { runtime, provider }); base = await app.listen(0) }
  return { root, config, cookie, contexts, session, request, install, create, finished, restart }
}

test('skill HTTP management enforces cookie ownership, validates packages and persists enabled state across restart', async t => {
  const fx = await fixture(t)
  const skill = await fx.install('http-skill')
  assert.equal(skill.fileCount, 2)
  assert.equal(skill.enabled, true)
  assert.match(skill.warnings.join(' '), /model.*allowed-tools/)
  assert.equal('files' in skill, false)
  assert.equal('runtimeContent' in skill, false)
  assert.equal('path' in skill, false)
  const other = await fx.session()
  assert.deepEqual((await (await fx.request('/api/skills', { as: other })).json()).skills.filter(item => !item.builtin), [])
  assert.equal((await fx.request(`/api/skills/${skill.id}`, { as: other, method: 'PATCH', body: { enabled: false } })).status, 404)
  assert.equal((await fx.request(`/api/skills/${skill.id}`, { as: other, method: 'DELETE' })).status, 404)
  const foreignChoice = await fx.create({ skillIds: [skill.id] }, other)
  assert.equal(foreignChoice.status, 404)
  assert.equal((await foreignChoice.json()).error.code, 'SKILL_NOT_FOUND')
  assert.equal((await fx.request('/api/skills', { method: 'POST', body: { files: skillFiles('http-skill') } })).status, 409)
  const invalid = await fx.request('/api/skills', { method: 'POST', body: { files: [{ path: '../SKILL.md', contentBase64: 'eA==' }] } })
  assert.equal(invalid.status, 400)
  await fx.request(`/api/skills/${skill.id}`, { method: 'PATCH', body: { enabled: false } })
  const disabledChoice = await fx.create({ skillIds: [skill.id] })
  assert.equal(disabledChoice.status, 409)
  assert.equal((await disabledChoice.json()).error.code, 'SKILL_DISABLED')
  assert.equal(fx.contexts.length, 0)
  await fx.restart()
  const restored = (await (await fx.request('/api/skills')).json()).skills.filter(item => !item.builtin)
  assert.equal(restored.length, 1); assert.equal(restored[0].id, skill.id); assert.equal(restored[0].enabled, false)
  assert.equal((await fx.request(`/api/skills/${skill.id}`, { method: 'DELETE' })).status, 200)
  assert.deepEqual((await (await fx.request('/api/skills')).json()).skills.filter(item => !item.builtin), [])
})

test('HTTP selected skills and automatic discovery reach isolated runtime context; run history and SSE replay survive restart without reexecution', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const explicit = await fx.install('explicit-skill'), automatic = await fx.install('automatic-skill')
  const key = randomUUID()
  const response = await fx.create({ idempotencyKey: key, skillIds: [explicit.id] })
  assert.equal(response.status, 201)
  const run = await fx.finished((await response.json()).id)
  assert.equal(run.status, 'completed', run.error)
  assert.deepEqual(run.skills, [{ id: explicit.id, name: explicit.name, description: explicit.description }])
  const ctx = fx.contexts[0]
  assert.equal(ctx.model, 'test-model')
  assert.equal(ctx.prompt, 'Create the report.')
  assert.deepEqual(ctx.requestedSkills, ['explicit-skill'])
  assert.deepEqual(new Set(ctx.skills.filter(skill => !skill.builtin).map(skill => skill.id)), new Set([explicit.id, automatic.id]))
  assert.equal(ctx.skills.filter(skill => skill.builtin).length, JSON.parse(await readFile(new URL('../resources/builtin-skills/manifest.json', import.meta.url))).skills.length)
  assert.ok(ctx.skills.every(skill => skill.path.startsWith(ctx.workspaceDir + '/.fantasy-skills/')))
  for (const skill of ctx.skills.filter(item => !item.builtin)) {
    assert.doesNotMatch(await readFile(join(skill.path, 'SKILL.md'), 'utf8'), /model:|allowed-tools:/)
    assert.equal(await readFile(join(skill.path, 'references/facts.txt'), 'utf8'), 'reference total: 42')
  }
  assert.equal(run.tools.filter(tool => tool.name === 'Skill').length, 1)
  const originalEvents = await (await fx.request(`/api/runs/${run.id}/events`)).text()
  assert.match(originalEvents, /tool.started/)
  assert.match(originalEvents, /"skill":"explicit-skill"/)
  assert.doesNotMatch(originalEvents, /never-expose-model-key/)
  assert.equal((await fx.create({ idempotencyKey: key, skillIds: [automatic.id] })).status, 409)
  // Selection metadata is immutable history even if a skill is later removed.
  await fx.request(`/api/skills/${explicit.id}`, { method: 'DELETE' })
  await fx.restart()
  const replayedRun = await (await fx.request(`/api/runs/${run.id}`)).json()
  assert.deepEqual(replayedRun.skills, run.skills)
  assert.deepEqual(replayedRun.timeline, run.timeline)
  assert.equal(await (await fx.request(`/api/runs/${run.id}/events`)).text(), originalEvents)
  const duplicate = await (await fx.create({ idempotencyKey: key, skillIds: [explicit.id] })).json()
  assert.equal(duplicate.id, run.id)
  assert.equal(fx.contexts.length, 1)
  const followup = await fx.finished((await (await fx.create({ prompt: 'Continue using applicable skills.' })).json()).id)
  assert.equal(followup.status, 'completed', followup.error)
  assert.deepEqual(followup.skills, [])
  assert.deepEqual(fx.contexts[1].requestedSkills, [])
  assert.deepEqual(fx.contexts[1].skills.filter(skill => !skill.builtin).map(skill => skill.name), ['automatic-skill'])
  assert.equal(fx.contexts[1].resumeSessionId, 'skill-http-session')
  assert.equal(fx.contexts[1].workspaceDir, ctx.workspaceDir)
  assert.notEqual(fx.contexts[1].skillsDir, ctx.skillsDir)
  const other = await fx.session()
  assert.equal((await fx.request(`/api/runs/${run.id}/events`, { as: other })).status, 404)
  assert.equal((await fx.request(`/api/runs/${run.id}`, { as: other })).status, 404)
})

test('HTTP skill preparation rejects a replaced workspace ancestor before starting runtime and never writes outside user workspace', { skip: !supported }, async t => {
  const fx = await fixture(t)
  const initial = await fx.finished((await (await fx.create()).json()).id)
  assert.equal(initial.status, 'completed')
  const workspace = fx.contexts[0].workspaceDir
  const foreign = join(fx.root, 'foreign'); await mkdir(foreign)
  await writeFile(join(foreign, 'marker.txt'), 'private content')
  await rm(join(workspace, '.fantasy-skills'), { recursive: true })
  await symlink(foreign, join(workspace, '.fantasy-skills'))
  const skill = await fx.install('blocked-skill')
  const result = await fx.finished((await (await fx.create({ skillIds: [skill.id] })).json()).id)
  assert.equal(result.status, 'failed')
  assert.match(result.error, /link|file|permission|permitted/i)
  assert.equal(fx.contexts.length, 1)
  assert.deepEqual(await readdir(foreign), ['marker.txt'])
  assert.equal(await readFile(join(foreign, 'marker.txt'), 'utf8'), 'private content')
})
