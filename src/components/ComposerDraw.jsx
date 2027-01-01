import React, { useEffect, useState } from 'react'
import { watchAccountUsage } from '../lib/accountUsage'

// 画图 in the composer: a switch beside the tools, and while it is on, a row of
// choices for the size, clarity, count and style of the pictures. The choices
// are remembered per browser; the switch is remembered for the browser tab.

const SETTINGS_KEY = 'neohub:draw-settings'
export const DRAW_RATIOS = ['1:1', '3:4', '4:3', '9:16', '16:9']
const STYLES = [
  ['none', '不限', 'Any'], ['illustration', '扁平插画', 'Flat'], ['watercolor', '水彩', 'Watercolor'], ['anime', '动画', 'Anime'],
  ['photo', '写实照片', 'Photo'], ['clay', '3D 黏土', 'Clay'], ['pixel', '像素', 'Pixel'], ['sketch', '铅笔素描', 'Sketch'],
]
const DEFAULTS = { ratio: '1:1', clarity: 'standard', count: 1, style: 'none' }

export function readDrawSettings() {
  try {
    const value = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
    return {
      ratio: DRAW_RATIOS.includes(value.ratio) ? value.ratio : DEFAULTS.ratio,
      clarity: value.clarity === 'hd' ? 'hd' : 'standard',
      count: [1, 2, 4].includes(value.count) ? value.count : DEFAULTS.count,
      style: STYLES.some(([id]) => id === value.style) ? value.style : DEFAULTS.style,
    }
  } catch { return { ...DEFAULTS } }
}

const DRAWING_KEY = 'neohub:drawing'
export function readDrawing() {
  try { return sessionStorage.getItem(DRAWING_KEY) === '1' } catch { return false }
}
export function saveDrawing(on) {
  try { sessionStorage.setItem(DRAWING_KEY, on ? '1' : '0') } catch { /* keep for this page only */ }
}

function saveDrawSettings(settings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)) } catch { /* private window: keep for this page only */ }
}

/** This month's drawing allowance, refreshed while the switch is on. */
export function useImageUsage(active) {
  const [images, setImages] = useState(null)
  useEffect(() => {
    if (!active) return undefined
    return watchAccountUsage({ onUsage: usage => setImages(usage?.images || null), onError: () => setImages(null) })
  }, [active])
  return images
}

export function DrawToggle({ on, onChange, disabled, zh }) {
  return <button type="button" className={`composer-tool-button composer-draw-toggle${on ? ' is-on' : ''}`} aria-pressed={on} disabled={disabled} onClick={() => onChange(!on)}
    title={zh ? (on ? '关闭画图，回到对话' : '画图：用文字描述画出图片') : (on ? 'Turn drawing off' : 'Draw: describe a picture and it is drawn')}>
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 3 9.5 12.5" /><path d="M9.5 12.5c-2.5-.3-4.5 1.5-4.5 4 0 1.6-.8 2.8-2 3.5 3.6.6 8-.4 8.6-4.6l-2.1-2.9Z" /></svg>
    <span>{zh ? '画图' : 'Draw'}</span>
  </button>
}

export function DrawOptions({ settings, onChange, hd, disabled, zh }) {
  const set = patch => onChange(current => { const next = { ...current, ...patch }; saveDrawSettings(next); return next })
  const pill = (active, label, onClick, extra = {}) => <button type="button" className={`composer-draw-pill${active ? ' is-on' : ''}`} aria-pressed={active} disabled={disabled || extra.locked} onClick={onClick} title={extra.title}>{label}{extra.badge}</button>
  return <div className="composer-draw-options" role="group" aria-label={zh ? '画图选项' : 'Drawing options'}>
    <div className="composer-draw-group"><span>{zh ? '比例' : 'Shape'}</span>{DRAW_RATIOS.map(ratio => <React.Fragment key={ratio}>{pill(settings.ratio === ratio, ratio, () => set({ ratio }))}</React.Fragment>)}</div>
    <div className="composer-draw-group"><span>{zh ? '清晰度' : 'Quality'}</span>
      {pill(settings.clarity === 'standard', zh ? '标准' : 'Standard', () => set({ clarity: 'standard' }), { title: zh ? '约 100 万像素，十几秒到一分钟' : 'About 1 megapixel, under a minute' })}
      {pill(settings.clarity === 'hd' && hd, zh ? '高清' : 'HD', () => set({ clarity: 'hd' }), { locked: !hd, title: hd ? (zh ? '2K，细节更多，可能要几分钟' : '2K with more detail; can take a few minutes') : (zh ? '高清需要创作者权限' : 'HD requires creator access'), badge: !hd && <small className="composer-draw-pro">{zh ? '创作者' : 'Creator'}</small> })}
    </div>
    <div className="composer-draw-group"><span>{zh ? '张数' : 'Pictures'}</span>{[1, 2, 4].map(count => <React.Fragment key={count}>{pill(settings.count === count, String(count), () => set({ count }))}</React.Fragment>)}</div>
    <div className="composer-draw-group composer-draw-group--styles"><span>{zh ? '风格' : 'Style'}</span>{STYLES.map(([id, labelZh, labelEn]) => <React.Fragment key={id}>{pill(settings.style === id, zh ? labelZh : labelEn, () => set({ style: id }))}</React.Fragment>)}</div>
  </div>
}

/** The line under the composer while drawing: what is left this month. */
export function drawHint(images, count, zh) {
  if (!images) return zh ? '画好的图会自动收进资料库。' : 'Finished pictures go into your library.'
  const left = images.remaining
  if (left <= 0) return zh ? '这个月的画图次数用完了，下个月 1 号重置。' : 'This month’s drawing allowance is used up. It resets on the 1st.'
  if (count > left) return zh ? `这个月还能画 ${left} 张，少选几张再画。` : `${left} left this month. Choose fewer pictures.`
  return zh ? `这次会用 ${count} 张，本月还能画 ${left} 张` : `Uses ${count} of the ${left} left this month`
}
