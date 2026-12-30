import { spawn } from 'node:child_process'
import { realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSandbox, helperCommand, seatbeltReadRules } from './agent/sandbox.js'
import { resolveNodeRuntime } from './node-runtime.js'
import { secureDirectory } from './files.js'

// This function runs only in the restricted helper, not the privileged server.
export async function writeSkillSnapshot(context, snapshots) {
  const skillsDir = path.join(context.workspaceDir, '.fantasy-skills', context.runId || context.id)
  await secureDirectory(context.workspaceDir, skillsDir)
  for (const skill of snapshots) {
    if (!/^[a-z0-9-]{1,64}$/.test(skill.name)) throw new Error('Invalid skill name')
    const root = path.join(skillsDir, '.claude', 'skills', skill.name)
    await secureDirectory(context.workspaceDir, root)
    for (const file of skill.files) {
      if (typeof file.path !== 'string' || file.path.split('/').some(part => !part || part.startsWith('.')) || /[\\\x00-\x1f:]/.test(file.path)) throw new Error('Invalid skill path')
      const target = path.join(root, file.path)
      await secureDirectory(context.workspaceDir, path.dirname(target))
      await writeFile(target, Buffer.from(file.contentBase64, 'base64'), { flag: 'wx', mode: 0o600 })
    }
  }
  return { skillsDir }
}

export async function runSkillMaterialization(dataDir, context, snapshots) {
  const availability = await checkSandbox()
  if (!availability.available) throw new Error(availability.reason)
  // The workspace sits under the data directory, or under the desktop's visible workspace root.
  const workspaceRoot = context.workspaceRoot || dataDir
  await secureDirectory(workspaceRoot, context.workspaceDir, false)
  const relative = path.relative(path.resolve(workspaceRoot), path.resolve(context.workspaceDir))
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Skill workspace escaped the data directory')
  // Resolve only the trusted storage root. Resolving attacker-controlled child
  // paths here would accidentally grant the helper their symlink destination.
  const workspace = path.join(await realpath(workspaceRoot), relative)
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const { executable, readPaths } = await resolveNodeRuntime()
  const worker = path.join(moduleDir, 'skills-worker.mjs')
  // The worker imports this module, which reaches the sandbox backends; every
  // file on that import graph must stay readable or the helper cannot start.
  const reads = [...readPaths, worker, path.join(moduleDir, 'skills-materialize.js'), path.join(moduleDir, 'agent/sandbox.js'), path.join(moduleDir, 'agent/linux-sandbox.js'), path.join(moduleDir, 'node-runtime.js'), path.join(moduleDir, 'files.js'), path.join(moduleDir, 'http.js'), path.join(moduleDir, '../package.json')]
  const quote = JSON.stringify
  const profile = `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.cfprefsd.daemon"))
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/System") (subpath "/Library/Apple") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (literal "/private/etc/localtime") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") ${await seatbeltReadRules(reads)})
(allow file-read* file-write* (subpath ${quote(workspace)}))
(deny file-write-unlink file-write-create (literal ${quote(workspace)}))
(allow file-read* file-write* (literal "/dev/null") (subpath "/dev/fd"))
(deny file-read-data file-write* (regex #"(^|/)\\.env($|[./])"))
`
  // Linux grants the identical permission set through bubblewrap: the snapshot
  // workspace is the only writable mount and the runtime files stay read-only.
  const command = await helperCommand({ profile, executable, args: [worker], chdir: workspace, readPaths: reads, writePaths: [workspace] })
  const payload = JSON.stringify({ context: { workspaceDir: context.workspaceDir, runId: context.runId || context.id }, snapshots: snapshots.map(skill => ({ name: skill.name, files: skill.files.map(file => ({ path: file.path, contentBase64: (file.path === 'SKILL.md' ? skill.runtimeContent : file.content).toString('base64') })) })) })
  if (Buffer.byteLength(payload) > 48 * 1024 * 1024) throw new Error('启用技能的资源总大小超过 32 MB，请停用部分技能后重试。')
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, { cwd: moduleDir, env: { PATH: '/usr/bin:/bin', HOME: workspace, TMPDIR: workspace, LANG: 'en_US.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = '', failure
    const timer = setTimeout(() => { failure = new Error('技能准备超时。'); child.kill('SIGKILL') }, 30000)
    timer.unref()
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 65536) { failure = new Error('技能准备返回无效响应。'); child.kill('SIGKILL') } })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.once('error', error => { failure = error })
    child.once('close', code => {
      clearTimeout(timer)
      if (failure) return reject(failure)
      try {
        const result = JSON.parse(output)
        if (code !== 0 || result.error) throw Object.assign(new Error(result.error?.message || '技能准备失败。'), { code: result.error?.code })
        resolve(result.value)
      } catch (error) { reject(error) }
    })
    child.stdin.end(payload)
  })
}
