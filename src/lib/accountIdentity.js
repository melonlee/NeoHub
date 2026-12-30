export function accountIdentity(user) {
  const email = typeof user?.email === 'string' ? user.email.trim() : ''
  const displayName = typeof user?.displayName === 'string' ? user.displayName.trim() : ''
  const localPart = email.includes('@') ? email.slice(0, email.indexOf('@')) : email
  const title = displayName || localPart
  return {
    title,
    email,
    showEmail: Boolean(email) && email.toLowerCase() !== title.toLowerCase(),
    initials: initials(title || email),
  }
}

function initials(value) {
  const text = String(value || '').trim()
  if (!text) return '?'
  const parts = text.split(/[\s@._+-]+/).filter(Boolean)
  const cjkOnly = /[\u4e00-\u9fff]/.test(text) && !/[A-Za-z]/.test(text)
  if (cjkOnly) return text.replace(/\s+/g, '').slice(0, 2)
  if (parts.length > 1) return parts.slice(0, 2).map((part) => part[0]).join('').toUpperCase()
  return text.slice(0, 2).toUpperCase()
}
