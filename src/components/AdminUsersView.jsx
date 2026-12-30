import React, { useEffect } from 'react'
import SidebarMenuButton from './SidebarMenuButton'
import { ADMIN_GROUPS, groupLabel, resolveAdminSection, sectionLabel } from '../lib/adminSections'
import { ADMIN_PANELS } from './adminPanels'
import './admin-console.css'

export default function AdminUsersView({ user, language = 'zh', adminSection = '', onAdminSectionResolved, isSidebarOpen, onToggleSidebar }) {
  const zh = language === 'zh'
  const section = resolveAdminSection(adminSection, user?.role)
  const slug = section?.slug
  useEffect(() => { if (slug && slug !== adminSection) onAdminSectionResolved(slug) }, [slug, adminSection, onAdminSectionResolved])
  if (!section) return null
  const group = ADMIN_GROUPS.find(entry => entry.id === section.group)
  const Panel = ADMIN_PANELS[section.slug]
  return <div className="admin-users">
    <header className="workspace-topbar">
      <SidebarMenuButton open={isSidebarOpen} onClick={onToggleSidebar} labelOpen={zh ? '收起侧栏' : 'Collapse sidebar'} labelClosed={zh ? '打开后台菜单' : 'Open admin menu'} />
      <h1 className="workspace-topbar__title admin-console__crumbs">
        <span>{groupLabel(group, language)}</span>
        <span aria-hidden="true">›</span>
        {sectionLabel(section, language)}
      </h1>
    </header>
    <div className="admin-users__body">
      <Panel key={section.slug} user={user} language={language} />
    </div>
  </div>
}
