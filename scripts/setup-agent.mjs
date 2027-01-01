#!/usr/bin/env node
/** Build the reviewed CCB source locally. No global installation or browser setup. */
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { installedRuntime, runtimeExecutable, runtimeRoot, setupNodeRuntime } from './setup-node-runtime.mjs'

const repository = 'https://github.com/claude-code-best/claude-code.git'
const commit = '77a7934e15d69da13879112ed7db695c9ee7a52a'
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const runtime = join(project, '.runtimes', 'ccb')
const source = join(runtime, 'source')
const env = { ...process.env, HUSKY: '0', CLAUDE_CODE_SKIP_CHROME_MCP_SETUP: '1' }
// Ambient feature flags must not silently change the reviewed build profile.
for (const key of Object.keys(env)) if (/^(FEATURE_|MYSQL_|LLMKEY$|MODEL_CROSS_|SEEDUPLEX_|IMAGE_API_)/i.test(key)) delete env[key]
// Opt-in bypass for environments with stale shell proxy settings.
if (process.argv.includes('--no-proxy')) {
  for (const key of Object.keys(env)) if (/^(https?|all)_proxy$/i.test(key)) delete env[key]
  env.NO_PROXY = '*'
}
const gitPrefix = process.argv.includes('--no-proxy') ? ['-c', 'http.proxy='] : []
const patches = ['0001-preserve-tool-result-images.patch', '0002-scope-host-skill-catalog.patch', '0003-isolate-build-output.patch', '0004-refresh-host-skill-catalog-on-resume.patch', '0005-ignore-blank-read-pages.patch'].map(name => ({
  name, file: join(project, 'scripts', 'ccb-patches', name),
  sha256: createHash('sha256').update(readFileSync(join(project, 'scripts', 'ccb-patches', name))).digest('hex'),
}))

