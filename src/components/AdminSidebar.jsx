import React, { useState } from 'react'
import { BRAND } from '../brand'
import BrandLockup from './BrandLockup'
import { CloseIcon } from '../icons'
import { adminMenuFor, groupLabel, sectionLabel } from '../lib/adminSections'
import { roleLabel } from '../lib/capabilities'
import './admin-console.css'

function Chevron({ open }) {
  return <svg className={`admin-nav__chevron${open ? ' is-open' : ''}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
}

/** The console's own left column: it replaces the workspace sidebar while /admin/* is open. */
export default function AdminSidebar({ user, language = 'zh', adminSection, onOpenAdmin, onBackToWorkspace, isMobile, onCloseSidebar }) {
  const zh = language === 'zh'
  const groups = adminMenuFor(user?.role)
  // Collapsed by id, so a group a reader closes stays closed while they work.
  const [collapsed, setCollapsed] = useState({})
  return <aside id="conversation-sidebar" className={`sidebar admin-sidebar ${isMobile ? 'sidebar--drawer' : ''}`} role={isMobile ? 'dialog' : undefined} aria-label={zh ? '后台管理导航' : 'Admin console navigation'} aria-modal={isMobile ? 'true' : undefined}>
    {isMobile && <button type="button" className="sidebar__close" onClick={onCloseSidebar} aria-label={zh ? '关闭菜单' : 'Close menu'}><CloseIcon size={19} /></button>}
    <div className="sidebar__brand">
      <a href="/new" className="sidebar__brand-link" aria-label={zh ? `${BRAND.name} 首页` : `${BRAND.name} home`}><BrandLockup language={language} /></a>
    </div>
    <div className="admin-sidebar__who">
      <strong>{zh ? '后台管理' : 'Admin console'}</strong>
      <span>{user?.displayName || user?.email} · {roleLabel(user?.role, language)}</span>
    </div>
    <div className="sidebar__scroll">
      <nav className="admin-nav" aria-label={zh ? '管理模块' : 'Admin sections'}>
        {groups.map(group => {
          const open = !collapsed[group.id]
          return <div key={group.id} className="admin-nav__group">
            <button type="button" className="admin-nav__group-label" aria-expanded={open} onClick={() => setCollapsed(state => ({ ...state, [group.id]: open }))}>
              <span>{groupLabel(group, language)}</span>
              <Chevron open={open} />
            </button>
            {open && <div className="admin-nav__items">
              {group.sections.map(section => {
                const active = section.slug === adminSection
                return <button key={section.slug} type="button" className={`sidebar__menu-item admin-nav__item${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onOpenAdmin(section.slug)}>
                  <span>{sectionLabel(section, language)}</span>
                </button>
              })}
            </div>}
          </div>
        })}
      </nav>
    </div>
    <div className="admin-sidebar__footer">
      <button type="button" className="sidebar__menu-item" onClick={onBackToWorkspace}>
        <span aria-hidden="true">←</span>
        <span>{zh ? '返回工作台' : 'Back to workspace'}</span>
      </button>
    </div>
  </aside>
}
