import { execFile } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const run = promisify(execFile)

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PINNED_ROOT = path.join(PROJECT_ROOT, '.runtimes', 'node')

/**
 * Directories a sandbox must never grant wholesale, even read-only: they hold
 * the user's documents, every other process's state, or the host's secrets.
 */
const HOST_ROOTS = ['/', '/Users', '/home', '/root', '/private', '/private/tmp', '/tmp', '/var', '/var/tmp', '/etc']

export function assertNotHostRoot(resolved) {
  if ([...HOST_ROOTS, os.homedir(), process.cwd()].includes(resolved)) throw new Error('runtimeReadPaths 不能授予宿主目录的广泛读取权限。')
  return resolved
}

/** Mach-O dependencies under these prefixes are already readable in every profile. */
const systemLibrary = dependency => dependency.startsWith('/usr/lib/') || dependency.startsWith('/System/')

const cache = new Map()

/**
 * Everything the dynamic linker must open to start `executable`, as sandbox read paths.
 *
 * An official nodejs.org build links only system libraries and resolves to just
 * itself. A Homebrew (or nvm-with-shared-libs) build pulls in a dozen dylibs
 * under its own prefix, and dyld aborts the worker before it runs a single line
 * when they are missing from the policy. `otool -L` reports direct dependencies
 * only, so the graph is walked transitively.
 */
export async function executableReadPaths(executable) {
  if (process.platform !== 'darwin') return [executable] // bubblewrap ro-binds /usr, /lib and /lib64 wholesale
  const cached = cache.get(executable)
  if (cached) return cached
  const paths = Object.freeze([executable, ...await dependencyPaths(executable)])
  cache.set(executable, paths)
  return paths
}

async function dependencyPaths(executable) {
  const directories = new Set()
  const visited = new Set()
  const queue = [executable]
  while (queue.length) {
    const file = queue.pop()
    if (visited.has(file)) continue
    visited.add(file)
    let output
    try { ({ stdout: output } = await run('/usr/bin/otool', ['-L', file], { maxBuffer: 4 * 1024 * 1024 })) }
    catch (error) {
      // Silently returning nothing would reproduce the dyld abort with a far worse message.
      if (file !== executable) continue
      throw new Error(`无法解析 ${file} 的运行时依赖（${error.message}）。请运行 npm run node:setup 安装自包含的 Node，或先装上 Xcode 命令行工具（xcode-select --install）。`)
    }
    for (const line of output.split('\n').slice(1)) {
      const dependency = line.match(/^\t(\S+)\s+\(/)?.[1]
      if (!dependency || systemLibrary(dependency)) continue
      let resolved
      try { resolved = await realpath(dependency) } catch { continue } // a weak/optional link that is not installed
      if (systemLibrary(resolved)) continue
      directories.add(assertNotHostRoot(path.dirname(resolved)))
      queue.push(resolved)
    }
  }
  for (const directory of [...directories]) {
    // Homebrew's OpenSSL reads its config from the formula's etc directory and
    // refuses to start the process without it. Grant that one directory rather
    // than the whole prefix, which also holds every other formula's config.
    const formula = directory.match(/^(.*)\/Cellar\/(openssl@[\w.]+)\/[^/]+\/lib$/)
    if (!formula) continue
    try { directories.add(assertNotHostRoot(await realpath(path.join(formula[1], 'etc', formula[2])))) } catch { /* no config shipped */ }
  }
  return [...directories]
}

let pinned
/**
 * The Node that runs sandboxed children: the pinned self-contained runtime when
 * `npm run node:setup` has installed one, else this process's own binary with
 * its dependencies resolved. The whole runtime directory is readable, not just
 * the binary, because `bin/npm` is a symlink into `lib/node_modules`.
 */
export async function resolveNodeRuntime() {
  if (pinned === undefined) {
    const executable = path.join(PINNED_ROOT, 'bin', 'node')
    try { await access(executable, constants.X_OK); pinned = { executable: await realpath(executable), readPaths: [await realpath(PINNED_ROOT)] } }
    catch { pinned = null }
  }
  if (pinned) return pinned
  const executable = await realpath(process.execPath)
  return { executable, readPaths: await executableReadPaths(executable) }
}
