import React, { useEffect, useId, useRef, useState } from 'react'
import { PERMISSION_MODES, persistPermissionMode, readPermissionMode } from '../lib/permissionMode'

const shield = 'M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z'
const ICONS = {
  ask: <><path d="M18 11V6a2 2 0 0 0-4 0v5" /><path d="M14 10V4a2 2 0 0 0-4 0v2" /><path d="M10 10.5V6a2 2 0 0 0-4 0v8" /><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15" /></>,
  auto: <><path d={shield} /><path d="m9 12 2 2 4-4" /></>,
  full: <><path d={shield} /><path d="M12 8v4m0 4h.01" /></>,
}
const ModeIcon = ({ mode }) => <svg className="composer-permissions__icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[mode]}</svg>

const COPY = {
  zh: {
    title: 'NeoHub 做哪些事之前要先问你？', foot: '从你下一条消息开始生效', trigger: '权限',
    ask: ['每次都问', '每次都问我', '运行命令、改工作台以外的文件、上网之前都先问你（推荐）'],
    auto: ['有风险才问', '有风险才问我', '只在发现可能有风险的操作时才问你，其他的直接做'],
    full: ['完全访问', '完全访问', '不再询问：可以随意上网，也能读写这台 Mac 上的任何文件。清楚后果再选'],
  },
  en: {
    title: 'When should the AI ask you first?', foot: 'Applies from your next message', trigger: 'Permissions',
    ask: ['Always ask', 'Always ask me', 'Asks before running commands, changing files outside the workspace, or going online (recommended)'],
    auto: ['Ask when risky', 'Ask only when risky', 'Only asks when an action looks risky; does the rest on its own'],
    full: ['Full access', 'Full access', 'Never asks: it can go online and read or change any file on this Mac. Pick this only if you know what that means'],
  },
}

/** Desktop: the Codex-style choice of what the local agent may do before it asks. */
export default function ComposerPermissions({ language, disabled }) {
  const copy = COPY[language === 'zh' ? 'zh' : 'en']
  const id = useId(), root = useRef(null), list = useRef(null), trigger = useRef(null)
  const [mode, setMode] = useState(readPermissionMode), [open, setOpen] = useState(false), [active, setActive] = useState(0)
  useEffect(() => {
    if (!open) return
    setActive(PERMISSION_MODES.indexOf(mode))
    if (!window.matchMedia?.('(pointer: coarse)').matches) list.current?.focus()
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined
    const close = event => { if (!root.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const select = next => { if (!next) return; setMode(next); persistPermissionMode(next); setOpen(false); trigger.current?.focus() }
  const handleKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus() }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(current => Math.max(0, Math.min(PERMISSION_MODES.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))) }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); select(PERMISSION_MODES[active]) }
  }
  return <div className="composer-permissions" ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button ref={trigger} type="button" className={`composer-tool-button composer-permissions__trigger${mode === 'full' ? ' is-full' : ''}`} aria-label={`${copy.trigger}: ${copy[mode][1]}`} title={copy[mode][2]} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><ModeIcon mode={mode} /><span>{copy[mode][0]}</span></button>
    {open && <div className="composer-popover composer-permissions__popover">
      <p className="composer-permissions__title" id={`${id}-title`}>{copy.title}</p>
      <div ref={list} className="composer-permissions__list" role="listbox" tabIndex={-1} aria-labelledby={`${id}-title`} aria-activedescendant={`${id}-${active}`} onKeyDown={handleKey}>
        {PERMISSION_MODES.map((option, index) => <button key={option} type="button" id={`${id}-${index}`} role="option" aria-selected={option === mode} tabIndex={-1} className={`composer-permissions__option${active === index ? ' is-active' : ''}${option === 'full' ? ' is-full' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => select(option)}>
          <ModeIcon mode={option} /><span><strong>{copy[option][1]}</strong><small>{copy[option][2]}</small></span>{option === mode && <svg className="composer-permissions__check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>}
        </button>)}
      </div>
      <p className="composer-popover__foot">{copy.foot}</p>
    </div>}
  </div>
}
