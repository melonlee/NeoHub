// Desktop: a file on this Mac that one of a task's own file tools read or
// changed, shown in the preview panel where it is. The tool call names the
// path, so nothing outside what the agent already touched can be opened, and
// the latest bytes on disk are always what the panel shows.
import { constants } from 'node:fs'
import { open, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { isEditable, prepareArtifactPreview, resourceName } from './artifact-preview.js'
import { editedContent, mediaType, revisionOf, sendMedia } from './file-access.js'
import { httpError } from './http.js'
import { isOfficeFile, officePreview, officePreviewAvailable } from './office-preview.js'

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const MAX_BYTES = 20 * 1024 * 1024
const SVG = { kind: 'image', mime: 'image/svg+xml' }
const notFound = () => httpError(404, 'FILE_NOT_FOUND', '这个文件已被移动或删除。')

/** The absolute path a completed file tool call of this run named. */
export function toolFilePath(run, toolId) {
  const tool = run.tools.find(item => item.id === toolId)
  const path = tool?.input?.file_path ?? tool?.input?.notebook_path
  if (!tool || !FILE_TOOLS.has(tool.name) || tool.status !== 'completed' || typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) throw notFound()
  return path
}

export async function localFileInfo(path) {
  try {
    const info = await stat(path)
    if (info.isFile()) return info
  } catch (error) { if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error }
  throw notFound()
}

export async function readLocalFile(path) {
  await localFileInfo(path)
  const handle = await open(path, constants.O_RDONLY)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw notFound()
    if (info.size > MAX_BYTES) throw httpError(413, 'FILE_TOO_LARGE', '文件超过 20 MB，请在本地直接打开。')
    return await handle.readFile()
  } finally { await handle.close() }
}

/**
 * The file a document at `path` names by relative reference (its pictures,
 * styles and scripts), when it is inside the document's own folder; else null.
 */
export function assetPath(path, href) {
  const name = resourceName(href, basename(path))
  return name ? join(dirname(path), ...name.split('/')) : null
}

/** What prepareArtifactPreview inlines into a local page: files beside it, by name. */
export function localResources(path) {
  const folder = dirname(path)
  return {
    async find(name) {
      try {
        const info = await stat(join(folder, ...name.split('/')))
        return info.isFile() ? { id: name, name, size: info.size } : null
      } catch { return null }
    },
    read: name => readFile(join(folder, ...name.split('/'))),
  }
}

/** A picture (or clip) a document shows, inline; an SVG loads as an image and never runs as a page. */
export async function sendAsset(req, res, { name, path, content }) {
  if (path) await localFileInfo(path)
  await sendMedia(req, res, { name, path, content, type: mediaType(name) || (extname(name).toLowerCase() === '.svg' ? SVG : null) })
}

/**
 * The panel's view of the file at `path`, served from `url`. A page has the
 * files beside it inlined; a Markdown document's pictures load from `?asset=`. Pictures, video
 * and audio stream from the file; text files become editable once `editable`.
 */
export async function localFilePreview({ id, path, url, editable }) {
  const name = basename(path)
  const base = { id, name, extension: extname(name).toLowerCase(), localPath: path }
  const media = mediaType(name)
  if (media) return { ...base, size: (await localFileInfo(path)).size, kind: media.kind, mime: media.mime, mediaUrl: `${url}?media=1` }
  if (isOfficeFile(name) && officePreviewAvailable()) {
    const size = (await localFileInfo(path)).size
    try { return { ...base, size, ...await officePreview({ path }) } } catch { return { ...base, size, kind: 'download' } }
  }
  const content = await readLocalFile(path)
  const resources = localResources(path)
  const preview = { ...await prepareArtifactPreview({ id, name }, content, resources.find, resources.read), localPath: path, assetUrl: `${url}?asset=` }
  if (editable && isEditable(name) && !preview.truncated) Object.assign(preview, { editable: true, revision: revisionOf(content), editUrl: url })
  return preview
}

/** Saves text edited in the panel over the file, in place so it keeps its tags and permissions. */
export async function saveLocalFile(path, body) {
  if (!isEditable(path)) throw httpError(415, 'FILE_NOT_EDITABLE', '这种文件不能在这里编辑。')
  const content = editedContent(body, await readLocalFile(path))
  await writeFile(path, content)
  return { revision: revisionOf(content), size: content.length, savedAt: new Date().toISOString() }
}
