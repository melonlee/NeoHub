// Exporting a Markdown document as PDF or Word, in the desktop app only. The page
// turns the Markdown into a printable HTML page (PDF) or a .docx file (Word) with
// its pictures inside, and desktop/main.mjs asks where to save it and writes it.
// The converters load only when someone exports.

const bridge = () => (typeof window === 'undefined' ? undefined : window.fantasyDesktop)
export const canExportDocument = () => typeof bridge()?.exportDocument === 'function'
export const EXPORT_FORMATS = ['pdf', 'docx']

const MAX_IMAGE_WIDTH = 600 // px, the A4 text width at 96 dpi with the margins below
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/**
 * Exports `markdown` and resolves { path } once saved, or { canceled: true }.
 * resolveImage maps a picture's relative path to a URL the page can fetch.
 */
export async function exportMarkdown({ markdown, name, format, resolveImage }) {
  if (!canExportDocument() || !EXPORT_FORMATS.includes(format)) throw new Error('Export is unavailable')
  const [{ unified }, { default: remarkParse }, { default: remarkGfm }] = await Promise.all([import('unified'), import('remark-parse'), import('remark-gfm')])
  const processor = unified().use(remarkParse).use(remarkGfm)
  const tree = processor.runSync(processor.parse(String(markdown || '')))
  const images = await loadImages(tree, resolveImage)
  const title = String(name || 'document').replace(/\.(?:md|markdown)$/i, '')
  if (format === 'pdf') return bridge().exportDocument({ format, name: title, html: await printableHtml(markdown, images, title) })
  return bridge().exportDocument({ format, name: title, data: await wordDocument(tree, images, title) })
}

