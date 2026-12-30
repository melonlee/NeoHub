import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runFileOperation } from './file-operations.js'
import { readArtifact } from './files.js'
import { httpError } from './http.js'
import { imageRequest, labelImage } from './image-gen.js'

const IMAGE_NAME = /\.(?:jpe?g|png|webp)$/i
// Only our own errors carry a message meant for the user.
const userMessage = error => (error?.status && error.code ? error.message : '这张图没有画成，请再试一次。')
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

/** A file name from the start of the prompt, safe on every system. */
function baseName(prompt) {
  const stem = prompt.replace(/[\s\\/:*?"<>|.#%&{}$!'@+`=]+/g, '').slice(0, 16)
  return stem || '画图'
}

/**
 * Drawing tasks (画图 in the composer). Each request becomes a run in the
 * conversation, like an agent task, so the chat, the file preview and the
 * library show the pictures with no special path: the pictures are written to
 * the run's output folder and archived as its artifacts.
 *
 * The web server holds pictures against the account's monthly allowance before
 * drawing and counts only the ones drawn. The desktop draws through the cloud,
 * which keeps that allowance (client-api.js), so it holds nothing locally.
 */
export function createImageTasks({ config, store, library, tokenQuota, provider, active, metered = true }) {
  async function reference(userId, value) {
    if (!value) return null
    if (typeof value.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.runId) || typeof value.artifactId !== 'string') throw httpError(400, 'INVALID_IMAGE_REFERENCE', '要修改的图片无效。')
    const source = store.get(userId, value.runId)
    const { artifact, content } = await readArtifact(config.dataDir, source, value.artifactId)
    if (!IMAGE_NAME.test(artifact.name)) throw httpError(400, 'INVALID_IMAGE_REFERENCE', '只能在图片上修改。')
    const extension = artifact.name.split('.').at(-1).toLowerCase()
    return { run: source, artifact, bytes: content, type: MIME[extension], name: artifact.name.split('/').at(-1) }
  }

  function execute(run, request, source, hold) {
    const controller = new AbortController()
    const state = { cancelRequested: false, token: null, handle: { cancel: async () => controller.abort() } }
    active.set(run.id, state)
    state.done = (async () => {
      let drawn = 0
      try {
        const session = await store.session(run.userId, run.conversationId)
        const paths = await runFileOperation('prepare', { dataDir: config.dataDir, session, run, uploads: [] })
        await store.emit(run, 'run.started')
        const draw = () => source
          ? provider.edit({ model: config.image.editModel, prompt: request.providerPrompt, size: request.size, quality: request.quality, image: source, signal: controller.signal })
          : provider.generate({ model: config.image.model, prompt: request.providerPrompt, size: request.size, quality: request.quality, signal: controller.signal })
        const results = await Promise.allSettled(Array.from({ length: request.count }, (_, index) => draw().then(result => labelImage(result.bytes, `${run.id}-${index + 1}`))))
        const pictures = results.filter(result => result.status === 'fulfilled').map(result => result.value)
        drawn = pictures.length
        const base = baseName(request.prompt)
        // Pictures already drawn are kept even if the task was stopped: they were paid for.
        for (const [index, picture] of pictures.entries()) {
          await writeFile(join(paths.outputDir, `${base}-AI生成${pictures.length > 1 ? `-${index + 1}` : ''}.jpg`), picture.bytes, { flag: 'wx', mode: 0o600 })
        }
        if (pictures.length) {
          const artifacts = await runFileOperation('archive', { dataDir: config.dataDir, session, run, outputDir: paths.outputDir })
          for (const artifact of artifacts) {
            await store.emit(run, 'artifact.created', artifact)
            library.recordArtifact(run, artifact)
          }
        }
        if (state.cancelRequested) { await store.emit(run, 'run.cancelled'); return }
        const failure = results.find(result => result.status === 'rejected')?.reason
        if (!pictures.length) throw failure || new Error('No picture')
        const content = failure
          ? `画好了 ${pictures.length} 张，还有 ${request.count - pictures.length} 张没画成：${userMessage(failure)}`
          : source ? '按你说的改好了。' : `画好了${pictures.length > 1 ? ` ${pictures.length} 张` : ''}。`
        await store.emit(run, 'message.delta', { blockId: 0, text: content })
        await store.emit(run, 'run.completed', { content })
      } catch (error) {
        if (state.cancelRequested || error.name === 'AbortError') await store.emit(run, 'run.cancelled')
        else await store.emit(run, 'run.failed', { code: error.code || 'IMAGE_FAILED', message: userMessage(error) })
      } finally {
        if (hold) tokenQuota.settleImages(hold, drawn)
        active.delete(run.id)
      }
    })()
    state.done.catch(error => { console.error('Image task storage failed:', error.code || error.name) })
  }

  return {
    /** Starts a drawing run; the caller has already checked the conversation can take a task. */
    async start(userId, conversationId, body, { idempotencyKey, requestHash }) {
      if (!provider.configured) throw httpError(503, 'IMAGE_UNAVAILABLE', '画图服务还没有配置好，请联系管理员。')
      // The desktop has no plan of its own; the cloud refuses 高清 for free accounts.
      const plan = metered ? tokenQuota.images(userId).plan : 'pro'
      const request = imageRequest(body, { plan })
      const source = await reference(userId, body.reference)
      if (source && !body.ratio && source.run.image?.ratio) Object.assign(request, imageRequest({ ...body, ratio: source.run.image.ratio }, { plan }))
      const hold = metered ? tokenQuota.reserveImages(userId, request.count) : null
      try {
        const run = await store.create({
          userId, conversationId, prompt: request.prompt, model: source ? config.image.editModel : config.image.model, files: [], idempotencyKey, requestHash, origin: 'image',
          image: { ratio: request.ratio, clarity: request.clarity, count: request.count, style: request.style, size: request.size,
            ...(source ? { reference: { runId: source.run.id, artifactId: source.artifact.id, name: source.name } } : {}) },
        })
        execute(run, request, source, hold)
        return run
      } catch (error) {
        if (hold) tokenQuota.settleImages(hold, 0)
        throw error
      }
    },
  }
}
