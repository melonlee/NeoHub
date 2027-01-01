// NeoHub for macOS.
//
// The window shows the same React app as the website, served by a local
// server (server/desktop.mjs, a plain Node child) that keeps conversations,
// runs and files on this Mac and runs the agent (CCB) here. Signing in,
// signing up and requesting an invite happen on the app's own pages; the
// account, allowance and groups live in the cloud. This process
// keeps the account token so the app opens signed in. Closing the window only
// hides it: the app stays in the menu bar until it is quit.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, session, shell, Tray } from 'electron'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createUsageReporter } from './analytics.mjs'
import { checkExport, writeExport } from './document-export.mjs'

app.setName('NeoHub')
app.setPath('userData', join(app.getPath('appData'), 'NeoHub'))
// Pick the UI language from the system list: Chinese unless no Chinese is listed.
const systemLanguages = app.getPreferredSystemLanguages()
const zh = !systemLanguages.length || systemLanguages.some(language => /^zh\b/i.test(language))
// The name people see (menu bar, window, tray, About); Finder and the Dock get it from the
// bundle's InfoPlist.strings (desktop/after-pack.cjs).
const APP_NAME = 'NeoHub'
app.setAboutPanelOptions({ applicationName: APP_NAME })
app.commandLine.appendSwitch('lang', zh ? 'zh-CN' : 'en-US')
const here = dirname(fileURLToPath(import.meta.url))
const appRoot = join(here, '..') // the project in development; Contents/Resources/app when packaged
const server = new URL(process.env.NEOHUB_CLOUD_URL || process.env.FANTASY_CLOUD_URL || 'http://127.0.0.1:3001')
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(server.hostname)
if (server.protocol !== 'https:' && !(local && server.protocol === 'http:')) throw new Error('FANTASY_CLOUD_URL must use HTTPS or localhost')
if (server.username || server.password || server.pathname !== '/' || server.search || server.hash) throw new Error('FANTASY_CLOUD_URL must be a server origin')
const CLOUD_URL = server.origin
const WORKSPACE_ROOT = process.env.FANTASY_WORKSPACE || join(homedir(), 'NeoHub')
const COOKIE = 'neohub_session'

// Packaged: a bundled Node runs the local server and the agent; development uses the local toolchain.
const bundled = app.isPackaged ? join(process.resourcesPath, 'runtime') : null
const NODE = bundled ? join(bundled, 'node', 'bin', 'node') : (process.env.FANTASY_DESKTOP_NODE || 'node')
const agentRuntime = () => {
  if (!bundled) return {} // the server reads .runtimes/ccb/manifest.json
  const ccb = join(bundled, 'ccb')
  return { command: NODE, args: [join(ccb, 'dist', 'cli-node.js')], runtimeReadPaths: [ccb, join(bundled, 'node')] }
}

let localServer = null // { child, url }
let mainWindow = null
let tray = null // the menu bar icon; kept here so it is not garbage-collected
let quitting = false // closing the window hides it, except while the app quits
let accountToken = '' // the signed-in account's token, sent with usage reports (desktop/analytics.mjs)
// Packaged builds carry their version; `npm run desktop` would report Electron's.
const appVersion = app.isPackaged ? app.getVersion() : JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')).version

// The sign-in is a file only this user can read, and the agent's sandbox keeps it closed
// (server/agent/sandbox.js). It is not in the keychain: builds are signed ad hoc, so each one is a
// new app to macOS, and every launch asked for the login password (refusing lost the sign-in).
const sessionFile = () => join(app.getPath('userData'), 'session.json')
async function readStoredSession() {
  // Earlier builds kept it in the keychain (session.bin): dropped unread, so nothing prompts.
  await rm(join(app.getPath('userData'), 'session.bin'), { force: true }).catch(() => {})
  try {
    const stored = JSON.parse(await readFile(sessionFile(), 'utf8'))
    return typeof stored?.token === 'string' && stored.cloudUrl === CLOUD_URL && stored.token && stored.user ? stored : null
  } catch { return null }
}
async function storeSession(value) {
  if (!value) { await rm(sessionFile(), { force: true }); return }
  await mkdir(app.getPath('userData'), { recursive: true })
  const pending = `${sessionFile()}.${process.pid}.tmp`
  await writeFile(pending, JSON.stringify({ ...value, cloudUrl: CLOUD_URL }), { mode: 0o600 })
  await rename(pending, sessionFile())
}
// Signing in and out are saved in order, so a quick sign-out cannot be overwritten by the sign-in before it.
let saving = Promise.resolve()
const saveSession = value => { saving = saving.then(() => storeSession(value)).catch(() => {}) }

