import { getAccountUsage } from './authClient.js'

/** Account balances must not use compact notation that rounds away spending. */
export function formatExactTokens(value, language = 'zh') {
  if (!Number.isSafeInteger(value) || value < 0) return '—'
  return new Intl.NumberFormat(language === 'zh' ? 'zh-CN' : 'en-US').format(value)
}

export const ACCOUNT_USAGE_CHANGED = 'fantasy:account-usage-changed'

export function notifyAccountUsageChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ACCOUNT_USAGE_CHANGED))
}

/** Mounted only while the account menu is visible. Never reuse stale responses. */
export function watchAccountUsage({ onUsage, onError }) {
  const target = globalThis.window
  if (!target) return () => {}
  let disposed = false
  let controller
  const refresh = () => {
    controller?.abort()
    const request = new AbortController()
    controller = request
    getAccountUsage({ signal: request.signal }).then(value => {
      if (!disposed && !request.signal.aborted) onUsage(value)
    }).catch(error => {
      if (!disposed && !request.signal.aborted) onError(error)
    })
  }
  refresh()
  const timer = target.setInterval(refresh, 15_000)
  target.addEventListener('focus', refresh)
  target.addEventListener(ACCOUNT_USAGE_CHANGED, refresh)
  return () => {
    disposed = true
    controller?.abort()
    target.clearInterval(timer)
    target.removeEventListener('focus', refresh)
    target.removeEventListener(ACCOUNT_USAGE_CHANGED, refresh)
  }
}
