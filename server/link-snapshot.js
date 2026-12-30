import { lookup as dnsLookup } from 'node:dns'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isPublicAddress, isPublicWebUrl } from './agent/network-proxy.js'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_TEXT = 200_000
const MAX_REDIRECTS = 3
const TIMEOUT_MS = 10_000
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' }

const blocked = () => Object.assign(new Error('Only public web pages can be saved.'), { code: 'LINK_NOT_PUBLIC' })

/** DNS lookup that refuses loopback, private, link-local and metadata addresses, so redirects and rebinding cannot reach them. */
function publicLookup(hostname, options, callback) {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error)
    const usable = addresses.filter(entry => isPublicAddress(entry.address))
    if (!usable.length || usable.length !== addresses.length) return callback(blocked())
    if (options.all) callback(null, usable)
    else callback(null, usable[0].address, usable[0].family)
  })
}

function get(url, signal) {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = send(url, { method: 'GET', lookup: publicLookup, signal, headers: { 'User-Agent': 'NeoHub-LinkSnapshot/1.0', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'Accept-Encoding': 'identity' } }, res => {
      const status = res.statusCode || 0
      if (status >= 300 && status < 400 && res.headers.location) { res.resume(); resolve({ redirect: new URL(res.headers.location, url) }); return }
      if (status !== 200) { res.resume(); reject(Object.assign(new Error(`HTTP ${status}`), { code: 'LINK_FETCH_FAILED' })); return }
      const type = String(res.headers['content-type'] || '')
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)/i.test(type)) { res.resume(); reject(Object.assign(new Error('Not a web page'), { code: 'LINK_NOT_HTML' })); return }
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        // Keep the first 2 MB; a page that long has its text well before the end.
        if (size > MAX_BYTES) { res.destroy(); resolve({ type, body: Buffer.concat(chunks) }); return }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ type, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

const decodeEntities = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name) => {
  if (name[0] === '#') {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isInteger(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
  }
  return ENTITIES[name.toLowerCase()] ?? match
})

const attribute = (tag, name) => decodeEntities(tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))?.slice(2).find(value => value !== undefined) || '').trim()

/** Title, description and readable text of an HTML or plain-text page. Scripts, styles and markup are dropped. */
export function extractPage(raw, type = 'text/html') {
  if (/^text\/plain/i.test(type)) {
    const text = raw.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT)
    return { title: '', description: '', text }
  }
  const title = decodeEntities(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim()
  const metas = raw.match(/<meta\b[^>]*>/gi) || []
  const descriptionTag = metas.find(tag => /(name|property)\s*=\s*["'](description|og:description)["']/i.test(tag))
  const description = descriptionTag ? attribute(descriptionTag, 'content') : ''
  const main = raw.match(/<(main|article)\b[\s\S]*?<\/\1>/i)?.[0] || raw.match(/<body\b[\s\S]*<\/body>/i)?.[0] || raw
  const text = decodeEntities(main
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/pre|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+(?=- )/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT)
  return { title: title.slice(0, 200), description: description.slice(0, 400), text }
}

/**
 * Saves a copy of a public web page for a group's shelf: the group assistant
 * quotes it, and it keeps working after the original goes away.
 */
export async function fetchSnapshot(value, { signal = AbortSignal.timeout(TIMEOUT_MS), fetchPage = get } = {}) {
  let url = new URL(value)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isPublicWebUrl(url.href)) throw blocked()
    const result = await fetchPage(url, signal)
    if (result.redirect) { url = result.redirect; continue }
    const charset = result.type.match(/charset=([\w-]+)/i)?.[1]
    let raw
    try { raw = new TextDecoder(charset || 'utf-8').decode(result.body) } catch { raw = new TextDecoder('utf-8').decode(result.body) }
    return { url: url.href, ...extractPage(raw, result.type) }
  }
  throw Object.assign(new Error('Too many redirects'), { code: 'LINK_FETCH_FAILED' })
}
