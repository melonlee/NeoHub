import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { loadConfig } from '../server/config.js'
import { createApplication } from '../server/app.js'
import { createCcbRuntime } from '../server/agent/ccb-runtime.js'
import { scannedPdfFixture } from './fixtures/scanned-pdf.mjs'

function pngFixture(width = 2, height = 2, noise = false) {
  function chunk(name, bytes) {
    const data = Buffer.concat([Buffer.from(name), bytes])
    let crc = 0xffffffff
    for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0) }
    const head = Buffer.alloc(4); head.writeUInt32BE(bytes.length)
    const tail = Buffer.alloc(4); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
    return Buffer.concat([head, data, tail])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6
  const pixels = Buffer.alloc((width * 4 + 1) * height)
  let random = 0x12345678
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (width * 4 + 1) + 1 + x * 4
    for (let c = 0; c < 3; c++) { random ^= random << 13; random ^= random >>> 17; random ^= random << 5; pixels[offset + c] = noise ? random & 255 : (x + y + c) % 2 ? 255 : 0 }
    pixels[offset + 3] = 255
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function pdfFixture() {
  const stream = 'BT /F1 12 Tf 30 150 Td (Verified PDF total 42) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  let result = '%PDF-1.4\n'; const offsets = [0]
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(result)); result += `${index + 1} 0 obj\n${object}\nendobj\n` }
  const xref = Buffer.byteLength(result)
  result += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(result)
}

