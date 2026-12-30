import { spawn } from 'node:child_process'
import { mkdir, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSandbox, helperCommand, seatbeltReadRules } from './agent/sandbox.js'
import { resolveNodeRuntime } from './node-runtime.js'
import { secureDirectory } from './files.js'

const moduleDir = dirname(fileURLToPath(import.meta.url))

// Workspace contents remain untrusted even after a worker exits: an approved
// shell may have detached a process. Perform uploads and collection under an
// OS policy as well, so a symlink race cannot turn host filesystem I/O into a
// confused deputy. The helper receives no model or browser credentials.
export async function runFileOperation(operation, { dataDir, session, run, uploads = [], libraryFiles = [], outputDir }) {
  const sandbox = await checkSandbox()
  if (!sandbox.available) throw new Error(sandbox.reason)
  // The workspace lives under the data directory, or under the desktop's visible workspace root.
  const workspaceRoot = session.workspaceRoot || dataDir
  await secureDirectory(workspaceRoot, session.workspaceDir, false)
  const trustedUnder = async (base, target) => {
    const rel = relative(resolve(base), resolve(target))
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('File operation escaped the data directory')
    // Do not resolve a workspace symlink into an expanded OS permission.
    return join(await realpath(base), rel)
  }
  const trustedPath = target => trustedUnder(dataDir, target)
  const workspace = await trustedUnder(workspaceRoot, session.workspaceDir)
  let writeRoot
  if (operation === 'prepare' || operation === 'read-uploads') {
    writeRoot = join(session.root, 'tmp', run.id)
    await secureDirectory(dataDir, writeRoot)
  } else if (operation === 'archive') {
    writeRoot = join(dataDir, 'artifacts', run.userId, run.id)
    await mkdir(writeRoot, { recursive: true, mode: 0o700 })
  } else throw new Error('Unknown file operation')
  writeRoot = await trustedPath(writeRoot)
  const { executable, readPaths } = await resolveNodeRuntime()
  const helper = join(moduleDir, 'file-worker.mjs')
  const reads = [...readPaths, helper, join(moduleDir, 'files.js'), join(moduleDir, 'http.js'), join(moduleDir, '..', 'package.json')]
  const quote = JSON.stringify
  const profile = `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.cfprefsd.daemon"))
(allow file-read-metadata)
(allow file-read* (literal "/") (subpath "/System") (subpath "/Library/Apple") (subpath "/usr") (subpath "/bin") (subpath "/sbin") (literal "/private/etc/localtime") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom") ${await seatbeltReadRules(reads)})
(allow file-read* ${[workspace, writeRoot].map(file => `(subpath ${quote(file)})`).join(' ')})
(allow file-write* (subpath ${quote(writeRoot)}) ${operation === 'prepare' ? `(subpath ${quote(workspace)})` : ''})
(deny file-write-unlink file-write-create (literal ${quote(workspace)}) (literal ${quote(writeRoot)}))
(allow file-read* file-write* (literal "/dev/null") (subpath "/dev/fd"))
(deny file-read-data file-write* (regex #"(^|/)\\.env($|[./])"))
`
  // The Linux backend grants the same two subtrees through bubblewrap mounts:
  // the helper may only write the operation's write root (plus the workspace
  // while preparing uploads) and read its own trusted runtime files.
  const writePaths = operation === 'prepare' ? [workspace, writeRoot] : [writeRoot]
  const command = await helperCommand({ profile, executable, args: [helper], chdir: writeRoot,
    readPaths: [...reads, ...(operation === 'prepare' ? [] : [workspace])], writePaths, maskPaths: [workspace, writeRoot] })
  const payload = { operation, dataDir, session, run: { id: run.id, userId: run.userId, ...(operation === 'read-uploads' ? { files: (run.files || []).map(({ name, size }) => ({ name, size })) } : {}) }, outputDir,
    uploads: uploads.map(file => ({ name: file.name, contentBase64: file.content.toString('base64'), ...(file.extractedText !== undefined ? { extractedText: file.extractedText, extractedName: file.extractedName } : {}), ...(file.derivedFiles?.length ? { derivedFiles: file.derivedFiles.map(derived => ({ name: derived.name, contentBase64: derived.content.toString('base64') })) } : {}) })),
    libraryFiles: libraryFiles.map(file => ({ name: file.name, contentBase64: file.content.toString('base64') })) }
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      cwd: moduleDir,
      env: { PATH: '/usr/bin:/bin', HOME: writeRoot, TMPDIR: writeRoot, LANG: 'en_US.UTF-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let output = '', diagnostic = '', failure
    const timer = setTimeout(() => { failure = new Error('File operation timed out'); child.kill('SIGKILL') }, 30_000)
    timer.unref()
    child.stdout.on('data', chunk => {
      output += chunk.toString('utf8')
      if (output.length > (operation === 'read-uploads' ? 12 : 1) * 1024 * 1024) { failure = new Error('File operation output exceeded limit'); child.kill('SIGKILL') }
    })
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-2000) })
    child.stdin.on('error', () => {})
    child.once('error', error => { failure = error })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (failure) { reject(failure); return }
      try {
        if (!output) throw new Error(`Sandboxed file operation failed (${signal || code}): ${diagnostic}`)
        const result = JSON.parse(output)
        if (code !== 0 || result.error) throw Object.assign(new Error(result.error?.message || 'File operation failed'), { code: result.error?.code || 'FILE_OPERATION_FAILED' })
        resolve(result.value)
      } catch (error) { reject(error) }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}
