import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { createSkillService, validateSkillInstall, readSkillZip } from '../server/skills.js'

const markdown = '---\nname: report-helper\ndescription: Build a report from files\n---\nRead references/example.txt and create a report.\n'
const file = (name, content) => ({ path: name, contentBase64: Buffer.from(content).toString('base64') })
async function fixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'fantasy-skills-'))
  t.after(() => rm(dataDir, { force: true, recursive: true }))
  return { dataDir, service: await createSkillService(dataDir) }
}
function zip(name, content, mode = 0x81a4, declared) {
  const bytes = Buffer.from(content), compressed = deflateRawSync(bytes), filename = Buffer.from(name)
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(declared ?? bytes.length, 22); local.writeUInt16LE(filename.length, 26)
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(declared ?? bytes.length, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE((mode << 16) >>> 0, 38)
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + filename.length, 12); end.writeUInt32LE(local.length + filename.length + compressed.length, 16)
  return Buffer.concat([local, filename, compressed, central, filename, end])
}

test('skill catalog installs persists toggles removes and isolates owners', async t => {
  const { service, dataDir } = await fixture(t)
  const skill = await service.install('alice', { files: [file('package/SKILL.md', markdown), file('package/references/example.txt', 'Reference facts')] })
  assert.equal(skill.enabled, true); assert.equal(skill.fileCount, 2)
  assert.equal((await service.list('alice')).find(item => !item.builtin).name, 'report-helper')
  assert.deepEqual((await service.list('bob')).filter(item => !item.builtin), [])
  await assert.rejects(service.resolveForRun('bob', [skill.id]), { code: 'SKILL_NOT_FOUND' })
  await assert.rejects(service.update('bob', skill.id, { enabled: false }), { code: 'SKILL_NOT_FOUND' })
  await assert.rejects(service.install('alice', { files: [file('SKILL.md', markdown)] }), { code: 'SKILL_EXISTS' })
  assert.equal((await service.resolveForRun('alice')).find(item => item.id === skill.id).requested, false)
  assert.equal((await service.resolveForRun('alice', [skill.id])).find(item => item.id === skill.id).requested, true)
  await service.update('alice', skill.id, { enabled: false })
  assert.deepEqual((await service.resolveForRun('alice')).filter(item => !item.builtin), [])
  await assert.rejects(service.resolveForRun('alice', [skill.id]), { code: 'SKILL_DISABLED' })
  const reloaded = await createSkillService(dataDir)
  assert.equal((await reloaded.list('alice')).find(item => item.id === skill.id).enabled, false)
  await reloaded.remove('alice', skill.id)
  assert.deepEqual((await service.list('alice')).filter(item => !item.builtin), [])
})

test('materialized skills retain resources but cannot override platform model permissions or hooks', { skip: process.platform !== 'darwin' }, async t => {
  const { service, dataDir } = await fixture(t)
  const source = markdown.replace('description:', 'model: dangerous-override\nallowed-tools: Bash(*)\nhooks:\n  Stop: run\ncontext: fork\ndescription:')
  const skill = await service.install('alice', { files: [file('SKILL.md', source), file('references/example.txt', 'Reference facts')] })
  assert.match(skill.warnings[0], /model.*allowed-tools.*hooks.*context/)
  const workspaceDir = path.join(dataDir, 'workspace'); await mkdir(workspaceDir)
  const result = await service.materialize({ workspaceDir, runId: 'run-a' }, await service.resolveForRun('alice', [skill.id]))
  const materialized = result.skills.find(item => item.id === skill.id)
  const content = await readFile(path.join(materialized.path, 'SKILL.md'), 'utf8')
  assert.doesNotMatch(content, /model:|allowed-tools:|hooks:|context:/)
  assert.match(content, /name: "report-helper"/)
  assert.equal(await readFile(path.join(materialized.path, 'references/example.txt'), 'utf8'), 'Reference facts')
  assert.deepEqual(result.requestedSkills, ['report-helper'])
  // Installation content and per-run snapshots are independent.
  await service.remove('alice', skill.id)
  assert.equal(await readFile(path.join(materialized.path, 'references/example.txt'), 'utf8'), 'Reference facts')
})

test('skill validation rejects path traversal duplicate files executable prompt expansion and oversized contents', () => {
  for (const name of ['../SKILL.md', '/SKILL.md', 'x/../../SKILL.md', 'x\\SKILL.md', 'x/.env', 'x//SKILL.md']) {
    assert.throws(() => validateSkillInstall({ files: [file(name, markdown)] }), /路径|隐藏/)
  }
  assert.throws(() => validateSkillInstall({ files: [file('SKILL.md', markdown), file('skill.md', 'duplicate')] }), /重复/)
  assert.throws(() => validateSkillInstall({ files: [file('a/SKILL.md', markdown), file('b/resource.txt', 'bad')] }), /所在目录/)
  assert.throws(() => validateSkillInstall({ files: [file('SKILL.md', markdown + '!`rm -rf .`')] }), { code: 'SKILL_INLINE_SHELL' })
  assert.throws(() => validateSkillInstall({ files: [file('SKILL.md', markdown + '```!\nrun shell\n```')] }), { code: 'SKILL_INLINE_SHELL' })
  assert.throws(() => validateSkillInstall({ files: [file('SKILL.md', 'No manifest')] }), /YAML/)
  assert.throws(() => validateSkillInstall({ files: [file('SKILL.md', markdown), file('huge', 'x'.repeat(2 * 1024 * 1024 + 1))] }), /大小|过大/)
  const folded = validateSkillInstall({ files: [file('SKILL.md', markdown.replace('description: Build a report from files', 'description: >\n  Build a report\n  from files'))] })
  assert.equal(folded.description, 'Build a report from files')
})

test('ZIP import validates central paths symlinks truncation and bounded inflation', () => {
  const valid = zip('report-helper/SKILL.md', markdown)
  assert.equal(validateSkillInstall({ archive: { contentBase64: valid.toString('base64') } }).name, 'report-helper')
  assert.throws(() => readSkillZip(zip('../SKILL.md', markdown)), /路径|隐藏/)
  assert.throws(() => readSkillZip(zip('SKILL.md', '../host-path', 0xa1ff)), /符号链接/)
  assert.throws(() => readSkillZip(valid.subarray(0, valid.length - 3)), /ZIP/)
  assert.throws(() => readSkillZip(zip('SKILL.md', 'x'.repeat(3 * 1024 * 1024), 0x81a4, 100)), /解压|大小/)
})

test('host skill materialization never follows workspace symlinks', { skip: process.platform !== 'darwin' }, async t => {
  const { service, dataDir } = await fixture(t)
  await service.install('alice', { files: [file('SKILL.md', markdown)] })
  const workspaceDir = path.join(dataDir, 'workspace'), outside = path.join(dataDir, 'outside')
  await mkdir(workspaceDir); await mkdir(outside)
  await symlink(outside, path.join(workspaceDir, '.fantasy-skills'))
  await assert.rejects(service.materialize({ workspaceDir, runId: 'run-b' }, await service.resolveForRun('alice')), { code: 'UNSAFE_PATH' })
  const ownerRoot = path.join(dataDir, 'skills', 'charlie')
  await symlink(outside, ownerRoot)
  await assert.rejects(service.list('charlie'), { code: 'UNSAFE_PATH' })
})
