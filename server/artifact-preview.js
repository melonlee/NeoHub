import { extname, posix } from 'node:path'
import { build } from 'esbuild'
import { mediaType } from './file-access.js'

export const TEXT = new Set(['.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.js', '.jsx', '.ts', '.tsx', '.py', '.css', '.xml', '.yaml', '.yml', '.sh', '.sql', '.log', '.html', '.htm', '.svg'])
const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif' }
/** Text files the desktop app can edit in the preview panel. */
export const isEditable = name => TEXT.has(extname(name || '').toLowerCase())

// Preview data is JSON; active documents are never served with the app's origin.
export function artifactPreview(artifact, content) {
  const extension = extname(artifact.name).toLowerCase()
  const base = { id: artifact.id, name: artifact.name, size: content.length, extension }
  if (IMAGES[extension]) return { ...base, kind: 'image', mime: IMAGES[extension], dataUrl: `data:${IMAGES[extension]};base64,${content.toString('base64')}` }
  // Video and audio stream from their own URL (see file-access.js); the caller adds it.
  const media = mediaType(artifact.name)
  if (media && media.kind !== 'image') return { ...base, kind: media.kind, mime: media.mime }
  if (extension === '.pdf') return { ...base, kind: 'pdf', mime: 'application/pdf', dataUrl: `data:application/pdf;base64,${content.toString('base64')}` }
  if (!TEXT.has(extension)) return { ...base, kind: 'download' }
  const limit = 1024 * 1024
  const text = content.subarray(0, limit).toString('utf8')
  const truncated = content.length > limit
  const kind = truncated ? 'text' : ['.html', '.htm'].includes(extension) ? 'html' : extension === '.svg' ? 'svg' : ['.md', '.markdown'].includes(extension) ? 'markdown' : 'text'
  return { ...base, kind, text, truncated }
}

/**
 * The file a document's relative reference (`assets/a.png`, `./style.css`)
 * names, as a path relative to the folder the document's own `from` path sits
 * in; null for anything outside that folder, absolute URLs and fragments.
 */
