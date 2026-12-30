import { randomUUID } from 'node:crypto'
import { httpError } from './http.js'
import { providerEndpoint } from './model-gateway.js'

/**
 * Drawing (画图): text-to-image and "改这里" edits through an OpenAI-compatible
 * Images API (gpt-image-2.5). The provider returns one picture per call as raw
 * base64; every picture gets an AIGC metadata record (GB 45438-2025) before it
 * is saved. Nothing is drawn on the picture itself.
 */

export const MAX_IMAGE_COUNT = 4
export const MAX_IMAGE_PROMPT = 2000
const MAX_REFERENCE_BYTES = 12 * 1024 * 1024

// Every edge a multiple of 16 and 0.65–8.3 megapixels, as gpt-image-2.5 requires.
// 标准 is about one megapixel at medium quality; 高清 is 2K at high quality (Pro).
export const IMAGE_SIZES = {
  '1:1': { standard: '1024x1024', hd: '2048x2048' },
  '3:4': { standard: '1008x1344', hd: '1536x2048' },
  '4:3': { standard: '1344x1008', hd: '2048x1536' },
  '9:16': { standard: '864x1536', hd: '1152x2048' },
  '16:9': { standard: '1536x864', hd: '2048x1152' },
}
const QUALITY = { standard: 'medium', hd: 'high' }

/** Style presets add a short phrase to the prompt; the picture follows the student's words first. */
export const IMAGE_STYLES = {
  none: '',
  illustration: '扁平插画风格，色块干净，线条简洁',
  watercolor: '水彩画风格，颜色柔和，有自然的晕染',
  anime: '日系动画插画风格，明亮清爽',
  photo: '写实摄影风格，自然光',
  clay: '3D 黏土风格，圆润可爱，柔和的光影',
  pixel: '像素艺术风格，清晰的像素块',
  sketch: '铅笔素描风格，黑白灰，有排线',
}

/** Checks and normalizes a drawing request: what to draw, at which size and how many. */
export function imageRequest(body = {}, { plan = 'free' } = {}) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) throw httpError(400, 'IMAGE_PROMPT_REQUIRED', '说说想画什么。')
  if (prompt.length > MAX_IMAGE_PROMPT) throw httpError(400, 'IMAGE_PROMPT_TOO_LONG', `描述太长了，请控制在 ${MAX_IMAGE_PROMPT} 字以内。`)
  const ratio = Object.hasOwn(IMAGE_SIZES, body.ratio) ? body.ratio : '1:1'
  const clarity = body.clarity === 'hd' ? 'hd' : 'standard'
  if (clarity === 'hd' && plan !== 'pro') throw httpError(402, 'IMAGE_HD_PRO', '高清是 Pro 权益，免费账号可以先用标准清晰度。')
  const count = Number.isInteger(body.count) ? body.count : 1
  if (count < 1 || count > MAX_IMAGE_COUNT) throw httpError(400, 'INVALID_IMAGE_COUNT', `一次可以画 1 到 ${MAX_IMAGE_COUNT} 张。`)
  const style = Object.hasOwn(IMAGE_STYLES, body.style) ? body.style : 'none'
  return {
    prompt, ratio, clarity, count, style,
    size: IMAGE_SIZES[ratio][clarity], quality: QUALITY[clarity],
    providerPrompt: IMAGE_STYLES[style] ? `${prompt}\n\n画面风格：${IMAGE_STYLES[style]}。` : prompt,
  }
}

/** A provider refusal or failure, said plainly; upstream details never reach the user. */
function providerError(status, body) {
  const code = String(body?.error?.code || body?.error?.type || '')
  const message = String(body?.error?.message || '')
  if (/moderation|safety|content_policy|blocked/i.test(`${code} ${message}`)) {
    return httpError(422, 'IMAGE_BLOCKED', '这张图没有画出来：描述里可能有不适合的内容，比如真实人物、暴力或成人内容。换个说法再试试。')
  }
  if (status === 401 || status === 403) return httpError(503, 'IMAGE_UNAVAILABLE', '画图服务暂时不可用，请稍后再试。')
  if (status === 429) return httpError(503, 'IMAGE_BUSY', '画图的人有点多，稍等一会儿再试。')
  return httpError(502, 'IMAGE_FAILED', '这张图没有画成，请再试一次。')
}

function decoded(body) {
  const item = Array.isArray(body?.data) ? body.data[0] : null
  const raw = typeof item?.b64_json === 'string' ? item.b64_json : ''
  const base64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length) throw httpError(502, 'IMAGE_FAILED', '这张图没有画成，请再试一次。')
  return bytes
}

/**
 * The upstream Images API (server side, holds the key). generate and edit each
 * draw one picture and resolve to { bytes, usage }.
 */
