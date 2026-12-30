import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import openaiLogo from '../assets/openai.svg'

function ModelIcon({ option, className = '' }) {
  const openai = /openai|gpt|o[134]-|codex/i.test(`${option?.id || ''} ${option?.label || ''} ${option?.group || ''}`)
  return openai
    ? <img className={`composer-model__icon ${className}`} src={openaiLogo} alt="" aria-hidden="true" />
    : <span className={`composer-model__icon composer-model__icon--generic ${className}`} aria-hidden="true" />
}

export function modelOptions(models, selected) {
  const seen = new Set()
  const options = (Array.isArray(models) ? models : []).map(item => {
    const id = typeof item === 'string' ? item : item?.id || item?.model || item?.name
    if (!id || seen.has(String(id))) return null
    seen.add(String(id))
    return { id: String(id), label: typeof item === 'string' ? item : String(item.name || item.label || id), group: typeof item === 'string' ? 'ModelCross' : String(item.providerName || item.provider?.name || (typeof item.provider === 'string' ? item.provider : '') || item.owned_by || 'ModelCross') }
  }).filter(Boolean)
  if (selected && !seen.has(selected)) options.unshift({ id: selected, label: selected, group: 'ModelCross' })
  const groups = new Map()
  for (const option of options) { if (!groups.has(option.group)) groups.set(option.group, []); groups.get(option.group).push(option) }
  return [...groups.values()].flat()
}
export default function ComposerModelPicker({ models, model, loading, onChange, language, disabled }) {
  const zh = language === 'zh', id = useId(), root = useRef(null), list = useRef(null), trigger = useRef(null)
  const [open, setOpen] = useState(false), [active, setActive] = useState(0)
  // The platform offers a short, fixed list, so there is no search box or provider grouping.
  const options = useMemo(() => modelOptions(models, model), [models, model])
  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, options.findIndex(option => option.id === model)))
    // Touch: focusing would only move the page; keyboard users land on the list.
    if (!window.matchMedia?.('(pointer: coarse)').matches) list.current?.focus()
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined
    const close = event => { if (!root.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const select = option => { if (!option) return; onChange?.(option.id); setOpen(false); trigger.current?.focus() }
  const handleKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus() }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(current => Math.max(0, Math.min(options.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))) }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); select(options[active]) }
  }
  const current = options.find(option => option.id === model)
  return <div className="composer-model" ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button ref={trigger} type="button" className="composer-model__trigger" aria-label={zh ? '选择模型' : 'Select model'} aria-haspopup="listbox" aria-expanded={open} disabled={loading || disabled} onClick={() => setOpen(!open)}><ModelIcon option={current} className="composer-model__symbol" /><span>{current?.label || (loading ? (zh ? '加载模型…' : 'Loading models…') : (zh ? '默认模型' : 'Default model'))}</span><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="m4 6 4 4 4-4"/></svg></button>
    {open && <div className="composer-popover composer-model__popover">
      <div ref={list} id={`${id}-list`} className="composer-model__list" role="listbox" tabIndex={-1} aria-label={zh ? '可用模型' : 'Available models'} aria-activedescendant={options[active] ? `${id}-${active}` : undefined} onKeyDown={handleKey}>
        {!options.length && <p className="composer-empty">{zh ? '暂时没有可用的模型，稍后再试' : 'No models available right now. Try again shortly.'}</p>}
        {options.map((option, index) => <button key={option.id} type="button" id={`${id}-${index}`} role="option" aria-selected={option.id === model} tabIndex={-1} className={`composer-model__option${active === index ? ' is-active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => select(option)}><ModelIcon option={option} /><span title={option.id}>{option.label}</span>{option.id === model && <span aria-hidden="true">✓</span>}</button>)}
      </div>
    </div>}
  </div>
}
