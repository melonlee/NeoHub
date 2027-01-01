import React, { useEffect } from 'react'
import { CloseIcon } from '../icons'
import './lab-groups.css'

export function Dialog({ title, zh, onClose, children, wide }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="lab-layer">
      <button
        type="button"
        className="lab-layer__scrim"
        onClick={onClose}
        aria-label={zh ? '关闭' : 'Close'}
        tabIndex={-1}
      />
      <div
        className={`lab-dialog${wide ? ' lab-dialog--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="lab-dialog__head">
          <h2>{title}</h2>
          <button type="button" className="lab-x" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}>
            <CloseIcon size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
