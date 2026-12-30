import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { zipSync, strToU8 } from 'fflate'
import { parseAttachment } from '../server/attachment-parser.js'
import { createAttachmentService, parseInWorker } from '../server/attachments.js'
import { prepareRunFiles, validatePreparedUploads } from '../server/files.js'
import { runFileOperation } from '../server/file-operations.js'
import { createRunStore } from '../server/run-store.js'
import { json } from '../server/http.js'
import { scannedPdfFixture } from './fixtures/scanned-pdf.mjs'

const upload = (name, text) => ({ name, contentBase64: Buffer.from(text).toString('base64') })
const archive = files => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))))
function pdfFixture() {
  const stream = 'BT /F1 12 Tf 30 150 Td (Hello attachment PDF) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let result = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(result)); result += `${index + 1} 0 obj\n${object}\nendobj\n` }
  const xref = Buffer.byteLength(result)
  result += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(result)
}

test('text/code/CSV/JSON preserve actual content and reject disguised binary', async () => {
  for (const name of ['sample.txt', 'sample.ts', 'table.csv', 'data.json']) assert.equal((await parseAttachment(name, Buffer.from('名字,value\nAlice,42'))).text, '名字,value\nAlice,42')
  assert.equal((await parseAttachment('utf16.txt', Buffer.from('\ufeff你好', 'utf16le'))).text, '你好')
  await assert.rejects(parseAttachment('binary.txt', Buffer.from([0, 1, 2])), /二进制/)
  await assert.rejects(parseAttachment('data.exe', Buffer.from('data')), /不支持/)
})

test('DOCX extracts paragraph order, table cells and rich text without running XML entities', async () => {
  const document = archive({ 'word/document.xml': '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>第一段 &amp; </w:t></w:r><w:r><w:t>正文</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell one</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>cell two</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>' })
  const result = await parseAttachment('document.docx', document)
  assert.match(result.text, /第一段 & 正文/)
  assert.ok(result.text.indexOf('正文') < result.text.indexOf('cell one'))
  assert.match(result.text, /cell two/)
  await assert.rejects(parseAttachment('entity.docx', archive({ 'word/document.xml': '<!DOCTYPE doc [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><doc>&xxe;</doc>' })), /XML 实体/)
  await assert.rejects(parseAttachment('bad.docx', archive({ '../escape.xml': 'no' })), /无效路径/)
})

