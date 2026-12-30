import test from 'node:test'
import assert from 'node:assert/strict'
import { formatExactTokens } from '../src/lib/accountUsage.js'

test('account token balances use exact grouped integers instead of compact rounding', () => {
  assert.equal(formatExactTokens(999_479_000, 'zh'), '999,479,000')
  assert.equal(formatExactTokens(10_000_000, 'zh'), '10,000,000')
  assert.equal(formatExactTokens(999_479_000, 'en'), '999,479,000')
  assert.equal(formatExactTokens(-1, 'zh'), '—')
  assert.equal(formatExactTokens(undefined, 'zh'), '—')
})
