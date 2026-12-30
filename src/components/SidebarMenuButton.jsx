import React from 'react'
import { MenuIcon } from '../icons'

export default function SidebarMenuButton({
  open = false,
  onClick,
  labelOpen = 'Collapse sidebar',
  labelClosed = 'Open conversation list',
  className = 'chat-view__menu',
}) {
  const label = open ? labelOpen : labelClosed
  return (
    <button
      type="button"
      className={className}
      onClick={onClick}
      aria-expanded={open}
      aria-controls="conversation-sidebar"
      aria-label={label}
      title={label}
    >
      <MenuIcon size={20} />
    </button>
  )
}
