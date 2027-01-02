import React, { useEffect, useState } from 'react'
import { apiJson } from '../lib/authClient'
import { isDesktop } from '../lib/desktop'
import './automation-notice.css'

// Poll only while signed in. No prompt, group name or output on the lock screen.
export function AutomationNotice({ zh, user }) {
  const [notice, set] = useState(null)
  useEffect(() => {
    if (!user) return
    let live = true,
      timer
    const key = 'nh-notice-' + user.id
    const check = async () => {
      try {
        const { latest } = await apiJson('/api/groups/mine/automation-inbox', { notifyUnauthorized: false })
        if (!live) return
        if (!latest) {
          set(null)
          return
        }
        const event = latest.id + ':' + latest.state
        if (localStorage.getItem(key) === event) return
        localStorage.setItem(key, event)
        set(latest)
        if (isDesktop && document.hidden && window.Notification?.permission === 'granted') {
          new Notification('NeoHub', {
            body: zh ? '小组自动化有新进展。' : 'A group automation has an update.',
          })
        }
      } catch {
        /* Offline or connected to a pre-0.6 server. */
      } finally {
        if (live) timer = setTimeout(check, 30000)
      }
    }
    timer = setTimeout(check, 3000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [user?.id, zh])
  if (!notice) return null
  return (
    <aside className="nh-auto-notice" role="status">
      <a href={'/groups/' + encodeURIComponent(notice.slug) + '?workspace=1&automations=1'}>
        {zh ? '小组自动化有新进展 · 查看' : 'Group automation update · Open'}
      </a>
      <button aria-label={zh ? '关闭提醒' : 'Dismiss alert'} onClick={() => set(null)}>
        ×
      </button>
    </aside>
  )
}
