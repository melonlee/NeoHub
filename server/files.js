import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readdir, lstat, realpath, open, writeFile } from 'node:fs/promises'
import { join, basename, relative, isAbsolute, sep } from 'node:path'
import { httpError } from './http.js'

const MAX_UPLOAD = 8 * 1024 * 1024
const MAX_ARTIFACT = 20 * 1024 * 1024
const MAX_LIBRARY_COPY = 40 * 1024 * 1024

// Agents can modify their workspace. A privileged host must never follow a
// directory symlink planted there, even after the sandboxed worker has exited.
export async function secureDirectory(root, target, create = true) {
  const rel = relative(root, target)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw httpError(400, 'UNSAFE_PATH', 'Directory is outside the workspace')
  let current = root
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part)
    if (create) {
      try { await mkdir(current, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink()) throw httpError(400, 'UNSAFE_PATH', 'Workspace directory was replaced by a link or file')
  }
  return current
}

// One flat, unique, base64-encoded file of at most `maxBytes`.
function decodeFile(file, names, maxBytes) {
  const name = typeof file?.name === 'string' ? file.name.normalize('NFC') : ''
  if (!name || name.length > 180 || name === '.' || name === '..' || name.startsWith('.') || /[\\/\x00-\x1f\x7f]/.test(name) || basename(name) !== name || names.has(name)) throw httpError(400, 'INVALID_FILENAME', 'Use unique filenames without directory paths')
  names.add(name)
  const encoded = file.contentBase64
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxBytes / 3) * 4 || encoded.length % 4 !== 0) throw httpError(400, 'INVALID_FILE_CONTENT', 'Invalid file encoding')
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  // Avoid a repeated-group regex: V8 can exhaust its regexp stack on a
  // valid multi-megabyte attachment before the size limit is reached.
  if (/[^A-Za-z0-9+/]/.test(encoded.slice(0, encoded.length - padding))) throw httpError(400, 'INVALID_FILE_CONTENT', 'Invalid file encoding')
  const content = Buffer.from(encoded, 'base64')
  return { name, content, size: content.length }
}

export function validateUploads(files = []) {
  if (!Array.isArray(files) || files.length > 5) throw httpError(400, 'INVALID_FILES', 'Attach at most 5 files')
  let total = 0
  const names = new Set()
  return files.map((file) => {
    const decoded = decodeFile(file, names, MAX_UPLOAD)
    total += decoded.size
    if (total > MAX_UPLOAD) throw httpError(413, 'FILES_TOO_LARGE', 'Attachments must total 8 MB or less')
    return decoded
  })
}

// Copies of earlier outputs a task references from the library.
export function validateLibraryFiles(files = []) {
  if (!Array.isArray(files) || files.length > 10) throw httpError(400, 'INVALID_LIBRARY_FILES', 'Reference at most 10 library items')
  let total = 0
  const names = new Set()
  return files.map((file) => {
    const decoded = decodeFile(file, names, MAX_ARTIFACT)
    total += decoded.size
    if (total > MAX_LIBRARY_COPY) throw httpError(413, 'LIBRARY_ITEMS_TOO_LARGE', 'Library items must total 40 MB or less')
    return decoded
  })
}

export function validatePreparedUploads(files = []) {
  const originals = validateUploads(files)
  return originals.map((file, index) => {
    const { extractedName, extractedText } = files[index]
    if (extractedText !== undefined && (typeof extractedText !== 'string' || extractedText.length > 1_000_000 || !/^__attachment_[a-f0-9-]{36}\.txt$/.test(extractedName) || originals.some(item => item.name === extractedName))) throw httpError(400, 'INVALID_EXTRACTED_CONTENT', 'Invalid extracted attachment content')
    const derived = files[index].derivedFiles || []
    if (!Array.isArray(derived) || derived.length > 12) throw httpError(400, 'INVALID_EXTRACTED_CONTENT', 'Too many rendered attachment pages')
    let total = 0
    const names = new Set()
    const derivedFiles = derived.map(item => {
      if (!/^__attachment_[a-f0-9-]{36}_page_[1-9]\d{0,2}\.png$/.test(item.name) || names.has(item.name) || originals.some(file => file.name === item.name)) throw httpError(400, 'INVALID_EXTRACTED_CONTENT', 'Invalid rendered page name')
      names.add(item.name)
      const [validated] = validateUploads([item])
      total += validated.size
      if (validated.size > 1024 * 1024 || total > 6 * 1024 * 1024) throw httpError(413, 'INVALID_EXTRACTED_CONTENT', 'Rendered attachment pages exceeded size limit')
      return validated
    })
    return { ...file, ...(extractedText !== undefined ? { extractedName, extractedText } : {}), ...(derivedFiles.length ? { derivedFiles } : {}) }
  })
}

