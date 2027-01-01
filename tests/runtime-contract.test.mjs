import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createGalleryRuntime } from '../examples/starlight/runtime.js'

// An alternative fixture should implement the same two deterministic prompts.
const factory = process.env.NEOHUB_RUNTIME_FIXTURE
  ? (await import(pathToFileURL(resolve(process.env.NEOHUB_RUNTIME_FIXTURE)))).createRuntime
  : createGalleryRuntime

async function task(t, prompt, abort = false) {
  const outputDir = await mkdtemp(join(tmpdir(), 'neohub-runtime-'))
  t.after(() => rm(outputDir, { recursive: true, force: true }))
  const runtime = await factory()
  assert.equal((await runtime.check()).available, true)
  const events = []
  const handle = await runtime.start({
    runId: randomUUID(), prompt, outputDir,
    async emit(type, data) {
      if (abort) throw new Error('event sink unavailable')
      events.push({ type, data })
    },
  })
  assert.equal(typeof handle.cancel, 'function')
  assert.equal(typeof handle.completion.then, 'function')
  return { handle, events, outputDir }
}

for (const [prompt, name, pattern] of [
  ['Gallery', 'starlight-gallery.html', /<details/],
  ['Open call', 'next-open-call.md', /Night journeys/],
]) {
  test('runtime streams and writes ' + name, async t => {
    const { handle, events, outputDir } = await task(t, prompt)
    const result = await handle.completion
    assert.ok(result.sessionId && result.content)
    assert.deepEqual(events.map(e => e.type), ['message.delta'])
    assert.equal(events[0].data.text, result.content)
    assert.deepEqual(await readdir(outputDir), [name])
    assert.match(await readFile(join(outputDir, name), 'utf8'), pattern)
  })
}

test('runtime cancellation stops the worker before publishing', async t => {
  const { handle, events, outputDir } = await task(t, 'Gallery')
  const rejected = assert.rejects(handle.completion, { name: 'AbortError' })
  await handle.cancel()
  await rejected
  assert.deepEqual(events, [])
  assert.deepEqual(await readdir(outputDir), [])
})

test('runtime propagates errors, leaving no artifact on rejected emit', async t => {
  const { handle, outputDir } = await task(t, 'Gallery', true)
  await assert.rejects(handle.completion, /event sink unavailable/)
  assert.deepEqual(await readdir(outputDir), [])
})
