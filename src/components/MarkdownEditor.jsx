import React, { useEffect, useRef, useState } from 'react'
import { Crepe } from '@milkdown/crepe'
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core'
import { imageSchema } from '@milkdown/kit/preset/commonmark'
import { $view } from '@milkdown/kit/utils'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'
import './markdown-editor.css'

/**
 * Typora-style Markdown editing: the rendered document is the editor (Milkdown
 * Crepe). `value` is read once when it mounts; edits come back through
 * onChange. The editor writes Markdown in its own normal form, so a document
 * nobody touched reports its original text and is never rewritten.
 * `resolveImage` maps a picture's path to where it loads from; the Markdown keeps the path.
 */
export default function MarkdownEditor({ value, onChange, language = 'en', label, resolveImage }) {
  const zh = language === 'zh'
  const rootRef = useRef(null)
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const initial = value
    let baseline = null
    let ready = false
    const report = markdown => { if (baseline !== null) changeRef.current(markdown === baseline ? initial : markdown) }
    const crepe = new Crepe({
      root: rootRef.current,
      defaultValue: initial,
      // Pictures would be uploaded as blob: links that do not survive a save.
      features: { [Crepe.Feature.ImageBlock]: false },
      featureConfigs: { [Crepe.Feature.Placeholder]: { text: zh ? '输入内容，或输入 / 插入标题、列表、表格…' : 'Type, or press / for headings, lists, tables…', mode: 'doc' } },
    })
    // Keep the usual "-" bullets and "---" rules rather than the serializer's "*".
    crepe.editor.config(ctx => ctx.update(remarkStringifyOptionsCtx, options => ({ ...options, bullet: '-', rule: '-' })))
    if (resolveImage) crepe.editor.use($view(imageSchema.node, () => node => {
      const dom = document.createElement('img')
      const render = current => {
        dom.src = resolveImage(current.attrs.src) || current.attrs.src
        dom.alt = current.attrs.alt || ''
        if (current.attrs.title) dom.title = current.attrs.title
        else dom.removeAttribute('title')
      }
      render(node)
      return { dom, update: next => next.type === node.type && (render(next), true), ignoreMutation: () => true }
    }))
    crepe.on(listener => listener.markdownUpdated((_, markdown) => report(markdown)))
    const created = crepe.create().then(() => { baseline = crepe.getMarkdown(); ready = true }).catch(() => setFailed(true))
    return () => {
      // The update listener is debounced; read the last keystrokes before it is torn down.
      if (ready) report(crepe.getMarkdown())
      created.finally(() => crepe.destroy())
    }
  }, [])
  if (failed) return <p role="alert">{zh ? '编辑器没能打开，可以切到「源文件」编辑。' : 'The editor could not open. Edit in Source instead.'}</p>
  return <div ref={rootRef} className="markdown-editor" aria-label={label} />
}
