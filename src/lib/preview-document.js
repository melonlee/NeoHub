export const PREVIEW_CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">`

// A complete document keeps its own layout. A fragment gets a plain page shell.
export function sandboxDocument(text) {
  const source = String(text || '')
  if (/<html[\s>]/i.test(source)) {
    if (/<head[\s>]/i.test(source)) return source.replace(/<head[^>]*>/i, (match) => `${match}${PREVIEW_CSP}`)
    return source.replace(/<html[^>]*>/i, (match) => `${match}<head>${PREVIEW_CSP}</head>`)
  }
  return `<!doctype html><html><head>${PREVIEW_CSP}<style>html,body{margin:0}body{padding:16px;font-family:system-ui}img,svg{max-width:100%}</style></head><body>${source}</body></html>`
}

// Visual editing loads the page with scripts off (the frame is sandboxed
// without allow-scripts) and turns on designMode. Nodes added here carry
// data-fantasy-editor and are dropped again when the page is saved.
const EDITOR_MARK = 'data-fantasy-editor'
const EDITOR_CSP = PREVIEW_CSP.replace('<meta ', `<meta ${EDITOR_MARK} `)

export function editableDocument(text) {
  const source = String(text || '')
  if (/<html[\s>]/i.test(source)) {
    if (/<head[\s>]/i.test(source)) return source.replace(/<head[^>]*>/i, (match) => `${match}${EDITOR_CSP}`)
    return source.replace(/<html[^>]*>/i, (match) => `${match}<head ${EDITOR_MARK}>${EDITOR_CSP}</head>`)
  }
  return `<!doctype html><html><head>${EDITOR_CSP}<style ${EDITOR_MARK}>html,body{margin:0}body{padding:16px;font-family:system-ui}img,svg{max-width:100%}</style></head><body>${source}</body></html>`
}

/** The edited page as source text, in the shape the original had (a whole document or a fragment). */
export function serializeEditedDocument(doc, original) {
  const source = String(original || '')
  const root = doc.documentElement.cloneNode(true)
  for (const node of root.querySelectorAll(`[${EDITOR_MARK}]`)) {
    if (node.localName === 'head') node.replaceWith(...node.childNodes)
    else node.remove()
  }
  for (const node of root.querySelectorAll(`[${EDITOR_MARK}]`)) node.remove()
  if (!/<html[\s>]/i.test(source)) return root.querySelector('body')?.innerHTML ?? ''
  const doctype = /^\s*(<!doctype[^>]*>)/i.exec(source)?.[1]
  const trailing = /\s*$/.exec(source)[0]
  return `${doctype ? `${doctype}\n` : ''}${root.outerHTML}${trailing}`
}