/* ---------- Pictures ---------- */
const imageUrl = (src, resolveImage) => {
  const value = String(src || '').trim()
  if (/^data:image\//i.test(value) || /^https?:\/\//i.test(value)) return value
  return resolveImage?.(value) || ''
}

/** Fetches every picture once: its bytes as PNG or JPEG/GIF, a data URL and its size. */
async function loadImages(tree, resolveImage) {
  const definitions = new Map()
  const sources = new Set()
  walk(tree, node => {
    if (node.type === 'definition') definitions.set(node.identifier, node.url)
    if (node.type === 'image') sources.add(node.url)
  })
  walk(tree, node => { if (node.type === 'imageReference' && definitions.has(node.identifier)) sources.add(definitions.get(node.identifier)) })
  const images = new Map()
  images.definitions = definitions
  await Promise.all([...sources].map(async src => {
    const url = imageUrl(src, resolveImage)
    if (!url) return
    try {
      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) return
      const blob = await response.blob()
      if (blob.size > MAX_IMAGE_BYTES || !/^image\//.test(blob.type)) return
      images.set(src, await normalizeImage(blob))
    } catch { /* an unreachable picture is left out */ }
  }))
  return images
}

/** Decodes a picture through an <img>, which also reads SVG (createImageBitmap cannot). */
async function decode(blob) {
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally { URL.revokeObjectURL(url) }
}

/** PNG, JPEG and GIF go in as they are; anything else (SVG, WebP…) is drawn into a PNG. */
async function normalizeImage(blob) {
  const image = await decode(blob)
  const width = image.naturalWidth || 1, height = image.naturalHeight || 1
  let type = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' }[blob.type]
  let bytes
  if (type) bytes = new Uint8Array(await blob.arrayBuffer())
  else {
    // Drawn at twice the size so text in an SVG stays sharp; shown at the original size.
    const canvas = document.createElement('canvas')
    canvas.width = width * 2; canvas.height = height * 2
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    bytes = new Uint8Array(await png.arrayBuffer())
    type = 'png'
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const mime = type === 'jpg' ? 'image/jpeg' : `image/${type}`
  const scale = Math.min(1, MAX_IMAGE_WIDTH / width)
  return { bytes, type, dataUrl: `data:${mime};base64,${btoa(binary)}`, width: Math.round(width * scale), height: Math.round(height * scale) }
}

function walk(node, visit) {
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

/* ---------- PDF: a printable page ---------- */
const PRINT_CSS = `
@page { size: A4; margin: 18mm 16mm 20mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #1f2329; font: 11pt/1.75 -apple-system, "PingFang SC", "Helvetica Neue", "Hiragino Sans GB", sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { margin: 1.4em 0 .5em; line-height: 1.3; letter-spacing: -.01em; font-weight: 650; break-after: avoid; }
h1 { font-size: 22pt; } h2 { font-size: 17pt; } h3 { font-size: 14pt; } h4, h5, h6 { font-size: 11.5pt; }
body > :first-child { margin-top: 0; }
p { margin: 0 0 .8em; }
a { color: #1f2329; text-decoration: underline; text-underline-offset: 2px; }
img { display: block; max-width: 100%; height: auto; margin: .6em auto 1em; break-inside: avoid; }
ul, ol { margin: 0 0 .9em; padding-left: 1.6em; }
li { margin: .2em 0; }
li > p { margin: 0; }
blockquote { margin: 0 0 1em; padding: .1em 0 .1em 1em; border-left: 3px solid #d5d9df; color: #525865; }
code { padding: .1em .35em; border-radius: 4px; background: #f3f4f6; font: .88em ui-monospace, SFMono-Regular, Menlo, monospace; }
pre { margin: 0 0 1em; padding: 12px 14px; border: 1px solid #e5e7eb; border-radius: 8px; background: #f7f8fa; white-space: pre-wrap; break-inside: avoid; }
pre code { padding: 0; background: none; font-size: 9pt; line-height: 1.6; }
table { width: 100%; margin: 0 0 1em; border-collapse: collapse; font-size: 10pt; break-inside: auto; }
th, td { padding: 6px 9px; border: 1px solid #dfe2e6; text-align: left; vertical-align: top; }
th { background: #f5f6f8; font-weight: 600; }
tr { break-inside: avoid; }
hr { margin: 1.4em 0; border: 0; border-top: 1px solid #e5e7eb; }
input[type=checkbox] { margin: 0 .4em 0 0; }
`

async function printableHtml(markdown, images, title) {
  const [{ default: React }, { renderToStaticMarkup }, { default: ReactMarkdown }, { default: remarkGfm }] = await Promise.all([
    import('react'), import('react-dom/server'), import('react-markdown'), import('remark-gfm'),
  ])
  const picture = src => images.get(src) || images.get(images.definitions.get(src))
  const shown = new Map([...images.values()].map(image => [image.dataUrl, image]))
  const body = renderToStaticMarkup(React.createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm],
    // Pictures are inlined; links keep their address; nothing else reaches the network.
    urlTransform: (url, key) => (key === 'src' ? picture(url)?.dataUrl || '' : /^(?:https?:|mailto:|#)/i.test(url) ? url : ''),
    // At its own size (SVGs arrive drawn at twice theirs), never wider than the page.
    components: { img: ({ src, alt }) => (src ? React.createElement('img', { src, alt: alt || '', width: shown.get(src)?.width }) : (alt ? React.createElement('em', null, `[${alt}]`) : null)) },
  }, String(markdown || '')))
  const escapeHtml = value => value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]))
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head><body>${body}</body></html>`
}

/* ---------- Word: a .docx file ---------- */
async function wordDocument(tree, images, title) {
  const docx = await import('docx')
  const { AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType } = docx
  const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6]
  const MONO = 'Menlo'
  const picture = src => images.get(src) || images.get(images.definitions.get(src))
  let listInstance = 0

  // Inline content → runs. `style` carries bold/italic/strike/code down the tree.
  function runs(nodes, style = {}) {
    const out = []
    for (const node of nodes || []) {
      if (node.type === 'text') out.push(new TextRun({ text: node.value, ...style }))
      else if (node.type === 'strong') out.push(...runs(node.children, { ...style, bold: true }))
      else if (node.type === 'emphasis') out.push(...runs(node.children, { ...style, italics: true }))
      else if (node.type === 'delete') out.push(...runs(node.children, { ...style, strike: true }))
      else if (node.type === 'inlineCode') out.push(new TextRun({ text: node.value, ...style, font: MONO, size: 19, shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' } }))
      else if (node.type === 'break') out.push(new TextRun({ text: '', break: 1 }))
      else if (node.type === 'link' || node.type === 'linkReference') {
        const url = node.url || images.definitions.get(node.identifier) || ''
        const children = runs(node.children, { ...style, style: 'Hyperlink' })
        out.push(/^(?:https?:|mailto:)/i.test(url) ? new ExternalHyperlink({ link: url, children }) : children)
      } else if (node.type === 'image' || node.type === 'imageReference') {
        const image = picture(node.url || node.identifier)
        out.push(image
          ? new ImageRun({ type: image.type, data: image.bytes, transformation: { width: image.width, height: image.height }, altText: { name: node.alt || 'image', description: node.alt || '', title: node.alt || '' } })
          : new TextRun({ text: node.alt ? `[${node.alt}]` : '', italics: true }))
      } else if (node.type === 'html') out.push(new TextRun({ text: node.value, ...style }))
      else if (node.children) out.push(...runs(node.children, style))
    }
    return out.flat()
  }

  // Block content → paragraphs and tables. `list` is { level, ordered, instance } inside a list.
  function blocks(nodes, context = {}) {
    const out = []
    for (const node of nodes || []) {
      if (node.type === 'heading') out.push(new Paragraph({ heading: HEADINGS[node.depth - 1], children: runs(node.children) }))
      else if (node.type === 'paragraph') {
        const only = node.children.length === 1 && ['image', 'imageReference'].includes(node.children[0].type)
        out.push(new Paragraph({ children: runs(node.children), ...(only ? { alignment: AlignmentType.CENTER } : {}), ...indent(context) }))
      } else if (node.type === 'list') {
        const instance = ++listInstance
        const level = context.list ? context.list.level + 1 : 0
        for (const item of node.children) {
          const [first, ...rest] = item.children
          const marker = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : ''
          const list = { level: Math.min(level, 8), ordered: node.ordered, instance }
          const numbering = node.ordered ? { numbering: { reference: 'ordered', level: list.level, instance } } : { bullet: { level: list.level } }
          if (first?.type === 'paragraph') {
            out.push(new Paragraph({ ...numbering, children: [...(marker ? [new TextRun(marker)] : []), ...runs(first.children)] }))
            out.push(...blocks(rest, { ...context, list }))
          } else {
            out.push(new Paragraph({ ...numbering, children: marker ? [new TextRun(marker)] : [] }))
            out.push(...blocks(item.children, { ...context, list }))
          }
        }
      } else if (node.type === 'blockquote') out.push(...blocks(node.children, { ...context, quote: true }))
      else if (node.type === 'code') {
        const lines = String(node.value || '').split('\n')
        lines.forEach((line, index) => out.push(new Paragraph({
          children: [new TextRun({ text: line || ' ', font: MONO, size: 18 })],
          shading: { type: ShadingType.CLEAR, fill: 'F7F8FA', color: 'auto' },
          spacing: { before: index ? 0 : 80, after: index === lines.length - 1 ? 160 : 0, line: 276 },
          ...indent(context),
        })))
      } else if (node.type === 'table') out.push(table(node), new Paragraph({ children: [] }))
      else if (node.type === 'thematicBreak') out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'E5E7EB', space: 1 } } }))
      else if (node.type === 'html') out.push(new Paragraph({ children: [new TextRun(node.value)] }))
    }
    return out
  }
  function indent(context) {
    const left = (context.list ? 720 * (context.list.level + 1) : 0) + (context.quote ? 360 : 0)
    return {
      ...(left ? { indent: { left } } : {}),
      ...(context.quote ? { border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'D5D9DF', space: 8 } } } : {}),
    }
  }
  function table(node) {
    const align = node.align || []
    const cell = (child, column, header) => new TableCell({
      children: [new Paragraph({ children: runs(child.children, header ? { bold: true } : {}), alignment: align[column] === 'center' ? AlignmentType.CENTER : align[column] === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT })],
      shading: header ? { type: ShadingType.CLEAR, fill: 'F5F6F8', color: 'auto' } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
    })
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: node.children.map((row, index) => new TableRow({ tableHeader: index === 0, children: row.children.map((child, column) => cell(child, column, index === 0)) })),
    })
  }

  const document = new Document({
    title,
    creator: 'NeoHub（FantasyAI Lab 出品）',
    styles: {
      default: { document: { run: { font: 'PingFang SC', size: 22 }, paragraph: { spacing: { after: 120, line: 320 } } } },
      paragraphStyles: [1, 2, 3, 4, 5, 6].map(depth => ({
        id: `Heading${depth}`, name: `Heading ${depth}`, basedOn: 'Normal', next: 'Normal', quickFormat: true,
        run: { bold: true, size: [40, 32, 28, 24, 22, 22][depth - 1], color: '1F2329' },
        paragraph: { spacing: { before: depth === 1 ? 240 : 280, after: 120 }, keepNext: true },
      })),
    },
    numbering: {
      config: [{
        reference: 'ordered',
        levels: Array.from({ length: 9 }, (_, level) => ({
          level, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3], text: `%${level + 1}.`, alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ properties: { page: { margin: { top: 1020, bottom: 1130, left: 907, right: 907 } } }, children: blocks(tree.children) }],
  })
  return new Uint8Array(await (await Packer.toBlob(document)).arrayBuffer())
}
