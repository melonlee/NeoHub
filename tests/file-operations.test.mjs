import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunStore } from '../server/run-store.js'
import { runFileOperation } from '../server/file-operations.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-file-test-'))
  const dataDir = join(root, 'data')
  const store = await createRunStore(dataDir)
  const session = await store.session('owner', 'conversation')
  const run = { id: 'run-1', userId: 'owner' }
  const foreign = join(root, 'foreign')
  await mkdir(foreign)
  await writeFile(join(foreign, 'secret.txt'), 'unrelated private data')
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, dataDir, session, run, foreign }
}

test('sandboxed file helper uploads bytes and archives safe files with bounded output', { skip: process.platform !== 'darwin' }, async t => {
  const fx = await fixture(t)
  const paths = await runFileOperation('prepare', { ...fx, uploads: [{ name: 'data.csv', content: Buffer.from('amount\n42\n') }] })
  assert.equal(await readFile(join(paths.inputDir, 'data.csv'), 'utf8'), 'amount\n42\n')
  await writeFile(join(paths.outputDir, 'result.json'), '{"total":42}')
  await symlink(join(fx.foreign, 'secret.txt'), join(paths.outputDir, 'leak.txt'))
  const artifacts = await runFileOperation('archive', { ...fx, outputDir: paths.outputDir })
  assert.deepEqual(artifacts.map(file => file.name), ['result.json'])
  const archived = join(fx.dataDir, 'artifacts', fx.run.userId, fx.run.id, artifacts[0].id)
  assert.equal(await readFile(archived, 'utf8'), '{"total":42}')
})

test('file helpers reject replaced upload/output ancestors and workspace roots', { skip: process.platform !== 'darwin' }, async t => {
  const fx = await fixture(t)
  const paths = await runFileOperation('prepare', fx)
  await rm(join(fx.session.workspaceDir, 'uploads'), { recursive: true })
  await symlink(fx.foreign, join(fx.session.workspaceDir, 'uploads'))
  await assert.rejects(runFileOperation('prepare', { ...fx, run: { ...fx.run, id: 'run-2' }, uploads: [{ name: 'injected.txt', content: Buffer.from('no') }] }))
  await assert.rejects(readFile(join(fx.foreign, 'run-2', 'injected.txt')), { code: 'ENOENT' })
  await rm(join(fx.session.workspaceDir, 'outputs'), { recursive: true })
  await symlink(fx.foreign, join(fx.session.workspaceDir, 'outputs'))
  await assert.rejects(runFileOperation('archive', { ...fx, outputDir: paths.outputDir }))
  await rename(fx.session.workspaceDir, `${fx.session.workspaceDir}-moved`)
  await symlink(fx.foreign, fx.session.workspaceDir)
  await assert.rejects(runFileOperation('prepare', fx))
  assert.equal(await readFile(join(fx.foreign, 'secret.txt'), 'utf8'), 'unrelated private data')
})
