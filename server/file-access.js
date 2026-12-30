// What the preview panel needs beyond JSON previews: pictures, video and audio
// served inline (with ranges, so playback can seek), and the desktop's saves
// of text files edited in the panel.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rename, rm, stat, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { httpError } from './http.js'

// SVG stays out: it previews as a document in a sandboxed frame instead.
const MEDIA = {
  '.png': ['image', 'image/png'], '.jpg': ['image', 'image/jpeg'], '.jpeg': ['image', 'image/jpeg'], '.gif': ['image', 'image/gif'], '.webp': ['image', 'image/webp'], '.bmp': ['image', 'image/bmp'], '.avif': ['image', 'image/avif'],
  '.mp4': ['video', 'video/mp4'], '.m4v': ['video', 'video/mp4'], '.mov': ['video', 'video/quicktime'], '.webm': ['video', 'video/webm'], '.ogv': ['video', 'video/ogg'],
  '.mp3': ['audio', 'audio/mpeg'], '.wav': ['audio', 'audio/wav'], '.m4a': ['audio', 'audio/mp4'], '.aac': ['audio', 'audio/aac'], '.ogg': ['audio', 'audio/ogg'], '.oga': ['audio', 'audio/ogg'], '.opus': ['audio', 'audio/ogg'], '.flac': ['audio', 'audio/flac'],
}
export const MAX_EDIT_BYTES = 2 * 1024 * 1024

/** { kind: 'image' | 'video' | 'audio', mime } for a file name, or null. */
export function mediaType(name) {
  const entry = MEDIA[extname(name || '').toLowerCase()]
  return entry ? { kind: entry[0], mime: entry[1] } : null
}

export const revisionOf = content => createHash('sha256').update(content).digest('hex').slice(0, 32)

export function parseRange(header, size, ifRange, etag) {
  if (!header) return null
  if (ifRange && ifRange !== etag) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return null
  let start
  let end
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!suffix) return 'unsatisfiable'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd ? Math.min(Number(rawEnd), size - 1) : size - 1
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= size) return 'unsatisfiable'
  return { start, end }
}

/**
 * Sends a picture, video or audio file inline, from bytes in memory or from
 * `path`. `type` ({ kind, mime }) admits another kind, such as a PDF.
 */
export async function sendMedia(req, res, { name, content, path, type = mediaType(name) }) {
  if (!type) throw httpError(415, 'MEDIA_UNSUPPORTED', '只能直接播放图片、视频和音频文件。')
  const size = content ? content.length : (await stat(path)).size
  const headers = {
    'Content-Type': type.mime, 'Content-Disposition': 'inline', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin',
  }
  const range = size ? parseRange(req.headers.range, size) : null
  if (range === 'unsatisfiable') { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }); res.end(); return }
  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': Math.max(0, end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) })
  if (req.method === 'HEAD' || !size) { res.end(); return }
  if (content) { res.end(content.subarray(start, end + 1)); return }
  const body = createReadStream(path, { start, end })
  res.on('close', () => body.destroy())
  body.on('error', () => res.destroy())
  body.pipe(res)
}

/**
 * The text of a save request. `baseRevision` is the revision the editor
 * loaded; a file changed since then is not overwritten unless `force` is set.
 */
export function editedContent(body, current) {
  if (typeof body?.content !== 'string') throw httpError(400, 'NOTHING_TO_SAVE', '没有要保存的内容。')
  const content = Buffer.from(body.content, 'utf8')
  if (content.length > MAX_EDIT_BYTES) throw httpError(413, 'FILE_TOO_LARGE_TO_EDIT', '文件超过 2 MB，请在本地应用中编辑。')
  if (body.force !== true && body.baseRevision !== revisionOf(current)) throw httpError(409, 'FILE_CHANGED', '这个文件在别处被修改过，请载入最新内容后再编辑，或选择覆盖保存。')
  return content
}

/** Replaces a file in one step (a reader never sees half of it), keeping its permissions. */
export async function replaceFile(path, content, mode) {
  let current
  try { current = (await stat(path)).mode & 0o777 } catch { /* a new file */ }
  const temporary = `${path}.${randomUUID().slice(0, 8)}.saving`
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: mode ?? current ?? 0o644 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}