async function runAttachment(t, { name, content, expectedText, parallelReads = 1, scanned = false, largeImage = false }) {
  const config = loadConfig({ env: { ...process.env, NEOHUB_DB: 'local' } })
  config.dataDir = await mkdtemp(join(tmpdir(), 'fantasy-image-runtime-'))
  config.port = 0; config.runtime.timeoutMs = 40_000; config.runtime.maxTurns = 4
  const engine = createCcbRuntime(config.runtime)
  const requests = []
  let context, providerError, readFilename = name
  const provider = {
    models: async () => ({ data: [{ id: 'image-fixture' }], defaultModel: 'image-fixture' }),
    resolveModel: async () => 'image-fixture',
    async completion(body) {
      requests.push(body)
      try {
        assert.equal(body.model, 'image-fixture')
        const step = requests.length
        if (step > 1) {
          if (expectedText) assert.ok(body.messages.some(message => message.role === 'tool' && message.content.includes(expectedText)), 'Extracted document content must reach the model through actual Read')
          else {
            const blocks = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            const image = blocks.find(block => block.type === 'image_url')
            assert.ok(image, `Read image must reach OpenAI multimodal user content; got ${JSON.stringify(body.messages).slice(-2000)}`)
            assert.match(image.image_url.url, /^data:image\/(png|jpeg);base64,/)
            if (largeImage) assert.ok(image.image_url.url.length > 200_000, 'Fixture must exercise a real >200KB model image payload')
            assert.equal(blocks.filter(block => block.type === 'image_url').length, parallelReads)
            const toolIndexes = body.messages.flatMap((message, index) => message.role === 'tool' ? [index] : [])
            const imageIndexes = body.messages.flatMap((message, index) => Array.isArray(message.content) && message.content.some(block => block.type === 'image_url') ? [index] : [])
            assert.ok(Math.max(...toolIndexes) < Math.min(...imageIndexes), 'All parallel tool results must precede images')
          }
          assert.ok(body.messages.some(message => message.role === 'tool'), 'tool result retained alongside image')
        }
        const base = { id: `image-completion-${step}`, object: 'chat.completion.chunk', model: 'image-fixture' }
        const delta = step === 1 ? { role: 'assistant', tool_calls: Array.from({ length: parallelReads }, (_, index) => ({ index, id: `read-image-${index}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: join(context.inputDir, readFilename) }) } })) } : { role: 'assistant', content: '附件已成功传给模型。' }
        const frame = choices => `data: ${JSON.stringify({ ...base, choices })}\n\n`
        return new Response(frame([{ index: 0, delta, finish_reason: null }]) + frame([{ index: 0, delta: {}, finish_reason: step === 1 ? 'tool_calls' : 'stop' }]) + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      } catch (error) { providerError = error; throw error }
    },
  }
  const app = await createApplication(config, { provider, runtime: { check: () => engine.check(), start(value) { context = value; return engine.start(value) } } })
  t.after(async () => { await app.close(); await rm(config.dataDir, { recursive: true, force: true }) })
  const endpoint = await app.listen(0)
  const initial = await fetch(`${endpoint}/api/runs`)
  const cookie = initial.headers.get('set-cookie').split(';')[0]
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
  const uploaded = await fetch(`${endpoint}/api/attachments`, { method: 'POST', headers, body: JSON.stringify({ files: [{ name, contentBase64: content.toString('base64') }] }) })
  assert.equal(uploaded.status, 202)
  let attachment = (await uploaded.json()).attachments[0]
  while (attachment.status === 'parsing') { await new Promise(resolve => setTimeout(resolve, 25)); attachment = await (await fetch(`${endpoint}/api/attachments/${attachment.id}`, { headers })).json() }
  assert.equal(attachment.status, 'ready', attachment.error)
  if (expectedText) readFilename = `__attachment_${attachment.id}.txt`
  if (scanned) {
    assert.equal(attachment.representation, 'images'); assert.equal(attachment.pageImages.length, 1); readFilename = attachment.pageImages[0].name
    const preview = await (await fetch(`${endpoint}${attachment.previewUrl}`, { headers })).json()
    assert.equal(preview.kind, 'pdf'); assert.equal(preview.text, ''); assert.match(preview.warning, /在本地转为图片/)
    assert.equal(preview.dataUrl, `data:application/pdf;base64,${content.toString('base64')}`)
    const original = await fetch(`${endpoint}${attachment.downloadUrl}`, { headers })
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), content)
  }
  const response = await fetch(`${endpoint}/api/runs`, { method: 'POST', headers, body: JSON.stringify({ conversationId: randomUUID(), idempotencyKey: randomUUID(), prompt: `请用 Read 读取附件 ${name} 的${expectedText ? '解析文字' : '图片内容'}。`, attachmentIds: [attachment.id] }) })
  let run = await response.json()
  assert.equal(response.status, 201, JSON.stringify(run))
  const deadline = Date.now() + 45_000
  while (!['completed', 'failed', 'cancelled'].includes(run.status) && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 50)); run = await (await fetch(`${endpoint}/api/runs/${run.id}`, { headers })).json() }
  if (providerError) throw providerError
  assert.equal(run.status, 'completed', run.error)
  assert.equal(requests.length, 2)
  assert.ok(run.tools.some(tool => tool.name === 'Read' && !tool.isError))
  assert.equal(run.files[0].id, attachment.id)
  assert.match(run.content, /附件已成功传给模型/)
}

const realRuntimeOptions = { skip: process.platform !== 'darwin' || process.env.FANTASY_TEST_CCB_REAL !== '1', timeout: 60_000 }
test('prepared image reaches generic model as image_url through actual CCB Read and sandbox', realRuntimeOptions, t => runAttachment(t, { name: 'pixels.png', content: pngFixture() }))
test('prepared PDF extracted text reaches generic model through actual CCB Read and sandbox', realRuntimeOptions, t => runAttachment(t, { name: 'report.pdf', content: pdfFixture(), expectedText: 'Verified PDF total 42' }))
test('parallel actual image Reads preserve all media after all tool results', realRuntimeOptions, t => runAttachment(t, { name: 'pixels.png', content: pngFixture(), parallelReads: 2 }))
test('scanned PDF renders locally and reaches current model as image through actual CCB Read', realRuntimeOptions, t => runAttachment(t, { name: 'scan.pdf', content: scannedPdfFixture(), scanned: true }))
test('realistic large image crosses actual CCB gateway without counting base64 as text tokens', realRuntimeOptions, t => runAttachment(t, { name: 'large.png', content: pngFixture(768, 768, true), largeImage: true }))
