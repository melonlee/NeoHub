import { extname, dirname, join, sep } from 'node:path'
import { createRequire } from 'node:module'
import { unzipSync, strFromU8 } from 'fflate'
import { XMLParser, XMLValidator } from 'fast-xml-parser'

export const MAX_ATTACHMENT_TEXT = 1_000_000
export const MAX_PDF_PAGE_IMAGES = 12
export const MAX_PDF_IMAGE_BYTES = 6 * 1024 * 1024
const require = createRequire(import.meta.url)
const TEXT_EXTENSIONS = new Set('txt md markdown csv tsv json jsonl log yaml yml xml html htm css scss js jsx ts tsx mjs cjs py rb go rs java c cpp h hpp sh sql vue svelte ini toml conf env'.split(' '))
const IMAGE_MIMES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', json: 'application/json', csv: 'text/csv', md: 'text/markdown' }

export function attachmentType(name) {
  const extension = extname(name).slice(1).toLowerCase()
  if (IMAGE_MIMES[extension]) return { kind: 'image', mime: IMAGE_MIMES[extension], extension }
  if (['pdf', 'docx', 'xlsx'].includes(extension)) return { kind: extension, mime: MIME[extension], extension }
  if (TEXT_EXTENSIONS.has(extension) || !extension) return { kind: 'text', mime: MIME[extension] || 'text/plain', extension }
  throw Object.assign(new Error('不支持此附件格式，请使用文本、代码、CSV、PDF、DOCX、XLSX 或图片。'), { code: 'UNSUPPORTED_ATTACHMENT' })
}

