// Who may do what in the admin console. Capabilities are derived from the role
// and never stored, so there is one source of truth; both the server guards and
// the console menu read this file.
//
// `operator` is the reviewer role: it can work through the queues and the
// community sections, but not touch accounts, roles, or quotas.
export const ADMIN_CAPABILITIES = [
  'analytics', 'users', 'roles', 'inviteRequests',
  'invites', 'groups',
]

const OPERATOR_CAPABILITIES = ['analytics', 'inviteRequests', 'invites', 'groups']

export const ROLES = ['user', 'operator', 'admin']

const BY_ROLE = {
  user: [],
  operator: OPERATOR_CAPABILITIES,
  admin: ADMIN_CAPABILITIES,
}

export function capabilitiesFor(role) {
  return BY_ROLE[role] || BY_ROLE.user
}

export function hasCapability(role, capability) {
  return capabilitiesFor(role).includes(capability)
}

/** Anyone with at least one capability may open the console. */
export function isStaff(role) {
  return capabilitiesFor(role).length > 0
}

export const roleLabel = (role, language) => (language === 'zh'
  ? { user: '用户', operator: '运营', admin: '管理员' }[role] || role
  : { user: 'User', operator: 'Operator', admin: 'Admin' }[role] || role)
