import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { buildTurns, indexFromRatio, previewBody, previewText } from '../lib/conversationOutline'
import './conversation-outline.css'

function turnIndexAt(scroll, transcript) {
  const nodes = transcript ? [...transcript.querySelectorAll('[data-outline-turn]')] : []
  if (!scroll || nodes.length === 0) return 0
  const marker = scroll.getBoundingClientRect().top + 32
  let index = 0
  nodes.forEach((node, i) => {
    if (node.getBoundingClientRect().top <= marker) index = i
  })
  return index
}

export default function ConversationOutline({ messages, scrollRef, transcriptRef, resetKey, language = 'zh', onBeforeJump }) {
  const turns = useMemo(() => buildTurns(messages), [messages])
  const railRef = useRef(null)
  const hoverRef = useRef(null)
  const spyRef = useRef(0)
  const [hover, setHover] = useState(null)
  const [spy, setSpy] = useState(0)
  const [cardTop, setCardTop] = useState(0)
  const zh = language === 'zh'
  hoverRef.current = hover
  spyRef.current = spy

  useEffect(() => { setHover(null); setSpy(0) }, [resetKey])

  useEffect(() => {
    const scroll = scrollRef?.current
    if (!scroll || turns.length < 2) return undefined
    const update = () => setSpy(turnIndexAt(scroll, transcriptRef?.current))
    update()
    scroll.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(scroll)
    if (transcriptRef?.current) observer.observe(transcriptRef.current)
    return () => {
      scroll.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [turns, scrollRef, transcriptRef, resetKey])

  useEffect(() => {
    const rail = railRef.current
    if (!rail) return undefined
    const scrub = (event) => {
      event.preventDefault()
      const current = hoverRef.current ?? spyRef.current
      const next = event.deltaY > 0 ? Math.min(turns.length - 1, current + 1) : Math.max(0, current - 1)
      setHover(next)
    }
    rail.addEventListener('wheel', scrub, { passive: false })
    return () => rail.removeEventListener('wheel', scrub)
  }, [turns.length])

  useLayoutEffect(() => {
    if (hover === null || !railRef.current) return
    const button = railRef.current.querySelectorAll('.conversation-outline__tick')[hover]
    if (!button) return
    const railHeight = railRef.current.clientHeight
    const cardHeight = railRef.current.querySelector('.conversation-outline__preview')?.offsetHeight || 96
    const raw = button.offsetTop + button.offsetHeight / 2
    const min = cardHeight / 2 + 4
    const max = railHeight - cardHeight / 2 - 4
    setCardTop(max < min ? railHeight / 2 : Math.min(max, Math.max(min, raw)))
  }, [hover, turns.length])

  if (turns.length < 2) return null

  const active = hover ?? spy
  const turn = turns[active] || turns[0]
  const title = previewText(turn.title, 80) || (zh ? '这一轮对话' : 'This turn')
  const body = turn.body
    ? previewBody(turn.body, 180)
    : (turn.pending ? (zh ? '正在回复…' : 'Replying…') : '')

  const jump = (index) => {
    const target = turns[index]
    const scroll = scrollRef?.current
    const transcript = transcriptRef?.current
    if (!target || !scroll || !transcript) return
    const el = transcript.querySelector(`[data-outline-turn="${CSS.escape(target.id)}"]`)
    if (!el) return
    onBeforeJump?.()
    const top = el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 12
    scroll.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }

  const scrubTo = (event) => {
    const rect = railRef.current?.getBoundingClientRect()
    if (!rect || rect.height <= 0) return
    setHover(indexFromRatio((event.clientY - rect.top) / rect.height, turns.length))
  }

  return (
    <div className="conversation-outline">
      <div
        className="conversation-outline__rail"
        ref={railRef}
        style={{ '--outline-count': turns.length }}
        onPointerMove={scrubTo}
        onPointerLeave={() => setHover(null)}
        onClick={(event) => {
          if (event.target.closest('.conversation-outline__tick')) return
          const rect = railRef.current?.getBoundingClientRect()
          if (!rect || rect.height <= 0) return
          jump(indexFromRatio((event.clientY - rect.top) / rect.height, turns.length))
        }}
        role="navigation"
        aria-label={zh ? '对话大纲' : 'Conversation outline'}
      >
        {turns.map((item, index) => (
          <button
            key={item.id}
            type="button"
            className={`conversation-outline__tick${index === active ? ' is-active' : ''}`}
            aria-label={previewText(item.title, 80) || (zh ? `第 ${index + 1} 轮` : `Turn ${index + 1}`)}
            aria-current={index === spy ? 'true' : undefined}
            onClick={() => jump(index)}
            onFocus={() => setHover(index)}
            onBlur={() => setHover(null)}
          />
        ))}
        {hover !== null && (
          <div className="conversation-outline__preview" style={{ top: cardTop }} role="tooltip">
            <span className="conversation-outline__mark" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M7.2 16.2V19l2.5-2.8H17a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2H7.2a2 2 0 0 0-2 2v6.2a2 2 0 0 0 2 2z" strokeLinejoin="round" /></svg>
            </span>
            <p className="conversation-outline__title">{title}</p>
            {body && <p className="conversation-outline__body">{body}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
