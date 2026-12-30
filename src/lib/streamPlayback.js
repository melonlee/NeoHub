// Only presentation is buffered. The canonical run keeps every received byte
// immediately, so cancellation/reconnect/history never depend on this queue.
export function createStreamPlayback({ initial = '', onChange, requestFrame, cancelFrame }) {
  let shown = initial, target = initial, frame = null, previousTime = null
  let live = false, finishingAt = null, disposed = false
  const publish = next => { if (next !== shown) { shown = next; onChange(next) } }
  const stop = () => { if (frame !== null) cancelFrame(frame); frame = null; previousTime = null }
  const flush = () => { stop(); finishingAt = null; publish(target) }
  const tick = time => {
    frame = null
    if (disposed) return
    const elapsed = previousTime === null ? 16 : Math.min(64, Math.max(0, time - previousTime))
    if (elapsed < 24 && previousTime !== null) { frame = requestFrame(tick); return }
    previousTime = time
    if (!live && finishingAt === null) finishingAt = time + 300
    if (!live && time >= finishingAt) { flush(); return }
    const pending = target.length - shown.length
    // Adapt to large provider chunks; short deltas remain responsive, while a
    // large backlog drains in hundreds of milliseconds instead of many seconds.
    let end = Math.min(target.length, shown.length + Math.max(1, Math.ceil(Math.max(80, pending * (live ? 5 : 12)) * elapsed / 1000)))
    if (end < target.length && /[\uD800-\uDBFF]/.test(target[end - 1])) end += 1
    publish(target.slice(0, end))
    if (shown !== target) frame = requestFrame(tick)
    else { previousTime = null; finishingAt = null }
  }
  return {
    update(text, { smooth = false, streaming = false, cancelled = false } = {}) {
      if (disposed) return
      target = String(text || '')
      live = streaming
      if (!smooth || cancelled || !target.startsWith(shown)) { flush(); return }
      if (live) finishingAt = null
      if (target !== shown && frame === null) frame = requestFrame(tick)
    },
    flush,
    dispose() { disposed = true; stop() },
  }
}
