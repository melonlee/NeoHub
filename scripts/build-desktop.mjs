#!/usr/bin/env node
// Builds the macOS application and DMG without a release service.
// The app carries its own runtime under Contents/Resources/runtime:
//   node/  the Node binary that runs the local server and the agent
//   ccb/   the CCB agent: its built bundle plus the few packages it imports
// and the app itself (server, built frontend, Lab data, production modules).
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPortableNode } from './portable-node.mjs'
import { installedRuntime, runtimeExecutable, runtimeRoot } from './setup-node-runtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stage = join(root, 'output', 'desktop-stage')
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options })
// Driven by the Node that ships in the app, so every native module it builds or
// downloads matches that binary's ABI. node-gyp's makefiles and prebuild-install
// shell out to a bare `node`, hence the PATH.
const npm = (args, options = {}) => run(runtimeExecutable, [join(runtimeRoot, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), ...args], {
  ...options, env: { ...process.env, PATH: `${join(runtimeRoot, 'bin')}:${process.env.PATH}`, ...options.env },
})
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const ARCH = 'arm64'

// Never the build machine's own Node: a Homebrew one links libraries that no
// user has, and the app's server would not start on their machine.
if (!installedRuntime()) throw new Error('缺少自包含的 Node 运行时。请先运行 npm run node:setup。')
// Ad hoc by default. Only use an explicitly selected identity.
const identity = process.env.FANTASY_MAC_IDENTITY && process.env.FANTASY_MAC_IDENTITY !== '-' ? process.env.FANTASY_MAC_IDENTITY : null
console.log(identity ? `Signing with Developer ID Application: ${identity}` : 'Signing ad hoc (no Developer ID)')

// 1. Frontend.
run('npm', ['run', 'build'])

