import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { createHash } from 'node:crypto'

export const fingerprint = (value) => createHash('sha256').update(value).digest('hex')
export const revision = (row) => JSON.parse(row.meta_json).version || row.updated_at

export function fuse(keyword, semantic) {
  const hits = new Map()
  for (const [via, rows] of [
    ['keyword', keyword],
    ['semantic', semantic],
  ]) {
    const seen = new Set()
    for (const [rank, row] of rows.slice(0, 24).entries()) {
      if (seen.has(row.chunkId)) continue
      seen.add(row.chunkId)
      const hit = hits.get(row.chunkId)
      const weight = 1 / (60 + rank + 1)
      if (hit) {
        hit.via = 'hybrid'
        hit.weight += weight
      } else hits.set(row.chunkId, { ...row, via, weight })
    }
  }
  return [...hits.values()].sort((a, b) => b.weight - a.weight)
}

function normalize(values) {
  if (!Array.isArray(values) || !values.length || values.length > 8192 || !values.every(Number.isFinite))
    throw Error('invalid vector')
  const length = Math.hypot(...values)
  if (!length || !Number.isFinite(length)) throw Error('invalid norm')
  return values.map((x) => x / length)
}

// Compact little-endian float32 representation. Base64 keeps the SQLite
// import and MySQL worker transport identical across both databases.
export function encodeVector(values) {
  const bytes = Buffer.alloc(values.length * 4)
  for (let i=0; i<values.length; i++) bytes.writeFloatLE(values[i],4*i)
  return bytes.toString('base64')
}

export function createSearch({ db, config, statements, spend, usage, settings, closing, validJob }) {
  const chunks = db.prepare(
    'SELECT rowid AS chunkId, resource_id, content FROM lab_group_chunks WHERE group_id=? AND resource_id=? ORDER BY rowid',
  )
  const clear = db.prepare('DELETE FROM lab_vectors WHERE group_id=? AND resource_id=?')
  const write = db.prepare(
    'INSERT INTO lab_vectors(group_id,resource_id,version,model_id,part,fingerprint,embedding) VALUES (?,?,?,?,?,?,?)',
  )
  const page =
    db.prepare(`SELECT resource_id,part,version,fingerprint,embedding FROM lab_vectors WHERE group_id=? AND model_id=?
    AND (resource_id>? OR (resource_id=? AND part>?)) ORDER BY resource_id,part LIMIT 96`)
  const space = () => fingerprint(JSON.stringify([config.base, settings().model, 'chunks-v1-f32le']))
  async function embed(input, signal) {
    const { model } = settings()
    const id = space()
    spend()
    let data
    if (config.embed) data = await config.embed(input, signal)
    else {
      const response = await fetch(config.base.replace(/\/+$/, '') + '/embeddings', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'content-type': 'application/json',
          ...(config.key ? { Authorization: 'Bearer ' + config.key } : {}),
        },
        body: JSON.stringify({ input, model, encoding_format: 'float' }),
      })
      if (!response.ok) throw Error('embedding service')
      const result = await response.json()
      usage(result.usage?.total_tokens)
      data = result.data
        .sort((a, b) => a.index - b.index)
        .map((item, i) => {
          if (item.index !== undefined && item.index !== i) throw Error('embedding order')
          return item.embedding
        })
    }
    if (!Array.isArray(data) || data.length !== input.length || !settings().vectors || space() !== id)
      throw Error('embedding count')
    const vectors = data.map(normalize)
    const dimensions = vectors[0].length
    if (vectors.some((v) => v.length !== dimensions)) throw Error('embedding shape')
    const dimensionId = 'dimension-' + id
    db.prepare('INSERT OR IGNORE INTO lab_ai_settings(id,payload) VALUES (?,?)').run(
      dimensionId,
      String(dimensions),
    )
    if (
      Number(db.prepare('SELECT payload FROM lab_ai_settings WHERE id=?').get(dimensionId).payload) !== dimensions
    )
      throw Error('rebuild for new dimension')
    return vectors
  }
  const current = (group, id, rev) => {
    const row = statements.resource.get(id, group)
    return row && revision(row) === rev && statements.byId.get(group)?.status === 'active'
  }
  async function index(job, { version, modelId }) {
    const { group_id: group, source_id: id } = job
    const valid = () => validJob(job) && space() === modelId && current(group, id, version)
    if (!valid()) return
    const parts = chunks.all(group, id)
    // Checkpoint each batch. A daily cap smaller than a large document still makes progress.
    const saved = db
      .prepare(
        'SELECT part,fingerprint FROM lab_vectors WHERE group_id=? AND resource_id=? AND version=? AND model_id=? ORDER BY part',
      )
      .all(group, id, version, modelId)
    let offset = saved.length
    if (saved.some((s, i) => s.part !== i || !parts[i] || fingerprint(parts[i].content) !== s.fingerprint)) {
      clear.run(group, id)
      offset = 0
    }
    for (let i = offset; i < parts.length; i += 16) {
      if (!valid()) return
      const batch = parts.slice(i, i + 16).map((r) => r.content)
      const vectors = await embed(batch, AbortSignal.any([closing.signal, AbortSignal.timeout(30000)]))
      if (!valid()) return
      db.transaction(() =>
        vectors.forEach((v, k) =>
          write.run(group, id, version, modelId, i + k, fingerprint(batch[k]), encodeVector(v)),
        ),
      )()
    }
  }
  async function nearest(group, text, allowed) {
    if (!settings().vectors || !allowed()) return []
    const modelId = space()
    const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(4000)])
    let worker
    try {
      let [vector] = await embed([text], signal)
      worker = new Worker(new URL('./vector-worker.js', import.meta.url), { execArgv: [] })
      let last = { resource_id: '', part: -1 },
        best = []
      while (true) {
        if (!allowed() || space() !== modelId || !settings().vectors) return []
        const rows = page.all(group, modelId, last.resource_id, last.resource_id, last.part)
        if (!rows.length) break
        last = rows.at(-1)
        const wait = once(worker, 'message', { signal })
        worker.postMessage({ vector, rows, floor: settings().floor })
        ;[best] = await wait
        vector = null
        if (rows.length < 96) break
      }
      return allowed() && settings().vectors && space() === modelId ? best : []
    } catch {
      return []
    } finally {
      if (worker) await worker.terminate()
    }
  }
  function resolve(group, hits) {
    const cache = new Map()
    return hits.flatMap((hit) => {
      const id = hit.resource_id
      if (!cache.has(id))
        cache.set(id, { resource: statements.resource.get(id, group), parts: chunks.all(group, id) })
      const { resource, parts } = cache.get(id)
      const row = parts[hit.part]
      return resource && revision(resource) === hit.version && row && fingerprint(row.content) === hit.fingerprint
        ? [row]
        : []
    })
  }
  return { index, nearest, resolve, space, clear: (group, id) => clear.run(group, id) }
}
