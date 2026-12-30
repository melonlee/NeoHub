// Office documents in the desktop app's preview panel. macOS renders .docx,
// .xlsx, .pptx (and legacy Office, RTF and iWork files) on the device for
// Finder's Quick Look; `qlmanage -p -o` writes that rendering as an HTML page
// plus attachments. This folds the bundle into one self-contained page: Apple's
// scripts are dropped, stylesheets and pictures are inlined, and the vector
// shapes it exports as PDF are rasterized because <img> cannot show a PDF.
// The work runs in a worker thread so rasterizing never blocks the server.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, sep } from 'node:path'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

export const OFFICE_EXTENSIONS = new Set(['.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.rtf', '.pages', '.numbers', '.key'])
export const isOfficeFile = name => OFFICE_EXTENSIONS.has(extname(name || '').toLowerCase())
export const officePreviewAvailable = () => process.platform === 'darwin'

const MAX_OUTPUT = 30 * 1024 * 1024
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }
const ATTACHMENT = /^Attachment\d{1,5}\.[A-Za-z0-9]{1,8}$/
const unavailable = () => Object.assign(new Error('这个文件暂时无法在这里预览，可以用「快速查看」或在本地应用中打开。'), { status: 422, code: 'OFFICE_PREVIEW_UNAVAILABLE' })

function quickLook(path, out, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/qlmanage', ['-p', '-o', out, path], { stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(unavailable()) }, timeoutMs)
    child.once('error', () => { clearTimeout(timer); reject(unavailable()) })
    child.once('exit', () => { clearTimeout(timer); resolve() })
  })
}

async function rasterizePdf(content) {
  const require = createRequire(import.meta.url)
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { createCanvas } = await import('@napi-rs/canvas')
  const task = getDocument({ data: new Uint8Array(content), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, standardFontDataUrl: join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + sep, verbosity: 0 })
  try {
    const page = await (await task.promise).getPage(1)
    const natural = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(2, 2400 / Math.max(natural.width, natural.height, 1)) })
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
    try {
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgba(0,0,0,0)' }).promise
      return canvas.toBuffer('image/png')
    } finally { canvas.width = 1; canvas.height = 1 }
  } finally { await task.destroy() }
}

async function replaceAsync(text, pattern, replace) {
  const values = await Promise.all([...text.matchAll(pattern)].map(match => replace(...match)))
  let index = 0
  return text.replace(pattern, () => values[index++])
}

const attribute = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

// Pages and slides have a fixed width; shrink them to the panel instead of scrolling sideways.
const FIT = '<script>(()=>{const fit=()=>{const root=document.documentElement;root.style.zoom=1;const width=Math.max(root.scrollWidth,document.body?document.body.scrollWidth:0);root.style.zoom=width>innerWidth+1?innerWidth/width:1};addEventListener("load",fit);addEventListener("resize",fit)})()</script>'
// A sheet scrolls inside its own frame and its text can be selected and copied.
const SHEET = '<style>html,body{overflow:auto!important;-webkit-user-select:text!important;user-select:text!important;cursor:auto!important}</style>'

