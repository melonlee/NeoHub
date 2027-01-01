import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

// Deliberately host configuration only. An adapter has full server privileges.
// Never resolve a name, file path or URL sent through an HTTP request.
export async function loadRuntimeModule(path) {
  if (!path) return undefined
  if (!isAbsolute(path) || !path.endsWith('.mjs')) throw new Error('Expected an absolute path to a trusted .mjs adapter')
  const { createRuntime } = await import(pathToFileURL(path).href)
  const runtime = await createRuntime()
  if (typeof runtime?.check !== 'function' || typeof runtime.start !== 'function') {
    throw new Error('Expected a runtime with check() and start()')
  }
  return runtime
}
