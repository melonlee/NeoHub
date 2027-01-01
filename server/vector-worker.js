import { parentPort } from 'node:worker_threads'

// Inputs are unit vectors. Keep only the best 24 across all pages.
let query, best
parentPort.on('message', ({ vector, rows, floor }) => {
  if (vector) {
    query = vector
    best = []
  }
  for (const { embedding, ...info } of rows) {
    const v = Buffer.from(embedding, 'base64')
    if (v.length !== query.length * 4) continue
    let score = 0
    for (let i = 0; i < query.length; i++) score += query[i] * v.readFloatLE(i*4)
    if (score >= floor) best.push({ ...info, score })
  }
  best.sort((a, b) => b.score - a.score)
  best.length = Math.min(best.length, 24)
  parentPort.postMessage(best)
})
