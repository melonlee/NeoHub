/**
 * A Node binary is only shippable if the dynamic linker can satisfy it on a
 * machine that has nothing installed but macOS itself. A Homebrew build links
 * a dozen dylibs under /opt/homebrew and starts fine on the build machine,
 * so nothing catches it until a user opens the app and the server never comes
 * up. This check runs on the copy that goes into the bundle.
 */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'

const system = dependency => dependency.startsWith('/usr/lib/') || dependency.startsWith('/System/')

/** Every non-system Mach-O dependency of `file`, transitively (`otool -L` lists only direct ones). */
export function foreignDependencies(file) {
  const found = new Set()
  const visited = new Set()
  const queue = [realpathSync(file)]
  while (queue.length) {
    const current = queue.pop()
    if (visited.has(current)) continue
    visited.add(current)
    const output = execFileSync('/usr/bin/otool', ['-L', current], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 })
    for (const line of output.split('\n').slice(1)) {
      const dependency = line.match(/^\t(\S+)\s+\(/)?.[1]
      if (!dependency || system(dependency)) continue
      let resolved
      try { resolved = realpathSync(dependency) } catch { found.add(dependency); continue }
      if (system(resolved)) continue
      found.add(dependency)
      queue.push(resolved)
    }
  }
  return [...found].sort()
}

export function assertPortableNode(file) {
  if (process.platform !== 'darwin') return
  const foreign = foreignDependencies(file)
  if (!foreign.length) return
  throw new Error(`${file} 依赖 macOS 自带之外的库，装到用户机器上会起不来：\n  ${foreign.join('\n  ')}\n请用 npm run node:setup 安装的自包含 Node 打包，不要用 Homebrew 的 node。`)
}
