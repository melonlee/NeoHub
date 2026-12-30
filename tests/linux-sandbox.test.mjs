import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { createLinuxSandbox, createLinuxFileSandbox, linuxMountArgs } from '../server/agent/linux-sandbox.js'
import { checkSandbox } from '../server/agent/sandbox.js'

// The Linux backend is wired into the shared entry points, so its command
// construction is asserted on every platform. Executing bubblewrap itself still
// requires Linux and is covered by the deployment acceptance run.
const pairs = (args, flag) => args.flatMap((value, index) => value === flag ? [[args[index + 1], args[index + 2]]] : [])
const payload = args => args.slice(args.lastIndexOf('--') + 1)

test('sandbox backend selection refuses unknown modes and foreign platforms', async () => {
  assert.equal((await checkSandbox('none')).available, false)
  assert.match((await checkSandbox('none')).reason, /bubblewrap/)
  const linux = await checkSandbox('linux')
  assert.equal(linux.mode, 'linux')
  assert.equal(linux.available, process.platform === 'linux' ? linux.available : false)
  const macos = await checkSandbox('macos')
  assert.equal(macos.available, process.platform === 'darwin')
})

test('base mounts isolate namespaces and never expose host state', async () => {
  const args = await linuxMountArgs({ readPaths: [], writePaths: [] })
  // bubblewrap 0.8 treats --unshare-all as --unshare-user-try; disabling nested
  // namespaces requires the explicit, mandatory user namespace option.
  for (const flag of ['--unshare-all', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session']) {
    assert.ok(args.includes(flag), `missing ${flag}`)
  }
  assert.deepEqual(args.slice(args.indexOf('--cap-drop'), args.indexOf('--cap-drop') + 2), ['--cap-drop', 'ALL'])
  assert.ok(!pairs(args, '--bind').length, 'base profile must not bind anything writable')
  for (const root of ['/', '/etc', '/proc', '/dev', '/tmp']) {
    assert.ok(!pairs(args, '--ro-bind').some(([source]) => source === root), `${root} must not be bound from the host`)
  }
})

test('helper mounts grant only the declared paths and mask dot-env files', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-linux-helper-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  const writeRoot = join(root, 'out')
  await mkdir(join(workspace, 'nested'), { recursive: true })
  await mkdir(writeRoot, { recursive: true })
  await writeFile(join(workspace, 'nested', '.env.local'), 'SECRET=1')
  await writeFile(join(workspace, 'keep.txt'), 'ok')
  const runtimeFile = join(root, 'worker.mjs')
  await writeFile(runtimeFile, '')

  const sandbox = await createLinuxFileSandbox({ executable: '/usr/bin/node', args: [runtimeFile],
    readPaths: [runtimeFile], writePaths: [writeRoot], maskPaths: [workspace, writeRoot], cwd: writeRoot })
  assert.equal(sandbox.mode, 'linux')
  assert.equal(sandbox.command, '/usr/bin/bwrap')
  assert.deepEqual(payload(sandbox.args), ['/usr/bin/node', runtimeFile])
  assert.deepEqual(pairs(sandbox.args, '--bind'), [[writeRoot, writeRoot]])
  assert.ok(pairs(sandbox.args, '--ro-bind').some(([source, target]) => source === runtimeFile && target === runtimeFile))
  assert.ok(!pairs(sandbox.args, '--ro-bind').some(([source]) => source === workspace), 'undeclared workspace must stay unmounted')
  assert.equal(sandbox.args[sandbox.args.lastIndexOf('--chdir') + 1], writeRoot)
  assert.equal(sandbox.args.lastIndexOf('--chdir') + 2, sandbox.args.lastIndexOf('--'), '--chdir must be the last mount directive')
  assert.ok(pairs(sandbox.args, '--ro-bind').some(([source, target]) => source === '/dev/null' && target === join(workspace, 'nested', '.env.local')), 'regular dot-env files require a read-only file mask')
  assert.ok(!pairs(sandbox.args, '--tmpfs').some(([target]) => target === join(workspace, 'keep.txt')))
})

