import { apiJson } from './authClient.js'

const send = (method, body) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const query = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => [key, value instanceof Date ? value.toISOString() : String(value)]))

export const MAX_LIBRARY_REFERENCES = 10

export const listLibrary = ({ q, kind, source, from, to, limit = 50, before, signal } = {}) => apiJson(`/api/library?${query({ q, kind, source, from, to, limit, before })}`, { signal })
/** Item counts per day of [from, to), in this browser's time zone. */
export const getLibraryCalendar = ({ from, to, signal }) => apiJson(`/api/library/calendar?${query({ from, to, offset: -from.getTimezoneOffset() })}`, { signal })
export const renameLibraryItem = (id, title) => apiJson(`/api/library/${encodeURIComponent(id)}`, send('PATCH', { title }))
export const removeLibraryItem = id => apiJson(`/api/library/${encodeURIComponent(id)}`, send('DELETE'))
export const linkLocalPaths = paths => apiJson('/api/library/local', send('POST', { paths }))
export const getLibraryItem = (id, { signal } = {}) => apiJson(`/api/library/${encodeURIComponent(id)}`, { signal })
// A path inside a linked folder, in only the characters the preview panel accepts in a file URL.
const encodeEntryPath = path => encodeURIComponent(path).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
/** One level of a linked folder: its top, or `path` ('assets/icons') inside it. */
export const getFolderEntries = (id, { path = '', signal } = {}) => apiJson(`/api/library/${encodeURIComponent(id)}/entries${path ? `?path=${encodeEntryPath(path)}` : ''}`, { signal })
/** A file inside a linked folder, as the preview panel opens it. */
export function folderFile(folder, path, size = null) {
  const url = `/api/library/${folder.id}/content?path=${encodeEntryPath(path)}`
  return { id: `${folder.id}:${path}`, name: path.split('/').at(-1), size, downloadUrl: url, previewUrl: `${url}&preview=1` }
}

// The desktop app's native pickers (desktop/preload.cjs). The website has none.
const bridge = () => (typeof window === 'undefined' ? undefined : window.fantasyDesktop)
export const canLinkLocal = () => typeof bridge()?.pickLibraryPaths === 'function'
/** 'file' | 'folder' → the absolute paths chosen, or [] when cancelled. */
export const pickLocalPaths = kind => bridge().pickLibraryPaths(kind)
export const canRevealLocal = () => typeof bridge()?.revealPath === 'function'
export const revealLocalPath = path => bridge()?.revealPath?.(path)

const pad = value => String(value).padStart(2, '0')
/** 'YYYY-MM-DD' of a moment, in this browser's time zone. */
export function dayKey(value) {
  const date = new Date(value)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
/** The local midnight starting a day key, and the one after it. */
export function dayBounds(key) {
  const [year, month, day] = key.split('-').map(Number)
  return { from: new Date(year, month - 1, day), to: new Date(year, month - 1, day + 1) }
}

/** What a chip or a reference needs to show an item without fetching it again. */
export const libraryRef = ({ id, kind, source, title, name, size = null }) => ({ id, kind, source, title, ...(name ? { name } : {}), size })

// "Generate from these": the library opens a new chat with the items and a starting prompt.
const DRAFT = 'neohub:library-draft'
// A group excerpt may come from a private exchange. Keep it in memory only.
let groupDraft = null
export function stashLibraryDraft({ prompt, items, groupName }) {
  groupDraft = null
  if (groupName) {
    clearLibraryDraft()
    groupDraft = { prompt, groupName, items: [] }
    return
  }
  try { sessionStorage.setItem(DRAFT, JSON.stringify({ prompt, items: items.slice(0, MAX_LIBRARY_REFERENCES).map(libraryRef) })) } catch { /* private mode: the chat opens without the draft */ }
}
// Read in a state initializer (which may run twice in development), cleared afterwards in an effect.
export function readLibraryDraft() {
  if (groupDraft) return groupDraft
  try {
    const value = JSON.parse(sessionStorage.getItem(DRAFT) || 'null')
    return value && Array.isArray(value.items) ? { prompt: typeof value.prompt === 'string' ? value.prompt : '', items: value.items.filter(item => typeof item?.id === 'string').map(libraryRef) } : null
  } catch { return null }
}
export function clearLibraryDraft() { groupDraft = null; try { sessionStorage.removeItem(DRAFT) } catch { /* nothing stored */ } }

/**
 * Starting prompts for "generate from these items". `scope` names the day the
 * items come from ('10月27日的' / 'Oct 27 '), or is empty for a hand-picked set.
 */
export const GENERATE_TEMPLATES = [
  { id: 'summary', title: { zh: '写学习回顾', en: 'Write a reflection' },
    prompt: { zh: scope => `请阅读我选中的${scope}作品，帮我写一份学习回顾：我做了什么、学到了什么、哪里还能改进、下一步可以做什么。输出一份 Markdown 文档。`, en: scope => `Read the ${scope}work I selected and help me write a reflection: what I made, what I learned, what could be better and what to try next. Output a Markdown document.` } },
  { id: 'doc', title: { zh: '写作品说明', en: 'Write it up' },
    prompt: { zh: scope => `请把我选中的${scope}作品整理成一份作品说明：每件作品做了什么、怎么做的、用到了哪些知识，保留关键数据和出处，输出 Word 文档。`, en: scope => `Turn the ${scope}work I selected into a project write-up: what each piece does, how it was made and what it draws on, keeping the key figures and their sources. Output a Word document.` } },
  { id: 'slides', title: { zh: '做成展示', en: 'Make a showcase' },
    prompt: { zh: scope => `请基于我选中的${scope}作品做一份 6–8 页的展示，适合在课堂或社团里讲：每页一个要点，配简短讲稿备注，输出 PPTX 文件。`, en: scope => `Make a 6–8 slide showcase from the ${scope}work I selected, ready to present in class or at a club: one point per slide with short speaker notes. Output a PPTX file.` } },
  { id: 'ask', title: { zh: '自由提问', en: 'Ask anything' }, prompt: { zh: () => '', en: () => '' } },
]
