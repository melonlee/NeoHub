import AdminAnalyticsPanel from './AdminAnalyticsPanel'
import AdminUsersPanel from './AdminUsersPanel'
import AdminRolesPanel from './AdminRolesPanel'
import AdminInviteRequestsPanel from './AdminInviteRequestsPanel'
import AdminInvitesPanel from './AdminInvitesPanel'
import AdminLabGroupsPanel from './AdminLabGroupsPanel'

/** Keyed by the slugs in lib/adminSections.js, which is where a section is declared. */
export const ADMIN_PANELS = {
  analytics: AdminAnalyticsPanel,
  users: AdminUsersPanel,
  roles: AdminRolesPanel,
  'invite-requests': AdminInviteRequestsPanel,
  invites: AdminInvitesPanel,
  groups: AdminLabGroupsPanel,
}
