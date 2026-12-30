#!/usr/bin/env node
/**
 * Install the self-contained Node that runs every sandboxed child and ships
 * inside the desktop app, at .runtimes/node.
 *
 *   npm run node:setup            (add --no-proxy to ignore ambient proxy settings)
 *
 * An official nodejs.org build links only against macOS's own libraries, so it
 * starts under a Seatbelt policy that grants nothing but /usr and /System, and
 * it keeps working on a user's machine. A Homebrew node does neither.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPortableNode } from './portable-node.mjs'

const VERSION = 'v24.22.2' // LTS Krypton; module ABI 137, which better-sqlite3 publishes a prebuild for
const CHECKSUMS = {
  'darwin-arm64': 'aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a',
  'darwin-x64': 'd5e336d588c45be0c37dbd52cc29895593009ca4997a77a1fd02815131ed0e52',
  'linux-x64': '361718c444e49af2ca5a110c83ba6a8901143f23ab285ebbef0341f391f482a9',
}

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const runtimeRoot = join(project, '.runtimes', 'node')
export const runtimeExecutable = join(runtimeRoot, 'bin', 'node')

export function installedRuntime() {
  try {
    const manifest = JSON.parse(readFileSync(join(runtimeRoot, 'manifest.json'), 'utf8'))
    if (manifest.version === VERSION && existsSync(runtimeExecutable)) return manifest
  } catch { /* absent, unreadable or half-written */ }
  return null
}

export function setupNodeRuntime({ noProxy = false, log = console.log } = {}) {
  const target = `${process.platform}-${process.arch}`
  const sha256 = CHECKSUMS[target]
  if (!sha256) throw new Error(`没有为 ${target} 固定 Node ${VERSION} 的校验和。请在 scripts/setup-node-runtime.mjs 的 CHECKSUMS 里补上。`)
  const existing = installedRuntime()
  if (existing) { log(`Node runtime already installed: ${VERSION} (${target})`); return existing }

  const archive = `node-${VERSION}-${target}.tar.gz`
  const url = `https://nodejs.org/dist/${VERSION}/${archive}`
  // A partially extracted directory would be picked up as a working runtime
  // forever, so everything happens in a scratch directory and is renamed last.
  // It sits beside the target so the rename cannot cross a filesystem.
  mkdirSync(dirname(runtimeRoot), { recursive: true })
  const scratch = mkdtempSync(`${runtimeRoot}-staging-`)
  try {
    const tarball = join(scratch, archive)
    log(`Downloading ${url}`)
    // curl honours https_proxy/all_proxy; global fetch() does not, and this
    // machine needs a proxy for part of the internet.
    execFileSync('/usr/bin/curl', ['-fsSL', '--proto', '=https', ...(noProxy ? ['--noproxy', '*'] : []), '-o', tarball, url], { stdio: 'inherit' })

    const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex')
    if (actual !== sha256) throw new Error(`${archive} 校验和不符：期望 ${sha256}，实际 ${actual}。`)

    const unpacked = join(scratch, 'node')
    mkdirSync(unpacked)
    execFileSync('/usr/bin/tar', ['-xzf', tarball, '-C', unpacked, '--strip-components=1'], { stdio: 'inherit' })

    const executable = join(unpacked, 'bin', 'node')
    const reported = execFileSync(executable, ['-p', 'process.version'], { encoding: 'utf8' }).trim()
    if (reported !== VERSION) throw new Error(`解压出的 Node 自报 ${reported}，与固定的 ${VERSION} 不符。`)
    assertPortableNode(executable)

    writeFileSync(join(unpacked, 'manifest.json'), `${JSON.stringify({
      schemaVersion: 1, version: VERSION, platform: process.platform, arch: process.arch,
      sha256, url, installedAt: new Date().toISOString(),
    }, null, 2)}\n`)

    rmSync(runtimeRoot, { recursive: true, force: true })
    renameSync(unpacked, runtimeRoot)
    log(`Node runtime ready: ${VERSION} (${target})\n  ${runtimeExecutable}`)
    return installedRuntime()
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try { setupNodeRuntime({ noProxy: process.argv.includes('--no-proxy') }) }
  catch (error) { console.error(`Node runtime setup failed: ${error.message}`); process.exitCode = 1 }
}
