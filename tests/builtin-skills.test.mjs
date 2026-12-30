import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { createSkillService } from '../server/skills.js'

const names = ['frontend-slides', 'data-storytelling', 'copywriting']
const lock = JSON.parse(await readFile(new URL('../resources/builtin-skills/manifest.json', import.meta.url)))
const thirdParty = catalog => catalog.filter(skill => names.includes(skill.name))
async function fixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'fantasy-builtins-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  return { dataDir, service: await createSkillService(dataDir) }
}

test('bundled skills are available without installation and preserve complete pinned source packages', async t => {
  const { service } = await fixture(t)
  const catalog = thirdParty(await service.list('new-user'))
  assert.deepEqual(catalog.map(skill => skill.name), names)
  assert.ok(catalog.every(skill => skill.builtin && skill.enabled && skill.sourceUrl.startsWith('https://github.com/')))
  assert.ok(catalog.every(skill => !('files' in skill) && !('runtimeContent' in skill)))
  const snapshots = await service.resolveForRun('new-user', [catalog[0].id, catalog[2].id])
  assert.deepEqual(snapshots.filter(skill => skill.requested).map(skill => skill.name), ['frontend-slides', 'copywriting'])
  for (const snapshot of snapshots.filter(skill => skill.requested)) {
    const source = lock.skills.find(skill => skill.name === snapshot.name)
    assert.equal(snapshot.sourceCommit, source.sourceCommit)
    assert.deepEqual(snapshot.files.map(file => file.path).sort(), source.files.map(file => file.path).sort())
    for (const file of snapshot.files) {
      assert.equal(createHash('sha256').update(file.content).digest('hex'), source.files.find(item => item.path === file.path).sha256)
    }
  }
  assert.ok(snapshots[0].files.some(file => file.path === 'STYLE_PRESETS.md'))
  assert.ok(snapshots[2].files.some(file => file.path === 'references/copy-frameworks.md'))
})

test('builtin enable preferences belong to each user, persist, and cannot remove bundled sources', async t => {
  const { service, dataDir } = await fixture(t)
  const [builtin] = await service.list('alice')
  assert.ok(builtin, 'the default catalog includes bundled skills')
  await service.update('alice', builtin.id, { enabled: false })
  assert.equal((await service.list('bob'))[0].enabled, true)
  await assert.rejects(service.resolveForRun('alice', [builtin.id]), { code: 'SKILL_DISABLED' })
  assert.equal((await service.resolveForRun('alice')).length, lock.skills.length - 1)
  assert.equal((await (await createSkillService(dataDir)).list('alice'))[0].enabled, false)
  await assert.rejects(service.remove('alice', builtin.id), { code: 'BUILTIN_SKILL' })
  await service.update('alice', builtin.id, { enabled: true })
  assert.equal((await service.resolveForRun('alice', [builtin.id]))[0].requested, true)
})

test('builtin selection materializes complete skill bodies and references for the runtime', { skip: process.platform !== 'darwin' }, async t => {
  const { service, dataDir } = await fixture(t)
  const all = await service.list('alice')
  assert.equal(all.length, lock.skills.length)
  const catalog = thirdParty(all)
  const workspaceDir = path.join(dataDir, 'workspace')
  await mkdir(workspaceDir)
  const result = await service.materialize({ workspaceDir, runId: 'builtin-run' }, await service.resolveForRun('alice', catalog.map(skill => skill.id)))
  assert.deepEqual(result.requestedSkills, names)
  for (const skill of result.skills.filter(item => names.includes(item.name))) {
    const instructions = await readFile(path.join(skill.path, 'SKILL.md'), 'utf8')
    assert.ok(instructions.length > 10000)
    assert.match(instructions, new RegExp(`name: "${skill.name}"`))
  }
  assert.ok((await readFile(path.join(result.skills[0].path, 'STYLE_PRESETS.md'), 'utf8')).length > 1000)
  assert.ok((await readFile(path.join(result.skills[2].path, 'references/copy-frameworks.md'), 'utf8')).length > 1000)
})