function fail(message, code = 'ATTACHMENT_PARSE_FAILED') { throw Object.assign(new Error(message), { code }) }
const array = value => value == null ? [] : Array.isArray(value) ? value : [value]
function xml(source, ordered = false) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) fail('文档含有不支持的 XML 实体。')
  if (XMLValidator.validate(source) !== true) fail('文档 XML 已损坏。')
  return new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, preserveOrder: ordered, parseTagValue: false, parseAttributeValue: false, trimValues: false }).parse(source)
}
function zipParts(content, kind) {
  let count = 0, total = 0
  const files = unzipSync(content, { filter(entry) {
    count += 1; total += entry.originalSize
    if (count > 2000 || entry.originalSize > 16 * 1024 * 1024 || total > 40 * 1024 * 1024) fail('文档解压后过大，无法安全解析。', 'DOCUMENT_TOO_LARGE')
    if (entry.name.includes('..') || entry.name.startsWith('/') || entry.name.includes('\\')) fail('文档包含无效路径。')
    return kind === 'docx' ? /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(entry.name)
      : /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(entry.name)
  } })
  return Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strFromU8(data)]))
}
function wordText(nodes) {
  let text = ''
  for (const node of nodes || []) for (const [key, value] of Object.entries(node)) {
    if (key === '#text') text += value
    else if (key === ':@') continue
    else if (key === 'tab') text += '\t'
    else if (key === 'br' || key === 'cr') text += '\n'
    else if (Array.isArray(value)) { text += wordText(value); if (key === 'p' || key === 'tr') text += '\n'; else if (key === 'tc') text += '\t' }
    if (text.length > MAX_ATTACHMENT_TEXT) return text.slice(0, MAX_ATTACHMENT_TEXT + 1)
  }
  return text
}
function richText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  return [value.t, ...array(value.r).map(item => item.t)].filter(value => value != null).map(value => typeof value === 'object' ? value['#text'] || '' : String(value)).join('')
}
function parseWorkbook(parts) {
  if (!parts['xl/workbook.xml']) fail('缺少工作簿内容。')
  const workbook = xml(parts['xl/workbook.xml']).workbook
  const relationships = parts['xl/_rels/workbook.xml.rels'] ? array(xml(parts['xl/_rels/workbook.xml.rels']).Relationships?.Relationship) : []
  const shared = parts['xl/sharedStrings.xml'] ? array(xml(parts['xl/sharedStrings.xml']).sst?.si).map(richText) : []
  const sheets = array(workbook?.sheets?.sheet)
  let text = '', rows = 0
  for (const [index, sheet] of sheets.entries()) {
    const relation = relationships.find(item => item['@_Id'] === sheet['@_id'])
    const target = relation?.['@_Target']
    const path = target?.startsWith('/xl/') ? target.slice(1) : target && !target.includes('..') ? `xl/${target}` : `xl/worksheets/sheet${index + 1}.xml`
    if (!parts[path]) continue
    text += `## ${sheet['@_name'] || `Sheet ${index + 1}`}\n`
    const document = xml(parts[path]).worksheet
    for (const row of array(document?.sheetData?.row)) {
      if (++rows > 20_000) return { text, sheets: sheets.length, truncated: true }
      const cells = []
      for (const cell of array(row.c)) {
        const column = String(cell['@_r'] || '').match(/^[A-Z]+/)?.[0]
        const position = column ? [...column].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length
        if (position > 1023) continue
        const type = cell['@_t']
        const value = type === 's' ? shared[Number(cell.v)] || '' : type === 'inlineStr' ? richText(cell.is) : type === 'b' ? (cell.v === '1' ? 'TRUE' : 'FALSE') : cell.v ?? (cell.f ? `[公式: ${cell.f}]` : '')
        cells[position] = String(value).replace(/[\t\r\n]+/g, ' ')
      }
      text += `${cells.join('\t')}\n`
      if (text.length > MAX_ATTACHMENT_TEXT) return { text, sheets: sheets.length, truncated: true }
    }
    text += '\n'
  }
  return { text, sheets: sheets.length, warning: '表格以单元格值提取；公式使用已保存的计算结果，日期可能保留为序列值。' }
}
function validateImage(content, extension) {
  const valid = extension === 'png' ? content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : ['jpg', 'jpeg'].includes(extension) ? content[0] === 255 && content[1] === 216 && content[2] === 255
      : extension === 'gif' ? /^GIF8[79]a$/.test(content.subarray(0, 6).toString())
        : content.subarray(0, 4).toString() === 'RIFF' && content.subarray(8, 12).toString() === 'WEBP'
  if (!valid) fail('图片内容与扩展名不符，或文件已损坏。')
  let width = 0, height = 0
  if (extension === 'png' && content.length >= 33 && content.subarray(12, 16).toString() === 'IHDR') { width = content.readUInt32BE(16); height = content.readUInt32BE(20) }
  else if (extension === 'gif' && content.length >= 13) { width = content.readUInt16LE(6); height = content.readUInt16LE(8) }
  else if (extension === 'webp' && content.length >= 30) {
    const format = content.subarray(12, 16).toString()
    if (format === 'VP8X') { width = 1 + content.readUIntLE(24, 3); height = 1 + content.readUIntLE(27, 3) }
    else if (format === 'VP8L' && content[20] === 0x2f) { const bits = content.readUInt32LE(21); width = 1 + (bits & 0x3fff); height = 1 + ((bits >>> 14) & 0x3fff) }
    else if (format === 'VP8 ' && content.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))) { width = content.readUInt16LE(26) & 0x3fff; height = content.readUInt16LE(28) & 0x3fff }
  } else if (['jpg', 'jpeg'].includes(extension)) {
    let offset = 2
    while (offset + 3 < content.length) {
      if (content[offset++] !== 0xff) break
      while (content[offset] === 0xff) offset++
      const marker = content[offset++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (offset + 2 > content.length) break
      const size = content.readUInt16BE(offset)
      if (size < 2 || offset + size > content.length) break
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && size >= 7) { height = content.readUInt16BE(offset + 3); width = content.readUInt16BE(offset + 5); break }
      offset += size
    }
  }
  if (!width || !height) fail('无法读取图片尺寸，文件可能已损坏。')
  if (width > 32_768 || height > 32_768 || width * height > 40_000_000) fail('图片分辨率过高，请压缩到 4000 万像素以内。', 'IMAGE_TOO_LARGE')
  return { width, height }
}

