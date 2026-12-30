import test from 'node:test'
import assert from 'node:assert/strict'
import { createStreamPlayback } from '../src/lib/streamPlayback.js'

function fixture(initial = '') {
  let next = 0, time = 0
  const frames = new Map(), values = []
  const player = createStreamPlayback({ initial, onChange: value => values.push(value),
    requestFrame: cb => { frames.set(++next, cb); return next }, cancelFrame: id => frames.delete(id) })
  return { player, frames, values, advance(ms = 32) { time += ms; const callbacks = [...frames.values()]; frames.clear(); for (const cb of callbacks) cb(time) } }
}

test('large streaming chunks play progressively, preserve Unicode, and drain on completion', () => {
  const { player, frames, values, advance } = fixture()
  const text = '流式输出🙂'.repeat(200)
  player.update(text, { smooth: true, streaming: true })
  assert.equal(values.length, 0)
  advance()
  assert.ok(values[0].length > 0 && values[0].length < text.length)
  advance(); assert.ok(values[1].length > values[0].length)
  player.update(`${text}完成`, { smooth: true, streaming: false })
  for (let i = 0; i < 12; i++) advance()
  assert.equal(values.at(-1), `${text}完成`)
  assert.equal(frames.size, 0)
  for (const value of values) assert.ok(!/[\uD800-\uDBFF]$/.test(value))
})

test('cancel or reduced motion flushes exactly received text and stops scheduled playback', () => {
  for (const options of [{ smooth: true, cancelled: true }, { smooth: false }]) {
    const { player, frames, values, advance } = fixture()
    player.update('long content '.repeat(100), { smooth: true, streaming: true }); advance()
    const target = 'long content '.repeat(100) + 'received tail'
    player.update(target, options)
    assert.equal(values.at(-1), target)
    assert.equal(frames.size, 0)
    const count = values.length; advance(); assert.equal(values.length, count)
  }
})

test('history has no replay, content replacement resets, and disposal cancels frames', () => {
  const { player, frames, values, advance } = fixture('persisted history')
  player.update('persisted history', { smooth: true })
  assert.equal(frames.size, 0)
  assert.equal(values.length, 0)
  player.update('replaced content', { smooth: true, streaming: true })
  assert.equal(values.at(-1), 'replaced content')
  player.update('replaced content extended'.repeat(100), { smooth: true, streaming: true })
  assert.equal(frames.size, 1)
  player.dispose(); advance()
  assert.equal(values.at(-1), 'replaced content')
  assert.equal(frames.size, 0)
})
