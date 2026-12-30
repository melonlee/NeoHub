import test from 'node:test'
import assert from 'node:assert/strict'
import { artifactPreview, prepareArtifactPreview } from '../server/artifact-preview.js'

test('classifies artifacts as JSON data, never runs generated markup in the app origin', () => {
  const html = '<script>parent.document.body.remove()</script>'
  assert.deepEqual(artifactPreview({ id: 'file', name: 'page.html' }, Buffer.from(html)), { id: 'file', name: 'page.html', size: Buffer.byteLength(html), extension: '.html', kind: 'html', text: html, truncated: false })
  assert.equal(artifactPreview({ name: 'report.md' }, Buffer.from('# Report')).kind, 'markdown')
  assert.equal(artifactPreview({ name: 'app.exe' }, Buffer.from('binary')).kind, 'download')
  assert.match(artifactPreview({ name: 'image.png' }, Buffer.from([1, 2])).dataUrl, /^data:image\/png;base64,/)
})

test('truncated active documents become inert text previews with complete downloads retained', () => {
  const source = Buffer.alloc(1024 * 1024 + 100, 'x')
  const result = artifactPreview({ name: 'large.html' }, source)
  assert.equal(result.kind, 'text')
  assert.equal(result.truncated, true)
  assert.equal(result.text.length, 1024 * 1024)
  assert.equal(source.length, 1024 * 1024 + 100)
})

test('HTML preview bundles only archived local script and styles while preserving original source', async () => {
  const html = '<link rel="stylesheet" href="style.css"><button id="go">Run</button><script src="app.js"></script><script src="https://outside.test/code.js"></script>'
  const files = [{ id: 'html', name: 'site/index.html', size: html.length }, { id: 'css', name: 'site/style.css', size: 15 }, { id: 'js', name: 'site/app.js', size: 22 }]
  const reads = []
  const result = await prepareArtifactPreview(files[0], Buffer.from(html), files, async id => { reads.push(id); return Buffer.from(id === 'css' ? 'body{color:red}' : 'go.textContent="Ready"') })
  assert.equal(result.source, html)
  assert.match(result.text, /<style>[\s\S]*body\s*\{\s*color:\s*red;?\s*\}[\s\S]*<\/style>/)
  assert.match(result.text, /<script>go.textContent="Ready"<\/script>/)
  assert.deepEqual(reads.sort(), ['css', 'js'])
})


async function bundleFixture(html, sources) {
  const artifact = { id: 'html', name: 'site/index.html', size: Buffer.byteLength(html) }
  const entries = Object.entries(sources).map(([name, source], index) => ({ id: `resource-${index}`, name, size: Buffer.byteLength(source) }))
  const byId = new Map(entries.map(entry => [entry.id, Buffer.from(sources[entry.name])]))
  const reads = []
  const preview = await prepareArtifactPreview(artifact, Buffer.from(html), [artifact, ...entries], async id => {
    assert.ok(byId.has(id), `Unexpected resource read: ${id}`)
    reads.push(id)
    return byId.get(id)
  })
  return { preview, reads, entries }
}

test('module previews bundle relative re-exports and dynamic imports, preserve module type, and share module state across entries', async () => {
  const key = `__preview_module_${Date.now()}`
  const html = '<script type="module" src="js/first.js"></script><script type="module" src="js/second.js"></script>'
  const { preview, reads } = await bundleFixture(html, {
    'site/js/first.js': `import { bump } from './shared.js'; bump(); const { answer } = await import('./nested/answer.js'); globalThis[${JSON.stringify(key)}] = {answer};`,
    'site/js/second.js': `import { count } from './shared.js'; globalThis[${JSON.stringify(key)}].count = count;`,
    'site/js/shared.js': 'export let count = 0; export const bump = () => { count++; };',
    'site/js/nested/answer.js': "export {answer} from '../value.js';",
    'site/js/value.js': 'export const answer = 42;',
  })
  assert.equal(preview.source, html)
  assert.equal(preview.warning, undefined)
  assert.equal(preview.text.match(/<script type="module">/g)?.length, 1)
  const code = preview.text.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(code)
  try {
    await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
    assert.deepEqual(globalThis[key], { answer: 42, count: 1 })
  } finally { delete globalThis[key] }
  assert.equal(reads.length, 5)
  assert.equal(new Set(reads).size, reads.length)
})

test('CSS previews resolve nested imports and relative background images only from archived assets', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
  const html = '<link rel="stylesheet" media="screen" href="styles/main.css"><div class="cover">Image</div>'
  const { preview, reads } = await bundleFixture(html, {
    'site/styles/main.css': '@import "./nested/theme.css"; .cover { width: 20px; height: 20px }',
    'site/styles/nested/theme.css': '.cover { background-image: url("../../images/pixel.png"); }',
    'site/images/pixel.png': png,
  })
  assert.equal(preview.source, html)
  assert.equal(preview.warning, undefined)
  assert.match(preview.text, /<style media="screen">/)
  assert.match(preview.text, /background-image:\s*url\(data:image\/png;base64,/)
  assert.ok(preview.text.includes(png.toString('base64')))
  assert.equal(reads.length, 3)
})

test('inline module imports and inline styles use the HTML directory as their resource base', async () => {
  const { preview } = await bundleFixture('<script type="module">import {value} from "./value.js"; globalThis.inlineValue = value;</script><style>.cover{background:url("images/pixel.gif")}</style>', {
    'site/value.js': 'export const value = 42;',
    'site/images/pixel.gif': Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  })
  assert.equal(preview.warning, undefined)
  assert.match(preview.text, /<script type="module">/)
  assert.match(preview.text, /inlineValue = value/)
  assert.match(preview.text, /data:image\/gif;base64,/)
})

test('module preview refuses host paths, package imports, external URLs and missing archived dependencies', async () => {
  for (const dependency of ['node:fs', '/Users/private/secret.js', '../../../private.js', 'https://outside.test/code.js', 'react', './missing.js']) {
    const html = '<script type="module" src="app.js"></script>'
    const { preview, reads } = await bundleFixture(html, { 'site/app.js': `import ${JSON.stringify(dependency)};` })
    assert.equal(preview.text, html)
    assert.match(preview.warning, /本地文件/)
    assert.equal(reads.length, 1)
  }
})

test('preview budgets bound dependency traversal and expanded output without loading oversized archived resources', async () => {
  const html = '<script type="module" src="app.js"></script>'
  const sources = { 'site/app.js': Array.from({ length: 40 }, (_, i) => `import './dep-${i}.js';`).join('\n') }
  for (let i = 0; i < 40; i++) sources[`site/dep-${i}.js`] = `console.log(${i});`
  const { preview, reads } = await bundleFixture(html, sources)
  assert.match(preview.warning, /30/)
  assert.ok(reads.length <= 30)
  assert.equal(preview.text, html)
  const oversized = await bundleFixture(html, { 'site/app.js': 'x'.repeat(3 * 1024 * 1024) })
  assert.deepEqual(oversized.reads, [])
  assert.match(oversized.preview.warning, /3 MB/)
})
