import { testMysql } from './mysql-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplication } from '../server/app.js'
import { openDatabase, releaseDatabase } from '../server/database.js'
import { beijingDay, classifySource, createAnalytics } from '../server/analytics.js'
import { createUsageReporter } from '../desktop/analytics.mjs'
import { readFile } from 'node:fs/promises'

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const visitor = name => `visitor-${name}`.padEnd(20, '0')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-analytics-'))
  const dataDir = join(root, 'data')
  const app = await createApplication({
    mysql: await testMysql(),
    root, dataDir, host: '127.0.0.1', port: 0, model: { apiKey: 'test' },
    runtime: {}, maxConcurrentRuns: 1, maxModelCalls: 5, maxTokens: 10000, maxOutputTokens: 1000,
    auth: { adminEmails: ['admin@example.com'], allowGuests: false },
  }, {
    runtime: { check: async () => ({ available: true }) },
    provider: { models: async () => ({ data: [], defaultModel: '' }) },
  })
  const base = await app.listen(0)
  t.after(async () => { await app.close(); await rm(root, { recursive: true, force: true }) })
  const request = async (path, { cookie, bearer, body, agent = BROWSER } = {}) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'User-Agent': agent, ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, data: text ? JSON.parse(text) : null, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  const admin = await request('/api/auth/register', { body: { email: 'admin@example.com', password: 'test-password-123' } })
  const track = (body, options) => request('/api/analytics/events', { ...options, body })
  const dashboard = (days = 7) => request(`/api/admin/analytics?days=${days}`, { cookie: admin.cookie })
  return { base, request, track, dashboard, admin }
}

test('sources are classified from the referrer host and UTM tags', () => {
  assert.equal(classifySource(null, null), 'direct')
  assert.equal(classifySource('google.com.hk', null), 'search')
  assert.equal(classifySource('m.baidu.com', null), 'search')
  assert.equal(classifySource('chatgpt.com', null), 'ai')
  assert.equal(classifySource('gemini.google.com', null), 'ai')
  assert.equal(classifySource('mp.weixin.qq.com', null), 'social')
  assert.equal(classifySource('xhslink.com', null), 'social')
  assert.equal(classifySource('github.com', null), 'referral')
  assert.equal(classifySource('github.com', 'newsletter'), 'campaign')
})

