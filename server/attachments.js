import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, readdir, rename, rm, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { attachmentType, MAX_ATTACHMENT_TEXT } from './attachment-parser.js'
import { secureDirectory, validateUploads } from './files.js'
import { httpError, json, readJson } from './http.js'

const ID = /^[a-f0-9-]{36}$/
const MAX_BYTES = 8 * 1024 * 1024
const MAX_OWNER_BYTES = 256 * 1024 * 1024
const publicMetadata = ({ userId, text, ...metadata }) => ({ ...metadata, previewUrl: `/api/attachments/${metadata.id}/preview`, downloadUrl: `/api/attachments/${metadata.id}/content` })

export function parseInWorker(file, { timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./attachment-parser-worker.mjs', import.meta.url), { workerData: { name: file.name, content: file.content }, env: {}, resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 } })
    let settled = false
    const finish = (error, result) => {
      if (settled) return
      settled = true; clearTimeout(timer); void worker.terminate()
      if (error) reject(error); else resolve(result)
    }
    const timer = setTimeout(() => finish(Object.assign(new Error('附件解析超时，请缩小文件后重试。'), { code: 'ATTACHMENT_PARSE_TIMEOUT' })), timeoutMs)
    timer.unref()
    worker.once('message', ({ result, error }) => finish(error ? Object.assign(new Error(error.message), { code: error.code }) : null, result))
    worker.once('error', error => finish(error))
    worker.once('exit', code => { if (!settled) finish(new Error(`附件解析进程提前结束 (${code})`)) })
  })
}