export async function prepareRunFiles(session, run, uploads, libraryFiles = []) {
  const inputDir = join(session.workspaceDir, 'uploads', run.id)
  const outputDir = join(session.workspaceDir, 'outputs', run.id)
  const tmpDir = join(session.root, 'tmp', run.id)
  for (const path of [inputDir, outputDir]) await secureDirectory(session.workspaceDir, path)
  await secureDirectory(session.root, tmpDir)
  for (const file of uploads) {
    await writeFile(join(inputDir, file.name), file.content, { flag: 'wx', mode: 0o600 })
    if (file.extractedText !== undefined) await writeFile(join(inputDir, file.extractedName), file.extractedText, { flag: 'wx', mode: 0o600 })
    for (const derived of file.derivedFiles || []) await writeFile(join(inputDir, derived.name), derived.content, { flag: 'wx', mode: 0o600 })
  }
  if (libraryFiles.length) {
    const libraryDir = await secureDirectory(session.workspaceDir, join(inputDir, 'library'))
    for (const file of libraryFiles) await writeFile(join(libraryDir, file.name), file.content, { flag: 'wx', mode: 0o600 })
  }
  return { inputDir, outputDir, tmpDir }
}

// Legacy runs predate the immutable attachment store. Read only their declared
// originals, inside the file helper's OS sandbox, never through host file I/O.
export async function readRunUploads(session, run) {
  if (!/^[a-f0-9-]{36}$/.test(run.id)) throw httpError(400, 'INVALID_RUN_ID', 'Invalid source task')
  const files = run.files || []
  validateUploads(files.map(file => ({ name: file.name, contentBase64: '' })))
  const inputDir = join(session.workspaceDir, 'uploads', run.id)
  await secureDirectory(session.workspaceDir, inputDir, false)
  const uploads = []
  let total = 0
  for (const file of files) {
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_UPLOAD || total + file.size > MAX_UPLOAD) throw httpError(400, 'INVALID_FILES', 'Invalid original attachment size')
    const handle = await open(join(inputDir, file.name), constants.O_RDONLY | constants.O_NOFOLLOW)
    let content
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size !== file.size) throw httpError(409, 'RETRY_ATTACHMENT_CHANGED', 'The original attachment changed; upload it again')
      const buffer = Buffer.alloc(file.size + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== file.size) throw httpError(409, 'RETRY_ATTACHMENT_CHANGED', 'The original attachment changed; upload it again')
      content = buffer.subarray(0, offset)
    } finally { await handle.close() }
    total += content.length
    uploads.push({ name: file.name, size: content.length, contentBase64: content.toString('base64') })
  }
  return uploads
}

export async function archiveArtifacts(dataDir, run, outputDir, workspaceDir, workspaceRoot = dataDir) {
  await secureDirectory(workspaceRoot, workspaceDir, false)
  await secureDirectory(workspaceDir, outputDir, false)
  const root = await realpath(outputDir)
  const target = join(dataDir, 'artifacts', run.userId, run.id)
  await mkdir(target, { recursive: true, mode: 0o700 })
  const artifacts = []
  let total = 0
  async function walk(directory, depth = 0) {
    if (depth > 5) return
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (artifacts.length >= 50) return
      const file = join(directory, entry.name)
      const stat = await lstat(file)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) { await secureDirectory(outputDir, file, false); await walk(file, depth + 1); continue }
      if (!stat.isFile() || stat.size > MAX_ARTIFACT || total + stat.size > 50 * 1024 * 1024) continue
      const resolved = await realpath(file)
      const rel = relative(root, resolved)
      if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) continue
      const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW)
      let content
      try {
        const opened = await handle.stat()
        if (!opened.isFile() || opened.size > MAX_ARTIFACT) continue
        // A detached process may still grow the file. Bound bytes read rather
        // than trusting a size check followed by an unbounded readFile().
        const buffer = Buffer.alloc(MAX_ARTIFACT + 1)
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        content = buffer.subarray(0, offset)
      } finally { await handle.close() }
      if (content.length > MAX_ARTIFACT || total + content.length > 50 * 1024 * 1024) continue
      const id = createHash('sha256').update(rel).update('\0').update(content).digest('hex')
      try { await writeFile(join(target, id), content, { flag: 'wx', mode: 0o600 }) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      total += content.length
      artifacts.push({ id, name: rel, size: content.length, downloadUrl: `/api/runs/${run.id}/artifacts/${id}` })
    }
  }
  await walk(root)
  return artifacts
}

export async function readArtifact(dataDir, run, id) {
  const artifact = run.artifacts.find((item) => item.id === id)
  if (!artifact) throw httpError(404, 'ARTIFACT_NOT_FOUND', 'File not found')
  const file = await open(join(dataDir, 'artifacts', run.userId, run.id, artifact.id), constants.O_RDONLY | constants.O_NOFOLLOW)
  try { return { artifact, content: await file.readFile() } } finally { await file.close() }
}
