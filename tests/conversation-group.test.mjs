import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { conversationGroup, resolveConversationGroup } from '../src/lib/conversationGroup.js'

const now = new Date(2026, 9, 21, 15, 30)

test('conversation groups follow the viewer local calendar, not a rolling UTC window', () => {
  assert.equal(conversationGroup(new Date(2026, 9, 21, 0, 1), now), 'today')
  assert.equal(conversationGroup(new Date(2026, 9, 21, 23, 59), now), 'today')
  assert.equal(conversationGroup(new Date(2026, 9, 22, 0, 30), now), 'today')
  assert.equal(conversationGroup(new Date(2026, 9, 20, 23, 59), now), 'last-7-days')
  assert.equal(conversationGroup(new Date(2026, 9, 14, 0, 1), now), 'last-7-days')
  assert.equal(conversationGroup(new Date(2026, 9, 13, 23, 59), now), 'earlier')
  assert.equal(conversationGroup('not-a-date', now), null)
  assert.equal(conversationGroup(undefined, now), null)
})

test('sidebar records without a server group still resolve, and explicit groups remain a fallback', () => {
  assert.equal(resolveConversationGroup({ updatedAt: new Date(2026, 9, 17, 17, 20).toISOString() }, now), 'last-7-days')
  assert.equal(resolveConversationGroup({ createdAt: new Date(2026, 8, 1, 12).toISOString() }, now), 'earlier')
  assert.equal(resolveConversationGroup({ group: 'today' }, now), 'today')
  assert.equal(resolveConversationGroup({ title: 'fresh task' }, now), 'today')
  assert.equal(resolveConversationGroup({ updatedAt: new Date(2026, 9, 21, 11, 17).toISOString(), group: 'earlier' }, now), 'today')
})

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundlePath = resolve(root, 'tests/.sidebar-history.bundle.mjs')
let Sidebar, AccountUsageDetails

before(async () => {
  const result = await build({
    entryPoints: [resolve(root, 'src/components/Sidebar.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['react', 'react-dom'],
    loader: { '.css': 'empty' },
    write: false,
  })
  writeFileSync(bundlePath, result.outputFiles[0].text)
  const bundled = await import(`${pathToFileURL(bundlePath).href}?test=${Date.now()}`)
  Sidebar = bundled.default
  AccountUsageDetails = bundled.AccountUsageDetails
})

after(() => {
  if (existsSync(bundlePath)) unlinkSync(bundlePath)
})

test('account card exposes exact available amounts and explains in-flight holds', () => {
  const html = renderToStaticMarkup(React.createElement(AccountUsageDetails, {
    language: 'zh', usage: {
      weekly: { limit: 1_000_000_000, used: 521000, remaining: 999469000, reserved: 10000, resetsAt: '2026-10-30T08:00:00.000Z' },
      bonus: { balance: 5000, remaining: 4000, reserved: 1000 }, available: 999473000,
    },
  }))
  for (const value of ['521,000', '1,000,000,000', '999,469,000', '4,000', '999,473,000', '11,000', '每 7 天重置', '已从剩余里扣除']) assert.ok(html.includes(value), value)
  assert.ok(!html.includes('10亿'))
  const empty = renderToStaticMarkup(React.createElement(AccountUsageDetails, {
    language: 'zh', usage: { weekly: { limit: 0, used: 0, remaining: 0, reserved: 0, resetsAt: '2026-10-30T08:00:00.000Z' }, bonus: { balance: 0, remaining: 0, reserved: 0 }, available: 0 },
  }))
  assert.match(empty, /width:0%/)
})

test('loaded sqlite conversations render even when the API omits group', () => {
  const today = new Date()
  const week = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 4, 17, 20)
  const earlier = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 20, 9)
  const html = renderToStaticMarkup(React.createElement(Sidebar, {
    t: (key) => ({ 'nav.today': 'Today', 'nav.previous7': 'Previous 7 days', 'nav.earlier': 'Earlier' }[key] || key),
    conversations: [
      { id: 'today-chat', title: '量子计算', updatedAt: today.toISOString() },
      { id: 'week-chat', title: '上周的草稿', updatedAt: week.toISOString() },
      { id: 'old-chat', title: '更早的笔记', updatedAt: earlier.toISOString() },
    ],
  }))
  assert.match(html, /Today/)
  assert.match(html, /量子计算/)
  assert.match(html, /Previous 7 days/)
  assert.match(html, /上周的草稿/)
  assert.match(html, /Earlier/)
  assert.match(html, /更早的笔记/)
  assert.doesNotMatch(html, /nav\.freshStart|A fresh start/)
})