export function resourceName(href, from) {
  if (typeof href !== 'string' || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href) || href.includes('\\')) return null
  try {
    const decoded = decodeURIComponent(href.split(/[?#]/)[0])
    if (!decoded || decoded.includes('\0') || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(decoded)) return null
    const name = decoded.startsWith('/') ? posix.normalize(decoded.slice(1)) : posix.normalize(posix.join(posix.dirname(from), decoded))
    return name === '..' || name.startsWith('../') || name === '.' ? null : name
  } catch { return null }
}

// Resolve only files already archived for this run, or with a `find` function
// the files it vouches for (a local document's own folder). esbuild receives
// an entirely virtual filesystem: every import is intercepted, so it can
// neither follow a host filesystem path nor fetch a remote module/package.
export async function prepareArtifactPreview(artifact, content, artifacts, read) {
  const preview = artifactPreview(artifact, content)
  if (preview.kind !== 'html') return preview
  const MAX_BYTES = 3 * 1024 * 1024, MAX_RENDER = 6 * 1024 * 1024
  const find = typeof artifacts === 'function' ? artifacts : (map => name => map.get(name))(new Map(artifacts.map(file => [file.name, file])))
  const cache = new Map(), warnings = new Set(), virtual = new Map()
  let total = content.length, count = 0, builds = 0, renderSize = content.length
  const warn = () => warnings.add(typeof artifacts === 'function' ? '部分资源未纳入预览：仅支持页面所在文件夹里的文件，最多 30 个资源、合计 3 MB。' : '部分资源未纳入预览：仅支持本任务已归档的本地文件，最多 30 个资源、合计 3 MB。请下载完整产物查看。')
  const resolveName = (href, from = artifact.name) => resourceName(href, from)
  // One lookup and read per name, cached before anything is awaited, so
  // concurrent requests for a file share it and count against the limits once.
  const getName = async name => {
    if (!name) return null
    if (virtual.has(name)) return virtual.get(name)
    if (cache.has(name)) return cache.get(name)
    const pending = (async () => {
      const entry = await find(name)
      if (!entry || entry.id === artifact.id || count >= 30 || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size + total > MAX_BYTES) { warn(); return null }
      count++; total += entry.size
      const bytes = await read(entry.id)
      total += bytes.length - entry.size
      if (total > MAX_BYTES || bytes.length > MAX_BYTES) { warn(); return null }
      return { bytes, name, base: name }
    })()
    cache.set(name, pending)
    return pending
  }
  const get = (href, from = artifact.name) => getName(resolveName(href, from))
  const replacements = []
  const replace = (from, to) => {
    const growth = Math.max(0, Buffer.byteLength(to) - Buffer.byteLength(from))
    if (renderSize + growth > MAX_RENDER) { warn(); return false }
    renderSize += growth; replacements.push([from, to]); return true
  }
  const escapeScript = text => text.replace(/<\/script/gi, '<\\/script')
  const escapeStyle = text => text.replace(/<\/style/gi, '<\\/style')
  const scriptTypes = new Map([['.js', 'js'], ['.mjs', 'js'], ['.cjs', 'js'], ['.jsx', 'jsx'], ['.ts', 'ts'], ['.tsx', 'tsx'], ['.json', 'json'], ['.css', 'css']])
  const binaryTypes = new Set([...Object.keys(IMAGES), '.svg', '.woff', '.woff2', '.ttf', '.otf'])
  const bundle = async entry => {
    if (++builds > 30) { warn(); return null }
    try {
      const result = await build({
        entryPoints: [entry], bundle: true, write: false, outdir: 'preview', format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent', tsconfigRaw: {},
        plugins: [{ name: 'archived-files-only', setup(builder) {
          builder.onResolve({ filter: /.*/ }, async args => {
            let name
            if (args.kind === 'entry-point' || virtual.has(args.path) || args.importer === 'virtual:module-entry') name = args.path
            else {
              if (!args.path.startsWith('.') && !args.path.startsWith('/') && !['url-token', 'import-rule'].includes(args.kind)) return { errors: [{ text: 'Only relative archived module imports are supported' }] }
              name = resolveName(args.path, virtual.get(args.importer)?.base || args.importer)
            }
            if (!name) return { errors: [{ text: 'External resources are unavailable in previews' }] }
            const file = await getName(name)
            return file ? { path: name, namespace: 'archive' } : { errors: [{ text: 'Archived resource unavailable or exceeds preview limits' }] }
          })
          builder.onLoad({ filter: /.*/, namespace: 'archive' }, async args => {
            const file = await getName(args.path)
            if (!file) return { errors: [{ text: 'Archived resource unavailable' }] }
            const extension = extname(file.name).toLowerCase()
            const loader = file.loader || scriptTypes.get(extension) || (binaryTypes.has(extension) ? 'dataurl' : null)
            return loader ? { contents: file.bytes, loader } : { errors: [{ text: 'Unsupported archived resource type' }] }
          })
        } }],
      })
      if (result.outputFiles.reduce((sum, file) => sum + file.contents.length, 0) > MAX_RENDER) { warn(); return null }
      return { js: result.outputFiles.filter(file => file.path.endsWith('.js')).map(file => file.text).join('\n'), css: result.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n') }
    } catch { warn(); return null }
  }
  const modules = []
  for (const match of preview.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = /\bsrc\s*=\s*(["'])([^"']+)\1/i.exec(match[1])?.[2]
    const type = /\btype\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/i.exec(match[1])
    const isModule = (type?.[2] || type?.[3] || '').toLowerCase() === 'module'
    if (isModule) {
      if (modules.length >= 30) { warn(); continue }
      const name = src ? resolveName(src) : `virtual:inline-module-${modules.length}.js`
      if (!name) { warn(); continue }
      if (!src) virtual.set(name, { name, base: artifact.name, bytes: Buffer.from(match[2]), loader: 'js' })
      if (await getName(name)) modules.push({ name, original: match[0] })
    } else if (src) {
      const file = await get(src)
      if (file && ['.js', '.mjs'].includes(extname(file.name).toLowerCase())) {
        const attributes = match[1].replace(/\s+src\s*=\s*(["'])([^"']+)\1/i, '')
        replace(match[0], `<script${attributes}>${escapeScript(file.bytes.toString('utf8'))}</script>`)
      }
    }
  }
  if (modules.length) {
    // Bundle module script entries together to preserve shared module instances,
    // circular imports and evaluation order across multiple script elements.
    virtual.set('virtual:module-entry', { name: 'entry.js', base: artifact.name, bytes: Buffer.from(modules.map(module => `import ${JSON.stringify(module.name)};`).join('\n')), loader: 'js' })
    const result = await bundle('virtual:module-entry')
    if (result && replace(modules[0].original, `${result.css ? `<style>${escapeStyle(result.css)}</style>` : ''}<script type="module">${escapeScript(result.js)}</script>`)) {
      for (const module of modules.slice(1)) replace(module.original, '')
    }
  }
  for (const match of preview.text.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*(["'])stylesheet\1/i.test(match[0])) continue
    const href = /\bhref\s*=\s*(["'])([^"']+)\1/i.exec(match[0])?.[2]
    const file = await get(href)
    if (file && extname(file.name).toLowerCase() === '.css') {
      const result = await bundle(file.name)
      const media = /\bmedia\s*=\s*(["'])([^"']*)\1/i.exec(match[0])?.[0]
      if (result) replace(match[0], `<style${media ? ` ${media}` : ''}>${escapeStyle(result.css)}</style>`)
    }
  }
  for (const match of preview.text.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi)) {
    const name = `virtual:inline-style-${virtual.size}.css`
    virtual.set(name, { name, base: artifact.name, bytes: Buffer.from(match[2]), loader: 'css' })
    const result = await bundle(name)
    if (result) replace(match[0], `<style${match[1]}>${escapeStyle(result.css)}</style>`)
  }
  for (const match of preview.text.matchAll(/<img\b[^>]*\bsrc\s*=\s*(["'])([^"']+)\1[^>]*>/gi)) {
    const file = await get(match[2])
    const mime = file && IMAGES[extname(file.name).toLowerCase()]
    if (mime) replace(match[0], match[0].replace(match[2], `data:${mime};base64,${file.bytes.toString('base64')}`))
  }
  for (const [from, to] of replacements) preview.text = preview.text.replace(from, () => to)
  // Source remains byte-for-byte text of the downloadable HTML, not the bundle.
  return { ...preview, source: content.toString('utf8'), ...(warnings.size ? { warning: [...warnings].join(' ') } : {}) }
}