function run(command, args, { capture = false, cwd = source, timeout = 600_000, childEnv = env } = {}) {
  const result = spawnSync(command, args, {
    cwd, env: childEnv, encoding: 'utf8', timeout,
    stdio: capture ? 'pipe' : 'inherit', maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.error?.message || [result.stderr, result.stdout].filter(Boolean).map(s => s.trim()).filter(Boolean).join('\n') || `exit ${result.status}`}`)
  }
  return result.stdout?.trim() || ''
}

try {
  mkdirSync(runtime, { recursive: true })
  // The workers run under a Seatbelt policy that grants only macOS's own
  // libraries, which a Homebrew node cannot start under. Linux keeps using the
  // image's node: bubblewrap ro-binds /usr wholesale, so its libraries are there.
  if (process.platform === 'darwin') setupNodeRuntime({ noProxy: process.argv.includes('--no-proxy') })
  const pinnedNode = installedRuntime() ? realpathSync(runtimeExecutable) : null
  const agentNode = pinnedNode || realpathSync(process.execPath)
  // The whole runtime directory, because bin/npm is a symlink into lib/node_modules
  // and ccb-runtime.js puts bin on the agent's PATH.
  const agentNodeReadPath = pinnedNode ? realpathSync(runtimeRoot) : dirname(agentNode)
  const bunCandidate = process.env.BUN_PATH || (existsSync(join(homedir(), '.bun', 'bin', 'bun')) ? join(homedir(), '.bun', 'bin', 'bun') : 'bun')
  const bunVersion = run(bunCandidate, ['--version'], { cwd: project, capture: true })
  const [major, minor, patch] = bunVersion.split('.').map(Number)
  if (!(major > 1 || (major === 1 && (minor > 3 || (minor === 3 && patch >= 11))))) throw new Error('Bun >=1.3.11 is required')
  if (!existsSync(source)) {
    const seed = process.env.CCB_SOURCE_SEED
    // Fetch only the reviewed revision. Never leave a half-cloned source
    // directory behind if the network drops partway through setup.
    const staging = mkdtempSync(join(runtime, 'checkout-'))
    const git = (...args) => run('git', [...gitPrefix, ...args], { cwd: staging })
    try {
      git('init', '--quiet')
      git('remote', 'add', 'origin', repository)
      console.log('Fetching Claude Code Best (CCB) at the reviewed revision…')
      git('-c', 'http.version=HTTP/1.1', '-c', 'http.lowSpeedLimit=1024', '-c', 'http.lowSpeedTime=45', 'fetch', '--no-tags', '--depth=1', seed || 'origin', commit)
      git('checkout', '--detach', commit)
      renameSync(staging, source)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
  const actualCommit = run('git', ['rev-parse', 'HEAD'], { capture: true })
  if (actualCommit !== commit) throw new Error(`Refusing unexpected source checkout ${actualCommit}; expected ${commit}. Move ${source} aside and rerun.`)
  const changes = run('git', ['status', '--porcelain', '--untracked-files=no'], { capture: true })
  if (changes) throw new Error(`Refusing modified source checkout. Preserve your changes and restore ${source} before rebuilding.\n${changes}`)
  // Generated bundles belong to this local installation, not the pinned source.
  // Keep upstream .gitignore untouched, and retain older bundles for workers.
  const excludePath = resolve(source, run('git', ['rev-parse', '--git-path', 'info/exclude'], { capture: true }))
  const excludeText = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
  const buildExclude = '/dist-fantasy-*/'
  if (!excludeText.split(/\r?\n/).includes(buildExclude)) {
    mkdirSync(dirname(excludePath), { recursive: true })
    writeFileSync(excludePath, `${excludeText}${excludeText && !excludeText.endsWith('\n') ? '\n' : ''}${buildExclude}\n`)
  }
  const version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version
  console.log(`Installing locked CCB ${version} dependencies (${commit}) with lifecycle scripts disabled…`)
  // Upstream pins mirror tarball URLs. Use the official registry while retaining
  // every dependency version and integrity hash, then restore the exact source.
  const lockPath = join(source, 'bun.lock')
  const originalLock = readFileSync(lockPath, 'utf8')
  const installLock = originalLock.replaceAll('https://registry.npmmirror.com/', 'https://registry.npmjs.org/')
  try {
    writeFileSync(lockPath, installLock)
    run(bunCandidate, ['install', '--frozen-lockfile', '--ignore-scripts'])
  } finally {
    writeFileSync(lockPath, originalLock)
  }
  // This reviewed upstream script installs only the ripgrep executable. Chrome
  // registration and all other package lifecycle scripts remain disabled.
  run(process.execPath, ['scripts/postinstall.cjs'])
  const rg = join(source, 'src', 'utils', 'vendor', 'ripgrep', `${process.arch}-${process.platform}`, process.platform === 'win32' ? 'rg.exe' : 'rg')
  if (!existsSync(rg)) throw new Error('The required ripgrep download failed; check network access and rerun setup.')
  console.log('Building reviewed CCB source…')
  // Each build has a separate directory. Active workers may still import
  // chunks from the previous bundle; never delete or overwrite their files.
  // Publish the new manifest only after verification, retaining the working
  // runtime if this build fails.
  const buildDirectory = `dist-fantasy-${randomUUID()}`
  // Keep the upstream checkout clean and reproducible: reviewed compatibility
  // patches affect this build only, and the manifest records their hashes.
  const applied = []
  try {
    for (const patch of patches) {
      run('git', ['apply', '--check', patch.file])
      run('git', ['apply', patch.file])
      applied.push(patch)
    }
    run(bunCandidate, ['run', 'build.ts'], { childEnv: { ...env, FANTASYAI_CCB_BUILD_DIR: buildDirectory } })
  } finally {
    for (const patch of applied.reverse()) run('git', ['apply', '--reverse', patch.file])
  }
  const cli = join(source, buildDirectory, 'cli-node.js')
  if (!existsSync(cli)) throw new Error('Upstream build did not generate cli-node.js')
  const verificationHome = join(runtime, 'verification-home')
  mkdirSync(verificationHome, { recursive: true })
  const offlineEnv = {
    PATH: process.env.PATH, HOME: verificationHome,
    CLAUDE_CONFIG_DIR: join(verificationHome, '.claude'),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
  // Verify with the Node the workers will actually use, and record that one.
  const cliVersion = run(agentNode, [cli, '--version'], { capture: true, childEnv: offlineEnv, cwd: verificationHome, timeout: 30_000 })
  const help = run(agentNode, [cli, '--permission-prompt-tool', 'stdio', '--max-turns', '1', '--help'], { capture: true, childEnv: offlineEnv, cwd: verificationHome, timeout: 30_000 })
  // Permission transport and turn budget are deliberately hidden in upstream help.
  for (const option of ['--input-format', '--output-format', '--resume']) {
    if (!help.includes(option)) throw new Error(`Built CLI lacks required headless option ${option}`)
  }
  const manifest = {
    schemaVersion: 1, engine: 'ccb', provenance: 'git-source-build', repository,
    commit, version, cliVersion, builtAt: new Date().toISOString(), bunVersion,
    dependencyTransport: 'registry.npmjs.org; upstream versions and integrity hashes retained',
    patches: patches.map(({ name, sha256 }) => ({ name, sha256 })),
    command: agentNode, args: [cli],
    // Never a derived dependency directory: a Homebrew path like
    // /opt/homebrew/Cellar/<pkg>/<version>/lib disappears on the next upgrade
    // and a stale manifest would fail every run. Those are resolved live when
    // the sandbox is built (server/node-runtime.js).
    runtimeReadPaths: [source, agentNodeReadPath],
    verification: { version: true, headlessHelp: true, modelRequest: false },
  }
  const temporaryManifest = join(runtime, 'manifest.json.tmp')
  writeFileSync(temporaryManifest, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporaryManifest, join(runtime, 'manifest.json'))
  console.log(`CCB runtime ready: ${cliVersion}\nManifest: ${join(runtime, 'manifest.json')}`)
} catch (error) {
  console.error(`Agent setup failed: ${error.message}\nNo new runtime manifest was published. Check Git, Bun and network access, then retry npm run agent:prepare.`)
  process.exitCode = 1
}
