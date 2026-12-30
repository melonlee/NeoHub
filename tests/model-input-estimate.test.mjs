import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateModelInput } from '../server/model-gateway.js'

test('estimates ASCII prompt bytes as tokens instead of charging one token per byte', () => {
  const body = { model: 'm', messages: [{ role: 'user', content: 'a'.repeat(4000) }] }
  const estimate = estimateModelInput(body)
  assert.ok(estimate >= 1200, `estimate ${estimate} should include prompt overhead`)
  assert.ok(estimate < 2000, `estimate ${estimate} should not equal transport bytes`)
})

test('tool schema bytes remain bounded while preserving a conservative overhead', () => {
  const body = {
    model: 'm',
    messages: [{ role: 'user', content: 'Use the tool.' }],
    tools: [{ type: 'function', function: { name: 'write', description: 'x'.repeat(12000), parameters: { type: 'object' } } }],
  }
  const estimate = estimateModelInput(body)
  assert.ok(estimate >= 3000, `estimate ${estimate} should reserve schema tokens`)
  assert.ok(estimate < 5000, `estimate ${estimate} should not charge every schema byte`)
})