export async function parseAttachment(name, bytes) {
  const content = Buffer.from(bytes)
  const type = attachmentType(name)
  let result = { text: '' }
  if (type.kind === 'image') { const dimensions = validateImage(content, type.extension); return { ...type, ...result, ...dimensions, representation: 'image', warning: '图片将通过 Agent Read 交给当前模型识别；识别能力取决于模型。' } }
  if (type.kind === 'text') {
    try {
      if (content[0] === 255 && content[1] === 254) result.text = new TextDecoder('utf-16le', { fatal: true }).decode(content)
      else if (content[0] === 254 && content[1] === 255) result.text = new TextDecoder('utf-16be', { fatal: true }).decode(content)
      else result.text = new TextDecoder('utf-8', { fatal: true }).decode(content)
    } catch { fail('文本编码无法识别，请转换为 UTF-8 后上传。', 'UNSUPPORTED_ENCODING') }
    if (result.text.includes('\0')) fail('文件包含二进制内容，不能作为文本解析。')
  } else if (type.kind === 'docx') {
    const parts = zipParts(content, 'docx')
    if (!parts['word/document.xml']) fail('缺少 Word 文档内容。')
    result.text = Object.entries(parts).sort(([a], [b]) => a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)).map(([, source]) => wordText(xml(source, true))).join('\n')
    result.warning = '已提取正文、表格及页眉页脚文字；嵌入图片未执行 OCR。'
  } else if (type.kind === 'xlsx') result = parseWorkbook(zipParts(content, 'xlsx'))
  else {
    if (!content.subarray(0, 1024).includes(Buffer.from('%PDF-'))) fail('不是有效的 PDF 文件。')
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: new Uint8Array(content), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, maxImageSize: 16_000_000, standardFontDataUrl: join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + sep, verbosity: 0 })
    let document
    try {
      document = await task.promise
      if (document.numPages > 500) fail('PDF 超过 500 页，请拆分后上传。', 'DOCUMENT_TOO_LARGE')
      result.pages = document.numPages
      result.images = []
      let imageBytes = 0, scannedPages = 0, skippedPages = 0
      for (let index = 1; index <= document.numPages; index++) {
        const page = await document.getPage(index)
        const pageText = await page.getTextContent()
        const text = pageText.items.map(item => item.str ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '').join('')
        if (text.trim()) result.text += `\n--- 第 ${index} 页 ---\n${text}\n`
        else {
          scannedPages++
          if (result.images.length < MAX_PDF_PAGE_IMAGES && imageBytes < MAX_PDF_IMAGE_BYTES) {
            const { createCanvas } = await import('@napi-rs/canvas')
            const original = page.getViewport({ scale: 1 })
            const scale = Math.min(2, 1600 / Math.max(original.width, original.height), Math.sqrt(1_600_000 / (original.width * original.height)))
            const viewport = page.getViewport({ scale })
            const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)))
            try {
              await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise
              let raster = canvas, png = canvas.toBuffer('image/png')
              while (png.length > 1024 * 1024 && Math.min(raster.width, raster.height) > 400) {
                const smaller = createCanvas(Math.max(1, Math.floor(raster.width * 0.7)), Math.max(1, Math.floor(raster.height * 0.7)))
                smaller.getContext('2d').drawImage(raster, 0, 0, smaller.width, smaller.height)
                if (raster !== canvas) { raster.width = 1; raster.height = 1 }
                raster = smaller; png = raster.toBuffer('image/png')
              }
              if (png.length <= 1024 * 1024 && imageBytes + png.length <= MAX_PDF_IMAGE_BYTES) {
                imageBytes += png.length
                result.images.push({ page: index, content: png, width: raster.width, height: raster.height })
              } else skippedPages++
              if (raster !== canvas) { raster.width = 1; raster.height = 1 }
            } finally { canvas.width = 1; canvas.height = 1 }
          } else skippedPages++
        }
        page.cleanup()
        if (result.text.length > MAX_ATTACHMENT_TEXT) { result.truncated = true; break }
      }
      if (scannedPages) {
        result.representation = result.text.trim() ? 'mixed' : 'images'
        result.warning = `已将 ${result.images.length} 个无文字层页面在本地转为图片，交由当前模型识别。${skippedPages ? `另有 ${skippedPages} 页因页数或大小限制未转换，请拆分原 PDF 后继续处理。` : ''}`
        result.truncated = Boolean(result.truncated || skippedPages)
        result.scannedPages = scannedPages
      }
      if (!result.text.trim() && !result.images.length) fail('PDF 没有可提取文字，页面图片也超出解析限制，请拆分或压缩后重试。', 'PDF_CONTENT_UNAVAILABLE')
    } finally { await document?.destroy(); await task.destroy() }
  }
  const fullText = result.text.replace(/\u0000/g, '')
  return { ...type, ...result, text: fullText.slice(0, MAX_ATTACHMENT_TEXT), characters: Math.min(fullText.length, MAX_ATTACHMENT_TEXT), truncated: Boolean(result.truncated || fullText.length > MAX_ATTACHMENT_TEXT), representation: result.representation || 'text' }
}