export function createImageProvider({ apiKey, baseUrl, timeoutMs = 360_000, proxy = '', fetchImpl = globalThis.fetch }) {
  // Local development only: some networks reach the provider's CDN at a few KB/s
  // unless they go through the machine's proxy. undici comes with the desktop
  // tooling (a dev dependency), so it is loaded only when a proxy is set.
  let proxied
  const transport = () => {
    if (!proxy) return fetchImpl
    proxied ||= import('undici').then(({ fetch, ProxyAgent }) => {
      const dispatcher = new ProxyAgent(proxy)
      return async (url, init) => {
        let { body, headers } = init
        if (body instanceof FormData) {
          // Serialize with the built-in fetch so the proxy client gets plain bytes and the boundary.
          const encoded = new Response(body)
          headers = { ...headers, 'Content-Type': encoded.headers.get('content-type') }
          body = Buffer.from(await encoded.arrayBuffer())
        }
        return fetch(url, { ...init, body, headers, dispatcher })
      }
    }, () => { throw httpError(503, 'IMAGE_UNAVAILABLE', 'IMAGE_PROXY 需要 undici（开发依赖），请先 npm install。') })
    return proxied
  }
  async function call(resource, init, signal) {
    if (!apiKey) throw httpError(503, 'IMAGE_UNAVAILABLE', '画图服务还没有配置好，请联系管理员。')
    const timeout = AbortSignal.timeout(timeoutMs)
    const timedOut = () => httpError(504, 'IMAGE_TIMEOUT', '画图超时了，请再试一次。高清图可以换成标准清晰度，会快一些。')
    const send = await transport()
    let response, body
    try {
      response = await send(providerEndpoint(baseUrl, resource), { ...init, headers: { ...init.headers, Authorization: `Bearer ${apiKey}` }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch (error) {
      if (signal?.aborted) throw error
      throw timeout.aborted ? timedOut() : httpError(502, 'IMAGE_UNREACHABLE', '连不上画图服务，请稍后再试。')
    }
    // The provider answers its headers at once and sends the picture when it is drawn,
    // so a slow network shows up here, while the body downloads.
    try { body = await response.json() } catch (error) {
      if (signal?.aborted) throw error
      if (timeout.aborted) throw timedOut()
      body = null
    }
    if (!response.ok) throw providerError(response.status, body)
    return { bytes: decoded(body), usage: body?.usage || null }
  }
  return {
    configured: Boolean(apiKey),
    generate({ model, prompt, size, quality, signal }) {
      return call('images/generations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // n is always 1 for these models; moderation stays at the provider's default strength.
        body: JSON.stringify({ model, prompt, size, quality, output_format: 'jpeg', output_compression: 92 }),
      }, signal)
    },
    edit({ model, prompt, size, quality, image, signal }) {
      const form = new FormData()
      for (const [key, value] of Object.entries({ model, prompt, size, quality, output_format: 'jpeg', output_compression: '92' })) form.append(key, value)
      form.append('image', new Blob([image.bytes], { type: image.type || 'image/jpeg' }), image.name || 'reference.jpg')
      return call('images/edits', { method: 'POST', body: form }, signal)
    },
  }
}

/**
 * The desktop's provider: the cloud draws (it holds the key and the monthly
 * allowance) and returns the picture; the desktop labels and keeps it locally.
 */
export function createCloudImageProvider({ url, token, timeoutMs = 400_000, fetchImpl = globalThis.fetch }) {
  async function call(payload, signal) {
    const timeout = AbortSignal.timeout(timeoutMs)
    let response, body
    try {
      response = await fetchImpl(new URL('/api/client/v1/images', url), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
        body: JSON.stringify(payload), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      body = await response.json().catch(() => null)
    } catch (error) {
      if (signal?.aborted) throw error
      throw httpError(502, 'CLOUD_UNREACHABLE', '连不上 NeoHub 的服务器，检查一下网络再试。')
    }
    if (!response.ok) throw httpError(response.status, body?.error?.code || 'IMAGE_FAILED', body?.error?.message || '这张图没有画成，请再试一次。')
    return { bytes: decoded(body), usage: body?.usage || null }
  }
  return {
    configured: true,
    generate: ({ prompt, size, quality, signal }) => call({ mode: 'generate', prompt, size, quality }, signal),
    edit: ({ prompt, size, quality, image, signal }) => call({ mode: 'edit', prompt, size, quality, image: { base64: image.bytes.toString('base64'), type: image.type, name: image.name } }, signal),
  }
}

/** Sizes the cloud accepts from a desktop, and which of them need Pro. */
export function clientImageSize(size, plan) {
  const entry = Object.values(IMAGE_SIZES).find(value => value.standard === size || value.hd === size)
  if (!entry) throw httpError(400, 'INVALID_IMAGE_SIZE', '不支持这个尺寸。')
  if (entry.hd === size && plan !== 'pro') throw httpError(402, 'IMAGE_HD_PRO', '高清是 Pro 权益，免费账号可以先用标准清晰度。')
  return { size, quality: entry.hd === size ? QUALITY.hd : QUALITY.standard }
}

/** A reference picture sent by a desktop for an edit. */
export function clientReference(value) {
  const base64 = typeof value?.base64 === 'string' ? value.base64 : ''
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length || bytes.length > MAX_REFERENCE_BYTES) throw httpError(400, 'INVALID_IMAGE_REFERENCE', '参考图无效或太大。')
  const type = ['image/jpeg', 'image/png', 'image/webp'].includes(value.type) ? value.type : 'image/jpeg'
  return { bytes, type, name: 'reference.' + type.split('/')[1] }
}

/** The AIGC implicit label: XMP carrying the TC260 record. */
function aigcXmp(produceId) {
  const record = JSON.stringify({ Label: '1', ContentProducer: 'NeoHub（FantasyAI Lab 出品）', ProduceID: produceId, ReservedCode1: '', ContentPropagator: '', PropagateID: '', ReservedCode2: '' })
  const escaped = record.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:TC260="http://www.tc260.org.cn/ns/AIGC/1.0/"><TC260:AIGC>${escaped}</TC260:AIGC></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
}

/** Inserts the XMP packet as an APP1 segment right after the JPEG's SOI marker. */
export function withJpegXmp(jpeg, produceId) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Not a JPEG')
  const payload = Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), Buffer.from(aigcXmp(produceId), 'utf8')])
  const header = Buffer.alloc(4)
  header.writeUInt16BE(0xffe1, 0)
  header.writeUInt16BE(payload.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), header, payload, jpeg.subarray(2)])
}

/** Adds the AIGC metadata record to a JPEG; other formats are kept as they are. */
export function labelImage(bytes, produceId = randomUUID()) {
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8
  return { bytes: jpeg ? withJpegXmp(bytes, produceId) : bytes, produceId }
}