test('worker sandbox bridges only the gateway and proxy ports and releases them', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-linux-worker-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  for (const name of ['workspace', 'home', 'config', 'tmp']) await mkdir(join(root, name), { recursive: true })
  await writeFile(join(workspace, '.env'), 'SECRET=1')
  const listener = createServer(socket => socket.destroy())
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const gatewayPort = listener.address().port
  t.after(() => new Promise(resolve => listener.close(resolve)))

  const sandbox = await createLinuxSandbox({
    executable: '/usr/bin/node', args: ['--print'], networkProxyPort: 45_999,
    context: { workspaceDir: workspace, gatewayUrl: `http://127.0.0.1:${gatewayPort}` },
    writable: [workspace, join(root, 'home'), join(root, 'config'), join(root, 'tmp')],
    reads: ['/usr/bin/node'],
  })
  const bridge = pairs(sandbox.args, '--ro-bind').find(([, target]) => target === '/fantasy-network')
  try {
    assert.equal(sandbox.mode, 'linux')
    // The worker is always launched through the bridge helper, never directly.
    assert.deepEqual(payload(sandbox.args), ['/usr/bin/python3', '-I', '/fantasy-bridge.py', `${gatewayPort},45999`, '/usr/bin/node', '--print'])
    assert.deepEqual(pairs(sandbox.args, '--bind').map(([source]) => source), [workspace, join(root, 'home'), join(root, 'config'), join(root, 'tmp')])
    assert.ok(bridge, 'the unix socket bridge directory must be mounted')
    assert.deepEqual((await readdir(bridge[0])).sort(), ['45999.sock', `${gatewayPort}.sock`].sort())
    // The reserved skill snapshot root is read-only for every run, with or without skills.
    assert.ok(pairs(sandbox.args, '--ro-bind').some(([source]) => source === join(workspace, '.fantasy-skills')))
    assert.ok(pairs(sandbox.args, '--ro-bind').some(([source, target]) => source === '/dev/null' && target === join(workspace, '.env')), 'regular dot-env files require a read-only file mask')
    assert.equal(sandbox.args[sandbox.args.lastIndexOf('--chdir') + 1], workspace)
  } finally {
    await sandbox.cleanup()
  }
  await assert.rejects(readdir(bridge[0]), { code: 'ENOENT' })
  assert.equal(await sandbox.cleanup(), undefined, 'cleanup must be idempotent')
})

test('worker sandbox exposes the validated skill snapshot and masks every other skill tree', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fantasy-linux-skills-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  for (const name of ['workspace', 'home', 'config', 'tmp']) await mkdir(join(root, name), { recursive: true })
  const skills = join(workspace, '.fantasy-skills', 'run-1', '.claude', 'skills')
  await mkdir(skills, { recursive: true })
  await mkdir(join(workspace, 'project', '.claude', 'skills'), { recursive: true })
  const listener = createServer(socket => socket.destroy())
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => listener.close(resolve)))

  const sandbox = await createLinuxSandbox({
    executable: '/usr/bin/node', args: ['--print'], skillsDir: skills,
    context: { workspaceDir: workspace, gatewayUrl: `http://127.0.0.1:${listener.address().port}` },
    writable: [workspace, join(root, 'home'), join(root, 'config'), join(root, 'tmp')],
    reads: ['/usr/bin/node'],
  })
  try {
    const masked = pairs(sandbox.args, '--tmpfs').map(([target]) => target)
    assert.ok(masked.includes(join(workspace, 'project', '.claude', 'skills')), 'untrusted skill tree must be masked')
    assert.ok(!masked.includes(skills), 'the validated snapshot must stay readable')
  } finally {
    await sandbox.cleanup()
  }
})
