import test from 'node:test'
import assert from 'node:assert/strict'
import { accountIdentity } from '../src/lib/accountIdentity.js'

test('account identity prefers the registered display name and keeps the email', () => {
  const account = accountIdentity({ displayName: '李辉', email: 'lihui@example.com' })
  assert.equal(account.title, '李辉')
  assert.equal(account.email, 'lihui@example.com')
  assert.equal(account.showEmail, true)
  assert.equal(account.initials, '李辉')
})

test('account identity falls back to the email local part when no nickname was set', () => {
  const account = accountIdentity({ displayName: '', email: 'ada.lovelace@example.com' })
  assert.equal(account.title, 'ada.lovelace')
  assert.equal(account.showEmail, true)
  assert.equal(account.initials, 'AL')
})

test('account identity does not repeat the address when the name is the email', () => {
  const account = accountIdentity({ displayName: 'ada@example.com', email: 'ada@example.com' })
  assert.equal(account.showEmail, false)
  assert.equal(account.initials, 'AE')
})
