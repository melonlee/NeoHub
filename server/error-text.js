// API errors follow the browser: see src/lib/errorText.js for the English text.
import { localizedErrorMessage } from '../src/lib/errorText.js'

/** The message to send for `error`, in the reader's language ('zh' keeps the original). */
export const errorMessage = (error, language) => localizedErrorMessage(error, language)

export function languageFromAccept(header) {
  const parts = String(header || '').split(',').map((part, index) => {
    const [tag, ...params] = part.trim().split(';')
    const qParam = params.find(item => item.trim().startsWith('q='))
    const q = qParam ? Number(qParam.trim().slice(2)) : 1
    return { tag: tag.toLowerCase(), q: Number.isFinite(q) ? q : 0, index }
  }).filter(item => item.tag && item.q > 0)
  parts.sort((a, b) => b.q - a.q || a.index - b.index)
  const preferred = parts.find(item => item.tag === '*' || item.tag.startsWith('zh') || item.tag.startsWith('en'))
  if (!preferred || preferred.tag === '*') return 'zh'
  return preferred.tag.startsWith('zh') ? 'zh' : 'en'
}
