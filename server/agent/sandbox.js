import { access, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { constants } from 'node:fs'
import { checkLinuxSandbox, createLinuxSandbox, createLinuxFileSandbox } from './linux-sandbox.js'
import { assertNotHostRoot, executableReadPaths } from '../node-runtime.js'

export async function resolveExecutable(command) {
  if (!command) throw new Error('CCB runtime 尚未安装，请运行 npm run agent:setup。')
  const candidates = command.includes('/') ? [path.resolve(command)] : (process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, command))
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); return await realpath(candidate) } catch { /* try next */ }
  }
  throw new Error('找不到配置的 CCB runtime 可执行文件。')
}

/** Strong isolation only: macOS Seatbelt or Linux bubblewrap. There is no unsandboxed fallback. */
export async function checkSandbox(mode = 'auto') {
  if (!['auto', 'macos', 'linux'].includes(mode)) return { available: false, mode, reason: '仅支持 macOS Seatbelt 与 Linux bubblewrap 强隔离；不允许无沙箱运行。' }
  const backend = mode === 'auto' ? { darwin: 'macos', linux: 'linux' }[process.platform] : mode
  if (!backend) return { available: false, mode: 'auto', reason: '当前平台缺少已实现的强隔离后端。请使用 macOS，或使用安装了 bubblewrap 的 Linux。' }
  if (backend === 'linux') return checkLinuxSandbox()
  if (process.platform !== 'darwin') return { available: false, mode: 'macos', reason: 'macOS Seatbelt 沙箱只可在 macOS 上运行。' }
  try { await access('/usr/bin/sandbox-exec', constants.X_OK); return { available: true, mode: 'macos' } }
  catch { return { available: false, mode: 'macos', reason: '系统缺少 /usr/bin/sandbox-exec。' } }
}

const quote = value => JSON.stringify(value)
const beneath = (child, root) => child === root || child.startsWith(root + path.sep)

/** Seatbelt read rules for a path list; a directory grants its whole subtree, a file only itself. */
export async function seatbeltReadRules(paths) {
  return (await Promise.all(paths.map(async value => `(${(await stat(value)).isDirectory() ? 'subpath' : 'literal'} ${quote(value)})`))).join(' ')
}

/**
 * Seatbelt and bubblewrap both apply to the worker and all of its descendants.
 * Runtime paths are trusted install directories, never a repository root. Every
 * check below runs before the backend split, so switching platforms can never
 * widen the granted permissions.
 */
/**
 * `hostAccess` (desktop): the agent may read the whole disk and write anywhere in the user's home,
 * so it can work on files outside its workspace. Keychains, SSH keys and .env files stay closed.
 * `fullAccess` (desktop, full permission mode): nothing is closed and any network destination is
 * open; only the skill snapshots stay immutable.
 */
export async function createSandbox({ command, args, context, runtimeReadPaths = [], networkProxyPort, mode = 'auto', hostAccess = false, fullAccess = false }) {
  const availability = await checkSandbox(mode)
  if (!availability.available) throw new Error(availability.reason)
  const executable = await resolveExecutable(command)
  const writable = await Promise.all(['workspaceDir', 'homeDir', 'configDir', 'tmpDir'].map(key => realpath(context[key])))
  const output = await realpath(context.outputDir)
  if (!beneath(output, writable[0])) throw new Error('产物目录必须位于当前工作区内。')
  // The interpreter's own dynamic dependencies, or dyld aborts the worker
  // before it runs a line. A self-contained runtime resolves to just itself.
  const reads = [...await executableReadPaths(executable)]
  for (const value of runtimeReadPaths) reads.push(assertNotHostRoot(await realpath(value)))
  const gateway = new URL(context.gatewayUrl)
  if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1' || !gateway.port || gateway.username || gateway.password) throw new Error('模型网关必须是绑定 127.0.0.1 独立端口的 HTTP 服务。')
  if (networkProxyPort !== undefined && (!Number.isInteger(networkProxyPort) || networkProxyPort < 1 || networkProxyPort > 65535)) throw new Error('联网代理端口无效。')
  // A skill snapshot is validated once for every backend before it is mounted
  // or named in a policy. Linux masks the same subtree through bubblewrap.
  let skills
  if (context.skillsDir) {
    skills = await realpath(context.skillsDir)
    if (!beneath(skills, writable[0]) || skills === writable[0]) throw new Error('技能目录必须位于当前工作区内。')
  }
  if (availability.mode === 'linux') return createLinuxSandbox({ executable, args, context, writable, reads, networkProxyPort, skillsDir: skills })
  const readRules = await seatbeltReadRules(reads)
  // Every generation of a worker must lack writes to the reserved skill
  // subtree, including runs with no skills. A lingering descendant from an
  // earlier turn cannot mutate a future turn's validated skill snapshot.
  const skillRoot = path.join(writable[0], '.fantasy-skills')
  let skillRules = ''
  if (skills) {
    const ancestors = []; let directory = skills
    while (directory !== writable[0]) { ancestors.push(directory); directory = path.dirname(directory) }
    // Seatbelt can deny the valid snapshot when a regex and a negated
    // subpath share one filter. Grant only this run's read-only skill tree.
    skillRules = `(deny file-read-data (regex #"(^|/)\\.claude/(skills|commands|agents)/"))
(allow file-read-data (subpath ${quote(path.join(skills, '.claude', 'skills'))}))
(deny file-write* (subpath ${quote(skills)}))\n(deny file-write-unlink file-write-create ${ancestors.map(value => `(literal ${quote(value)})`).join(' ')})\n`
  }
  const profile = fullAccess ? `(version 1)
(allow default)
(deny file-write* (subpath ${quote(skillRoot)}))
${skillRules}` : `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.cfprefsd.daemon"))
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/System") (subpath "/Library/Apple") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (literal "/private/etc/localtime") (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") ${readRules})
(allow file-read* (literal "/private/etc/ssl/openssl.cnf") (literal "/private/etc/ssl/cert.pem"))
(allow file-read* file-write* ${writable.map(value => `(subpath ${quote(value)})`).join(' ')})
(deny file-write-unlink file-write-create ${writable.map(value => `(literal ${quote(value)})`).join(' ')})
(allow file-read* file-write* (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))
${hostAccess ? hostAccessRules() : ''}
(deny file-write* (subpath ${quote(skillRoot)}))
${skillRules}
(deny file-read-data file-write* (regex #"(^|/)\\.env($|[./])"))
(deny file-read-data (regex #"(^|/)\\.claude/settings(\\.local)?\\.json$"))
${networkProxyPort === undefined ? '' : `(allow network-outbound (remote ip "localhost:${networkProxyPort}"))`}
(allow network-outbound (remote ip "localhost:${gateway.port}"))
`
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, executable, ...args], mode: availability.mode }
}

