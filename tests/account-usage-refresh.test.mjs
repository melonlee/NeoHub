import test from 'node:test'
import assert from 'node:assert/strict'
import { ACCOUNT_USAGE_CHANGED, watchAccountUsage } from '../src/lib/accountUsage.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

test('usage refresh discards stale responses, recovers from errors and cleans up on close', async t => {
  const original = globalThis.window
  const surface = new EventTarget()
  let tick, cleared = false
  surface.setInterval = (callback, ms) => { assert.equal(ms, 15000); tick = callback; return 1 }
  surface.clearInterval = () => { cleared = true }
  globalThis.window = surface
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original })
  const calls = [], seen = [], errors = []
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise((resolve, reject) => calls.push({ url, options, resolve, reject })))
  const stop = watchAccountUsage({ onUsage: value => seen.push(value), onError: error => errors.push(error) })
  t.after(stop)
  assert.equal(calls[0].url, '/api/account/usage')
  surface.dispatchEvent(new Event('focus'))
  assert.ok(calls[0].options.signal.aborted)
  calls[1].resolve(Response.json({ available: 80 }))
  await flush()
  calls[0].resolve(Response.json({ available: 100 }))
  await flush()
  assert.deepEqual(seen, [{ available: 80 }], 'older balances must not replace a new debit')
  surface.dispatchEvent(new Event(ACCOUNT_USAGE_CHANGED))
  calls[2].reject(new Error('offline'))
  await flush()
  assert.equal(errors.length, 1)
  tick()
  calls[3].resolve(Response.json({ available: 60 }))
  await flush()
  assert.deepEqual(seen.at(-1), { available: 60 })
  tick()
  stop()
  assert.ok(calls[4].options.signal.aborted)
  calls[4].resolve(Response.json({ available: 50 }))
  await flush()
  surface.dispatchEvent(new Event('focus'))
  surface.dispatchEvent(new Event(ACCOUNT_USAGE_CHANGED))
  assert.equal(calls.length, 5)
  assert.equal(seen.length, 2)
  assert.ok(cleared)
})