test('XLSX resolves worksheet names, shared strings and sparse cells, keeping formula cached values', async () => {
  const bytes = archive({
    'xl/workbook.xml': '<workbook xmlns:r="urn:r"><sheets><sheet name="销售" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><r><t>Al</t></r><r><t>ice</t></r></si></sst>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>合计</t></is></c></row><row><c r="A2" t="s"><v>1</v></c><c r="C2"><f>20+22</f><v>42</v></c></row></sheetData></worksheet>',
  })
  const result = await parseAttachment('table.xlsx', bytes)
  assert.match(result.text, /## 销售\n姓名\t\t合计\nAlice\t\t42/)
  assert.equal(result.sheets, 1)
})

test('official PDF.js extracts a real PDF through resource-limited worker', async () => {
  const result = await parseInWorker({ name: 'hello.pdf', content: pdfFixture() })
  assert.match(result.text, /Hello attachment PDF/)
  assert.equal(result.pages, 1)
  await assert.rejects(parseInWorker({ name: 'bad.pdf', content: Buffer.from('not pdf') }), /有效的 PDF/)
})

test('image-only PDFs render locally into bounded PNG pages and report unprocessed pages', async () => {
  const result = await parseInWorker({ name: 'scan.pdf', content: scannedPdfFixture(13) })
  assert.equal(result.text, '')
  assert.equal(result.representation, 'images')
  assert.equal(result.pages, 13)
  assert.equal(result.images.length, 12)
  assert.equal(result.truncated, true)
  assert.match(result.warning, /另有 1 页/)
  const { loadImage, createCanvas } = await import('@napi-rs/canvas')
  const rendered = await loadImage(Buffer.from(result.images[0].content))
  const canvas = createCanvas(rendered.width, rendered.height)
  const context = canvas.getContext('2d'); context.drawImage(rendered, 0, 0)
  const pixel = context.getImageData(50, 50, 1, 1).data
  assert.ok(pixel[0] + pixel[1] + pixel[2] < 500, 'PDF image content must render, not an empty white placeholder')
  assert.equal(pixel[3], 255)
  for (const image of result.images) {
    assert.ok(image.width <= 1600 && image.height <= 1600)
    assert.ok(image.content.length <= 1024 * 1024)
    assert.deepEqual(Buffer.from(image.content).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
})

test('image signature validation preserves original binary for Agent Read', async () => {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64')
  const result = await parseAttachment('pixel.png', image)
  assert.equal(result.representation, 'image')
  assert.equal(result.mime, 'image/png')
  await assert.rejects(parseAttachment('fake.png', Buffer.from('<script>bad</script>')), /图片内容/)
})

test('attachment preparation persists status, authorizes owner, produces downloadable preview and sandbox inputs', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-attachments-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const service = await createAttachmentService({ dataDir })
  const [initial] = await service.upload('alice', { files: [upload('report.csv', 'name,value\nAlice,42')] })
  assert.equal(initial.status, 'parsing')
  await service.flush()
  const ready = await service.get('alice', initial.id)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.userId, undefined)
  assert.equal((await service.preview('alice', initial.id)).text, 'name,value\nAlice,42')
  await assert.rejects(service.get('bob', initial.id), error => error.status === 404)
  await assert.rejects(service.read('bob', initial.id), error => error.status === 404)
  await assert.rejects(service.remove('bob', initial.id), error => error.status === 404)
  await assert.rejects(service.resolveForRun('bob', 'conversation', [initial.id]), error => error.status === 404)
  const resolved = await service.resolveForRun('alice', 'conversation', [initial.id])
  assert.equal(resolved.uploads[0].content.toString(), 'name,value\nAlice,42')
  assert.equal(resolved.uploads[0].extractedText, 'name,value\nAlice,42')
  assert.match(resolved.context, /Read this text/)
  const session = { root: join(dataDir, 'workspace'), workspaceDir: join(dataDir, 'workspace', 'files') }
  await mkdir(session.workspaceDir, { recursive: true })
  const serialized = resolved.uploads.map(file => ({ name: file.name, contentBase64: file.content.toString('base64'), extractedText: file.extractedText, extractedName: file.extractedName }))
  const paths = await prepareRunFiles(session, { id: randomUUID() }, validatePreparedUploads(serialized))
  assert.equal(await readFile(join(paths.inputDir, resolved.uploads[0].extractedName), 'utf8'), 'name,value\nAlice,42')
  const restarted = await createAttachmentService({ dataDir })
  assert.equal((await restarted.get('alice', initial.id)).status, 'ready')
  await service.remove('alice', initial.id)
  await assert.rejects(service.get('alice', initial.id), error => error.status === 404)
})

test('failed parsers stay failed and unready inputs cannot be submitted', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-attachment-failure-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  let release
  const wait = new Promise(resolve => { release = resolve })
  const service = await createAttachmentService({ dataDir, parser: async () => { await wait; throw new Error('文档已损坏') } })
  const [initial] = await service.upload('alice', { files: [upload('broken.pdf', '%PDF-broken')] })
  await assert.rejects(service.resolveForRun('alice', 'conversation', [initial.id]), error => error.code === 'ATTACHMENT_NOT_READY')
  release(); await service.flush()
  assert.equal((await service.get('alice', initial.id)).status, 'failed')
  await assert.rejects(service.resolveForRun('alice', 'conversation', [initial.id]), /文档已损坏/)
})

test('limits and filesystem links do not become attachment reads', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-attachment-limits-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const service = await createAttachmentService({ dataDir })
  await assert.rejects(service.upload('alice', { files: [upload('../secret.txt', 'secret')] }), error => error.code === 'INVALID_FILENAME')
  await assert.rejects(service.upload('alice', { files: Array.from({ length: 6 }, (_, index) => upload(`${index}.txt`, 'x')) }), error => error.code === 'INVALID_FILES')
  await assert.rejects(service.upload('alice', { files: [upload('big.txt', Buffer.alloc(8 * 1024 * 1024 + 1))] }), error => ['INVALID_FILE_CONTENT', 'FILES_TOO_LARGE'].includes(error.code))
  const owner = join(dataDir, 'attachments', createHash('sha256').update('alice').digest('hex'))
  await mkdir(owner)
  const id = randomUUID()
  await symlink(dataDir, join(owner, id))
  await assert.rejects(service.get('alice', id), error => error.status === 404)
  assert.throws(() => validatePreparedUploads([{ ...upload('file.txt', 'x'), extractedName: '../../escape', extractedText: 'escape' }]), error => error.code === 'INVALID_EXTRACTED_CONTENT')
  assert.throws(() => validatePreparedUploads([{ ...upload('file.txt', 'x'), derivedFiles: [{ ...upload('../escape.png', 'x') }] }]), error => error.code === 'INVALID_EXTRACTED_CONTENT')
  assert.throws(() => validatePreparedUploads([{ ...upload('file.txt', 'x'), derivedFiles: Array.from({ length: 13 }, (_, index) => upload(`__attachment_${randomUUID()}_page_${index + 1}.png`, 'x')) }]), error => error.code === 'INVALID_EXTRACTED_CONTENT')
})

