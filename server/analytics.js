import { httpError, readJson } from './http.js'

// First-party usage statistics for the admin dashboard. Nothing leaves this
// server and nothing identifies a person: a visitor is a random id the browser
// (or the desktop install) made up, addresses are only used for rate limiting,
// and a referrer is kept as its host name. Days are Beijing calendar days.
//
//   POST /api/analytics/events
//     { kind: 'pageview', visitor, path, entry?, referrer?, utm? }   a website page
//     { kind: 'download', visitor, path, version?, arch? }           the download button
//     { surface: 'web' | 'desktop', kind: 'open' | 'active', visitor, version?, arch? }
//
// The website and the web workspace send these from the page (src/lib/analytics.js);
// the desktop app sends its own from the main process (desktop/analytics.mjs).
// "active" is a heartbeat sent every five minutes while someone is using the
// app; repeats inside one five-minute slot (several tabs) count once.

const DAY_MS = 86_400_000
const BEIJING_MS = 8 * 3_600_000
export const ACTIVE_MINUTES = 5
const RETENTION_DAYS = 400
const RANGES = [7, 30, 90]

const VISITOR = /^[A-Za-z0-9_-]{16,64}$/
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/
const ARCHES = ['arm64', 'x64']
const PATH = /^\/[A-Za-z0-9/_.-]{0,119}$/
const UTM = /^[\p{L}\p{N} ._~+-]{1,80}$/u
// Scripted clients and crawlers that run JavaScript; plain crawlers never send events.
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch|undici/i

export const beijingDay = (time = Date.now()) => new Date(time + BEIJING_MS).toISOString().slice(0, 10)
const addDays = (day, count) => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10)
const dayStart = day => new Date(`${day}T00:00:00+08:00`).toISOString()

const matches = (host, domains) => domains.some(domain => host === domain || host.endsWith(`.${domain}`))
const AI = ['chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'kimi.moonshot.cn', 'kimi.com', 'doubao.com', 'yuanbao.tencent.com', 'chat.deepseek.com', 'tongyi.aliyun.com', 'qianwen.com', 'metaso.cn']
const SEARCH = ['baidu.com', 'bing.com', 'sogou.com', 'so.com', 'sm.cn', 'duckduckgo.com', 'yandex.ru', 'yandex.com', 'naver.com', 'ecosia.org', 'search.yahoo.com']
const SOCIAL = ['weixin.qq.com', 'wx.qq.com', 'weibo.com', 'weibo.cn', 'zhihu.com', 'xiaohongshu.com', 'xhslink.com', 'douyin.com', 'bilibili.com', 'b23.tv', 'x.com', 'twitter.com', 't.co',
  'facebook.com', 'instagram.com', 'linkedin.com', 'lnkd.in', 'reddit.com', 'youtube.com', 'v2ex.com', 'juejin.cn', 'okjike.com', 'discord.com', 't.me', 'news.ycombinator.com', 'producthunt.com', 'jike.city']

/** Where a visit came from: campaign (UTM), ai, search, social, referral or direct. */
export function classifySource(host, utmSource) {
  if (utmSource) return 'campaign'
  if (!host) return 'direct'
  if (matches(host, AI)) return 'ai'
  if (matches(host, SEARCH) || /(^|\.)google\.[a-z.]+$/.test(host)) return 'search'
  if (matches(host, SOCIAL)) return 'social'
  return 'referral'
}

function referrerHost(value, ownHost) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol)) return null
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  // Moving between this site's own pages is not a source.
  return !host || host === String(ownHost || '').toLowerCase().replace(/^www\./, '') ? null : host.slice(0, 120)
}

const utmValue = value => (typeof value === 'string' && UTM.test(value.trim()) ? value.trim().toLowerCase() : null)
const deviceOf = agent => (/iPad|Tablet/i.test(agent) ? 'tablet' : /Mobi|Android|iPhone|iPod/i.test(agent) ? 'mobile' : 'desktop')
const optional = (value, valid) => (valid(value) ? value : null)

