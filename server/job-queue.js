/**
 * Background model jobs keyed by what they produce (one per key at a time),
 * with a small concurrency limit, a bounded waiting line, and a cool-down
 * after a failure so a broken item is not retried on every request.
 */
export function createJobQueue({ maxActive = 2, maxWaiting = 12, retryAfterFailureMs = 10 * 60_000 } = {}) {
  const pending = new Map()
  const failedAt = new Map()
  const waiting = []
  let active = 0
  const drain = () => { while (active < maxActive && waiting.length) { active += 1; waiting.shift()() } }
  return {
    /** Queues `work` under `key`. False when the line is full or the key failed recently. */
    schedule(key, work) {
      if (pending.has(key)) return true
      if (Date.now() - (failedAt.get(key) || 0) < retryAfterFailureMs) return false
      if (active >= maxActive && waiting.length >= maxWaiting) return false
      const job = new Promise(resolve => waiting.push(resolve)).then(async () => {
        try { await work() } catch { failedAt.set(key, Date.now()) } finally { active -= 1; pending.delete(key); drain() }
      })
      pending.set(key, job)
      drain()
      return true
    },
    has: key => pending.has(key),
    /** Test hook: wait for every queued job. */
    settled: () => Promise.all([...pending.values()]),
  }
}
