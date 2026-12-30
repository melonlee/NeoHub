import { hasCapability } from './capabilities.js'

// One list behind the menu, the breadcrumb and the URL, so a section cannot
// appear in the sidebar without an address or a capability to guard it.
// The panel components are attached separately, in components/adminPanels.js,
// to keep this file importable outside the browser bundle.
export const ADMIN_GROUPS = [
  { id: 'overview', zh: '概览', en: 'Overview', sections: [
    { slug: 'analytics', capability: 'analytics', zh: '数据看板', en: 'Analytics' },
  ] },
  { id: 'accounts', zh: '用户与权限', en: 'Accounts', sections: [
    { slug: 'users', capability: 'users', zh: '注册用户', en: 'Registered users' },
    { slug: 'roles', capability: 'roles', zh: '角色权限', en: 'Roles' },
  ] },
  { id: 'applications', zh: '申请与邀请', en: 'Applications', sections: [
    { slug: 'invite-requests', capability: 'inviteRequests', zh: '入驻申请', en: 'Invite requests' },
    { slug: 'invites', capability: 'invites', zh: '邀请码', en: 'Invite codes' },
  ] },
  { id: 'community', zh: '内容运营', en: 'Community', sections: [
    { slug: 'groups', capability: 'groups', zh: '兴趣小组', en: 'Interest groups' },
  ] },
]

export const ADMIN_SECTIONS = ADMIN_GROUPS.flatMap(group => group.sections.map(section => ({ ...section, group: group.id })))

export const sectionLabel = (section, language) => (language === 'zh' ? section.zh : section.en)
export const groupLabel = (group, language) => (language === 'zh' ? group.zh : group.en)

export const findAdminSection = slug => ADMIN_SECTIONS.find(section => section.slug === slug) || null

/** The groups a role may see, with the sections it may not open removed. */
export function adminMenuFor(role) {
  return ADMIN_GROUPS
    .map(group => ({ ...group, sections: group.sections.filter(section => hasCapability(role, section.capability)) }))
    .filter(group => group.sections.length > 0)
}

/** The section to show for a slug, falling back to the first one this role can open. */
export function resolveAdminSection(slug, role) {
  const asked = findAdminSection(slug)
  if (asked && hasCapability(role, asked.capability)) return asked
  return ADMIN_SECTIONS.find(section => hasCapability(role, section.capability)) || null
}