export function createAnalytics(db, { identity, trustProxy = false, now = Date.now, limitPerMinute = 120 } = {}) {
  const insertSite = db.prepare(`INSERT INTO site_events (day, created_at, kind, visitor, user_id, path, entry, source, referrer, utm_source, utm_campaign, device, version, arch)
    VALUES (@day, @createdAt, @kind, @visitor, @userId, @path, @entry, @source, @referrer, @utmSource, @utmCampaign, @device, @version, @arch)`)
  const upsertActivity = db.prepare(`INSERT INTO client_activity (day, surface, visitor, user_id, opens, minutes, last_slot, version, arch, first_at, last_at)
    VALUES (@day, @surface, @visitor, @userId, @opens, @minutes, @slot, @version, @arch, @at, @at)
    ON CONFLICT(day, surface, visitor) DO UPDATE SET
      user_id = COALESCE(excluded.user_id, user_id), opens = opens + excluded.opens,
      minutes = minutes + CASE WHEN excluded.last_slot > last_slot THEN excluded.minutes ELSE 0 END,
      last_slot = MAX(last_slot, excluded.last_slot),
      version = COALESCE(excluded.version, version), arch = COALESCE(excluded.arch, arch), last_at = excluded.last_at`)

  // Old rows only slow the dashboard down; a year and a month covers every comparison it makes.
  const cutoff = beijingDay(now() - RETENTION_DAYS * DAY_MS)
  db.prepare('DELETE FROM site_events WHERE day < ?').run(cutoff)
  db.prepare('DELETE FROM client_activity WHERE day < ?').run(cutoff)

  /** Stores one event; returns false when it was ignored (a crawler, or a web heartbeat without an account). */
  function record(input, { userId = null, userAgent = '', host = '' } = {}) {
    if (!input || typeof input !== 'object') throw httpError(400, 'INVALID_EVENT', 'Invalid event')
    const { kind } = input
    const surface = input.surface ?? 'site'
    if (!VISITOR.test(String(input.visitor || ''))) throw httpError(400, 'INVALID_EVENT', 'Invalid event')
    const time = now()
    const base = { day: beijingDay(time), visitor: input.visitor, userId: userId || null }
    if (surface === 'site' && ['pageview', 'download'].includes(kind)) {
      if (BOT.test(userAgent)) return false
      const path = typeof input.path === 'string' && PATH.test(input.path) ? input.path.replace(/(.)\/+$/, '$1') : '/'
      const entry = kind === 'pageview' && input.entry === true
      const utmSource = entry ? utmValue(input.utm?.source) : null
      const referrer = entry ? referrerHost(input.referrer, host) : null
      insertSite.run({
        ...base, createdAt: new Date(time).toISOString(), kind, path, entry: entry ? 1 : 0,
        source: classifySource(referrer, utmSource), referrer, utmSource, utmCampaign: utmSource ? utmValue(input.utm?.campaign) : null,
        device: deviceOf(userAgent), version: optional(input.version, value => VERSION.test(String(value))), arch: optional(input.arch, value => ARCHES.includes(value)),
      })
      return true
    }
    if (['web', 'desktop'].includes(surface) && ['open', 'active'].includes(kind)) {
      // The web workspace is only counted for signed-in accounts; the app counts its install.
      if (surface === 'web' && (!userId || BOT.test(userAgent))) return false
      const active = kind === 'active'
      upsertActivity.run({
        ...base, surface, opens: active ? 0 : 1, minutes: active ? ACTIVE_MINUTES : 0,
        slot: active ? Math.floor(time / (ACTIVE_MINUTES * 60_000)) : 0,
        version: surface === 'desktop' ? optional(input.version, value => VERSION.test(String(value))) : null,
        arch: surface === 'desktop' ? optional(input.arch, value => ARCHES.includes(value)) : null,
        at: new Date(time).toISOString(),
      })
      return true
    }
    throw httpError(400, 'INVALID_EVENT', 'Invalid event')
  }

  // The endpoint is public, so each address gets a fixed number of events a minute.
  const windows = new Map()
  function allow(req) {
    const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : ''
    const key = forwarded || req.socket?.remoteAddress || 'unknown'
    const minute = Math.floor(now() / 60_000)
    const entry = windows.get(key)
    if (!entry || entry.minute !== minute) {
      if (windows.size > 10_000) for (const [address, value] of windows) if (value.minute !== minute) windows.delete(address)
      windows.set(key, { minute, count: 1 })
      return true
    }
    entry.count += 1
    return entry.count <= limitPerMinute
  }

  const siteTotals = db.prepare(`SELECT
      COALESCE(SUM(kind = 'pageview'), 0) AS pageviews,
      COUNT(DISTINCT CASE WHEN kind = 'pageview' THEN visitor END) AS visitors,
      COALESCE(SUM(kind = 'pageview' AND entry = 1), 0) AS visits,
      COALESCE(SUM(kind = 'download'), 0) AS downloads,
      COUNT(DISTINCT CASE WHEN kind = 'download' THEN visitor END) AS downloaders
    FROM site_events WHERE day BETWEEN ? AND ?`)
  const siteNewVisitors = db.prepare('SELECT COUNT(*) AS count FROM (SELECT MIN(day) AS first FROM site_events GROUP BY visitor) AS first_visits WHERE first BETWEEN ? AND ?')
  const siteDaily = db.prepare(`SELECT day, SUM(kind = 'pageview') AS pageviews, COUNT(DISTINCT CASE WHEN kind = 'pageview' THEN visitor END) AS visitors,
      SUM(kind = 'pageview' AND entry = 1) AS visits, SUM(kind = 'download') AS downloads
    FROM site_events WHERE day BETWEEN ? AND ? GROUP BY day`)
  const siteSources = db.prepare(`SELECT source, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors FROM site_events
    WHERE kind = 'pageview' AND entry = 1 AND day BETWEEN ? AND ? GROUP BY source ORDER BY visits DESC`)
  const siteReferrers = db.prepare(`SELECT referrer AS host, MIN(source) AS source, COUNT(*) AS visits FROM site_events
    WHERE kind = 'pageview' AND entry = 1 AND referrer IS NOT NULL AND day BETWEEN ? AND ? GROUP BY referrer ORDER BY visits DESC, host LIMIT 10`)
  const siteCampaigns = db.prepare(`SELECT utm_source AS source, COALESCE(utm_campaign, '') AS campaign, COUNT(*) AS visits FROM site_events
    WHERE kind = 'pageview' AND entry = 1 AND utm_source IS NOT NULL AND day BETWEEN ? AND ? GROUP BY utm_source, utm_campaign ORDER BY visits DESC LIMIT 10`)
  const sitePages = db.prepare(`SELECT path, COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors, SUM(entry) AS entries FROM site_events
    WHERE kind = 'pageview' AND day BETWEEN ? AND ? GROUP BY path ORDER BY pageviews DESC, path LIMIT 12`)
  const siteDevices = db.prepare(`SELECT device, COUNT(DISTINCT visitor) AS visitors FROM site_events
    WHERE kind = 'pageview' AND day BETWEEN ? AND ? GROUP BY device ORDER BY visitors DESC`)

  const activityTotals = db.prepare(`SELECT COUNT(*) AS activeDays, COUNT(DISTINCT visitor) AS actives, COUNT(DISTINCT user_id) AS users,
      COALESCE(SUM(opens), 0) AS opens, COALESCE(SUM(minutes), 0) AS minutes
    FROM client_activity WHERE surface = ? AND day BETWEEN ? AND ?`)
  const activityDaily = db.prepare(`SELECT day, COUNT(*) AS active, COUNT(DISTINCT user_id) AS users, SUM(minutes) AS minutes
    FROM client_activity WHERE surface = ? AND day BETWEEN ? AND ? GROUP BY day`)
  const firstDays = `SELECT visitor, MIN(day) AS first FROM client_activity WHERE surface = ? GROUP BY visitor`
  const activityNewDaily = db.prepare(`SELECT first AS day, COUNT(*) AS count FROM (${firstDays}) AS first_days WHERE first BETWEEN ? AND ? GROUP BY first`)
  // Of the installs first seen in the range (up to its second-to-last day), how many came back the next day.
  const nextDayRetention = db.prepare(`SELECT COUNT(*) AS cohort, COALESCE(SUM(EXISTS (
      SELECT 1 FROM client_activity next WHERE next.surface = ? AND next.visitor = f.visitor AND next.day = ${db.dialect === 'mysql' ? 'DATE_ADD(f.first, INTERVAL 1 DAY)' : "date(f.first, '+1 day')"}
    )), 0) AS retained FROM (${firstDays}) f WHERE f.first BETWEEN ? AND ?`)
  // Each install counts once, under the version it ran most recently.
  const desktopVersions = db.prepare(`SELECT COALESCE(version, '') AS version, COUNT(*) AS installs FROM (
      SELECT visitor, version, ROW_NUMBER() OVER (PARTITION BY visitor ORDER BY day DESC) AS latest
      FROM client_activity WHERE surface = 'desktop' AND day BETWEEN ? AND ?
    ) AS versions WHERE latest = 1 GROUP BY version ORDER BY installs DESC LIMIT 10`)
  const signupDay = db.dialect === 'mysql'
    ? 'DATE(DATE_ADD(LEFT(created_at, 19), INTERVAL 8 HOUR))'
    : "strftime('%Y-%m-%d', created_at, '+8 hours')"
  const signupDaily = db.prepare(`SELECT ${signupDay} AS day, COUNT(*) AS count FROM users
    WHERE email IS NOT NULL AND created_at >= ? AND created_at < ? GROUP BY day`)

  function site(from, to) {
    const totals = siteTotals.get(from, to)
    return { ...totals, newVisitors: siteNewVisitors.get(from, to).count }
  }
  function activity(surface, from, to, days) {
    const totals = activityTotals.get(surface, from, to)
    const newcomers = activityNewDaily.all(surface, from, to).reduce((sum, row) => sum + row.count, 0)
    return {
      actives: totals.actives, users: totals.users, opens: totals.opens, minutes: totals.minutes, newcomers,
      averageDaily: Math.round((totals.activeDays / days) * 10) / 10,
      minutesPerActive: totals.activeDays ? Math.round(totals.minutes / totals.activeDays) : 0,
    }
  }
  const signups = (from, to) => signupDaily.all(dayStart(from), dayStart(addDays(to, 1)))

  /** GET /api/admin/analytics?days=7|30|90: the range ending today, and the one before it for comparison. */
  function dashboard({ days } = {}) {
    const span = RANGES.includes(Number(days)) ? Number(days) : 7
    const to = beijingDay(now())
    const from = addDays(to, -(span - 1))
    const previousTo = addDays(from, -1)
    const previousFrom = addDays(previousTo, -(span - 1))
    const list = Array.from({ length: span }, (_, index) => addDays(from, index))
    const byDay = rows => new Map(rows.map(row => [row.day, row]))

    const siteRows = byDay(siteDaily.all(from, to))
    const signupRows = byDay(signups(from, to))
    const desktopRows = byDay(activityDaily.all('desktop', from, to))
    const desktopNew = byDay(activityNewDaily.all('desktop', from, to))
    const webRows = byDay(activityDaily.all('web', from, to))
    const sum = rows => rows.reduce((total, row) => total + row.count, 0)
    const retention = span > 1 ? nextDayRetention.get('desktop', 'desktop', from, addDays(to, -1)) : { cohort: 0, retained: 0 }

    return {
      generatedAt: new Date(now()).toISOString(),
      timezone: 'Asia/Shanghai',
      range: { days: span, from, to, previousFrom, previousTo },
      site: {
        totals: { ...site(from, to), signups: sum(signups(from, to)) },
        previous: { ...site(previousFrom, previousTo), signups: sum(signups(previousFrom, previousTo)) },
        daily: list.map(day => {
          const row = siteRows.get(day)
          return { day, pageviews: row?.pageviews || 0, visitors: row?.visitors || 0, visits: row?.visits || 0, downloads: row?.downloads || 0, signups: signupRows.get(day)?.count || 0 }
        }),
        sources: siteSources.all(from, to),
        referrers: siteReferrers.all(from, to),
        campaigns: siteCampaigns.all(from, to),
        pages: sitePages.all(from, to),
        devices: siteDevices.all(from, to),
      },
      desktop: {
        totals: { ...activity('desktop', from, to, span), retention },
        previous: activity('desktop', previousFrom, previousTo, span),
        daily: list.map(day => {
          const row = desktopRows.get(day)
          return { day, active: row?.active || 0, users: row?.users || 0, minutes: row?.minutes || 0, newcomers: desktopNew.get(day)?.count || 0 }
        }),
        versions: desktopVersions.all(from, to),
      },
      web: {
        totals: activity('web', from, to, span),
        previous: activity('web', previousFrom, previousTo, span),
        daily: list.map(day => {
          const row = webRows.get(day)
          return { day, active: row?.active || 0, minutes: row?.minutes || 0 }
        }),
      },
    }
  }

  return {
    record,
    dashboard,
    /** Handles POST /api/analytics/events; returns false for other paths. */
    async route(req, res, url) {
      if (url.pathname !== '/api/analytics/events') return false
      if (req.method !== 'POST') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
      if (!allow(req)) throw httpError(429, 'TOO_MANY_EVENTS', 'Too many events')
      const input = await readJson(req, 4096)
      let userId = null
      try { userId = identity?.current(req)?.id || null } catch { /* counted without the account */ }
      let host = ''
      try { host = new URL(`http://${req.headers.host}`).hostname } catch { /* no own host to compare */ }
      record(input, { userId, userAgent: String(req.headers['user-agent'] || ''), host })
      res.writeHead(204, { 'Cache-Control': 'no-store' })
      res.end()
      return true
    },
  }
}