/** Checks a stored token with the cloud; returns the fresh account, null when signed out, or the stored one offline. */
async function verify(stored) {
  try {
    const response = await fetch(`${CLOUD_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${stored.token}` }, signal: AbortSignal.timeout(8000) })
    const data = await response.json().catch(() => ({}))
    if (response.ok && data.user?.email) return { token: stored.token, user: data.user }
    return response.status === 401 || response.ok ? null : stored
  } catch { return stored }
}

function startLocalServer(account) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE, [join(appRoot, 'server', 'desktop.mjs')], { cwd: appRoot, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, NODE_ENV: 'production' } })
    child.once('error', reject)
    child.once('exit', code => { if (!localServer) reject(new Error(`Local server exited (${code})`)) })
    createInterface({ input: child.stdout }).on('line', line => {
      let message
      try { message = JSON.parse(line) } catch { process.stdout.write(`[local] ${line}\n`); return }
      if (message.ready) { localServer = { child, url: message.url }; resolve(message) }
      // Signed in or out on the app's own pages: keep (or forget) the token.
      if ('auth' in message) { accountToken = message.auth?.token || ''; saveSession(message.auth) }
    })
    child.stdin.write(`${JSON.stringify({ cloudUrl: CLOUD_URL, dataDir: join(app.getPath('userData'), 'data'), workspaceRoot: WORKSPACE_ROOT, runtime: agentRuntime(), ...(account || {}) })}\n`)
  })
}

async function openWindow() {
  const stored = await readStoredSession()
  const account = stored ? await verify(stored) : null
  if (stored && !account) await storeSession(null)
  accountToken = account?.token || ''
  const { url, session: token } = await startLocalServer(account)
  if (token) await session.defaultSession.cookies.set({ url, name: COOKIE, value: token, httpOnly: true, sameSite: 'strict' })
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640, show: false, title: APP_NAME,
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 12 }, backgroundColor: '#f1f4fc',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(here, 'preload.cjs') },
  })
  // External pages open in the browser.
  const outward = target => {
    if (new URL(target).origin !== new URL(url).origin) return /^https?:/.test(target) ? target : null
    const path = target.slice(url.length) || '/'
    const appPaths = /^\/(new|chat|library|groups|admin|login|signup)(\/|\?|$)/
    return path === '/' || appPaths.test(path) ? null : `${CLOUD_URL}${path}`
  }
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => { const external = outward(target); if (external) shell.openExternal(external); return { action: 'deny' } })
  mainWindow.webContents.on('will-navigate', (event, target) => { const external = outward(target); if (external) { event.preventDefault(); shell.openExternal(external) } })
  mainWindow.once('ready-to-show', () => mainWindow.show())
  // Closing hides the window; the app keeps running (and its runs going) in the menu bar and the Dock.
  mainWindow.on('close', event => {
    if (quitting) return
    event.preventDefault()
    // A full-screen window hidden as is leaves its Space black: leave full screen first.
    if (mainWindow.isFullScreen()) {
      mainWindow.once('leave-full-screen', () => mainWindow?.hide())
      mainWindow.setFullScreen(false)
    } else mainWindow.hide()
  })
  mainWindow.on('closed', () => { mainWindow = null })
  await mainWindow.loadURL(`${url}${account ? '/new' : '/login'}`)
}

function showWindow() {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
}

function createTray() {
  // "Template" in the name: macOS draws it in the menu bar's own colour, light or dark.
  tray = new Tray(nativeImage.createFromPath(join(here, 'build', 'trayTemplate.png')))
  tray.setToolTip(APP_NAME)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: zh ? '打开 NeoHub' : `Open ${APP_NAME}`, click: showWindow },
    { type: 'separator' },
    { label: zh ? '退出 NeoHub' : `Quit ${APP_NAME}`, click: () => app.quit() },
  ]))
}

// The native bridges (desktop/preload.cjs) answer the app's own pages only.
const fromApp = event => Boolean(localServer && event.senderFrame?.url?.startsWith(`${localServer.url}/`))

