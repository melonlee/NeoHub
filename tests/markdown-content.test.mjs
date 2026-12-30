import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const entry = resolve(root, 'src/components/MarkdownContent.jsx')
const bundlePath = resolve(root, 'tests/.markdown-content.bundle.mjs')
let MarkdownContent

before(async () => {
  // The app source is JSX and imports CSS. Build this tiny SSR fixture with
  // the same esbuild transform Vite uses; keep React as an external package so
  // React's server renderer and the component share one runtime instance.
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['react', 'react-dom', 'react-markdown', 'remark-gfm'],
    loader: { '.css': 'empty' },
    write: false,
  })
  writeFileSync(bundlePath, result.outputFiles[0].text)
  MarkdownContent = (await import(`${pathToFileURL(bundlePath).href}?test=${Date.now()}`)).default
})

after(() => {
  if (existsSync(bundlePath)) unlinkSync(bundlePath)
})

function render(content) {
  return renderToStaticMarkup(React.createElement(MarkdownContent, { content }))
}

test('renders GFM tables, formatting, lists, and both code forms', () => {
  const html = render([
    '**Bold** and *italic* with `inline code`.',
    '',
    '| Name | Score |',
    '| :--- | ---: |',
    '| Ada | 10 |',
    '',
    '1. First step',
    '2. Second step',
    '',
    '```js',
    'const answer = 42',
    '```',
  ].join('\n'))
  assert.match(html, /<strong>Bold<\/strong>/)
  assert.match(html, /<em>italic<\/em>/)
  assert.match(html, /<code>inline code<\/code>/)
  assert.match(html, /class="markdown-table-wrap"/)
  assert.match(html, /class="markdown-table"/)
  assert.match(html, /<th[^>]*>Name<\/th>/)
  assert.match(html, /class="assistant-steps markdown-list"/)
  assert.match(html, /class="markdown-code-block"/)
  assert.match(html, /data-language="js"/)
})

test('renders incomplete streamed markdown without throwing', () => {
  const html = render('The response is **still streaming…\n\n```python\nprint("hello")')
  assert.match(html, /still streaming/)
  assert.match(html, /print\(&quot;hello&quot;\)/)
  assert.doesNotMatch(html, /undefined/)
})

test('drops raw HTML and does not expose unsafe URLs or load model images', () => {
  const html = render([
    '<script>window.__MODEL_XSS__ = true</script>',
    '',
    '[unsafe](javascript:alert(1))',
    '',
    '![remote screenshot](https://cdn.example.test/image.png)',
  ].join('\n'))
  assert.doesNotMatch(html, /<script|__MODEL_XSS__|javascript:/i)
  assert.match(html, /markdown-unsafe-link/)
  assert.doesNotMatch(html, /<img\b/i)
  assert.match(html, /markdown-image-link/)
  assert.match(html, /remote screenshot/)
})


test('a document in the file panel loads only the pictures it resolves', () => {
  const resolveImage = src => (src.startsWith('assets/') ? `/api/library/item/content?asset=${encodeURIComponent(src)}` : '')
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: '![Habitat](assets/ep06/02-habitat.png)\n\n![remote](https://cdn.example.test/image.png)', resolveImage }))
  assert.match(html, /<img class="markdown-image" src="\/api\/library\/item\/content\?asset=assets%2Fep06%2F02-habitat.png" alt="Habitat"/)
  assert.equal(html.match(/<img\b/g).length, 1, 'a picture it does not resolve stays a link')
  assert.match(html, /markdown-image-link/)
})
