import React, { createContext, memo, useContext, useEffect, useRef, useState } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import { referencedFile } from '../lib/fileReferences'
import { useStreamPlayback } from '../lib/useStreamPlayback'
import remarkGfm from 'remark-gfm'
import './markdown-content.css'

const MarkdownLanguage = createContext('en')
const MarkdownFiles = createContext({ files: [] })

function CodeBlock({ children }) {
  const language = useContext(MarkdownLanguage)
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const codeRef = useRef(null)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const child = React.Children.toArray(children)[0]
  const codeLanguage = /language-([\w-]+)/.exec(child?.props?.className || '')?.[1] || 'text'
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codeRef.current?.textContent || '')
      setCopied(true); setFailed(false)
    } catch { setFailed(true) }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { setCopied(false); setFailed(false) }, 2500)
  }
  const label = language === 'zh' ? (copied ? '已复制' : failed ? '复制失败' : '复制代码') : (copied ? 'Copied' : failed ? 'Copy failed' : 'Copy code')
  return <div className="markdown-code-shell"><div className="markdown-code-heading"><span>{codeLanguage}</span><button type="button" onClick={copy} aria-label={label}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4" /></svg><span role="status">{label}</span></button></div><pre ref={codeRef} className="markdown-code-block">{children}</pre></div>
}

// Keep model output in the React tree. We intentionally do not load rehypeRaw:
// HTML returned by a model is treated as text (and skipHtml drops raw nodes),
// so a response can never inject markup into the application.
const markdownComponents = {
  a({ href, children, node, ...props }) {
    const { files, onFilePreview } = useContext(MarkdownFiles)
    const file = referencedFile(href, files)
    if (file && onFilePreview) return <button type="button" className="markdown-file-link" onClick={() => onFilePreview(file)}>{children}</button>
    if (onFilePreview && href && !/^(?:https?:|mailto:|tel:|#)/i.test(href)) return <span className="markdown-unsafe-link">{children}</span>
    const safeHref = sanitizeHref(href)
    if (!safeHref) return <span className="markdown-unsafe-link">{children}</span>
    const external = /^(?:https?:|mailto:)/i.test(safeHref)
    return (
      <a
        {...props}
        href={safeHref}
        target={external ? '_blank' : undefined}
        rel={external ? 'noreferrer' : undefined}
      >
        {children}
      </a>
    )
  },
  ol({ children, node, ...props }) {
    const className = ['assistant-steps', 'markdown-list', props.className].filter(Boolean).join(' ')
    return <ol {...props} className={className}>{children}</ol>
  },
  ul({ children, node, ...props }) {
    const className = ['markdown-list', props.className].filter(Boolean).join(' ')
    return <ul {...props} className={className}>{children}</ul>
  },
  // The wrapper gives wide model-generated tables their own scroll area on
  // mobile while preserving the existing transcript width on desktop.
  table({ children, node, ...props }) {
    const className = ['markdown-table', props.className].filter(Boolean).join(' ')
    return <div className="markdown-table-wrap"><table {...props} className={className}>{children}</table></div>
  },
  thead({ children, node, ...props }) {
    return <thead {...props}>{children}</thead>
  },
  code({ className, children, node, ...props }) {
    const language = /language-([\w-]+)/.exec(className || '')?.[1]
    // react-markdown v9 no longer provides an `inline` prop. Both forms are
    // rendered as code and CSS scopes block overrides under `.markdown-code-block`.
    return <code className={className} data-language={language || undefined} {...props}>{children}</code>
  },
  pre({ children, node }) {
    return <CodeBlock>{children}</CodeBlock>
  },
  // Never let model output trigger a browser image request. Showing the alt
  // text (and an optional safe URL link) keeps the transcript deterministic.
  // A document shown in the file panel loads its own pictures (`resolveImage`).
  img({ src, alt, node }) {
    const { files, onFilePreview, resolveImage } = useContext(MarkdownFiles)
    const local = resolveImage?.(src)
    if (local) return <img className="markdown-image" src={local} alt={alt || ''} loading="lazy" />
    const file = referencedFile(src, files)
    if (file && onFilePreview) return <button type="button" className="markdown-file-link" onClick={() => onFilePreview(file)}>{alt || file.name}</button>
    const safeSrc = sanitizeHref(src)
    const label = alt || safeSrc || 'Image'
    if (!safeSrc) return <span className="markdown-image-placeholder" role="img" aria-label={label}>{label}</span>
    return <a className="markdown-image-link" href={safeSrc} target="_blank" rel="noreferrer">{label}</a>
  },
}

function sanitizeHref(value) {
  const href = String(value || '').trim()
  if (!href) return ''
  // Permit ordinary relative links and the protocols useful in chat. Any
  // explicit, unknown scheme (javascript:, data:, vbscript:, ...) is removed.
  if (/^(?:https?:|mailto:|tel:|#|\/|\.\/|\.\.\/)/i.test(href)) return href
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return ''
  return href
}

function MarkdownContent({ content, className = '', language = 'en', files = [], onFilePreview, resolveImage, smooth = false, streaming = false, cancelled = false }) {
  const displayed = useStreamPlayback(content, { smooth, streaming, cancelled })
  return (
    <MarkdownLanguage.Provider value={language}><MarkdownFiles.Provider value={{ files, onFilePreview, resolveImage }}><div data-stream-pending={displayed !== String(content || '') || undefined} className={`message-bubble__content markdown-content${className ? ` ${className}` : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={markdownComponents}
        urlTransform={href => referencedFile(href, files) ? href : defaultUrlTransform(href)}
      >
        {displayed}
      </ReactMarkdown>
    </div></MarkdownFiles.Provider></MarkdownLanguage.Provider>
  )
}

export default memo(MarkdownContent)
