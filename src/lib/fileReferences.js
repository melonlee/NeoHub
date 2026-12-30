export function referencedFile(href, files = []) {
  if (typeof href !== 'string' || /^(?:https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(href)) return null
  let value
  try { value = decodeURIComponent(href.replace(/^(?:file:\/\/|sandbox:)/i, '').split(/[?#]/)[0]).replace(/\\/g, '/') } catch { return null }
  // A file on this Mac answers to its own path first, then to its bare name, never to another folder's file of the same name.
  const exact = files.filter(file => file.path && value === file.path)
  if (exact.length === 1) return exact[0]
  const matches = files.filter(file => file.path ? value === file.name : value === file.name || value.endsWith(`/${file.name}`) || value === file.downloadUrl)
  return matches.length === 1 ? matches[0] : null
}

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const CHANGE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The files a task's own file tools read or changed. A path in the task's
 * outputs is its archived output, one in its uploads is the attachment, and
 * (with `local`, on the desktop, where the agent works on files in place) any
 * other absolute path is the file itself, served through the latest tool call
 * that named it. `byTool` maps each tool call to its file; `changed` lists the
 * files on this Mac the task wrote or edited, in the order it first did.
 */
export function toolFiles(run, { artifacts = [], uploads = [], local = false } = {}) {
  const byTool = new Map(), byPath = new Map(), changed = new Set()
  if (!run?.id) return { byTool, changed: [], files: [] }
  const output = new RegExp(`(?:^|/)outputs/${escape(run.id)}/(.+)$`)
  const upload = new RegExp(`(?:^|/)uploads/${escape(run.id)}/([^/]+)$`)
  const named = []
  for (const tool of run.tools || []) {
    const path = tool?.input?.file_path ?? tool?.input?.notebook_path
    if (!FILE_TOOLS.has(tool.name) || tool.status !== 'completed' || tool.isError || typeof path !== 'string' || !path) continue
    named.push([tool, path])
    if (!output.test(path) && !upload.test(path) && local && path.startsWith('/')) {
      // Every call naming the path opens the same file, served through the newest call.
      const name = path.split('/').at(-1)
      byPath.set(path, { id: `local:${path}`, name, path, detail: path.slice(0, -name.length - 1) || '/', previewUrl: `/api/runs/${run.id}/files/${tool.id}?preview=1` })
      if (CHANGE_TOOLS.has(tool.name)) changed.add(path)
    }
  }
  for (const [tool, path] of named) {
    const inOutputs = output.exec(path)?.[1], inUploads = upload.exec(path)?.[1]
    // An output that is not archived yet appears once it is, never as a loose file.
    const file = inOutputs ? artifacts.find(item => item.name === inOutputs) : inUploads ? uploads.find(item => item.name === inUploads && item.previewUrl) : byPath.get(path)
    if (file) byTool.set(tool.id, file)
  }
  return { byTool, changed: [...changed].map(path => byPath.get(path)), files: [...byPath.values()] }
}
