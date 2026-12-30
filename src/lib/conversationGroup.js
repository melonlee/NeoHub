const DAY_MS = 24 * 60 * 60 * 1000
const GROUPS = new Set(['today', 'last-7-days', 'earlier'])

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

// Group in the viewer's local calendar, not UTC. The server only stores
// timestamps; labeling "today" on the server would shift around midnight.
export function conversationGroup(updatedAt, now = new Date()) {
  const time = updatedAt instanceof Date ? updatedAt : new Date(updatedAt)
  if (!Number.isFinite(time.getTime())) return null
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(time)) / DAY_MS)
  if (dayDiff <= 0) return 'today'
  if (dayDiff <= 7) return 'last-7-days'
  return 'earlier'
}

export function resolveConversationGroup(conversation, now = new Date()) {
  const derived = conversationGroup(conversation?.updatedAt || conversation?.createdAt, now)
  if (derived) return derived
  return GROUPS.has(conversation?.group) ? conversation.group : 'today'
}
