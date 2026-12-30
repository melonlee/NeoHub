import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createStreamPlayback } from './streamPlayback'

export function useStreamPlayback(content, { smooth, streaming, cancelled } = {}) {
  const text = String(content || '')
  const [shown, setShown] = useState(() => smooth && streaming ? '' : text)
  const player = useRef(null)
  const rendered = useRef(shown)
  rendered.current = shown
  useLayoutEffect(() => {
    const instance = createStreamPlayback({ initial: rendered.current, onChange: setShown,
      requestFrame: callback => requestAnimationFrame(callback), cancelFrame: id => cancelAnimationFrame(id) })
    player.current = instance
    return () => { instance.dispose(); player.current = null }
  }, [])
  useLayoutEffect(() => {
    player.current?.update(text, { smooth: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden, streaming, cancelled })
  }, [text, smooth, streaming, cancelled])
  useEffect(() => {
    const flushHidden = () => { if (document.hidden) player.current?.flush() }
    document.addEventListener('visibilitychange', flushHidden)
    return () => document.removeEventListener('visibilitychange', flushHidden)
  }, [])
  return shown
}