test('website page views, visits, sources and download clicks reach the admin dashboard', async t => {
  const { track, dashboard } = await fixture(t)
  // Visitor A lands from a search engine, browses, then clicks download.
  assert.equal((await track({ kind: 'pageview', visitor: visitor('a'), path: '/', entry: true, referrer: 'https://www.google.com/search?q=fantasy' })).status, 204)
  await track({ kind: 'pageview', visitor: visitor('a'), path: '/download/', referrer: 'https://www.google.com/' })
  await track({ kind: 'download', visitor: visitor('a'), path: '/download', version: '0.1.1', arch: 'arm64' })
  // Visitor B arrives from a campaign link on a phone.
  await track({ kind: 'pageview', visitor: visitor('b'), path: '/pricing', entry: true, referrer: 'https://mp.weixin.qq.com/s/abc', utm: { source: 'WeChat', campaign: 'launch-week' } }, { agent: PHONE })
  // Visitor C types the address; an internal referrer is not a source.
  await track({ kind: 'pageview', visitor: visitor('c'), path: '/', entry: true, referrer: 'http://127.0.0.1/login' })
  // Crawlers that execute JavaScript are ignored.
  assert.equal((await track({ kind: 'pageview', visitor: visitor('bot'), path: '/', entry: true }, { agent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' })).status, 204)

  const { status, data } = await dashboard()
  assert.equal(status, 200)
  assert.equal(data.range.days, 7)
  assert.equal(data.range.to, beijingDay())
  assert.equal(data.site.daily.length, 7)
  assert.deepEqual(
    { pageviews: data.site.totals.pageviews, visitors: data.site.totals.visitors, visits: data.site.totals.visits, downloads: data.site.totals.downloads, downloaders: data.site.totals.downloaders, newVisitors: data.site.totals.newVisitors },
    { pageviews: 4, visitors: 3, visits: 3, downloads: 1, downloaders: 1, newVisitors: 3 },
  )
  assert.equal(data.site.totals.signups, 1, 'the admin account registered today')
  assert.deepEqual(data.site.daily.at(-1), { day: beijingDay(), pageviews: 4, visitors: 3, visits: 3, downloads: 1, signups: 1 })
  assert.deepEqual(Object.fromEntries(data.site.sources.map(row => [row.source, row.visits])), { search: 1, campaign: 1, direct: 1 })
  assert.deepEqual(data.site.referrers.map(row => row.host).sort(), ['google.com', 'mp.weixin.qq.com'])
  assert.deepEqual(data.site.campaigns, [{ source: 'wechat', campaign: 'launch-week', visits: 1 }])
  assert.deepEqual(data.site.pages.find(row => row.path === '/download'), { path: '/download', pageviews: 1, visitors: 1, entries: 0 })
  assert.deepEqual(Object.fromEntries(data.site.devices.map(row => [row.device, row.visitors])), { desktop: 2, mobile: 1 })
})

test('desktop installs and signed-in web accounts report activity', async t => {
  const { track, dashboard, admin } = await fixture(t)
  const install = visitor('install-1')
  await track({ surface: 'desktop', kind: 'open', visitor: install, version: '0.1.1', arch: 'arm64' }, { agent: 'FantasyAI-Desktop/0.1.1' })
  await track({ surface: 'desktop', kind: 'active', visitor: install, version: '0.1.1', arch: 'arm64' }, { agent: 'FantasyAI-Desktop/0.1.1' })
  // A signed-in app sends its account token, so the install is tied to the account.
  await track({ surface: 'desktop', kind: 'open', visitor: visitor('install-2'), version: '0.1.0', arch: 'arm64' }, { agent: 'FantasyAI-Desktop/0.1.0', bearer: admin.cookie.split('=')[1] })
  // A signed-out browser tab is not a workspace user; a signed-in one is.
  await track({ surface: 'web', kind: 'open', visitor: visitor('tab') })
  await track({ surface: 'web', kind: 'open', visitor: visitor('tab') }, { cookie: admin.cookie })

  const { data } = await dashboard(30)
  assert.equal(data.desktop.daily.length, 30)
  assert.deepEqual(
    { actives: data.desktop.totals.actives, newcomers: data.desktop.totals.newcomers, opens: data.desktop.totals.opens, minutes: data.desktop.totals.minutes, users: data.desktop.totals.users },
    { actives: 2, newcomers: 2, opens: 2, minutes: 5, users: 1 },
  )
  assert.deepEqual(data.desktop.daily.at(-1), { day: beijingDay(), active: 2, users: 1, minutes: 5, newcomers: 2 })
  assert.deepEqual(Object.fromEntries(data.desktop.versions.map(row => [row.version, row.installs])), { '0.1.1': 1, '0.1.0': 1 })
  assert.equal(data.web.totals.actives, 1)
  assert.equal(data.web.daily.at(-1).active, 1)
})

test('the five-minute slot deduplicates heartbeats and the next-day return is measured', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-analytics-unit-'))
  const db = await openDatabase(dataDir, await testMysql())
  t.after(async () => { releaseDatabase(dataDir); await rm(dataDir, { recursive: true, force: true }) })
  let clock = Date.parse('2026-10-20T02:00:00Z')
  const analytics = createAnalytics(db, { now: () => clock })
  const beat = id => analytics.record({ surface: 'desktop', kind: 'active', visitor: visitor(id), version: '0.1.1' })
  beat('one'); beat('one') // two windows, one slot
  clock += 5 * 60_000
  beat('one')
  beat('two')
  clock += 86_400_000 // the next day only "one" comes back
  beat('one')
  const { desktop } = analytics.dashboard({ days: 7 })
  const day = '2026-10-20'
  assert.deepEqual(desktop.daily.find(row => row.day === day), { day, active: 2, users: 0, minutes: 15, newcomers: 2 })
  assert.deepEqual(desktop.totals.retention, { cohort: 2, retained: 1 })
  assert.equal(desktop.totals.minutesPerActive, 7, '20 minutes over 3 active install-days')
})

test('events are validated, rate limited and the dashboard is admin-only', async t => {
  const { track, request, dashboard } = await fixture(t)
  assert.equal((await track({ kind: 'pageview', visitor: 'short' })).status, 400)
  assert.equal((await track({ kind: 'purchase', visitor: visitor('x') })).status, 400)
  assert.equal((await track({ surface: 'desktop', kind: 'pageview', visitor: visitor('x') })).status, 400)
  assert.equal((await request('/api/analytics/events')).status, 405)
  assert.equal((await request('/api/admin/analytics')).status, 401)
  assert.equal((await dashboard(9)).data.range.days, 7, 'unknown ranges fall back to seven days')

  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-analytics-limit-'))
  const db = await openDatabase(dataDir, await testMysql())
  t.after(async () => { releaseDatabase(dataDir); await rm(dataDir, { recursive: true, force: true }) })
  const limited = createAnalytics(db, { limitPerMinute: 2 })
  const server = (await import('node:http')).createServer(async (req, res) => {
    try { await limited.route(req, res, new URL(req.url, 'http://localhost')) } catch (error) { res.writeHead(error.status || 500); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const post = () => fetch(`http://127.0.0.1:${server.address().port}/api/analytics/events`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER }, body: JSON.stringify({ kind: 'pageview', visitor: visitor('r'), path: '/' }) }).then(response => response.status)
  assert.deepEqual([await post(), await post(), await post()], [204, 204, 429])
})

test('the desktop reporter keeps one install id and registers the launch with the cloud', async t => {
  const { base, dashboard } = await fixture(t)
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-desktop-usage-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const launch = () => createUsageReporter({ cloudUrl: base, dataDir, version: '0.1.1', arch: 'arm64', token: () => '', idleSeconds: () => 0 })
  const first = launch()
  first.start()
  t.after(() => first.stop())
  let desktop
  for (let attempt = 0; attempt < 50 && !desktop?.totals.opens; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 20))
    desktop = (await dashboard()).data.desktop
  }
  assert.equal(desktop.totals.opens, 1)
  const id = await readFile(join(dataDir, 'install-id'), 'utf8')
  assert.match(id, /^[a-f0-9]{32}$/)
  // The next launch reuses the id: still one install, now opened twice.
  const second = launch()
  second.start()
  t.after(() => second.stop())
  for (let attempt = 0; attempt < 50 && desktop.totals.opens < 2; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 20))
    desktop = (await dashboard()).data.desktop
  }
  assert.deepEqual({ opens: desktop.totals.opens, actives: desktop.totals.actives }, { opens: 2, actives: 1 })
  assert.deepEqual(desktop.versions, [{ version: '0.1.1', installs: 1 }])
})
