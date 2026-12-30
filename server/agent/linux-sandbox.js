import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { createServer, connect } from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const execute = promisify(execFile)
const helperFile = fileURLToPath(new URL('./linux-network-bridge.py', import.meta.url))
const beneath = (child, root) => child === root || child.startsWith(root + path.sep)
const bwrap = '/usr/bin/bwrap'
let cachedProbe

// A separate PID/network/user namespace is mandatory. --disable-userns prevents
// the payload remounting read-only skills via a nested user namespace.
export async function linuxBaseArgs() {
  // In bubblewrap 0.8, --unshare-all implies the optional --unshare-user-try.
  // Nested user namespace blocking requires a mandatory --unshare-user.
  const args = ['--unshare-all', '--unshare-user', '--disable-userns', '--assert-userns-disabled', '--die-with-parent', '--new-session', '--cap-drop', 'ALL']
  for (const root of ['/usr', '/bin', '/sbin', '/lib', '/lib64']) {
    try {
      const info = await lstat(root)
      if (info.isSymbolicLink()) args.push('--symlink', await realpath(root), root)
      else args.push('--ro-bind', root, root)
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/etc')
  for (const file of ['/etc/ssl', '/etc/alternatives', '/etc/fonts', '/etc/localtime', '/etc/ld.so.cache']) {
    try { await access(file); args.push('--ro-bind', file, file) } catch { /* minimal images may omit these */ }
  }
  return args
}

export async function checkLinuxSandbox() {
  if (process.platform !== 'linux') return { available: false, mode: 'linux', reason: 'Linux bubblewrap 沙箱只可在 Linux 上运行。' }
  if (cachedProbe && Date.now() - cachedProbe.at < 30_000) return cachedProbe.promise
  const promise = (async () => {
    try {
      await access(bwrap, constants.X_OK)
      await execute(bwrap, [...await linuxBaseArgs(), '--', '/usr/bin/true'], { timeout: 5000, maxBuffer: 4096 })
      await access('/usr/bin/python3', constants.X_OK)
      return { available: true, mode: 'linux' }
    } catch {
      return { available: false, mode: 'linux', reason: 'Linux 强隔离探针失败：需要 bubblewrap >= 0.8、Python 3、可用的非特权 user/network/PID namespace；不会退回无沙箱执行。请运行 Linux 沙箱验收。' }
    }
  })()
  cachedProbe = { at: Date.now(), promise }
  return promise
}

function validateMount(value) {
  if (!path.isAbsolute(value) || value.includes('\0') || value === '/' || ['/proc', '/dev', '/sys', '/etc', '/tmp'].includes(value)) throw new Error('Invalid sandbox mount')
}

// Every source is a trusted install path or a previously validated session root.
// No host root, process tree, environment file or other session is mounted.
export async function linuxMountArgs({ readPaths = [], writePaths = [] }) {
  const args = await linuxBaseArgs()
  for (const [flag, values] of [['--ro-bind', readPaths], ['--bind', writePaths]]) {
    for (const value of [...new Set(values)]) { validateMount(value); args.push(flag, value, value) }
  }
  return args
}

// Hide existing dot-env files and project-injected Claude configuration. New
// untrusted files cannot introduce platform secrets (none are mounted); runtime
// hooks/settings are also disabled in the CCB command. Do not follow symlinks.
async function maskPrivateFiles(args, roots, allowedSkills) {
  let entriesSeen = 0
  async function visit(directory, depth) {
    if (depth > 24) throw new Error('Workspace is too deeply nested for sandbox preparation')
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++entriesSeen > 100_000) throw new Error('Workspace has too many files for sandbox preparation')
      const value = path.join(directory, entry.name)
      const blocked = entry.name === '.env' || entry.name.startsWith('.env.')
        || (path.basename(directory) === '.claude' && /^settings(?:\.local)?\.json$/.test(entry.name))
        || (path.basename(directory) === '.claude' && ['skills', 'commands', 'agents'].includes(entry.name) && !(allowedSkills && beneath(value, allowedSkills)))
      if (blocked) {
        // Linux cannot mount a directory over a regular file. A read-only
        // /dev/null bind hides file contents without exposing or changing the
        // original inode; directory masks remain inaccessible tmpfs mounts.
        // Never follow an untrusted symlink while selecting the mount target.
        if (entry.isSymbolicLink()) throw new Error('Private sandbox paths must not be symbolic links')
        if (entry.isDirectory()) args.push('--perms', '0000', '--tmpfs', value, '--remount-ro', value)
        else args.push('--ro-bind', '/dev/null', value)
      } else if (entry.isDirectory()) await visit(value, depth + 1)
    }
  }
  for (const root of roots) await visit(root, 0)
}

async function createPortBridge(port, socketPath) {
  const sockets = new Set()
  const track = socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); return socket }
  const server = createServer(socket => {
    track(socket)
    const target = track(connect({ host: '127.0.0.1', port }))
    socket.on('error', () => target.destroy())
    target.on('error', () => socket.destroy())
    socket.once('close', () => target.destroy())
    target.once('close', () => socket.destroy())
    socket.pipe(target); target.pipe(socket)
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve) })
  return async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => server.close(resolve))
  }
}

export async function createLinuxSandbox({ executable, args, context, writable, reads, networkProxyPort, skillsDir }) {
  const gateway = new URL(context.gatewayUrl)
  // Mounts, the working directory and the skill allowlist must all use the
  // resolved paths; a symlinked workspace would otherwise chdir outside the
  // mounted tree or mask the validated skill snapshot.
  const workspace = writable[0]
  const ports = [...new Set([Number(gateway.port), networkProxyPort].filter(Boolean))]
  const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'fantasy-bridge-'))
  const closers = []
  let closed = false
  const cleanup = async () => {
    if (closed) return
    closed = true
    await Promise.allSettled(closers.map(close => close()))
    await rm(bridgeDir, { recursive: true, force: true })
  }
  try {
    for (const port of ports) closers.push(await createPortBridge(port, path.join(bridgeDir, `${port}.sock`)))
    const commandArgs = await linuxMountArgs({ readPaths: reads, writePaths: writable })
    const skillsRoot = path.join(workspace, '.fantasy-skills')
    await mkdir(skillsRoot, { recursive: true, mode: 0o700 })
    if ((await lstat(skillsRoot)).isSymbolicLink() || await realpath(skillsRoot) !== skillsRoot) throw new Error('Invalid skill snapshot directory')
    commandArgs.push('--ro-bind', skillsRoot, skillsRoot)
    await maskPrivateFiles(commandArgs, writable, skillsDir)
    commandArgs.push('--ro-bind', bridgeDir, '/fantasy-network', '--ro-bind', helperFile, '/fantasy-bridge.py', '--chdir', workspace,
      '--', '/usr/bin/python3', '-I', '/fantasy-bridge.py', ports.join(','), executable, ...args)
    return { command: bwrap, args: commandArgs, mode: 'linux', cleanup }
  } catch (error) { await cleanup(); throw error }
}

/** Helpers have no network bridge and no access to any server credential. */
export async function createLinuxFileSandbox({ executable, args, readPaths = [], writePaths = [], maskPaths, cwd }) {
  const commandArgs = await linuxMountArgs({ readPaths, writePaths })
  // Mask only untrusted workspace directories, never trusted runtime files.
  await maskPrivateFiles(commandArgs, maskPaths ?? writePaths, undefined)
  commandArgs.push('--chdir', cwd, '--', executable, ...args)
  return { command: bwrap, args: commandArgs, mode: 'linux' }
}
