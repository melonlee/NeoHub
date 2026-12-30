import React, { useLayoutEffect, useRef, useState } from 'react'

// Small SVG charts for the admin dashboard: thin marks, hairline grid, one
// y-axis, and a hover/keyboard readout. Every value they show is also in the
// dashboard's daily tables.
const HEIGHT = 196
const PAD = { top: 10, right: 14, bottom: 26, left: 42 }

function niceStep(max) {
  if (max <= 0) return 1
  const raw = max / 4
  const exponent = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / exponent
  return Math.max(1, (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * exponent)
}

function useWidth() {
  const ref = useRef(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return undefined
    setWidth(Math.round(node.getBoundingClientRect().width))
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

export const dayLabel = (day, language, options = { month: 'numeric', day: 'numeric', weekday: 'short' }) =>
  new Date(`${day}T12:00:00+08:00`).toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en-US', { ...options, timeZone: 'Asia/Shanghai' })

const compact = (value, language) => new Intl.NumberFormat(language === 'zh' ? 'zh-CN' : 'en-US', { notation: value >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value)

// A column with a 4px rounded data end and a square foot on the baseline.
function columnPath(x, width, top, base) {
  const radius = Math.min(4, width / 2, base - top)
  return `M${x},${base}V${top + radius}Q${x},${top} ${x + radius},${top}H${x + width - radius}Q${x + width},${top} ${x + width},${top + radius}V${base}Z`
}

/**
 * Daily values over the selected range. `series` is [{ key, label, color }]:
 * lines take one or two series, columns take one.
 */
export function DailyChart({ rows, series, type = 'line', language = 'zh', label, format = value => value.toLocaleString() }) {
  const [ref, width] = useWidth()
  const [active, setActive] = useState(null)
  const count = rows.length
  const innerWidth = Math.max(0, width - PAD.left - PAD.right)
  const innerHeight = HEIGHT - PAD.top - PAD.bottom
  const max = Math.max(0, ...rows.flatMap(row => series.map(item => row[item.key] || 0)))
  const step = niceStep(max)
  const ceiling = step * Math.max(1, Math.ceil(max / step))
  const ticks = Array.from({ length: Math.round(ceiling / step) + 1 }, (_, index) => index * step)
  const band = count ? innerWidth / count : 0
  const x = index => (type === 'column' ? PAD.left + band * (index + 0.5) : PAD.left + (count === 1 ? innerWidth / 2 : (index * innerWidth) / (count - 1)))
  const y = value => PAD.top + innerHeight - (value / ceiling) * innerHeight
  const base = PAD.top + innerHeight
  const barWidth = Math.min(24, Math.max(2, band * 0.6))
  // Date labels from the last day backwards, as many as fit side by side.
  const labelEvery = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(innerWidth / 58))))

  const pick = event => {
    if (!count || !innerWidth) return
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left - PAD.left
    const index = type === 'column' ? Math.floor(offset / band) : Math.round((offset / innerWidth) * (count - 1))
    setActive(Math.min(count - 1, Math.max(0, Number.isFinite(index) ? index : 0)))
  }
  const keys = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    setActive(current => {
      const from = current ?? count - 1
      if (event.key === 'Home') return 0
      if (event.key === 'End') return count - 1
      return Math.min(count - 1, Math.max(0, from + (event.key === 'ArrowLeft' ? -1 : 1)))
    })
  }
  const row = active === null ? null : rows[active]
  const tipX = active === null ? 0 : x(active)
  const tipShift = tipX > width - 110 ? '-100%' : tipX < 110 ? '0%' : '-50%'

  return <div className="analytics-chart" ref={ref}>
    {series.length > 1 && <ul className="analytics-legend">
      {series.map(item => <li key={item.key}><i style={{ background: item.color }} />{item.label}</li>)}
    </ul>}
    {width > 0 && <svg
      width={width} height={HEIGHT} role="img" tabIndex={0} aria-label={label}
      onPointerMove={pick} onPointerLeave={() => setActive(null)} onFocus={() => setActive(count - 1)} onBlur={() => setActive(null)} onKeyDown={keys}
    >
      {ticks.map(tick => <g key={tick}>
        <line x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'analytics-chart__base' : 'analytics-chart__grid'} />
        <text x={PAD.left - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="analytics-chart__tick">{compact(tick, language)}</text>
      </g>)}
      {rows.map((item, index) => ((count - 1 - index) % labelEvery === 0) && <text
        key={item.day} x={x(index)} y={HEIGHT - 6} className="analytics-chart__tick"
        textAnchor={type === 'line' && index === count - 1 && count > 1 ? 'end' : type === 'line' && index === 0 && count > 1 ? 'start' : 'middle'}
      >{item.day.slice(5)}</text>)}
      {type === 'column'
        ? rows.map((item, index) => {
          const value = item[series[0].key] || 0
          return value > 0 && <path key={item.day} d={columnPath(x(index) - barWidth / 2, barWidth, y(value), base)} fill={series[0].color} opacity={active === null || active === index ? 1 : 0.45} />
        })
        : <>
          {active !== null && <line x1={tipX} x2={tipX} y1={PAD.top} y2={base} className="analytics-chart__crosshair" />}
          {series.map(item => <path key={item.key} d={rows.map((point, index) => `${index ? 'L' : 'M'}${x(index)},${y(point[item.key] || 0)}`).join('')} fill="none" stroke={item.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}
          {series.map(item => (active !== null || count === 1) && <circle key={item.key} cx={x(active ?? 0)} cy={y(rows[active ?? 0][item.key] || 0)} r="4" fill={item.color} className="analytics-chart__dot" />)}
        </>}
    </svg>}
    {row && <div className="analytics-tooltip" style={{ left: tipX, transform: `translateX(${tipShift})` }} role="status">
      <span>{dayLabel(row.day, language)}</span>
      {series.map(item => <p key={item.key}><i style={{ background: item.color }} /><strong>{format(row[item.key] || 0)}</strong>{item.label}</p>)}
    </div>}
  </div>
}

/** A ranked list: label, a bar against the largest value, then the value. */
export function RankedBars({ items, empty, color = 'var(--analytics-series-1)' }) {
  if (!items.length) return <p className="analytics-empty">{empty}</p>
  const max = Math.max(1, ...items.map(item => item.value))
  return <ol className="analytics-ranks">
    {items.map(item => <li key={item.key}>
      <span className="analytics-ranks__label" title={item.title || undefined}>{item.label}{item.detail && <small>{item.detail}</small>}</span>
      <span className="analytics-ranks__track" aria-hidden="true"><i style={{ width: `${Math.max(1.5, (item.value / max) * 100)}%`, background: color }} /></span>
      <strong>{item.display ?? item.value.toLocaleString()}</strong>
    </li>)}
  </ol>
}
