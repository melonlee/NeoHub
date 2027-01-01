import { randomUUID } from 'node:crypto'
import { constants, statSync } from 'node:fs'
import { open, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { TEXT, isEditable, prepareArtifactPreview } from './artifact-preview.js'
import { editedContent, mediaType, revisionOf, sendMedia } from './file-access.js'
import { readArtifact } from './files.js'
import { httpError, json, readJson } from './http.js'
import { isOfficeFile, officePreview, officePreviewAvailable } from './office-preview.js'
import { assetPath, localResources, sendAsset } from './local-files.js'

const ID = /^[a-f0-9-]{36}$/
const MAX_REFERENCES = 10
const MAX_COPY_BYTES = 40 * 1024 * 1024
// Local files are read in full only for text previews and edits; media, PDFs and downloads stream.
const MAX_LOCAL_BYTES = 200 * 1024 * 1024
const MAX_LINKS = 20
const MAX_ENTRIES = 200
const MAX_CALENDAR_DAYS = 400
const KINDS = new Set(['artifact', 'file', 'folder'])
const SOURCES = new Set(['chat', 'build', 'local'])
const DAY_MS = 86_400_000
const GONE = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']
const PDF = { kind: 'pdf', mime: 'application/pdf' }

const notFound = () => httpError(404, 'LIBRARY_ITEM_NOT_FOUND', '资料不存在或已被移除。')
const missing = title => httpError(409, 'LIBRARY_PATH_MISSING', `「${title}」在这台电脑上找不到了，可能已被移动或删除。`)
const entryMissing = () => httpError(404, 'LIBRARY_ENTRY_NOT_FOUND', '这个文件或目录已不存在，或者没有读取权限。')
const badEntry = () => httpError(400, 'INVALID_LIBRARY_PATH', '路径无效。')

/** A path inside a linked folder, like `assets/logo.png`: no empty, hidden or parent segments. */
function entryPath(value) {
  if (value === undefined || value === null || value === '') return ''
  const parts = typeof value === 'string' && value.length <= 4096 && !value.includes('\0') ? value.split('/') : []
  if (!parts.length || parts.some(part => !part || part.startsWith('.'))) throw badEntry()
  return parts.join('/')
}

// Only characters the preview panel accepts in a file URL: encodeURIComponent, with !'()* escaped too.
const encodeEntry = path => encodeURIComponent(path).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

function isoValue(value, code) {
  if (value === null || value === undefined || value === '') return null
  const time = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN
  if (!Number.isFinite(time)) throw httpError(400, code, 'Invalid date')
  return new Date(time).toISOString()
}

function limitValue(value) {
  if (value === null || value === undefined || value === '') return 50
  const limit = /^\d+$/.test(String(value)) ? Number(value) : NaN
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw httpError(400, 'INVALID_LIMIT', 'Limit must be between 1 and 100')
  return limit
}

function cursorValue(before) {
  if (!before) return null
  try {
    if (before.length > 512 || !/^[A-Za-z0-9_-]+$/.test(before)) throw new Error()
    const value = JSON.parse(Buffer.from(before, 'base64url').toString('utf8'))
    if (typeof value.time !== 'string' || !Number.isFinite(Date.parse(value.time)) || !ID.test(value.id)) throw new Error()
    return value
  } catch { throw httpError(400, 'INVALID_CURSOR', 'Invalid pagination cursor') }
}

function titleValue(value) {
  const title = typeof value === 'string' ? value.trim() : ''
  if (!title || title.length > 200 || /[\x00-\x1f\x7f]/.test(title)) throw httpError(400, 'INVALID_LIBRARY_TITLE', '名称需为 1–200 个字符。')
  return title
}

/** A flat, unique file name for a copy in the task's workspace. */
function copyName(name, taken) {
  const clean = basename(name).replace(/[\x00-\x1f\x7f\\/]/g, '_').replace(/^\.+/, '_') || 'file'
  const extension = extname(clean).slice(0, 20)
  const stem = clean.slice(0, clean.length - extension.length).slice(0, 150)
  let candidate = `${stem}${extension}`
  for (let index = 2; taken.has(candidate); index += 1) candidate = `${stem} (${index})${extension}`
  taken.add(candidate)
  return candidate
}

function publicItem(row) {
  const item = {
    id: row.id, kind: row.kind, source: row.source, title: row.title, size: row.size ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at, derivedFrom: JSON.parse(row.derived_json || '[]'),
  }
  if (row.kind === 'artifact') {
    const url = `/api/runs/${row.run_id}/artifacts/${row.artifact_id}`
    return { ...item, name: row.artifact_name, conversationId: row.conversation_id, runId: row.run_id, downloadUrl: url, previewUrl: `${url}?preview=1` }
  }
  // A linked path that moved or vanished stays listed, marked missing.
  let missing = true
  try { const info = statSync(row.local_path); missing = row.kind === 'folder' ? !info.isDirectory() : !info.isFile() } catch { /* missing */ }
  const local = { ...item, name: basename(row.local_path), path: row.local_path, missing }
  return row.kind === 'file' ? { ...local, downloadUrl: `/api/library/${row.id}/content`, previewUrl: `/api/library/${row.id}/content?preview=1` } : local
}

/** What the agent is told about the library items a task references. */
export function libraryPrompt(library, inputDir) {
  const lines = [
    ...(library?.files || []).map(file => `- ${join(inputDir, 'library', file.name)}`),
    ...(library?.local || []).map(item => `- ${item.kind === 'folder' ? 'Folder' : 'File'} on this computer: ${item.path}`),
  ]
  return lines.length ? `\n\nLibrary items the user selected (earlier outputs are copied into your workspace; files and folders on this computer stay where they are: read them in place and do not change them unless asked):\n${lines.join('\n')}` : ''
}

/**
 * The user's library: every output their tasks archived, plus (on the
 * desktop) files and folders on this computer they linked by path. Items are
 * references; removing one never touches the output or the file it names.
 */
export function createLibrary({ db, dataDir, store, desktop = false }) {
  const privateRoot = resolve(dataDir)
  const VISIBLE = `FROM library_items i LEFT JOIN conversations c ON c.user_id = i.user_id AND c.id = i.conversation_id
    WHERE i.user_id = ? AND i.deleted_at IS NULL AND (i.kind != 'artifact' OR c.deleted_at IS NULL)`
  const getItem = db.prepare(`SELECT i.* ${VISIBLE} AND i.id = ?`)
  const getLocal = db.prepare('SELECT * FROM library_items WHERE user_id = ? AND local_path = ? AND deleted_at IS NULL')
  const upsertArtifact = db.prepare(`INSERT INTO library_items (id, user_id, kind, source, title, conversation_id, run_id, artifact_name, artifact_id, size, derived_json, created_at, updated_at)
    VALUES (?, ?, 'artifact', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id, artifact_name) WHERE kind = 'artifact' DO UPDATE SET artifact_id = excluded.artifact_id, size = excluded.size, updated_at = excluded.updated_at`)
  const insertLocal = db.prepare(`INSERT INTO library_items (id, user_id, kind, source, title, local_path, size, created_at, updated_at)
    VALUES (?, ?, ?, 'local', ?, ?, ?, ?, ?)`)

  function item(userId, id) {
    if (typeof id !== 'string' || !ID.test(id)) throw notFound()
    const row = getItem.get(userId, id)
    if (!row) throw notFound()
    return row
  }

  async function localInfo(row) {
    try {
      const info = await stat(row.local_path)
      if ((row.kind === 'folder' && info.isDirectory()) || (row.kind === 'file' && info.isFile())) return info
    } catch (error) { if (!GONE.includes(error.code)) throw error }
    throw missing(row.title)
  }

  // The app's own data (the database, archives, sessions) is not library material.
  async function assertPublic(paths, message) {
    const roots = [privateRoot, await realpath(privateRoot).catch(() => privateRoot)]
    for (const root of roots) for (const target of paths) {
      const rel = relative(root, target)
      if (!rel || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))) throw httpError(400, 'LIBRARY_PATH_PRIVATE', message)
    }
  }

  /**
   * A linked file or folder, or with `sub` a file or folder inside a linked
   * folder: where it is on disk and the URL its content is read from.
   */
  async function localTarget(userId, id, sub, kind = 'file') {
    const row = item(userId, id)
    const rel = entryPath(sub)
    if (!rel) {
      if (row.kind !== kind) throw notFound()
      await localInfo(row)
      return { row, rel, path: row.local_path, title: row.title, url: `/api/library/${row.id}/content` }
    }
    if (row.kind !== 'folder') throw notFound()
    await localInfo(row)
    const path = join(row.local_path, ...rel.split('/'))
    const inside = relative(row.local_path, path)
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw badEntry()
    let info
    try {
      info = await stat(path)
      await assertPublic([path, await realpath(path)], '不能打开 NeoHub 的应用数据目录。')
    } catch (error) {
      if (GONE.includes(error.code)) throw entryMissing()
      throw error
    }
    if (kind === 'folder' ? !info.isDirectory() : !info.isFile()) throw entryMissing()
    return { row, rel, path, title: basename(path), url: `/api/library/${row.id}/content?path=${encodeEntry(rel)}` }
  }

  async function readLocal({ path, title }) {
    const handle = await open(path, constants.O_RDONLY)
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw missing(title)
      if (info.size > MAX_LOCAL_BYTES) throw httpError(413, 'LIBRARY_FILE_TOO_LARGE', '文件超过 200 MB，请在本地直接打开。')
      return await handle.readFile()
    } finally { await handle.close() }
  }

  /** Streams a local file as a download, whatever its size. */
  async function sendDownload(res, { path, title }) {
    const handle = await open(path, constants.O_RDONLY)
    let info
    try {
      info = await handle.stat()
      if (!info.isFile()) throw missing(title)
    } catch (error) { await handle.close(); throw error }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': info.size,
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, no-store',
    })
    if (!info.size) { await handle.close(); res.end(); return }
    const body = handle.createReadStream({ end: info.size - 1 })
    res.on('close', () => body.destroy())
    body.on('error', () => res.destroy())
    body.pipe(res)
  }

  const library = {
    /** An output a task archived, or a newer version of one with the same name. */
    recordArtifact(run, artifact) {
      const now = new Date().toISOString()
      upsertArtifact.run(randomUUID(), run.userId, run.origin === 'build' ? 'build' : 'chat', artifact.name.split('/').at(-1).slice(0, 200) || artifact.name.slice(0, 200),
        run.conversationId, run.id, artifact.name, artifact.id, Number.isSafeInteger(artifact.size) ? artifact.size : null, JSON.stringify(run.library || []), now, now)
    },

    list(userId, { q = '', kind = '', source = '', from, to, limit, before } = {}) {
      if (typeof q !== 'string' || q.length > 200) throw httpError(400, 'INVALID_QUERY', 'Search is limited to 200 characters')
      if (kind && !KINDS.has(kind)) throw httpError(400, 'INVALID_KIND', 'Unknown item kind')
      if (source && !SOURCES.has(source)) throw httpError(400, 'INVALID_SOURCE', 'Unknown item source')
      const count = limitValue(limit)
      const cursor = cursorValue(before)
      const where = [`SELECT i.* ${VISIBLE}`]
      const parameters = [userId]
      if (q.trim()) {
        const pattern = `%${q.trim().replace(/[\\%_]/g, value => `\\${value}`)}%`
        where.push("AND (i.title LIKE ? ESCAPE '\\' OR i.artifact_name LIKE ? ESCAPE '\\' OR i.local_path LIKE ? ESCAPE '\\')")
        parameters.push(pattern, pattern, pattern)
      }
      if (kind) { where.push('AND i.kind = ?'); parameters.push(kind) }
      if (source) { where.push('AND i.source = ?'); parameters.push(source) }
      const start = isoValue(from, 'INVALID_FROM')
      const end = isoValue(to, 'INVALID_TO')
      if (start) { where.push('AND i.created_at >= ?'); parameters.push(start) }
      if (end) { where.push('AND i.created_at < ?'); parameters.push(end) }
      if (cursor) { where.push('AND (i.created_at < ? OR (i.created_at = ? AND i.id < ?))'); parameters.push(cursor.time, cursor.time, cursor.id) }
      const rows = db.prepare(`${where.join(' ')} ORDER BY i.created_at DESC, i.id DESC LIMIT ?`).all(...parameters, count + 1)
      const selected = rows.slice(0, count)
      const last = selected.at(-1)
      return { items: selected.map(publicItem), nextCursor: rows.length > count ? Buffer.from(JSON.stringify({ time: last.created_at, id: last.id })).toString('base64url') : null }
    },

    /** How many items each day holds, in the viewer's time zone (offset: minutes east of UTC). */
    calendar(userId, { from, to, offset } = {}) {
      const start = isoValue(from, 'INVALID_FROM')
      const end = isoValue(to, 'INVALID_TO')
      if (!start || !end || Date.parse(end) <= Date.parse(start) || Date.parse(end) - Date.parse(start) > MAX_CALENDAR_DAYS * DAY_MS) throw httpError(400, 'INVALID_RANGE', `Choose a range of at most ${MAX_CALENDAR_DAYS} days`)
      const minutes = /^-?\d{1,3}$/.test(String(offset ?? '0')) ? Number(offset ?? 0) : NaN
      if (!Number.isInteger(minutes) || minutes < -840 || minutes > 840) throw httpError(400, 'INVALID_OFFSET', 'Invalid time zone offset')
      const dayExpression = db.dialect === 'mysql'
        ? 'DATE(DATE_ADD(LEFT(i.created_at, 19), INTERVAL ? MINUTE))'
        : 'date(i.created_at, ?)'
      const rows = db.prepare(`SELECT ${dayExpression} AS day, i.source AS source, COUNT(*) AS count ${VISIBLE} AND i.created_at >= ? AND i.created_at < ? GROUP BY day, i.source ORDER BY day`)
        .all(db.dialect === 'mysql' ? minutes : `${minutes >= 0 ? '+' : ''}${minutes} minutes`, userId, start, end)
      const days = new Map()
      for (const row of rows) {
        const day = days.get(row.day) || { day: row.day, total: 0, chat: 0, build: 0, local: 0 }
        day[row.source] += row.count
        day.total += row.count
        days.set(row.day, day)
      }
      return { days: [...days.values()] }
    },

    get: (userId, id) => publicItem(item(userId, id)),

    update(userId, id, body) {
      item(userId, id)
      db.prepare('UPDATE library_items SET title = ?, updated_at = ? WHERE id = ?').run(titleValue(body?.title), new Date().toISOString(), id)
      return publicItem(item(userId, id))
    },

    remove(userId, id) {
      item(userId, id)
      const now = new Date().toISOString()
      db.prepare('UPDATE library_items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, id)
      return { id, removed: true }
    },

    /** Desktop only: link files and folders on this computer by path. Linking a path again returns its item. */
    async linkLocal(userId, paths) {
      if (!desktop) throw httpError(404, 'NOT_FOUND', 'Not found')
      if (!Array.isArray(paths) || !paths.length || paths.length > MAX_LINKS) throw httpError(400, 'INVALID_LIBRARY_PATHS', `一次最多添加 ${MAX_LINKS} 项。`)
      const found = []
      for (const value of paths) {
        if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0') || !isAbsolute(value)) throw httpError(400, 'INVALID_LIBRARY_PATHS', '请选择这台电脑上的文件或目录。')
        const path = resolve(value)
        let info, real
        try { info = await stat(path); real = await realpath(path) } catch (error) {
          if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw missing(basename(path) || path)
          throw error
        }
        await assertPublic([path, real], '不能添加 NeoHub 的应用数据目录。')
        if (!info.isFile() && !info.isDirectory()) throw httpError(400, 'INVALID_LIBRARY_PATHS', '只能添加文件或目录。')
        found.push({ path, kind: info.isDirectory() ? 'folder' : 'file', size: info.isFile() ? info.size : null })
      }
      const items = db.transaction(() => found.map(({ path, kind, size }) => {
        const existing = getLocal.get(userId, path)
        if (existing) return existing.id
        const id = randomUUID()
        const now = new Date().toISOString()
        insertLocal.run(id, userId, kind, (basename(path) || path).slice(0, 200), path, size, now, now)
        return id
      }))()
      return { items: [...new Set(items)].map(id => publicItem(item(userId, id))) }
    },

    /** The preview of a linked local file, or with `sub` of a file inside a linked folder. */
    async preview(userId, id, sub) {
      const file = await localTarget(userId, id, sub)
      const name = basename(file.path)
      const base = { id: file.row.id, name, extension: extname(name).toLowerCase(), size: (await stat(file.path)).size, localPath: file.path }
      // Pictures, video, audio and PDFs stream from the file itself, whatever their size.
      const media = mediaType(name) || (base.extension === '.pdf' ? PDF : null)
      if (media) return { ...base, kind: media.kind, mime: media.mime, mediaUrl: `${file.url}${file.rel ? '&' : '?'}media=1` }
      if (desktop && isOfficeFile(name) && officePreviewAvailable()) {
        try { return { ...base, ...await officePreview({ path: file.path }) } } catch { return { ...base, kind: 'download' } }
      }
      // Nothing else shows in the panel, so it is not read at all.
      if (!TEXT.has(base.extension)) return { ...base, kind: 'download' }
      const content = await readLocal(file)
      // A page has the files beside it inlined; a Markdown document's pictures load from `asset=`.
      const resources = localResources(file.path)
      const value = { ...await prepareArtifactPreview({ id: file.row.id, name }, content, resources.find, resources.read), localPath: file.path, assetUrl: `${file.url}${file.rel ? '&' : '?'}asset=` }
      // The desktop edits text files in place, in the panel.
      if (desktop && isEditable(name) && !value.truncated) Object.assign(value, { editable: true, revision: revisionOf(content), editUrl: file.url })
      return value
    },

    /** Desktop only: saves an edited text file over the linked one, or over a file inside a linked folder. */
    async save(userId, id, body, sub) {
      if (!desktop) throw httpError(404, 'NOT_FOUND', 'Not found')
      const file = await localTarget(userId, id, sub)
      if (!isEditable(file.path)) throw httpError(415, 'FILE_NOT_EDITABLE', '这种文件不能在这里编辑。')
      const content = editedContent(body, await readLocal(file))
      // In place, so the file keeps its links, tags and permissions.
      await writeFile(file.path, content)
      const now = new Date().toISOString()
      if (!file.rel) db.prepare('UPDATE library_items SET size = ?, updated_at = ? WHERE id = ?').run(content.length, now, file.row.id)
      return { revision: revisionOf(content), size: content.length, savedAt: now }
    },

    /** An output edited and saved on the desktop keeps its item, with the new size. */
    artifactSaved(runId, artifactId, size) {
      db.prepare("UPDATE library_items SET size = ?, updated_at = ? WHERE kind = 'artifact' AND run_id = ? AND artifact_id = ?").run(size, new Date().toISOString(), runId, artifactId)
    },

    /** One level of a linked folder: its top, or with `sub` a folder inside it. */
    async entries(userId, id, sub) {
      const folder = await localTarget(userId, id, sub, 'folder')
      let names
      try { names = (await readdir(folder.path, { withFileTypes: true })).filter(entry => !entry.name.startsWith('.')) } catch (error) {
        if (GONE.includes(error.code)) throw entryMissing()
        throw error
      }
      const entries = []
      for (const entry of names.slice(0, MAX_ENTRIES)) {
        let info = null
        try { info = await stat(join(folder.path, entry.name)) } catch { /* vanished or unreadable: listed without details */ }
        entries.push({ name: entry.name, kind: info?.isDirectory() || entry.isDirectory() ? 'folder' : 'file', size: info?.isFile() ? info.size : null, modifiedAt: info ? info.mtime.toISOString() : null })
      }
      entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1))
      return { path: folder.path, dir: folder.rel, entries, truncated: names.length > MAX_ENTRIES }
    },

    /**
     * The items a new task references: outputs to copy into its workspace,
     * local paths to name in its prompt, and the references the run keeps.
     */
    async resolveForRun(userId, ids) {
      if (ids === undefined || ids === null) return { refs: [], files: [], local: [] }
      if (!Array.isArray(ids) || ids.length > MAX_REFERENCES || ids.some(id => typeof id !== 'string' || !ID.test(id)) || new Set(ids).size !== ids.length) throw httpError(400, 'INVALID_LIBRARY_ITEMS', `一次最多引用 ${MAX_REFERENCES} 项资料。`)
      const refs = [], files = [], local = [], names = new Set()
      let total = 0
      for (const id of ids) {
        const row = item(userId, id)
        refs.push({ id: row.id, kind: row.kind, title: row.title })
        if (row.kind === 'artifact') {
          const run = store.get(userId, row.run_id)
          if (!run.artifacts.some(artifact => artifact.id === row.artifact_id)) throw httpError(409, 'LIBRARY_ITEM_CHANGED', `「${row.title}」已有更新，请重新选择。`)
          const { content } = await readArtifact(dataDir, run, row.artifact_id)
          total += content.length
          if (total > MAX_COPY_BYTES) throw httpError(413, 'LIBRARY_ITEMS_TOO_LARGE', '引用的产物合计不能超过 40 MB。')
          files.push({ name: copyName(row.artifact_name, names), content })
        } else {
          if (!desktop) throw httpError(409, 'LIBRARY_LOCAL_UNAVAILABLE', '本地文件和目录只能在桌面端使用。')
          await localInfo(row)
          local.push({ kind: row.kind, path: row.local_path, title: row.title })
        }
      }
      return { refs, files, local }
    },

    /** Handles /api/library*; returns false for other paths. */
    async route(req, res, url, userId) {
      if (url.pathname !== '/api/library' && !url.pathname.startsWith('/api/library/')) return false
      const query = name => url.searchParams.get(name) ?? undefined
      if (url.pathname === '/api/library' && req.method === 'GET') {
        json(res, 200, library.list(userId, { q: query('q'), kind: query('kind'), source: query('source'), from: query('from'), to: query('to'), limit: query('limit'), before: query('before') }))
        return true
      }
      if (url.pathname === '/api/library/calendar' && req.method === 'GET') { json(res, 200, library.calendar(userId, { from: query('from'), to: query('to'), offset: query('offset') })); return true }
      if (url.pathname === '/api/library/local' && req.method === 'POST') { json(res, 201, await library.linkLocal(userId, (await readJson(req, 128 * 1024)).paths)); return true }
      const match = url.pathname.match(/^\/api\/library\/([^/]{1,64})(?:\/(content|entries))?$/)
      if (!match) throw httpError(404, 'NOT_FOUND', 'Not found')
      const [, id, action] = match
      if (!action && req.method === 'GET') { json(res, 200, { item: library.get(userId, id) }); return true }
      if (!action && req.method === 'PATCH') { json(res, 200, { item: library.update(userId, id, await readJson(req, 4096)) }); return true }
      if (!action && req.method === 'DELETE') { json(res, 200, library.remove(userId, id)); return true }
      // `path` names a file or folder inside a linked folder.
      if (action === 'entries' && req.method === 'GET') { json(res, 200, await library.entries(userId, id, query('path'))); return true }
      if (action === 'content' && req.method === 'PUT') { json(res, 200, await library.save(userId, id, await readJson(req, 3 * 1024 * 1024), query('path'))); return true }
      if (action === 'content' && req.method === 'GET' && url.searchParams.get('preview') === '1') { json(res, 200, await library.preview(userId, id, query('path'))); return true }
      // A picture a document names by relative path, from the document's own folder.
      if (action === 'content' && req.method === 'GET' && url.searchParams.has('asset')) {
        const file = await localTarget(userId, id, query('path'))
        const asset = assetPath(file.path, query('asset'))
        if (!asset) throw notFound()
        await assertPublic([asset, await realpath(asset).catch(() => asset)], '不能打开 NeoHub 的应用数据目录。')
        await sendAsset(req, res, { name: asset, path: asset })
        return true
      }
      if (action === 'content' && req.method === 'GET') {
        const file = await localTarget(userId, id, query('path'))
        if (url.searchParams.get('media') !== '1') { await sendDownload(res, file); return true }
        const name = basename(file.path)
        await sendMedia(req, res, { name, path: file.path, type: mediaType(name) || (extname(name).toLowerCase() === '.pdf' ? PDF : null) })
        return true
      }
      throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    },
  }
  return library
}
