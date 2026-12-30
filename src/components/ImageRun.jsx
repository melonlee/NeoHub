import React, { useState } from 'react'
import FilePreview from './FilePreview'
import './image-run.css'

const RATIO = { '1:1': '1 / 1', '3:4': '3 / 4', '4:3': '4 / 3', '9:16': '9 / 16', '16:9': '16 / 9' }
const STYLE_ZH = { illustration: '扁平插画', watercolor: '水彩', anime: '动画', photo: '写实照片', clay: '3D 黏土', pixel: '像素', sketch: '铅笔素描' }

/**
 * A drawing run (画图) in the chat: the pictures in a grid while they are drawn
 * and after, each with 改这里 (change it in the composer), a preview and a download.
 */
export default function ImageRun({ run, language, onEdit, onRetry, retryDisabled }) {
  const zh = language === 'zh'
  const [preview, setPreview] = useState(null)
  const image = run.image || {}
  const active = ['queued', 'running'].includes(run.status)
  const pictures = (run.artifacts || []).filter(file => /\.(?:jpe?g|png|webp)$/i.test(file.name)).map(file => ({
    ...file, src: `/api/runs/${run.id}/artifacts/${file.id}?media=1`, downloadUrl: `/api/runs/${run.id}/artifacts/${file.id}`, previewUrl: `/api/runs/${run.id}/artifacts/${file.id}?preview=1`,
  }))
  const statusText = zh ? run.content : run.content?.replace(/^画好了(?: [0-9]+ 张)?。$/, 'Your artwork is ready.').replace(/^按你说的改好了。$/, 'Your edit is ready.')
  const slots = active ? Math.max(1, image.count || 1) : pictures.length
  const aspect = RATIO[image.ratio] || '1 / 1'
  const details = [image.ratio, image.clarity === 'hd' ? (zh ? '高清' : 'HD') : (zh ? '标准' : 'Standard'), zh ? STYLE_ZH[image.style] : image.style !== 'none' && image.style].filter(Boolean).join(' · ')
  return <div className="image-run">
    {image.reference && <p className="image-run__note">{zh ? `在「${image.reference.name}」上修改` : `Changing “${image.reference.name}”`}</p>}
    {active && <p className="image-run__status" role="status"><span aria-hidden="true" />{zh ? `正在画${slots > 1 ? ` ${slots} 张` : ''}，${image.clarity === 'hd' ? '高清图可能要几分钟' : '大约半分钟'}…` : `Drawing${slots > 1 ? ` ${slots} pictures` : ''}… ${image.clarity === 'hd' ? 'HD can take a few minutes.' : 'About half a minute.'}`}</p>}
    {!active && run.content && <p className="image-run__status">{statusText}</p>}
    {slots > 0 && <div className={`image-run__grid${slots === 1 ? ' is-single' : ''}${image.ratio === '16:9' ? ' is-wide' : ''}`}>
      {active
        ? Array.from({ length: slots }, (_, index) => <div key={index} className="image-run__slot is-pending" style={{ aspectRatio: aspect }} />)
        : pictures.map((picture, index) => <figure key={picture.id} className="image-run__slot" style={{ aspectRatio: aspect }}>
          <button type="button" className="image-run__open" onClick={() => setPreview(picture)} aria-label={zh ? `查看第 ${index + 1} 张大图` : `View picture ${index + 1}`}><img src={picture.src} alt={run.prompt} loading="lazy" /></button>
          <figcaption className="image-run__actions">
            {onEdit && <button type="button" onClick={() => onEdit({ runId: run.id, artifactId: picture.id, name: picture.name, src: picture.src })}>{zh ? '改这里' : 'Change this'}</button>}
            <a href={picture.downloadUrl} download={picture.name}>{zh ? '下载' : 'Download'}</a>
          </figcaption>
        </figure>)}
    </div>}
    {!active && pictures.length > 0 && <p className="image-run__meta">{details}{zh ? ' · AI 生成 · 已收进资料库' : ' · AI-generated · Saved to your library'}</p>}
    {run.status === 'failed' && <div className="image-run__failure" role="alert"><p>{run.error || (zh ? '这张图没有画成，请再试一次。' : 'This picture was not drawn. Try again.')}</p>{onRetry && <button type="button" disabled={retryDisabled} onClick={onRetry}>{zh ? '再画一次' : 'Draw again'}</button>}</div>}
    {run.status === 'cancelled' && !pictures.length && <p className="image-run__status">{zh ? '已停止画图。' : 'Drawing stopped.'}</p>}
    <FilePreview file={preview} onClose={() => setPreview(null)} language={language} />
  </div>
}
