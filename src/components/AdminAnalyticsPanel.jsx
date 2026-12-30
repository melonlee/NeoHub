import React, { useEffect, useState } from 'react'
import { apiJson } from '../lib/authClient'
import { DailyChart, RankedBars, dayLabel } from './AnalyticsCharts'
import './admin-analytics.css'

const RANGES = [7, 30, 90]
const SERIES = ['var(--analytics-series-1)', 'var(--analytics-series-2)']

const TEXT = {
  zh: {
    title: '数据看板', range: days => `近 ${days} 天`, refresh: '刷新', loading: '正在加载…', retry: '重试', updated: '更新于',
    vsPrevious: '较上期', none: '暂无数据',
    empty: '还没有统计数据。',
    site: '登录与注册', siteNote: '访问量与来源',
    visitors: '访客（UV）', pageviews: '浏览量（PV）', visits: '访问次数', signups: '新注册账号',
    newVisitors: count => `新访客 ${count}`, perVisitor: value => `人均 ${value} 页`, today: count => `今日 ${count}`,
    dailyVisits: '每日访问', sources: '访问来源', referrers: '来源网站', campaigns: '推广活动（UTM）', pages: '热门页面', devices: '访客设备',
    campaignsEmpty: '暂无。推广链接加上 ?utm_source=渠道&utm_campaign=活动名 后会出现在这里。', referrersEmpty: '暂无外部网站带来的访问。',
    client: '客户端', clientNote: 'macOS 客户端的安装与活跃（按安装设备统计）',
    averageDaily: '日均活跃设备', actives: '活跃设备', newInstalls: '新安装', retention: '次日留存', minutes: '人均日活跃时长', accounts: '登录账号',
    opens: count => `启动 ${count} 次`, cohort: (retained, cohort) => `${cohort} 台新设备中 ${retained} 台次日再次使用`, accountsHint: '使用过客户端的账号数',
    web: '网页版工作台', webAverage: '网页版日均活跃', webActives: '网页版活跃账号', webMinutes: '网页版人均日时长',
    dailyActive: '每日活跃', desktopSeries: '客户端（设备）', webSeries: '网页版（账号）', dailyInstalls: '每日新安装', versions: '客户端版本分布',
    table: '查看每日明细', day: '日期', activeMinutes: '活跃时长（分钟）',
    sourceNames: { direct: '直接访问', search: '搜索引擎', ai: 'AI 助手', social: '社交媒体', referral: '外部网站', campaign: '推广活动' },
    deviceNames: { desktop: '电脑', mobile: '手机', tablet: '平板' },
    pageNames: { '/login': '登录', '/signup': '注册' },
    unknownVersion: '未知版本',
    footnote: '日期按北京时间统计。访客按浏览器去重。网页版统计登录账号，桌面端仅在启用统计时按设备计数。数据保留 400 天。',
  },
  en: {
    title: 'Analytics', range: days => `Last ${days} days`, refresh: 'Refresh', loading: 'Loading…', retry: 'Retry', updated: 'Updated',
    vsPrevious: 'vs previous', none: 'No data',
    empty: 'No usage data yet.',
    site: 'Sign-in and registration', siteNote: 'Traffic and sources',
    visitors: 'Visitors', pageviews: 'Page views', visits: 'Visits', signups: 'New accounts',
    newVisitors: count => `${count} new`, perVisitor: value => `${value} pages per visitor`, today: count => `${count} today`,
    dailyVisits: 'Daily traffic', sources: 'Sources', referrers: 'Referring sites', campaigns: 'Campaigns (UTM)', pages: 'Top pages', devices: 'Devices',
    campaignsEmpty: 'None yet. Add ?utm_source=channel&utm_campaign=name to campaign links.', referrersEmpty: 'No visits from other sites yet.',
    client: 'Desktop app', clientNote: 'Installs and activity of the macOS app (per install)',
    averageDaily: 'Avg. daily active installs', actives: 'Active installs', newInstalls: 'New installs', retention: 'Next-day retention', minutes: 'Active time per day', accounts: 'Signed-in accounts',
    opens: count => `${count} launches`, cohort: (retained, cohort) => `${retained} of ${cohort} new installs came back`, accountsHint: 'Accounts that used the app',
    web: 'Web workspace', webAverage: 'Web avg. daily active', webActives: 'Web active accounts', webMinutes: 'Web active time per day',
    dailyActive: 'Daily active', desktopSeries: 'App (installs)', webSeries: 'Web (accounts)', dailyInstalls: 'Daily new installs', versions: 'App versions',
    table: 'Show daily numbers', day: 'Date', activeMinutes: 'Active minutes',
    sourceNames: { direct: 'Direct', search: 'Search', ai: 'AI assistants', social: 'Social', referral: 'Other sites', campaign: 'Campaigns' },
    deviceNames: { desktop: 'Computer', mobile: 'Phone', tablet: 'Tablet' },
    pageNames: { '/login': 'Log in', '/signup': 'Sign up' },
    unknownVersion: 'Unknown',
    footnote: 'Days use Beijing time. Visitors are counted by browser. Web activity counts signed-in accounts. Desktop activity counts installations with reporting enabled. Data is kept for 400 days.',
  },
}