/** One workbook page: a frame per sheet and tabs underneath, switched without script. */
function workbook(sheets) {
  const rules = sheets.map((_, i) => `#s${i}:checked~.sheets .f${i}{display:block}#s${i}:checked~nav .t${i}{background:#fff;color:#111;box-shadow:0 1px 3px rgb(0 0 0/12%)}`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column;font:13px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}input{position:absolute;opacity:0;pointer-events:none}.sheets{position:relative;flex:1;min-height:0}.sheets iframe{position:absolute;inset:0;display:none;width:100%;height:100%;border:0}nav{display:flex;flex:none;gap:2px;padding:5px 6px;overflow-x:auto;border-top:1px solid #e6e6e6;background:#f6f6f6}nav label{padding:4px 11px;border-radius:6px;color:#555;white-space:nowrap;cursor:pointer}${rules}</style></head><body>`
    + sheets.map((_, i) => `<input type="radio" name="sheet" id="s${i}"${i ? '' : ' checked'}>`).join('')
    + `<div class="sheets">${sheets.map((sheet, i) => `<iframe class="f${i}" title="${attribute(sheet.title.replace(/<[^>]*>/g, ''))}" srcdoc="${attribute(sheet.html)}"></iframe>`).join('')}</div>`
    + `<nav>${sheets.map((sheet, i) => `<label for="s${i}" class="t${i}">${sheet.title}</label>`).join('')}</nav></body></html>`
}

/** Folds a .qlpreview bundle into { kind: 'office', html } or a picture/PDF preview. */
async function foldBundle(dir) {
  const names = new Set(await readdir(dir))
  let budget = MAX_OUTPUT
  const files = new Map()
  const file = name => {
    if (!ATTACHMENT.test(name) || !names.has(name)) return Promise.resolve(null)
    if (!files.has(name)) files.set(name, readFile(join(dir, name)).catch(() => null))
    return files.get(name)
  }
  const pictures = new Map()
  const picture = name => {
    if (!pictures.has(name)) pictures.set(name, (async () => {
      const extension = extname(name).toLowerCase()
      let content = await file(name), mime = IMAGES[extension]
      if (content && extension === '.pdf') { content = await rasterizePdf(content).catch(() => null); mime = 'image/png' }
      if (!content || !mime) return ''
      const url = `data:${mime};base64,${content.toString('base64')}`
      if (url.length > budget) return ''
      budget -= url.length
      return url
    })())
    return pictures.get(name)
  }
  const page = async source => {
    let html = source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '').replace(/<script\b[^>]*\/?>/gi, '').replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    html = await replaceAsync(html, /<link\b[^>]*\bhref="(Attachment\d+\.css)"[^>]*>/gi, async (_, name) => `<style>${((await file(name))?.toString('utf8') || '').replace(/<\/style/gi, '<\\/style')}</style>`)
    html = await replaceAsync(html, /\b(src="|url\(["']?)(Attachment\d+\.[A-Za-z0-9]+)/g, async (_, prefix, name) => `${prefix}${await picture(name)}`)
    return html
  }
  if (names.has('Preview.html')) {
    const preview = await readFile(join(dir, 'Preview.html'), 'utf8')
    const tabs = [...preview.matchAll(/<div class="TabViewItem[^"]*"><div class="TabHeader">([\s\S]*?)<\/div><a href="(Attachment\d+\.html)"><\/a><\/div>/g)]
    if (tabs.length) {
      const sheets = []
      for (const [, title, name] of tabs) {
        const content = await file(name)
        if (content) sheets.push({ title, html: (await page(content.toString('utf8'))).replace(/<\/head>/i, `${SHEET}</head>`) })
      }
      if (sheets.length) return { kind: 'office', html: workbook(sheets) }
    }
    const html = await page(preview)
    return { kind: 'office', html: /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${FIT}</body>`) : `${html}${FIT}` }
  }
  // Keynote, Pages and Numbers files carry a picture or PDF of themselves.
  for (const name of names) {
    const extension = extname(name).toLowerCase()
    if (!name.startsWith('Preview.')) continue
    const content = await readFile(join(dir, name))
    if (content.length > MAX_OUTPUT * 0.7) break
    if (extension === '.pdf') return { kind: 'pdf', mime: 'application/pdf', dataUrl: `data:application/pdf;base64,${content.toString('base64')}` }
    if (['.png', '.jpg', '.jpeg', '.gif'].includes(extension)) return { kind: 'image', mime: IMAGES[extension], dataUrl: `data:${IMAGES[extension]};base64,${content.toString('base64')}` }
  }
  throw unavailable()
}

/** Renders the file at `path` (worker side). */
export async function renderOfficePreview(path, { timeoutMs = 30_000 } = {}) {
  const out = await mkdtemp(join(tmpdir(), 'fantasy-office-'))
  try {
    await quickLook(path, out, timeoutMs)
    const bundle = (await readdir(out)).find(name => name.endsWith('.qlpreview'))
    if (!bundle) throw unavailable()
    return await foldBundle(join(out, bundle))
  } finally { await rm(out, { recursive: true, force: true }) }
}

const cache = new Map()
function remember(key, value) {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > 6) cache.delete(cache.keys().next().value)
  return value
}

/**
 * The preview of an Office file, from its path or (for an archived output) its
 * bytes and name. Results are cached by content, so reopening is instant.
 */
export async function officePreview({ path, name, content, timeoutMs = 45_000 }) {
  if (!officePreviewAvailable()) throw unavailable()
  const bytes = content || await readFile(path)
  const key = createHash('sha256').update(extname(name || path).toLowerCase()).update('\0').update(bytes).digest('hex')
  if (cache.has(key)) return remember(key, cache.get(key))
  // Quick Look picks its renderer by extension, so a copy keeps the original name.
  const scratch = await mkdtemp(join(tmpdir(), 'fantasy-office-source-'))
  try {
    const source = join(scratch, basename(name || path).replace(/[\x00-\x1f/\\]/g, '_') || `document${extname(path)}`)
    await writeFile(source, bytes, { mode: 0o600 })
    const value = await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { path: source, timeoutMs: timeoutMs - 5_000 }, resourceLimits: { maxOldGenerationSizeMb: 768 } })
      const timer = setTimeout(() => { worker.terminate(); reject(unavailable()) }, timeoutMs)
      worker.once('message', message => { clearTimeout(timer); worker.terminate(); message.error ? reject(unavailable()) : resolve(message.value) })
      worker.once('error', () => { clearTimeout(timer); reject(unavailable()) })
    })
    return remember(key, value)
  } finally { await rm(scratch, { recursive: true, force: true }) }
}

if (!isMainThread && workerData?.path) {
  renderOfficePreview(workerData.path, { timeoutMs: workerData.timeoutMs })
    .then(value => parentPort.postMessage({ value }))
    .catch(error => parentPort.postMessage({ error: String(error?.message || error) }))
}
