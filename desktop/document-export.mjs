// Writing an exported document (src/lib/documentExport.js) for desktop/main.mjs:
// the page sends a printable HTML page for a PDF, or the .docx bytes for Word.
// The HTML is printed in a hidden window that runs no scripts and may load nothing
// from the network; its pictures arrive inlined.
import { BrowserWindow, session } from 'electron'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

const KINDS = {
  pdf: { label: () => 'PDF', extension: 'pdf' },
  docx: { label: zh => (zh ? 'Word 文档' : 'Word document'), extension: 'docx' },
}
const MAX_BYTES = 200 * 1024 * 1024

/** The checked request with a file name safe for the save dialog, or null. */
export function checkExport(input, { zh = true } = {}) {
  const kind = KINDS[input?.format]
  if (!kind) return null
  if (input.format === 'pdf' ? typeof input.html !== 'string' || input.html.length > MAX_BYTES : !(input.data instanceof Uint8Array) || input.data.length > MAX_BYTES) return null
  const name = String(input.name || 'document').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'document'
  return { label: kind.label(zh), extension: kind.extension, format: input.format, name, html: input.html, data: input.data }
}

/** Writes the document to `path` (adding the extension when missing) and returns where it went. */
export async function writeExport(checked, path, tempDir) {
  const target = extname(path).toLowerCase() === `.${checked.extension}` ? path : `${path}.${checked.extension}`
  await writeFile(target, checked.format === 'pdf' ? await printPdf(checked.html, tempDir) : checked.data)
  return target
}

export async function printPdf(html, tempDir) {
  const folder = join(tempDir, `fantasyai-export-${process.pid}-${Date.now()}`)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const page = join(folder, 'document.html')
  const partition = `export-${process.pid}-${Date.now()}`
  session.fromPartition(partition, { cache: false }).webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(?:file|data):/i.test(details.url) }))
  const printer = new BrowserWindow({ show: false, width: 794, height: 1123, webPreferences: { partition, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  printer.webContents.on('will-navigate', navigation => navigation.preventDefault())
  try {
    await writeFile(page, html, { mode: 0o600 })
    await printer.loadFile(page)
    return await printer.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
  } finally {
    printer.destroy()
    await rm(folder, { recursive: true, force: true })
  }
}