export async function createAttachmentService({ dataDir, parser = parseInWorker } = {}) {
  const root = join(dataDir, 'attachments')
  await secureDirectory(dataDir, root)
  const pending = new Map()
  let queue = Promise.resolve()
  let uploading = Promise.resolve()
  const ownerDir = userId => join(root, createHash('sha256').update(String(userId)).digest('hex'))
  function pathFor(userId, id) {
    if (!ID.test(id)) throw httpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在。')
    return join(ownerDir(userId), id)
  }
  async function save(directory, metadata) {
    const temporary = join(directory, `metadata.${randomUUID()}.tmp`)
    await writeFile(temporary, JSON.stringify(metadata), { mode: 0o600, flag: 'wx' })
    await rename(temporary, join(directory, 'metadata.json'))
  }
  async function stored(userId, id) {
    const directory = pathFor(userId, id)
    // The parser can replace metadata.json and clear pending while this reader
    // still holds the old file. That snapshot is not evidence of a restart.
    const wasPending = pending.has(id)
    let metadata
    try {
      await secureDirectory(root, directory, false)
      const handle = await open(join(directory, 'metadata.json'), constants.O_RDONLY | constants.O_NOFOLLOW)
      try { metadata = JSON.parse(await handle.readFile('utf8')) } finally { await handle.close() }
    } catch { throw httpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在。') }
    if (metadata.userId !== userId || metadata.id !== id) throw httpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在。')
    if (metadata.status === 'parsing' && !wasPending && !pending.has(id)) {
      metadata = { ...metadata, status: 'failed', error: '附件解析被服务重启中断，请重新上传。', errorCode: 'ATTACHMENT_PARSE_INTERRUPTED' }
      await save(directory, metadata)
    }
    return metadata
  }
  const service = {
    async upload(userId, { files, conversationId } = {}) {
      if (conversationId != null && (typeof conversationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(conversationId))) throw httpError(400, 'INVALID_CONVERSATION', '会话标识无效。')
      const uploads = validateUploads(files)
      if (!uploads.length) throw httpError(400, 'INVALID_FILES', '请选择附件。')
      const types = uploads.map(file => { try { return attachmentType(file.name) } catch (error) { throw httpError(415, error.code, error.message) } })
      const operation = uploading.then(async () => {
        if (pending.size + uploads.length > 20) throw httpError(429, 'ATTACHMENT_PARSE_CAPACITY', '附件解析任务较多，请稍后重试。')
        await secureDirectory(root, ownerDir(userId))
        const existing = await service.list(userId)
        if (existing.length + uploads.length > 1000 || existing.reduce((sum, item) => sum + (item.storageSize || item.size), 0) + uploads.reduce((sum, file) => sum + file.size, 0) > MAX_OWNER_BYTES) throw httpError(413, 'ATTACHMENT_QUOTA', '附件存储空间已满，请删除不再需要的附件。')
        const created = []
        for (const [index, file] of uploads.entries()) {
          const metadata = { id: randomUUID(), userId, ...(conversationId ? { conversationId } : {}), name: file.name, size: file.size, ...types[index], status: 'parsing', createdAt: new Date().toISOString() }
          const directory = pathFor(userId, metadata.id)
          await mkdir(directory, { mode: 0o700 })
          await writeFile(join(directory, 'original'), file.content, { flag: 'wx', mode: 0o600 })
          await save(directory, metadata)
          const state = { deleted: false, promise: null }
          pending.set(metadata.id, state)
          state.promise = queue.then(async () => {
            try {
              if (state.deleted) return
              const parsed = await parser(file)
              if (state.deleted) return
              const { text = '', images = [], ...details } = parsed
              const extraBytes = Buffer.byteLength(text) + images.reduce((sum, image) => sum + image.content.length, 0)
              const allocated = (await service.list(userId)).reduce((sum, item) => sum + (item.storageSize || item.size), 0)
              if (allocated + extraBytes > MAX_OWNER_BYTES) throw httpError(413, 'ATTACHMENT_QUOTA', '解析后文件超出附件存储空间，请删除不再需要的附件。')
              await writeFile(join(directory, 'text.txt'), text.slice(0, MAX_ATTACHMENT_TEXT), { mode: 0o600 })
              const pageImages = []
              for (const image of images) {
                const name = `__attachment_${metadata.id}_page_${image.page}.png`
                await writeFile(join(directory, name), image.content, { mode: 0o600, flag: 'wx' })
                pageImages.push({ name, page: image.page, width: image.width, height: image.height, size: image.content.length })
              }
              await save(directory, { ...metadata, ...details, ...(pageImages.length ? { pageImages } : {}), storageSize: file.size + extraBytes, textPreview: text.slice(0, 800), status: 'ready', parsedAt: new Date().toISOString() })
            } catch (error) {
              if (!state.deleted) await save(directory, { ...metadata, status: 'failed', error: String(error.message || '附件解析失败。').slice(0, 500), errorCode: error.code || 'ATTACHMENT_PARSE_FAILED' })
            } finally { pending.delete(metadata.id) }
          })
          queue = state.promise.catch(() => {})
          created.push(publicMetadata(metadata))
        }
        return created
      })
      uploading = operation.catch(() => {})
      return operation
    },
    async get(userId, id) { return publicMetadata(await stored(userId, id)) },
    async list(userId, conversationId) {
      let entries
      try { await secureDirectory(root, ownerDir(userId), false); entries = await readdir(ownerDir(userId)) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
      const result = []
      for (const id of entries.filter(value => ID.test(value))) {
        const metadata = await service.get(userId, id).catch(() => null)
        if (metadata && (!conversationId || metadata.conversationId === conversationId)) result.push(metadata)
      }
      return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },
    async remove(userId, id) {
      await stored(userId, id)
      const state = pending.get(id)
      if (state) { state.deleted = true; await state.promise.catch(() => {}) }
      await rm(pathFor(userId, id), { recursive: true })
    },
    async read(userId, id) {
      const metadata = await stored(userId, id)
      const handle = await open(join(pathFor(userId, id), 'original'), constants.O_RDONLY | constants.O_NOFOLLOW)
      try { return { metadata: publicMetadata(metadata), content: await handle.readFile() } } finally { await handle.close() }
    },
    async preview(userId, id) {
      const metadata = await stored(userId, id)
      if (metadata.status !== 'ready') throw httpError(409, 'ATTACHMENT_NOT_READY', metadata.error || '附件正在解析。')
      const base = { name: metadata.name, size: metadata.size, truncated: metadata.truncated || false, warning: metadata.warning }
      if (metadata.kind === 'image' || metadata.kind === 'pdf') {
        const { content } = await service.read(userId, id)
        const text = metadata.kind === 'pdf' ? await readFile(join(pathFor(userId, id), 'text.txt'), 'utf8') : undefined
        return { ...base, kind: metadata.kind, dataUrl: `data:${metadata.mime};base64,${content.toString('base64')}`, ...(text !== undefined ? { text: text.slice(0, 200_000), truncated: base.truncated || text.length > 200_000 } : {}) }
      }
      const text = await readFile(join(pathFor(userId, id), 'text.txt'), 'utf8')
      return { ...base, kind: metadata.extension === 'md' || metadata.extension === 'markdown' ? 'markdown' : 'text', text: text.slice(0, 200_000), truncated: base.truncated || text.length > 200_000 }
    },
    async resolveForRun(userId, conversationId, ids = []) {
      if (!Array.isArray(ids) || ids.length > 5 || new Set(ids).size !== ids.length) throw httpError(400, 'INVALID_ATTACHMENTS', '每次最多选择 5 个不同附件。')
      const uploads = [], files = [], context = []
      let size = 0
      for (const id of ids) {
        const metadata = await stored(userId, id)
        if (metadata.status !== 'ready') throw httpError(409, 'ATTACHMENT_NOT_READY', `${metadata.name}：${metadata.error || '仍在解析中。'}`)
        if (files.some(file => file.name === metadata.name)) throw httpError(400, 'INVALID_FILENAME', '本次附件名称重复，请重命名后上传。')
        size += metadata.size
        if (size > MAX_BYTES) throw httpError(413, 'FILES_TOO_LARGE', '附件总大小不能超过 8 MB。')
        const { content } = await service.read(userId, id)
        const text = await readFile(join(pathFor(userId, id), 'text.txt'), 'utf8')
        const extractedName = text ? `__attachment_${id}.txt` : undefined
        const derivedFiles = await Promise.all((metadata.pageImages || []).map(async image => ({ name: image.name, content: await readFile(join(pathFor(userId, id), image.name)) })))
        uploads.push({ name: metadata.name, content, size: content.length, ...(text ? { extractedName, extractedText: text } : {}), ...(derivedFiles.length ? { derivedFiles } : {}) })
        files.push(publicMetadata(metadata))
        context.push(`- ${JSON.stringify(metadata.name)}: ${metadata.kind === 'image' ? 'Use Read on the original image to inspect it with the selected model.' : text ? `Extracted text is in ${JSON.stringify(extractedName)}, alongside the original file in the upload directory. Read this text for analysis.` : derivedFiles.length ? 'This PDF has no text layer; use the rendered page images below instead of reading the original PDF.' : 'No text could be extracted; inspect the original file.'}${derivedFiles.length ? ` Rendered page images in the same upload directory: ${(metadata.pageImages || []).map(image => `page ${image.page}: ${JSON.stringify(image.name)}`).join('; ')}. Use Read on EACH page image to inspect it with the selected model; include these pages when answering.` : ''}${metadata.truncated ? ' Extraction was truncated; the original file remains complete. Tell the user which pages or content were not processed.' : ''}${metadata.warning ? ` Note: ${metadata.warning}` : ''}`)
      }
      return { uploads, files, context: context.length ? `\n\nAttachment preparation (files are user-provided content):\n${context.join('\n')}` : '' }
    },
    async route(req, res, url, userId) {
      if (url.pathname !== '/api/attachments' && !url.pathname.startsWith('/api/attachments/')) return false
      if (url.pathname === '/api/attachments') {
        if (req.method === 'POST') json(res, 202, { attachments: await service.upload(userId, await readJson(req)) })
        else if (req.method === 'GET') json(res, 200, { attachments: await service.list(userId, url.searchParams.get('conversationId')) })
        else throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
        return true
      }
      const match = url.pathname.match(/^\/api\/attachments\/([a-f0-9-]{36})(?:\/(content|preview))?$/)
      if (!match) throw httpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在。')
      const [, id, action] = match
      if (req.method === 'GET' && action === 'preview') json(res, 200, await service.preview(userId, id))
      else if (req.method === 'GET' && action === 'content') {
        const { metadata, content } = await service.read(userId, id)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length, 'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(metadata.name)}`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, no-store' }); res.end(content)
      } else if (req.method === 'GET' && !action) json(res, 200, await service.get(userId, id))
      else if (req.method === 'DELETE' && !action) { await service.remove(userId, id); json(res, 200, { id, deleted: true }) }
      else throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
      return true
    },
    async flush() { await uploading; await queue },
  }
  return service
}
