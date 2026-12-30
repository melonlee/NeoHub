import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNotHostRoot, executableReadPaths, resolveNodeRuntime } from '../server/node-runtime.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pinnedRoot = join(root, '.runtimes', 'node')
const brewNode = '/opt/homebrew/bin/node'
const darwin = { skip: process.platform !== 'darwin' }

test('the pinned runtime is preferred, and grants its directory rather than only the binary', { skip: !existsSync(join(pinnedRoot, 'bin', 'node')) }, async () => {
  const runtime = await resolveNodeRuntime()
  assert.equal(runtime.executable, join(pinnedRoot, 'bin', 'node'))
  // bin/npm is a symlink into lib/node_modules, and the agent gets bin on its PATH.
  assert.deepEqual(runtime.readPaths, [pinnedRoot])
  assert.equal(execFileSync(runtime.executable, ['-p', 'process.versions.modules'], { encoding: 'utf8' }).trim(), '137')
})

test('without a pinned runtime, a binary resolves to itself plus its own non-system dependencies', darwin, async () => {
  const paths = await executableReadPaths(await realpath(process.execPath))
  assert.equal(paths[0], await realpath(process.execPath))
  for (const value of paths) {
    assert.ok(existsSync(value), `${value} does not exist`)
    // Already readable in every profile; listing them would only bloat the policy.
    assert.ok(!value.startsWith('/usr/lib/') && !value.startsWith('/System/'), `${value} is a system path`)
  }
})

test('a self-contained runtime needs nothing but itself, a Homebrew one needs its prefix', darwin, async () => {
  if (existsSync(join(pinnedRoot, 'bin', 'node'))) {
    assert.deepEqual(await executableReadPaths(join(pinnedRoot, 'bin', 'node')), [join(pinnedRoot, 'bin', 'node')])
  }
  if (!existsSync(brewNode)) return
  const paths = await executableReadPaths(await realpath(brewNode))
  assert.ok(paths.length > 1, 'a Homebrew node links libraries outside the system prefix')
  // Its OpenSSL aborts the process when it cannot read openssl.cnf, but the rest
  // of /opt/homebrew/etc is every other formula's configuration.
  if (paths.some(value => /\/Cellar\/openssl@[\w.]+\/[^/]+\/lib$/.test(value))) {
    assert.ok(paths.some(value => /\/etc\/openssl@[\w.]+$/.test(value)), 'the OpenSSL config directory is granted')
  }
  assert.ok(!paths.includes('/opt/homebrew/etc'), 'the whole Homebrew etc is never granted')
})

test('resolution is memoized per executable and the result cannot be mutated by a caller', darwin, async () => {
  const first = await executableReadPaths(await realpath(process.execPath))
  assert.equal(await executableReadPaths(await realpath(process.execPath)), first)
  assert.throws(() => first.push('/etc'), TypeError)
})

// Returning nothing here would reproduce the dyld abort with a far worse message.
test('a binary whose dependencies cannot be read fails with an actionable message', darwin, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'fantasy-node-runtime-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await assert.rejects(executableReadPaths(join(scratch, 'absent')), /npm run node:setup/)
})

test('a derived read path is never a host directory', () => {
  for (const value of ['/', '/Users', '/home', '/private', '/tmp', '/var', '/etc', homedir(), process.cwd()]) {
    assert.throws(() => assertNotHostRoot(value), /宿主目录/, `${value} must be refused`)
  }
  assert.equal(assertNotHostRoot('/opt/homebrew/Cellar/brotli/1.1.0/lib'), '/opt/homebrew/Cellar/brotli/1.1.0/lib')
})