// Folders (and files) in the user's home that hold credentials; closed even with host access.
// The last is the desktop app's saved sign-in (desktop/main.mjs).
const CLOSED_HOME_FOLDERS = ['Library/Keychains', '.ssh', '.gnupg', '.aws', 'Library/Cookies', 'Library/Application Support/FantasyAI/session.json', 'Library/Application Support/Miaoxiang-Open/session.json', 'Library/Application Support/NeoHub/session.json']

function hostAccessRules() {
  const home = JSON.stringify(os.homedir())
  const closed = CLOSED_HOME_FOLDERS.map(part => `(subpath ${JSON.stringify(path.join(os.homedir(), part))})`).join(' ')
  return `(allow file-read*)
(allow file-write* (subpath ${home}) (subpath "/private/tmp") (subpath "/private/var/folders"))
(deny file-read-data file-write* ${closed})`
}

/**
 * Privileged helpers (upload preparation, artifact collection, skill snapshots)
 * run under the same strong isolation as the worker. The caller supplies the
 * Seatbelt policy for macOS and the equivalent mount sets for Linux; a missing
 * backend fails the operation instead of running the helper unsandboxed.
 */
export async function helperCommand({ profile, executable, args = [], readPaths = [], writePaths = [], maskPaths, chdir, mode = 'auto' }) {
  const availability = await checkSandbox(mode)
  if (!availability.available) throw new Error(availability.reason)
  if (availability.mode === 'linux') return createLinuxFileSandbox({ executable, args, readPaths, writePaths, maskPaths, cwd: chdir })
  return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, executable, ...args], mode: availability.mode }
}

/** Check an existing path or the nearest existing ancestor for new file creation. */
/** Desktop: a path in the user's home (with `anywhere`, on the whole disk), outside the closed folders and never a .env file. */
export async function isHostPath(candidate, workspaceDir, { anywhere = false } = {}) {
  if (typeof candidate !== 'string' || candidate.includes('\0')) return false
  const target = path.resolve(workspaceDir, candidate.replace(/^~(?=$|\/)/, os.homedir()))
  if (target.split(path.sep).some(part => part === '.env' || part.startsWith('.env.'))) return false
  if (!anywhere && !beneath(target, os.homedir())) return false
  return !CLOSED_HOME_FOLDERS.some(part => beneath(target, path.join(os.homedir(), part)))
}

export async function isWorkspacePath(candidate, workspaceDir) {
  if (typeof candidate !== 'string' || candidate.includes('\0')) return false
  const root = await realpath(workspaceDir)
  const lexicalRoot = path.resolve(workspaceDir)
  let current = path.resolve(lexicalRoot, candidate)
  if ((!beneath(current, root) && !beneath(current, lexicalRoot)) || current.split(path.sep).some(part => part === '.env' || part.startsWith('.env.'))) return false
  while (true) {
    try { return beneath(await realpath(current), root) } catch (error) {
      if (error.code !== 'ENOENT') return false
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
  }
}
