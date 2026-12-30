import { readBrowserLanguage } from '../i18n.js'
async function request(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers: { 'Content-Type': 'application/json', ...options.headers } })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error?.message || data.error || `Request failed (${response.status})`), { status: response.status })
  return data
}
export const listSkills = ({ signal } = {}) => request('/api/skills', { signal })
export const setSkillEnabled = (id, enabled) => request(`/api/skills/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
export const removeSkill = id => request(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' })
/** A picked SKILL.md, skill folder or ZIP as the { files } or { archive } body the server validates; null when nothing was picked. */
export async function encodeSkillUpload(files) {
  const selected = Array.from(files || [])
  if (!selected.length) return null
  if (selected.length > 100 || selected.reduce((size, file) => size + file.size, 0) > 8 * 1024 * 1024) throw new Error(readBrowserLanguage() === 'zh' ? '技能最多 100 个文件，总计 8 MB' : 'Skill: up to 100 files, 8 MB total')
  const encoded = await Promise.all(selected.map(async file => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
    return { path: file.webkitRelativePath || file.name, contentBase64: btoa(binary) }
  }))
  const archive = selected.length === 1 && /\.zip$/i.test(selected[0].name)
  return archive ? { archive: { name: selected[0].name, contentBase64: encoded[0].contentBase64 } } : { files: encoded }
}
export async function installSkill(files) {
  const upload = await encodeSkillUpload(files)
  if (!upload) return null
  return request('/api/skills', { method: 'POST', body: JSON.stringify(upload) })
}