// 2. Runtime: Node (the version the native modules were built for) and a trimmed CCB.
rmSync(stage, { recursive: true, force: true })
const runtime = join(stage, 'runtime')
mkdirSync(join(runtime, 'node', 'bin'), { recursive: true })
const bundledNode = join(runtime, 'node', 'bin', 'node')
cpSync(runtimeExecutable, bundledNode)
assertPortableNode(bundledNode)
const manifest = JSON.parse(readFileSync(join(root, '.runtimes', 'ccb', 'manifest.json'), 'utf8'))
const bundle = dirname(manifest.args[0])
if (!existsSync(join(bundle, 'cli-node.js'))) throw new Error('CCB is not built: run npm run agent:setup')
const ccb = join(runtime, 'ccb')
cpSync(bundle, join(ccb, 'dist'), { recursive: true, filter: source => !source.endsWith('.map') })
writeFileSync(join(ccb, 'package.json'), JSON.stringify({ name: 'fantasy-ccb-runtime', private: true, type: 'module' }))
// The bundle imports only these packages at runtime; everything else is inlined.
// CCB passes this dispatcher to Node's built-in fetch. Use the version from CCB's frozen install.
const undiciVersion = createRequire(manifest.args[0])('undici/package.json').version
npm(['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', 'ws', `undici@${undiciVersion}`, 'ajv', 'ajv-formats', 'node-fetch'], { cwd: ccb })
run(bundledNode, [join(ccb, 'dist', 'cli-node.js'), '--version'])
// Exercise the same proxy bypass the desktop uses to reach its local model gateway.
run(bundledNode, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict'
  import { createServer } from 'node:http'
  import { EnvHttpProxyAgent } from 'undici'
  const gateway = createServer((_req, res) => res.end('ok'))
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  const dispatcher = new EnvHttpProxyAgent({ httpProxy: 'http://127.0.0.1:1', noProxy: '127.0.0.1' })
  try {
    const response = await fetch('http://127.0.0.1:' + gateway.address().port, { dispatcher, signal: AbortSignal.timeout(5000) })
    assert.equal(await response.text(), 'ok')
  } finally {
    await dispatcher.close()
    await new Promise(resolve => gateway.close(resolve))
  }
`], { cwd: ccb })

// 3. The app: a production copy of the project with only what the desktop runs.
const app = join(stage, 'app')
for (const path of ['server', 'dist', 'resources', 'src/lib/capabilities.js', 'src/lib/errorText.js', 'src/lib/runTimeline.js']) {
  // Web downloads are distributed installers, never resources inside another installer.
  cpSync(join(root, path), join(app, path), { recursive: true, filter: source => !/\.dmg(?:\.blockmap)?$/i.test(source) })
}
// Every module of the main process (main, preload, …) and the menu bar icon; not the build hooks and assets.
for (const name of readdirSync(join(root, 'desktop'))) {
  if (/\.(?:mjs|cjs)$/.test(name) && name !== 'after-pack.cjs') cpSync(join(root, 'desktop', name), join(app, 'desktop', name))
}
for (const name of ['trayTemplate.png', 'trayTemplate@2x.png']) cpSync(join(root, 'desktop', 'build', name), join(app, 'desktop', 'build', name))
writeFileSync(join(app, 'package.json'), JSON.stringify({
  name: 'neohub', productName: 'NeoHub', version: pkg.version, type: 'module', main: 'desktop/main.mjs',
  dependencies: pkg.dependencies,
}, null, 2))
cpSync(join(root, 'package-lock.json'), join(app, 'package-lock.json'))
// Installed with the bundled Node, so better-sqlite3 and canvas match its ABI.
npm(['ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts=false'], { cwd: app })
// Load the staged server and exercise its native bindings before packaging.
run(bundledNode, ['--input-type=module', '-e', `
  import './server/app.js'
  import Database from 'better-sqlite3'
  import { createCanvas } from '@napi-rs/canvas'
  const db = new Database(':memory:')
  db.close()
  createCanvas(1, 1)
`], { cwd: app })

// 4. Package and make the DMG.
// electron-builder resolves relative paths against --projectDir, the staged app
// copy, so the committed config keeps them relative to the repository and they
// are made absolute here. Anything not listed, like the DMG's own /Applications
// link, is left alone.
const config = JSON.parse(readFileSync(join(root, 'desktop', 'electron-builder.json'), 'utf8'))
for (const [holder, key] of [[config.directories, 'output'], [config.directories, 'buildResources'], [config, 'afterPack'],
  [config.extraResources[0], 'from'], [config.mac, 'icon'], [config.mac, 'entitlements'], [config.mac, 'entitlementsInherit'],
  [config.dmg, 'icon'], [config.dmg, 'background'], [config, 'electronDist']]) holder[key] = join(root, holder[key])
const configPath = join(stage, 'electron-builder.json')
writeFileSync(configPath, JSON.stringify(config, null, 2))

const signing = identity
  ? [`-c.mac.identity=${identity}`, '-c.mac.hardenedRuntime=true', '-c.dmg.sign=true']
  : []
const builder = (target, env = {}) => run(join(root, 'node_modules', '.bin', 'electron-builder'), ['--mac', ...target, `--${ARCH}`, '--projectDir', app, '--config', configPath, ...signing, '--publish', 'never'], {
  env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false', ...env },
})
// The app first, then the DMG from it. Endpoint-security agents hold a fresh disk image open while
// they scan it, so plain unmounts fail with "Resource busy": the DMG step runs with the hdiutil
// wrapper in scripts/hdiutil-shim first on PATH, and waits and tries again if it still fails.
builder(['dir'])
const packaged = join(root, 'output', 'desktop', `mac-${ARCH}`, `${config.productName}.app`)
for (let attempt = 1; ; attempt += 1) {
  try { builder(['dmg', '--prepackaged', packaged], { PATH: `${join(root, 'scripts', 'hdiutil-shim')}:${process.env.PATH}` }); break } catch (error) {
    if (attempt >= 6) throw error
    console.log(`DMG attempt ${attempt} failed; trying again in 20 s`)
    execFileSync('/bin/sleep', ['20'])
  }
}
