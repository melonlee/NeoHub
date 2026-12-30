import { readBrowserLanguage } from '../i18n.js'

const zh = () => readBrowserLanguage() === 'zh'
export const ATTACHMENT_ACCEPT = '.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.yaml,.yml,.xml,.html,.css,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.sql,.sh,.vue,.pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp'
const MAX_BYTES = 8 * 1024 * 1024

async function request(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options })
  const body = await response.json()
  if (!response.ok) throw Object.assign(new Error(body.error?.message || (zh() ? `附件没有传上去（错误码 ${response.status}），再试一次。` : `Attachment request failed (${response.status})`)), { code: body.error?.code, status: response.status })
  return body
}
function abortError() { return new DOMException(zh() ? '附件准备已取消' : 'Attachment preparation was cancelled', 'AbortError') }
async function encode(file, signal) {
  if (signal?.aborted) throw abortError()
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return { name: file.name, contentBase64: btoa(binary) }
}
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
    const abort = () => { cleanup(); reject(abortError()) }
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
export const getAttachment = (id, { signal } = {}) => request(`/api/attachments/${encodeURIComponent(id)}`, { signal })
export const deleteAttachment = id => request(`/api/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const listAttachments = (conversationId, { signal } = {}) => request(`/api/attachments${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`, { signal })

export async function uploadFiles(files, { conversationId, signal, onUpdate, pollInterval = 350, timeoutMs = 180_000 } = {}) {
  const selected = Array.from(files || [])
  if (!selected.length || selected.length > 5) throw new Error(zh() ? '每次请选择 1–5 个附件。' : 'Choose 1–5 attachments at a time.')
  if (selected.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) throw new Error(zh() ? '附件总大小不能超过 8 MB。' : 'Attachments can be 8 MB in total at most.')
  if (new Set(selected.map(file => file.name)).size !== selected.length) throw new Error(zh() ? '有两个文件同名，改个名字再上传。' : 'Two attachments share a name. Rename one and upload again.')
  let metadata = selected.map((file, index) => ({ id: `upload-${index}`, name: file.name, size: file.size, mime: file.type || 'application/octet-stream', kind: file.type?.startsWith('image/') ? 'image' : 'text', status: 'uploading' }))
  onUpdate?.(metadata)
  try {
    const encoded = await Promise.all(selected.map(file => encode(file, signal)))
    const result = await request('/api/attachments', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: encoded, ...(conversationId ? { conversationId } : {}) }) })
    metadata = result.attachments
    onUpdate?.(metadata)
    const deadline = Date.now() + timeoutMs
    while (metadata.some(file => ['uploading', 'parsing'].includes(file.status))) {
      if (Date.now() > deadline) throw new Error(zh() ? '附件准备太久了，稍后再试一次。' : 'Preparing the attachment timed out. Try again shortly.')
      await pause(pollInterval, signal)
      metadata = await Promise.all(metadata.map(file => file.status === 'parsing' ? getAttachment(file.id, { signal }) : file))
      onUpdate?.(metadata)
    }
    const failed = metadata.find(file => file.status === 'failed')
    if (failed) throw Object.assign(new Error(`${failed.name}${zh() ? '：' : ': '}${failed.error || (zh() ? '读不出这个附件的内容。' : 'The attachment could not be read.')}`), { attachments: metadata })
    return metadata
  } catch (error) {
    if (error.name !== 'AbortError' && !error.attachments) {
      metadata = metadata.map(file => ['uploading', 'parsing'].includes(file.status) ? { ...file, status: 'failed', error: error.message } : file)
      onUpdate?.(metadata)
    }
    throw error
  }
}
export const prepareAttachments = uploadFiles
export async function prepareAttachment(file, options = {}) { return (await uploadFiles([file], options))[0] }