const ratio = (part, whole) => (whole ? part / whole : 0)
const percent = value => `${(value * 100).toFixed(1)}%`

function Delta({ current, previous, text }) {
  if (previous === undefined || (!current && !previous)) return null
  if (!previous) return <span className="analytics-delta is-up">{text.vsPrevious} ↑</span>
  const change = (current - previous) / previous
  const flat = Math.abs(change) < 0.005
  return <span className={`analytics-delta${flat ? '' : change > 0 ? ' is-up' : ' is-down'}`}>
    {text.vsPrevious} {flat ? '—' : `${change > 0 ? '↑' : '↓'} ${Math.abs(change * 100).toFixed(change > -0.1 && change < 0.1 ? 1 : 0)}%`}
  </span>
}

function Tile({ label, value, current, previous, hint, text }) {
  return <div className="analytics-tile">
    <span className="analytics-tile__label">{label}</span>
    <strong>{value}</strong>
    <Delta current={current} previous={previous} text={text} />
    {hint && <small>{hint}</small>}
  </div>
}

function DailyTable({ text, columns, rows, language }) {
  return <details className="analytics-table">
    <summary>{text.table}</summary>
    <div className="admin-users__table-wrap"><table>
      <thead><tr><th scope="col">{text.day}</th>{columns.map(column => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{[...rows].reverse().map(row => <tr key={row.day}><td>{dayLabel(row.day, language)}</td>{columns.map(column => <td key={column.key}>{(row[column.key] || 0).toLocaleString()}</td>)}</tr>)}</tbody>
    </table></div>
  </details>
}

export default function AdminAnalyticsPanel({ language = 'zh' }) {
  const zh = language === 'zh'
  const text = TEXT[zh ? 'zh' : 'en']
  const [days, setDays] = useState(7)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    apiJson(`/api/admin/analytics?days=${days}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [days, revision])

  const number = value => Number(value || 0).toLocaleString(zh ? 'zh-CN' : 'en-US')
  const duration = minutes => (minutes < 60 ? `${minutes} ${zh ? '分钟' : 'min'}` : `${(minutes / 60).toFixed(1)} ${zh ? '小时' : 'h'}`)
  const time = value => new Date(value).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })

  const toolbar = <div className="admin-users__toolbar">
    <div>
      <h2>{text.title}</h2>
      <p>{data ? `${dayLabel(data.range.from, language, { month: 'numeric', day: 'numeric' })} – ${dayLabel(data.range.to, language, { month: 'numeric', day: 'numeric' })} · ${text.updated} ${time(data.generatedAt)}` : text.loading}</p>
    </div>
    <div className="analytics-controls">
      <div className="admin-invites__filters" role="group" aria-label={zh ? '时间范围' : 'Date range'}>
        {RANGES.map(value => <button key={value} type="button" aria-pressed={days === value} className={days === value ? 'is-selected' : ''} onClick={() => setDays(value)}>{text.range(value)}</button>)}
      </div>
      <button type="button" className="analytics-refresh" disabled={loading} onClick={() => setRevision(value => value + 1)}>{text.refresh}</button>
    </div>
  </div>

  if (!data) return <div className="admin-analytics">
    {toolbar}
    {error ? <p className="admin-users__error" role="alert">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>{text.retry}</button></p> : <p className="analytics-empty" role="status">{text.loading}</p>}
  </div>

  const { site, desktop, web } = data
  const today = rows => rows.at(-1) || {}
  const share = (value, total) => `${number(value)} · ${percent(ratio(value, total))}`
  const sourceTotal = site.sources.reduce((sum, row) => sum + row.visits, 0)
  const deviceTotal = site.devices.reduce((sum, row) => sum + row.visitors, 0)
  const versionTotal = desktop.versions.reduce((sum, row) => sum + row.installs, 0)
  const activity = desktop.daily.map((row, index) => ({ ...row, web: web.daily[index]?.active || 0, webMinutes: web.daily[index]?.minutes || 0 }))
  const nothing = !site.totals.pageviews && !desktop.totals.actives && !web.totals.actives

  return <div className="admin-analytics" aria-busy={loading}>
    {toolbar}
    {error && <p className="admin-users__error" role="alert">{error} <button type="button" onClick={() => setRevision(value => value + 1)}>{text.retry}</button></p>}
    {nothing && <p className="analytics-notice">{text.empty}</p>}
    <div className={loading ? 'analytics-body is-refreshing' : 'analytics-body'}>
      <section className="analytics-section" aria-labelledby="analytics-site">
        <header><h3 id="analytics-site">{text.site}</h3><p>{text.siteNote}</p></header>
        <div className="analytics-tiles">
          <Tile text={text} label={text.visitors} value={number(site.totals.visitors)} current={site.totals.visitors} previous={site.previous.visitors} hint={`${text.newVisitors(number(site.totals.newVisitors))} · ${text.today(number(today(site.daily).visitors))}`} />
          <Tile text={text} label={text.pageviews} value={number(site.totals.pageviews)} current={site.totals.pageviews} previous={site.previous.pageviews} hint={text.perVisitor(ratio(site.totals.pageviews, site.totals.visitors).toFixed(1))} />
          <Tile text={text} label={text.visits} value={number(site.totals.visits)} current={site.totals.visits} previous={site.previous.visits} hint={text.today(number(today(site.daily).visits))} />
          <Tile text={text} label={text.signups} value={number(site.totals.signups)} current={site.totals.signups} previous={site.previous.signups} hint={text.today(number(today(site.daily).signups))} />
        </div>
        <div className="analytics-grid">
          <article className="analytics-card analytics-card--wide">
            <h4>{text.dailyVisits}</h4>
            <DailyChart rows={site.daily} language={language} label={text.dailyVisits} series={[{ key: 'visitors', label: text.visitors, color: SERIES[0] }, { key: 'pageviews', label: text.pageviews, color: SERIES[1] }]} />
          </article>
          <article className="analytics-card">
            <h4>{text.sources}</h4>
            <RankedBars empty={text.none} items={site.sources.map(row => ({ key: row.source, label: text.sourceNames[row.source] || row.source, value: row.visits, display: share(row.visits, sourceTotal) }))} />
          </article>
          <article className="analytics-card">
            <h4>{text.referrers}</h4>
            <RankedBars empty={text.referrersEmpty} items={site.referrers.map(row => ({ key: row.host, label: row.host, detail: text.sourceNames[row.source], value: row.visits }))} />
          </article>
          <article className="analytics-card">
            <h4>{text.campaigns}</h4>
            <RankedBars empty={text.campaignsEmpty} items={site.campaigns.map(row => ({ key: `${row.source}/${row.campaign}`, label: row.source, detail: row.campaign, value: row.visits }))} />
          </article>
          <article className="analytics-card">
            <h4>{text.pages}</h4>
            <RankedBars empty={text.none} items={site.pages.map(row => ({ key: row.path, label: text.pageNames[row.path] || row.path, detail: text.pageNames[row.path] ? row.path : '', value: row.pageviews, display: `${number(row.pageviews)} · ${number(row.visitors)} ${zh ? '人' : 'visitors'}` }))} />
          </article>
          <article className="analytics-card">
            <h4>{text.devices}</h4>
            <RankedBars empty={text.none} items={site.devices.map(row => ({ key: row.device, label: text.deviceNames[row.device] || row.device, value: row.visitors, display: share(row.visitors, deviceTotal) }))} />
          </article>
        </div>
        <DailyTable text={text} language={language} rows={site.daily} columns={[
          { key: 'visitors', label: text.visitors }, { key: 'pageviews', label: text.pageviews }, { key: 'visits', label: text.visits },
          { key: 'signups', label: text.signups },
        ]} />
      </section>

      <section className="analytics-section" aria-labelledby="analytics-client">
        <header><h3 id="analytics-client">{text.client}</h3><p>{text.clientNote}</p></header>
        <div className="analytics-tiles">
          <Tile text={text} label={text.averageDaily} value={number(desktop.totals.averageDaily)} current={desktop.totals.averageDaily} previous={desktop.previous.averageDaily} hint={text.today(number(today(desktop.daily).active))} />
          <Tile text={text} label={text.actives} value={number(desktop.totals.actives)} current={desktop.totals.actives} previous={desktop.previous.actives} hint={text.opens(number(desktop.totals.opens))} />
          <Tile text={text} label={text.newInstalls} value={number(desktop.totals.newcomers)} current={desktop.totals.newcomers} previous={desktop.previous.newcomers} hint={text.today(number(today(desktop.daily).newcomers))} />
          <Tile text={text} label={text.retention} value={desktop.totals.retention.cohort ? percent(ratio(desktop.totals.retention.retained, desktop.totals.retention.cohort)) : '—'} hint={desktop.totals.retention.cohort ? text.cohort(desktop.totals.retention.retained, desktop.totals.retention.cohort) : text.none} />
          <Tile text={text} label={text.minutes} value={duration(desktop.totals.minutesPerActive)} current={desktop.totals.minutesPerActive} previous={desktop.previous.minutesPerActive} />
          <Tile text={text} label={text.accounts} value={number(desktop.totals.users)} current={desktop.totals.users} previous={desktop.previous.users} hint={text.accountsHint} />
        </div>
        <h4 className="analytics-subhead">{text.web}</h4>
        <div className="analytics-tiles">
          <Tile text={text} label={text.webAverage} value={number(web.totals.averageDaily)} current={web.totals.averageDaily} previous={web.previous.averageDaily} hint={text.today(number(today(web.daily).active))} />
          <Tile text={text} label={text.webActives} value={number(web.totals.actives)} current={web.totals.actives} previous={web.previous.actives} />
          <Tile text={text} label={text.webMinutes} value={duration(web.totals.minutesPerActive)} current={web.totals.minutesPerActive} previous={web.previous.minutesPerActive} />
        </div>
        <div className="analytics-grid">
          <article className="analytics-card analytics-card--wide">
            <h4>{text.dailyActive}</h4>
            <DailyChart rows={activity} language={language} label={text.dailyActive} series={[{ key: 'active', label: text.desktopSeries, color: SERIES[0] }, { key: 'web', label: text.webSeries, color: SERIES[1] }]} />
          </article>
          <article className="analytics-card">
            <h4>{text.dailyInstalls}</h4>
            <DailyChart type="column" rows={desktop.daily} language={language} label={text.dailyInstalls} series={[{ key: 'newcomers', label: text.newInstalls, color: SERIES[0] }]} />
          </article>
          <article className="analytics-card">
            <h4>{text.versions}</h4>
            <RankedBars empty={text.none} items={desktop.versions.map(row => ({ key: row.version || 'unknown', label: row.version ? `v${row.version}` : text.unknownVersion, value: row.installs, display: share(row.installs, versionTotal) }))} />
          </article>
        </div>
        <DailyTable text={text} language={language} rows={activity} columns={[
          { key: 'active', label: text.desktopSeries }, { key: 'users', label: text.accounts }, { key: 'newcomers', label: text.newInstalls },
          { key: 'minutes', label: `${text.client} · ${text.activeMinutes}` }, { key: 'web', label: text.webSeries }, { key: 'webMinutes', label: `${text.web} · ${text.activeMinutes}` },
        ]} />
      </section>
      <p className="analytics-footnote">{text.footnote}</p>
    </div>
  </div>
}