function registerLibraryBridge() {
  ipcMain.handle('library:pick', async (event, kind) => {
    if (!fromApp(event) || !mainWindow) return []
    const folder = kind === 'folder'
    const result = await dialog.showOpenDialog(mainWindow, {
      title: zh ? (folder ? '添加目录到资料库' : '添加文件到资料库') : (folder ? 'Add folders to the library' : 'Add files to the library'),
      buttonLabel: zh ? '添加' : 'Add',
      properties: [folder ? 'openDirectory' : 'openFile', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths.slice(0, 20)
  })
  ipcMain.handle('library:reveal', (event, path) => {
    if (fromApp(event) && typeof path === 'string' && isAbsolute(path)) shell.showItemInFolder(path)
  })
  // The preview panel's Quick Look and "open in its app" for a file on this Mac.
  const regularFile = async path => {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) return false
    try { return (await stat(path)).isFile() } catch { return false }
  }
  ipcMain.handle('file:quicklook', async (event, path) => {
    if (!fromApp(event) || !mainWindow || !await regularFile(path)) return false
    mainWindow.previewFile(path, basename(path))
    return true
  })
  ipcMain.handle('file:open', async (event, path) => {
    // Documents and media only: never anything macOS would run (apps, scripts, installers).
    if (!fromApp(event) || !OPENABLE.has(extname(path || '').toLowerCase()) || !await regularFile(path)) return false
    return !(await shell.openPath(path))
  })
}

// 导出 in the preview panel (src/lib/documentExport.js): asks where to save, then
// desktop/document-export.mjs prints the PDF or writes the Word file.
function registerExportBridge() {
  ipcMain.handle('document:export', async (event, input) => {
    if (!fromApp(event) || !mainWindow) return { error: 'UNAVAILABLE' }
    const checked = checkExport(input, { zh })
    if (!checked) return { error: 'INVALID' }
    const result = await dialog.showSaveDialog(mainWindow, {
      title: zh ? `导出为 ${checked.label}` : `Export as ${checked.label}`,
      buttonLabel: zh ? '导出' : 'Export',
      defaultPath: join(app.getPath('documents'), `${checked.name}.${checked.extension}`),
      filters: [{ name: checked.label, extensions: [checked.extension] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    return { path: await writeExport(checked, result.filePath, app.getPath('temp')) }
  })
}
const OPENABLE = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf', '.pages', '.numbers', '.key', '.pdf', '.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.html', '.htm', '.svg',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.heic', '.tif', '.tiff', '.mp4', '.m4v', '.mov', '.webm', '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'])

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: APP_NAME, submenu: [
      { role: 'about', label: zh ? '关于 NeoHub' : `About ${APP_NAME}` },
      { type: 'separator' },
      { label: zh ? '打开工作目录' : 'Open workspace folder', click: async () => { await mkdir(WORKSPACE_ROOT, { recursive: true }); shell.openPath(WORKSPACE_ROOT) } },
      { type: 'separator' },
      { role: 'hide', label: zh ? '隐藏 NeoHub' : `Hide ${APP_NAME}` }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit', label: zh ? '退出 NeoHub' : `Quit ${APP_NAME}` },
    ] },
    { role: 'editMenu' },
    { role: 'viewMenu', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { role: 'windowMenu' },
  ]))
}

app.whenReady().then(async () => {
  // Packaged builds take the Dock icon from icon.icns; `npm run desktop` would show Electron's.
  if (!app.isPackaged) app.dock?.setIcon(join(here, 'build', 'icon.png'))
  buildMenu()
  createTray()
  registerLibraryBridge()
  registerExportBridge()
  await openWindow()
  if ((process.env.NEOHUB_USAGE_REPORTS ?? process.env.FANTASY_USAGE_REPORTS) === '1') {
    createUsageReporter({ cloudUrl: CLOUD_URL, dataDir: app.getPath('userData'), version: appVersion, arch: process.arch, token: () => accountToken, idleSeconds: () => powerMonitor.getSystemIdleTime() }).start()
  }
})
// Clicking the Dock icon, or opening the app again, brings the hidden window back.
app.on('activate', showWindow)
// The window closes for real only while quitting (Quit in the menus, ⌘Q, logging out).
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => {
  quitting = true
  localServer?.child.stdin.end()
})
