import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { ERROR_TEXT_EN, localizedErrorMessage } from '../src/lib/errorText.js'

test('errors keep their Chinese message for Chinese browsers and switch to English otherwise', () => {
  const error = { code: 'INVALID_INVITE', message: '邀请码无效、已被使用或已作废。' }
  assert.equal(localizedErrorMessage(error, 'zh'), error.message)
  assert.equal(localizedErrorMessage(error, 'en'), 'This invite code is invalid, already used or revoked.')
  assert.equal(localizedErrorMessage({ code: 'SOMETHING_ELSE', message: 'Plain English' }, 'en'), 'Plain English', 'unknown codes keep their message')
})

test('every Chinese-only API error the server raises has English text', async () => {
  const missing = new Set()
  for (const name of await readdir('server')) {
    if (!name.endsWith('.js')) continue
    const source = await readFile(`server/${name}`, 'utf8')
    for (const [, code, message] of source.matchAll(/httpError\(\d+, '([A-Z_]+)', ['`]([^'`]*)['`]/g)) {
      if (/[一-鿿]/.test(message) && !ERROR_TEXT_EN[code]) missing.add(code)
    }
  }
  assert.deepEqual([...missing], [])
})