test('attachment routes return polling states and authorize preview, original, list and delete', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'fantasy-attachment-http-'))
  const service = await createAttachmentService({ dataDir })
  const server = createServer(async (req, res) => {
    try { if (!await service.route(req, res, new URL(req.url, 'http://localhost'), req.headers['x-test-owner'])) json(res, 404, {}) }
    catch (error) { json(res, error.status || 500, { error: { code: error.code, message: error.message } }) }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await service.flush(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }) })
  const endpoint = `http://127.0.0.1:${server.address().port}`
  const response = await fetch(`${endpoint}/api/attachments`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-owner': 'alice' }, body: JSON.stringify({ files: [upload('notes.md', '# Local attachment')] }) })
  assert.equal(response.status, 202)
  const { attachments: [attachment] } = await response.json()
  await service.flush()
  const preview = await fetch(`${endpoint}${attachment.previewUrl}`, { headers: { 'x-test-owner': 'alice' } })
  assert.equal(preview.status, 200)
  assert.deepEqual((await preview.json()).text, '# Local attachment')
  const download = await fetch(`${endpoint}${attachment.downloadUrl}`, { headers: { 'x-test-owner': 'alice' } })
  assert.equal(await download.text(), '# Local attachment')
  assert.match(download.headers.get('content-disposition'), /^attachment;/)
  for (const path of [`/api/attachments/${attachment.id}`, attachment.previewUrl, attachment.downloadUrl]) assert.equal((await fetch(`${endpoint}${path}`, { headers: { 'x-test-owner': 'bob' } })).status, 404)
  assert.deepEqual((await (await fetch(`${endpoint}/api/attachments`, { headers: { 'x-test-owner': 'bob' } })).json()).attachments, [])
  assert.equal((await fetch(`${endpoint}/api/attachments/${attachment.id}`, { method: 'DELETE', headers: { 'x-test-owner': 'bob' } })).status, 404)
  assert.equal((await fetch(`${endpoint}/api/attachments/${attachment.id}`, { method: 'DELETE', headers: { 'x-test-owner': 'alice' } })).status, 200)
})

test('attachment originals and extracted text pass through the real sandbox helper together', { skip: process.platform !== 'darwin' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'fantasy-attachment-sandbox-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'data')
  const store = await createRunStore(dataDir)
  const session = await store.session('alice', 'attachments')
  const service = await createAttachmentService({ dataDir })
  const [file] = await service.upload('alice', { files: [upload('summary.txt', 'The total is 42.')] })
  await service.flush()
  const resolved = await service.resolveForRun('alice', 'attachments', [file.id])
  const paths = await runFileOperation('prepare', { dataDir, session, run: { id: randomUUID(), userId: 'alice' }, uploads: resolved.uploads })
  assert.equal(await readFile(join(paths.inputDir, 'summary.txt'), 'utf8'), 'The total is 42.')
  assert.equal(await readFile(join(paths.inputDir, resolved.uploads[0].extractedName), 'utf8'), 'The total is 42.')
})

test('polling during parser completion never overwrites a ready attachment as interrupted', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'attachment-poll-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const { promise, resolve } = Promise.withResolvers()
  const service = await createAttachmentService({ dataDir, parser: () => promise })
  const [file] = await service.upload('alice', { files: [upload('draft.txt', 'hello')] })
  const poll = async () => {
    for (let i = 0; i < 100 && (await service.get('alice', file.id)).status === 'parsing'; i++) await new Promise(resolve => setImmediate(resolve))
    assert.equal((await service.get('alice', file.id)).status, 'ready')
  }
  const readers = Array.from({ length: 8 }, poll)
  resolve({ text: 'hello' })
  await Promise.all(readers)
  await service.flush()
  const reopened = await createAttachmentService({ dataDir })
  assert.equal((await reopened.get('alice', file.id)).status, 'ready')
})
