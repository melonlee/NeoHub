export const AUTH_EXPIRED_EVENT = 'fantasyai:auth-expired'

export function notifyAuthExpired() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
}

export async function apiJson(path, { notifyUnauthorized = true, ...options } = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin', ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(data.error?.message || (typeof data.error === 'string' ? data.error : '') || data.message || `Request failed (${response.status})`)
    error.status = response.status
    error.code = data.error?.code
    if (response.status === 401 && notifyUnauthorized) notifyAuthExpired()
    throw error
  }
  return data
}

export const getCurrentUser = ({ signal } = {}) => apiJson('/api/auth/me', { signal, notifyUnauthorized: false })
export const registerAccount = (input, { signal } = {}) => apiJson('/api/auth/register', { method: 'POST', body: JSON.stringify(input), signal, notifyUnauthorized: false })
export const loginAccount = (input, { signal } = {}) => apiJson('/api/auth/login', { method: 'POST', body: JSON.stringify(input), signal, notifyUnauthorized: false })
export const logoutAccount = () => apiJson('/api/auth/logout', { method: 'POST', body: '{}', notifyUnauthorized: false })
export const listAdminUsers = ({ q = '', page = 1, limit = 25, signal } = {}) => apiJson(`/api/admin/users?${new URLSearchParams({ q, page: String(page), limit: String(limit) })}`, { signal })
export const setAdminUserStatus = (id, status, { signal } = {}) => apiJson(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }), signal })
export const setAdminUserPlan = (id, plan, { signal } = {}) => apiJson(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ plan }), signal })
/** 'user' | 'operator' | 'admin' — see src/lib/capabilities.js for what each one may reach. */
export const setAdminUserRole = (id, role, { signal } = {}) => apiJson(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ role }), signal })
/** `null` restores the plan's default weekly allowance. */
export const setAdminUserTokenLimit = (id, weeklyTokenLimit, { signal } = {}) => apiJson(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ weeklyTokenLimit }), signal })
export const listAdminInvites = ({ status = 'all', page = 1, limit = 25, signal } = {}) => apiJson(`/api/admin/invites?${new URLSearchParams({ status, page: String(page), limit: String(limit) })}`, { signal })
export const createAdminInvites = (count, { plan = 'free', signal } = {}) => apiJson('/api/admin/invites', { method: 'POST', body: JSON.stringify({ count, plan }), signal })
export const revokeAdminInvite = (code, { signal } = {}) => apiJson(`/api/admin/invites/${encodeURIComponent(code)}`, { method: 'DELETE', signal })
export const requestInvite = (email, { signal } = {}) => apiJson('/api/auth/invite-requests', { method: 'POST', body: JSON.stringify({ email }), signal, notifyUnauthorized: false })
export const listAdminInviteRequests = ({ q = '', status = 'all', page = 1, limit = 25, signal } = {}) => apiJson(`/api/admin/invite-requests?${new URLSearchParams({ q, status, page: String(page), limit: String(limit) })}`, { signal })
export const updateAdminInviteRequest = (id, input, { signal } = {}) => apiJson(`/api/admin/invite-requests/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input), signal })
export const getAccountUsage = ({ signal } = {}) => apiJson('/api/account/usage', { signal })
