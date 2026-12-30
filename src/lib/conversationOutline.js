/** One tick per user turn. The following assistant reply is the preview body. */
export function buildTurns(messages) {
  const turns = []
  for (const message of messages || []) {
    if (message?.role === 'user') {
      turns.push({ id: message.id, title: message.content || '', body: '', pending: false })
    } else if (message?.role === 'assistant') {
      const last = turns.at(-1)
      const body = message.content || ''
      if (last && last.body === '' && !last.pending) {
        last.body = body
        last.pending = Boolean(message.streaming) && !body
      } else {
        turns.push({ id: message.id, title: body, body: '', pending: Boolean(message.streaming) && !body })
      }
    }
  }
  return turns.filter(turn => turn.id)
}

/** Map a pointer ratio along the rail to a turn index. 1 lands on the last tick. */
export function indexFromRatio(ratio, count) {
  if (!Number.isFinite(count) || count <= 0) return 0
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0
  if (clamped === 1) return count - 1
  return Math.min(count - 1, Math.floor(clamped * count))
}

export function previewText(value, max) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Keep line breaks so a reply still reads as a few lines in the card. */
export function previewBody(value, max) {
  const text = String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}
