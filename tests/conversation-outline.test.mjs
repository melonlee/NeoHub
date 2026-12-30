import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTurns, indexFromRatio, previewBody, previewText } from '../src/lib/conversationOutline.js'

test('each user message is a turn and the next reply becomes its preview', () => {
  const turns = buildTurns([
    { id: 'u1', role: 'user', content: '先做登录' },
    { id: 'a1', role: 'assistant', content: '登录页已经接上了。' },
    { id: 'u2', role: 'user', content: '再加大纲' },
    { id: 'a2', role: 'assistant', content: '', streaming: true },
  ])
  assert.deepEqual(turns.map(turn => turn.id), ['u1', 'u2'])
  assert.equal(turns[0].body, '登录页已经接上了。')
  assert.equal(turns[1].pending, true)
  assert.equal(turns[1].body, '')
})

test('an assistant message without a preceding user is its own turn', () => {
  const turns = buildTurns([{ id: 'a1', role: 'assistant', content: '欢迎回来' }])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].title, '欢迎回来')
})

test('pointer ratio maps onto the tick range and the end stays on the last tick', () => {
  assert.equal(indexFromRatio(0, 4), 0)
  assert.equal(indexFromRatio(0.5, 4), 2)
  assert.equal(indexFromRatio(0.99, 4), 3)
  assert.equal(indexFromRatio(1, 4), 3)
  assert.equal(indexFromRatio(-1, 4), 0)
  assert.equal(indexFromRatio(2, 0), 0)
})

test('preview text collapses whitespace and keeps a short excerpt', () => {
  assert.equal(previewText('  你好\n世界  ', 10), '你好 世界')
  assert.equal(previewText('一二三四五', 3), '一二三…')
  assert.equal(previewText('', 8), '')
})

test('preview body keeps the reply’s line breaks', () => {
  assert.equal(previewBody('已经设好了。\n• 账号：a\n• 角色：admin', 40), '已经设好了。\n• 账号：a\n• 角色：admin')
  assert.equal(previewBody('一二三四五', 3), '一二三…')
})
