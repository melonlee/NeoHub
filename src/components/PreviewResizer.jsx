import React, { useEffect, useRef, useState } from 'react'

// The docked file preview is resized from its left edge. The width is kept for
// this browser and applies to every docked preview; the page beside it keeps at
// least MIN_PAGE pixels. Double-click (or Enter) returns to the default width.
const STORAGE_KEY = 'neohub:preview-width'
const MIN_WIDTH = 320, MIN_PAGE = 420, STEP = 32

function readWidth() {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY))
    return Number.isFinite(value) && value >= MIN_WIDTH ? value : null
  } catch {
    return null
  }
}

function persistWidth(value) {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, String(Math.round(value)))
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // A blocked storage area keeps the width for this page only.
  }
}

// The clamp keeps a stored width inside a window that has since become smaller.
function applyWidth(value) {
  if (value) document.body.style.setProperty('--file-preview-width', `clamp(${MIN_WIDTH}px, ${Math.round(value)}px, calc(100vw - ${MIN_PAGE + 160}px))`)
  else document.body.style.removeProperty('--file-preview-width')
}

export default function PreviewResizer({ zh }) {
  const handle = useRef(null), drag = useRef(null)
  const [width, setWidth] = useState(null), [dragging, setDragging] = useState(false)
  const panel = () => handle.current?.parentElement
  // The widest the preview may be now: the page keeps MIN_PAGE beside it, next to any open sidebar.
  const bounds = () => {
    const right = panel().getBoundingClientRect().right
    const pageLeft = document.querySelector('.app-shell__content')?.getBoundingClientRect().left || 0
    return { right, max: Math.max(MIN_WIDTH, right - pageLeft - MIN_PAGE) }
  }
  const resize = value => {
    const next = Math.round(Math.min(bounds().max, Math.max(MIN_WIDTH, value)))
    applyWidth(next); setWidth(next)
    return next
  }
  const reset = () => { applyWidth(null); persistWidth(null); setWidth(null) }

  useEffect(() => {
    const stored = readWidth()
    if (stored) resize(stored)
    return () => { applyWidth(null); document.documentElement.classList.remove('is-resizing-preview') }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = event => {
    if (event.button !== 0) return
    event.preventDefault()
    const { right } = bounds()
    // Keep the grab point under the pointer instead of jumping the edge to it.
    drag.current = { right, offset: right - event.clientX - panel().getBoundingClientRect().width }
    handle.current.setPointerCapture(event.pointerId)
    document.documentElement.classList.add('is-resizing-preview')
    setDragging(true)
  }
  const onPointerMove = event => { if (drag.current) resize(drag.current.right - event.clientX - drag.current.offset) }
  const onPointerUp = event => {
    if (!drag.current) return
    drag.current = null
    if (handle.current?.hasPointerCapture(event.pointerId)) handle.current.releasePointerCapture(event.pointerId)
    document.documentElement.classList.remove('is-resizing-preview')
    setDragging(false)
    persistWidth(panel().getBoundingClientRect().width)
  }
  const onKeyDown = event => {
    const current = panel().getBoundingClientRect().width
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); persistWidth(resize(current + (event.key === 'ArrowLeft' ? STEP : -STEP))) }
    if (event.key === 'Enter') { event.preventDefault(); reset() }
  }

  return <div ref={handle} className={`file-preview__resizer${dragging ? ' is-dragging' : ''}`} role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={zh ? '调整预览宽度' : 'Resize the preview'} title={zh ? '拖动调整宽度，双击恢复默认' : 'Drag to resize; double-click to reset'}
    aria-valuemin={MIN_WIDTH} aria-valuenow={width ?? undefined}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onDoubleClick={reset} onKeyDown={onKeyDown} />
}
