import test from 'node:test'
import assert from 'node:assert/strict'
import { uploadFiles } from '../src/lib/attachmentClient.js'

const file = { name: 'notes.txt', size: 4, type: 'text/plain', arrayBuffer: async () => new TextEncoder().encode('test').buffer }

test('attachment client reports upload/parsing/ready and sends reusable IDs', async t => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  const statuses = [], calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    return Response.json(options.method === 'POST' ? { attachments: [{ id: 'attachment-id', name: file.name, status: 'parsing' }] } : { id: 'attachment-id', name: file.name, status: 'ready', previewUrl: '/preview' })
  }
  const result = await uploadFiles([file], { pollInterval: 1, onUpdate: items => statuses.push(items.map(item => item.status)) })
  assert.deepEqual(statuses, [['uploading'], ['parsing'], ['ready']])
  assert.equal(result[0].id, 'attachment-id')
  assert.equal(JSON.parse(calls[0].options.body).files[0].contentBase64, 'dGVzdA==')
  assert.equal(calls[0].options.credentials, 'same-origin')
})

test('attachment client retains server parse errors on individual cards', async t => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  let latest
  globalThis.fetch = async (url, options) => Response.json(options.method === 'POST' ? { attachments: [{ id: 'attachment-id', name: file.name, status: 'parsing' }] } : { id: 'attachment-id', name: file.name, status: 'failed', error: '损坏' })
  await assert.rejects(uploadFiles([file], { pollInterval: 1, onUpdate: items => { latest = items } }), /损坏/)
  assert.equal(latest[0].status, 'failed')
  assert.equal(latest[0].error, '损坏')
})

test('attachment client abort stops polling and never marks cancellation as a parse failure', async t => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  const controller = new AbortController()
  let requests = 0
  globalThis.fetch = async () => { requests++; return Response.json({ attachments: [{ id: 'attachment-id', name: file.name, status: 'parsing' }] }) }
  await assert.rejects(uploadFiles([file], { signal: controller.signal, onUpdate: items => { if (items[0].status === 'parsing') controller.abort() } }), error => error.name === 'AbortError')
  assert.equal(requests, 1)
})

test('scanned PDF preparation retains page image metadata and honest truncation warning', async t => {
  const oldFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = oldFetch })
  const expected = { id: 'scan-id', name: 'scan.pdf', kind: 'pdf', status: 'ready', representation: 'images', truncated: true, warning: '另有 1 页未转换', pageImages: [{ name: '__attachment_scan_page_1.png', page: 1, width: 400, height: 400 }], downloadUrl: '/api/attachments/scan-id/content' }
  globalThis.fetch = async (url, options) => Response.json(options.method === 'POST' ? { attachments: [{ id: expected.id, name: expected.name, status: 'parsing' }] } : expected)
  const [result] = await uploadFiles([{ ...file, name: 'scan.pdf' }], { pollInterval: 1 })
  assert.deepEqual(result, expected)
})
