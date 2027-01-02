import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib'
import { promisify } from 'node:util'
import { open, readFile, stat, realpath } from 'node:fs/promises'
import { constants, createReadStream } from 'node:fs'
import { dirname, join, resolve, relative, extname, sep, posix } from 'node:path'
import { json, readJson, httpError, validateLocalRequest } from './http.js'
import { createLocalIdentity } from './identity.js'
import { createRunStore, TERMINAL } from './run-store.js'
import { validateUploads, readArtifact, secureDirectory } from './files.js'
import { runFileOperation } from './file-operations.js'
import { createModelProvider, createModelGateway } from './model-gateway.js'
import { artifactPreview, isEditable, prepareArtifactPreview, resourceName } from './artifact-preview.js'
import { editedContent, parseRange, replaceFile, revisionOf, sendMedia } from './file-access.js'
import { isOfficeFile, officePreview, officePreviewAvailable } from './office-preview.js'
import { assetPath, localFileInfo, localFilePreview, saveLocalFile, sendAsset, toolFilePath } from './local-files.js'
import { createAttachmentService } from './attachments.js'
import { createLibrary, libraryPrompt } from './library.js'
import { createSkillService } from './skills.js'
import { openDatabase, releaseDatabase } from './database.js'
import { createTokenQuota, importLegacyWallets } from './token-quota.js'
import { createVoiceLab } from './voice-lab.js'
import { createClientApi } from './client-api.js'
import { createLabGroups } from './lab-groups.js'
import { createAnalytics } from './analytics.js'
import { createCloudProxy } from './cloud-proxy.js'
import { createDesktopVoice } from './desktop-voice.js'
import { createCloudImageProvider, createImageProvider } from './image-gen.js'
import { createImageTasks } from './image-tasks.js'
import { PERMISSION_MODES } from './agent/permissions.js'
import { errorMessage, languageFromAccept } from './error-text.js'

const identifier = /^[A-Za-z0-9_-]{1,128}$/
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' }
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt', '.xml', '.map'])
const STATIC_CACHE_LIMIT = 48
const COMPRESS_LIMIT = 4 * 1024 * 1024
// Anything larger than this is streamed instead of being buffered per request:
// the sign-up video alone is 15 MB, which must never be read into memory or
// hashed on every page load, and seeking requires range responses.
const STREAM_LIMIT = 4 * 1024 * 1024
const STATIC_CACHE_BYTES = 64 * 1024 * 1024
const compress = { br: promisify(brotliCompress), gzip: promisify(gzip) }

async function sendNegotiated(req, res, { headers, body, type, vary, robotsTag }) {
  const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`
  const responseHeaders = { ...headers, 'Content-Type': type, ETag: etag, Vary: vary }
  if (robotsTag) responseHeaders['X-Robots-Tag'] = robotsTag
  if (etagMatches(req.headers['if-none-match'], etag)) {
    res.writeHead(304, responseHeaders)
    res.end()
    return
  }
  let payload = body
  let encoding = ''
  if (body.length > 1024 && body.length <= COMPRESS_LIMIT) {
    const accept = req.headers['accept-encoding'] || ''
    if (/\bbr\b/.test(accept)) {
      encoding = 'br'
      payload = await compress.br(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length } })
    } else if (/\bgzip\b/.test(accept)) {
      encoding = 'gzip'
      payload = await compress.gzip(body, { level: 6 })
    }
  }
  if (encoding) responseHeaders['Content-Encoding'] = encoding
  responseHeaders['Content-Length'] = payload.length
  res.writeHead(200, responseHeaders)
  res.end(req.method === 'HEAD' ? undefined : payload)
}


// Hashed Vite bundles can be cached forever; every other asset revalidates so
// a deploy is visible immediately.
const immutableAsset = path => /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(path)

const etagMatches = (header, etag) => (header || '').split(',').some(value => value.trim() === etag)

/**
 * A syntactically invalid or unknown range is ignored (RFC 9110 permits a full
 * response); a well-formed but unsatisfiable range must answer 416 so a player
 * stops retrying the same offset.
 */
function redact(value, secrets) {
  const encoded = JSON.stringify(value)
  let clean = encoded
  for (const secret of secrets) if (secret) clean = clean.split(secret).join('[redacted]')
  return JSON.parse(clean)
}

// Transient provider failures that may hit after part of a reply was already
// streamed. The task resumes its own runtime session for these, at most twice.
const RESUMABLE_MODEL_FAILURES = new Set(['MODEL_RESPONSE_TIMEOUT', 'MODEL_STREAM_INCOMPLETE', 'MODEL_CONNECTION_FAILED', 'MODEL_SERVICE_BUSY', 'MODEL_STREAM_EMPTY'])
const MAX_TASK_RESUMES = 2
const RESUME_PROMPT = '上一条回复在生成过程中因模型服务中断而没有完成。请检查工作区的当前状态，从中断处继续完成原任务：已经成功完成的步骤不要重复，被中断的步骤重新执行。'

// The data directory holds fantasy.sqlite, so it must never sit inside a tree
// the static server or the Vite dev server publishes.
function assertPrivateDataDir(config) {
  const dataDir = resolve(config.dataDir)
  for (const published of ['dist', 'public', 'src']) {
    const root = resolve(config.root, published)
    if (dataDir === root || dataDir.startsWith(`${root}${sep}`)) throw new Error(`FANTASY_DATA_DIR must not be inside ${published}/`)
  }
}

export async function createApplication(config, { runtime: suppliedRuntime, provider: suppliedProvider, imageProvider: suppliedImageProvider, connectVoiceUpstream, linkSnapshot } = {}) {
  assertPrivateDataDir(config)
  const database = await openDatabase(config.dataDir, config.cloud?.url ? undefined : config.mysql)
  try {
    return await startApplication(config, database, { suppliedRuntime, suppliedProvider, suppliedImageProvider, connectVoiceUpstream, linkSnapshot })
  } catch (error) {
    releaseDatabase(config.dataDir)
    throw error
  }
}

async function startApplication(config, database, { suppliedRuntime, suppliedProvider, suppliedImageProvider, connectVoiceUpstream, linkSnapshot }) {
  const store = await createRunStore(config.dataDir, { db: database, workspaceRoot: config.workspaceRoot || null })
  const identity = await createLocalIdentity(config.dataDir, {
    db: database,
    secureCookies: Boolean(config.auth?.secureCookies),
    allowGuests: config.auth?.allowGuests !== false,
    trustProxy: Boolean(config.trustProxy),
    reservedEmails: config.auth?.reservedEmails || [],
    adminEmails: config.auth?.adminEmails || [],
  })
  const attachmentService = await createAttachmentService({ dataDir: config.dataDir })
  const skillService = await createSkillService(config.dataDir)
  const tokenQuota = createTokenQuota(database, { weeklyTokens: config.quota?.proWeeklyTokens, freeWeeklyTokens: config.quota?.freeWeeklyTokens, weeklyVoiceTokens: config.quota?.proWeeklyVoiceTokens, freeWeeklyImages: config.quota?.freeWeeklyImages, proMonthlyImages: config.quota?.proMonthlyImages })
  await importLegacyWallets(tokenQuota, database, config.dataDir)
  const voiceLab = createVoiceLab({ config, identity, tokenQuota, tasks: () => voiceTasks, connectUpstream: connectVoiceUpstream })
  // Desktop mode (config.cloud): models are reached through the cloud's client gateway with the
  // account's token, the allowance is kept in the cloud, and account routes are forwarded there.
  const desktop = config.cloud?.url ? config.cloud : null
  // The account token can change while the app runs (sign in, sign out); keep the current one here.
  let desktopToken = typeof desktop?.token === 'function' ? null : desktop?.token || ''
  const cloudToken = () => (typeof desktop?.token === 'function' ? desktop.token() : desktopToken) || ''
  // On the desktop the token changes with sign-in, so each call uses the current one.
  const cloudProvider = () => createModelProvider({ ...config.model, apiKey: cloudToken(), baseUrl: `${desktop.url.replace(/\/+$/, '')}/api/client/v1`, allowedModels: null })
  const provider = suppliedProvider || (desktop
    ? { models: (...args) => cloudProvider().models(...args), resolveModel: (...args) => cloudProvider().resolveModel(...args), completion: (...args) => cloudProvider().completion(...args) }
    : createModelProvider(config.model))
  const cloudProxy = desktop ? createCloudProxy({ url: desktop.url, token: cloudToken }) : null
  // Local files and folders join the library only on the desktop, where the agent can read them in place.
  const library = createLibrary({ db: database, dataDir: config.dataDir, store, desktop: Boolean(desktop) })
  // Drawing: the server holds the image key; a desktop draws through the cloud with the account token.
  const imageProvider = suppliedImageProvider || (desktop ? createCloudImageProvider({ url: desktop.url, token: cloudToken }) : createImageProvider(config.image || {}))

  // On the desktop each output also sits in the conversation's folder
  // (~/NeoHub/<date>-<id>/outputs/<task>/…). That copy is the one the user
  // opens in Finder and edits in the preview panel, so it is read first; the
  // archive answers once it has been moved or deleted.
  function artifactOriginal(run, artifact) {
    const workspace = store.workspace(run.userId, run.conversationId)
    return { ...workspace, path: join(workspace.dir, 'outputs', run.id, ...artifact.name.split('/')) }
  }
  async function artifactContent(run, id) {
    const artifact = run.artifacts.find(item => item.id === id)
    if (desktop && artifact) {
      const { dir, path } = artifactOriginal(run, artifact)
      try {
        await secureDirectory(dir, dirname(path), false)
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const info = await handle.stat()
          if (info.isFile() && info.size <= 20 * 1024 * 1024) return { artifact, content: await handle.readFile(), localPath: path }
        } finally { await handle.close() }
      } catch { /* not there any more: the archived copy */ }
    }
    return readArtifact(config.dataDir, run, id)
  }
  async function previewArtifact(run, { artifact, content, localPath }) {
    const url = `/api/runs/${run.id}/artifacts/${artifact.id}`
    let preview
    if (desktop && isOfficeFile(artifact.name) && officePreviewAvailable()) {
      const base = artifactPreview(artifact, content)
      // Without a rendering the panel still offers Quick Look and the local app.
      try { preview = { ...base, ...await officePreview({ name: artifact.name, content }) } } catch { preview = base }
    } else preview = await prepareArtifactPreview(artifact, content, run.artifacts, async id => (await artifactContent(run, id)).content)
    if (['video', 'audio'].includes(preview.kind)) preview.mediaUrl = `${url}?media=1`
    // A Markdown output's pictures are its sibling outputs.
    if (preview.kind === 'markdown') preview.assetUrl = `${url}?asset=`
    if (desktop) {
      if (localPath) preview.localPath = localPath
      if (isEditable(artifact.name) && !preview.truncated && TERMINAL.has(run.status)) Object.assign(preview, { editable: true, revision: revisionOf(content), editUrl: url })
    }
    return preview
  }
  // Desktop: an output edited in the preview panel goes back to the
  // conversation's folder, and the archive follows so every view agrees.
  async function saveArtifact(run, id, body) {
    const current = await artifactContent(run, id)
    const { artifact } = current
    if (!isEditable(artifact.name)) throw httpError(415, 'FILE_NOT_EDITABLE', '这种文件不能在这里编辑。')
    if (!TERMINAL.has(run.status) || store.active(run.userId, run.conversationId)) throw httpError(409, 'CONVERSATION_BUSY', '这个对话还有任务在进行，结束后再保存。')
    const content = editedContent(body, current.content)
    const { root, path } = artifactOriginal(run, artifact)
    await secureDirectory(root, dirname(path))
    await replaceFile(path, content)
    await replaceFile(join(config.dataDir, 'artifacts', run.userId, run.id, artifact.id), content, 0o600)
    store.artifactSaved(run.userId, run.id, artifact.id, content.length)
    library.artifactSaved(run.id, artifact.id, content.length)
    return { revision: revisionOf(content), size: content.length, savedAt: new Date().toISOString() }
  }
  const gateway = await createModelGateway({ provider, maxCalls: config.maxModelCalls, maxTokens: config.maxTokens, maxOutputTokens: config.maxOutputTokens })
  const clientApi = createClientApi({ identity, provider, gateway, tokenQuota, imageProvider, imageConfig: config.image })
  const runtime = suppliedRuntime || (await import('./agent/ccb-runtime.js')).createCcbRuntime(config.runtime)
  // On the desktop, groups live in the cloud and their routes are forwarded there (cloud-proxy.js).
  const labGroups = createLabGroups({ build: desktop ? null : runScheduledBuild, intelligence: desktop ? {} : config.intelligence, db: database, dataDir: config.dataDir, provider, tokenQuota, skills: skillService, model: config.labGroups?.model || '', seed: config.labGroupSeeds === true, ...(linkSnapshot ? { snapshot: linkSnapshot } : {}) })
  const analytics = createAnalytics(database, { identity, trustProxy: Boolean(config.trustProxy) })
  const active = new Map()
  const imageTasks = createImageTasks({ config, store, library, tokenQuota, provider: imageProvider, active, metered: !desktop })
  let creating = Promise.resolve()
  let shuttingDown = false
  // One encoded copy per build artifact: static responses then cost a memory
  // lookup instead of a read plus a compression pass per request.
  const staticCache = new Map()
  let staticCacheBytes = 0

  async function staticEntry(file, key) {
    const cached = staticCache.get(key)
    if (cached) {
      staticCache.delete(key)
      staticCache.set(key, cached)
      return cached
    }
    const content = await readFile(file)
    const extension = extname(file)
    const entry = {
      content, type: MIME[extension] || 'application/octet-stream',
      etag: `"${createHash('sha256').update(content).digest('base64url').slice(0, 27)}"`,
    }
    if (COMPRESSIBLE.has(extension) && content.length > 1024 && content.length <= COMPRESS_LIMIT) {
      entry.encodings = {
        br: await compress.br(content, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: content.length } }),
        gzip: await compress.gzip(content, { level: 6 }),
      }
    }
    entry.bytes = content.length + (entry.encodings ? entry.encodings.br.length + entry.encodings.gzip.length : 0)
    staticCache.set(key, entry)
    staticCacheBytes += entry.bytes
    // The cache is bounded by bytes as well as entries so a handful of large
    // assets cannot pin tens of megabytes of resident memory.
    while (staticCache.size > STATIC_CACHE_LIMIT || staticCacheBytes > STATIC_CACHE_BYTES) {
      const oldest = staticCache.keys().next().value
      if (oldest === key) break
      staticCacheBytes -= staticCache.get(oldest).bytes
      staticCache.delete(oldest)
    }
    return entry
  }

  function emit(run, token, type, data) {
    if (type === 'usage.updated' && data?.source !== 'modelcross') return Promise.resolve()
    return store.emit(run, type, redact(data || {}, [token, config.model.apiKey]))
  }

  async function finishRun(run, state, type, data) {
    if (state.token) {
      gateway.revoke(state.token)
      await gateway.drain(state.token)
    }
    // Cancellation can arrive while the final model request is draining. The
    // terminal decision is made only after the drain, so a late cancel cannot
    // be overwritten by a completed/failed event.
    const finalType = state.cancelRequested ? 'run.cancelled' : type
    return store.emit(run, finalType, finalType === 'run.cancelled' ? {} : data)
  }

  function execute(run, uploads, skillSnapshots = [], attachmentContext = '', libraryInput = { files: [], local: [] }, permissionMode) {
    const state = { handle: null, cancelRequested: false, token: null }
    active.set(run.id, state)
    state.done = (async () => {
      let session, paths, archiveAttempted = false
      const collectArtifacts = async (final = true) => {
        if (archiveAttempted || !session || !paths || state.cancelRequested) return
        if (final) archiveAttempted = true
        const artifacts = await runFileOperation('archive', { dataDir: config.dataDir, session, run, outputDir: paths.outputDir })
        for (const artifact of artifacts) {
          if (state.cancelRequested) return
          if (run.artifacts.some(file => file.id === artifact.id)) continue
          await store.emit(run, 'artifact.created', artifact)
          library.recordArtifact(run, artifact)
        }
      }
      try {
        session = await store.session(run.userId, run.conversationId)
        paths = await runFileOperation('prepare', { dataDir: config.dataDir, session, run, uploads, libraryFiles: libraryInput.files })
        const skillContext = await skillService.materialize({ ...session, runId: run.id }, skillSnapshots)
        if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
        await store.emit(run, 'run.started')
        if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
        state.token = gateway.issue({ runId: run.id, model: run.model, durationMs: config.runtime.timeoutMs + 10_000,
          onUsage: (data) => emit(run, state.token, 'usage.updated', data),
          onRequest: (type, data) => emit(run, state.token, type, data),
          onDiagnostic: (data) => emit(run, state.token, 'model.request.failed', data),
          // Exceeding both the weekly allowance and the bonus balance fails this
          // model call, which stops the conversation with TOKEN_QUOTA_EXCEEDED.
          // On the desktop the cloud charges each call; nothing is metered locally.
          ...(desktop ? {} : {
            onReserve: ({ amount }) => tokenQuota.reserve(run.userId, amount),
            onSettle: (reservation, measured) => tokenQuota.settle(reservation, measured.totalTokens),
            onRelease: (reservation) => tokenQuota.release(reservation),
          }),
        })
        const attachments = uploads.length ? `\n\nAttached files in your workspace:\n${uploads.map((file) => `- ${join(paths.inputDir, file.name)}`).join('\n')}` : ''
        const runtimeEmit = async (type, data) => {
          await emit(run, state.token, type, data)
          if (type === 'tool.completed' && !data?.isError && ['Write', 'Edit', 'Bash'].includes(data?.name)) {
            // Publish completed files while the final narration is streaming.
            // The same sandboxed archive helper protects every snapshot.
            try { await collectArtifacts(false) } catch { /* final archive reports persistent errors */ }
          }
        }
        let prompt = `${run.prompt}${attachments}${libraryPrompt(libraryInput, paths.inputDir)}${attachmentContext ? `\n\n${attachmentContext}` : ''}`
        let resumeSessionId = session.resumeSessionId
        let result
        // A model stream that breaks after output reached the worker cannot be
        // retried by the gateway. Resume the same runtime session instead: its
        // completed tool steps are kept and only the interrupted step is redone.
        for (let resume = 0; ; resume += 1) {
          state.handle = await runtime.start({
            runId: run.id, prompt, model: run.model, permissionMode,
            ...session, resumeSessionId, ...paths, ...skillContext, gatewayUrl: gateway.url, gatewayToken: state.token,
            emit: runtimeEmit,
          })
          if (state.cancelRequested) await state.handle.cancel()
          let failedWith
          try { result = await state.handle.completion } catch (error) { failedWith = error }
          if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
          // CCB can report success when the final message is a tool_result even
          // though the following model request failed. Preserve gateway truth.
          const modelFailure = gateway.failure(state.token)
          const sessionId = result?.sessionId || failedWith?.sessionId
          // Only a rejected runtime completion proves that the worker flushed
          // a resumable transcript. A successful-looking completion paired
          // with a gateway failure is the protocol-corruption case above; do
          // not restart it and risk replaying a completed tool invocation.
          if (failedWith && modelFailure && RESUMABLE_MODEL_FAILURES.has(modelFailure.code) && resume < MAX_TASK_RESUMES && sessionId && gateway.active(state.token)) {
            gateway.clearFailure(state.token)
            await emit(run, state.token, 'run.resuming', { attempt: resume + 1, maxAttempts: MAX_TASK_RESUMES, code: modelFailure.code })
            prompt = RESUME_PROMPT
            resumeSessionId = sessionId
            result = undefined
            continue
          }
          if (modelFailure) throw Object.assign(new Error(modelFailure.message), { code: modelFailure.code })
          if (failedWith) throw failedWith
          break
        }
        if (result?.sessionId) await store.saveSession(session, result.sessionId)
        if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
        // Selection is an execution requirement, not evidence of execution.
        // Validate this run's successful calls without replaying any tools.
        const loadedSkills = new Set(run.tools.filter(tool => tool.name === 'Skill' && tool.status === 'completed' && !tool.isError).map(tool => String(tool.input?.skill || '').trim().replace(/^\//, '')))
        const missingSkills = run.skills.filter(skill => !loadedSkills.has(skill.name)).map(skill => skill.name)
        if (missingSkills.length) throw Object.assign(new Error(`模型未成功调用所选 Skill：${missingSkills.join('、')}。本次任务未完成。`), { code: 'SELECTED_SKILL_NOT_EXECUTED' })
        await collectArtifacts()
        if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
        await finishRun(run, state, 'run.completed', { content: run.content || result?.content || '' })
      } catch (error) {
        if (state.cancelRequested || error.name === 'AbortError') await finishRun(run, state, 'run.cancelled')
        else {
          const failure = gateway.failure(state.token) || error
          // Final model narration may fail after a successful Write. Preserve
          // its deliverables without relabelling the task as completed.
          if (state.token) gateway.revoke(state.token)
          try {
            if (state.handle) { await state.handle.cancel(); await collectArtifacts() }
          } catch {
            // Archive/cleanup failure must not mask the original task failure.
          }
          if (state.cancelRequested) { await finishRun(run, state, 'run.cancelled'); return }
          await finishRun(run, state, 'run.failed', redact({ code: failure.code || 'AGENT_RUN_FAILED', message: String(failure.message || 'Agent task failed').slice(0, 1200) }, [state.token, config.model.apiKey]))
        }
      } finally {
        if (state.token) gateway.revoke(state.token)
        active.delete(run.id)
      }
    })()
    // Errors persisting terminal state must not become an unhandled rejection.
    state.done.catch((error) => { console.error('Task storage failed:', error.code || error.name) })
  }

  function sse(req, res, run, after) {
    if (!Number.isSafeInteger(after) || after < 0 || after > run.lastSeq) throw httpError(400, 'INVALID_CURSOR', 'Invalid event cursor')
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' })
    let last = after
    let closed = false
    const send = (event) => {
      if (closed || event.seq <= last) return
      last = event.seq
      res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
      // Bound a disconnected/slow consumer's socket buffer. It can reconnect
      // from its last persisted sequence without restarting the task.
      if (res.writableLength > 1024 * 1024) res.destroy()
      if (['run.completed', 'run.failed', 'run.cancelled'].includes(event.type)) res.end()
    }
    const unsubscribe = store.subscribe(run.id, send)
    const heartbeat = setInterval(() => { if (!closed) res.write(': heartbeat\n\n') }, 15_000)
    heartbeat.unref()
    const cleanup = () => { closed = true; clearInterval(heartbeat); unsubscribe() }
    res.once('close', cleanup)
    for (const event of run.events) send(event)
    if (TERMINAL.has(run.status) && !res.writableEnded) res.end()
    else if (!res.writableEnded) res.write(': connected\n\n')
  }

  /** Every way of starting an Agent task (the composer, lab-mode voice) passes the same gates. */
  async function assertCanStartRun(userId, conversationId) {
    if (shuttingDown) throw httpError(503, 'SHUTTING_DOWN', 'Server is stopping')
    if (store.active(userId, conversationId)) throw httpError(409, 'CONVERSATION_BUSY', 'Wait for this conversation’s current task to finish')
    const maxPerUser = Number.isInteger(config.maxConcurrentRunsPerUser) && config.maxConcurrentRunsPerUser >= 1 ? config.maxConcurrentRunsPerUser : 1
    if (store.activeCount(userId) >= maxPerUser) throw httpError(429, 'USER_RUN_CAPACITY', 'Wait for your current task to finish before starting another.')
    if (!desktop) tokenQuota.assertAvailable(userId)
    if (active.size >= config.maxConcurrentRuns) throw httpError(429, 'RUN_CAPACITY', 'Too many active tasks. Try again shortly.')
    const health = await runtime.check()
    if (!health.available) throw httpError(503, 'RUNTIME_UNAVAILABLE', health.reason || 'Run npm run agent:setup to prepare the Agent runtime')
  }

  // A new server workspace per occurrence. Never splice discussions, scraped
  // content, private files or prior sessions into an unattended tool request.
  async function runScheduledBuild(userId, occurrence, prompt, signal, authorize, progress) {
    if (desktop) throw httpError(403, 'LOCAL_CONFIRMATION_REQUIRED', 'Confirm on the Mac')
    const key = 'auto-' + occurrence
    const conversationId = randomUUID()
    const creation = creating.then(async () => {
      signal.throwIfAborted()
      authorize()
      if (store.idempotent(userId, key)) throw Error('Already dispatched')
      await assertCanStartRun(userId, conversationId)
      const model = await provider.resolveModel()
      const prepared = await attachmentService.resolveForRun(userId, conversationId, [])
      const skills = await skillService.resolveForRun(userId, [])
      signal.throwIfAborted()
      authorize()
      const run = await store.create({ userId, conversationId, prompt, model, files: [], skills: [], idempotencyKey:key, requestHash:null, origin:'build' })
      execute(run, prepared.uploads, skills, prepared.context)
      return run
    })
    creating = creation.catch(() => {})
    const run = await creation
    const stop = () => { voiceTasks.cancel(userId, run.id).catch(() => {}) }
    const update = () => progress({ conversationId, waiting:run.status==='waiting_approval' })
    const off = store.subscribe(run.id, event => {
      if (event.type==='approval.required' || event.type==='approval.resolved') update()
    })
    signal.addEventListener('abort', stop, { once:true })
    if (signal.aborted) stop()
    try {
      update()
      await active.get(run.id)?.done
      if (run.status !== 'completed') throw Error('Build incomplete')
      return { conversationId, files:run.artifacts.length }
    } finally {
      off()
      signal.removeEventListener('abort', stop)
    }
  }

  // Lab-mode voice: Agent tasks started by voice, and spoken turns kept as chat history.
  const voiceTasks = {
    async start(userId, conversationId, prompt) {
      const creation = creating.then(async () => {
        await assertCanStartRun(userId, conversationId)
        const model = await provider.resolveModel()
        const prepared = await attachmentService.resolveForRun(userId, conversationId, [])
        const skillSnapshots = await skillService.resolveForRun(userId, [])
        const run = await store.create({ userId, conversationId, prompt, model, files: prepared.files, skills: [], idempotencyKey: `voice-${randomUUID()}`, requestHash: null, origin: 'build' })
        // Voice cannot show approval cards and speech can be misheard, so a voice task on the
        // desktop acts on its own but still waits for risky commands (approved from the chat).
        execute(run, prepared.uploads, skillSnapshots, prepared.context, undefined, 'auto')
        return run
      })
      creating = creation.catch(() => {})
      return creation
    },
    async cancel(userId, runId) {
      const run = store.get(userId, runId)
      const state = active.get(run.id)
      if (state) {
        state.cancelRequested = true
        if (state.token) gateway.revoke(state.token)
        if (state.handle) await state.handle.cancel()
      }
      return run
    },
    get: (userId, runId) => store.get(userId, runId),
    subscribe: (runId, listener) => store.subscribe(runId, listener),
    /** Two spoken sentences about a finished task, charged to the weekly model allowance. */
    async summarize(userId, { prompt, content, files }) {
      tokenQuota.assertAvailable(userId)
      const reservation = tokenQuota.reserve(userId, 3000)
      let used = 0
      try {
        const body = {
          model: await provider.resolveModel(), stream: false, max_tokens: 300,
          messages: [
            { role: 'system', content: '你把 AI 助手完成任务后的回复改写成语音播报。用中文口语，最多两句话、不超过 70 个字，以“做好了”开头，说清楚做出了什么和一两个亮点。不要读文件路径、链接、代码、Markdown 符号或英文缩写拼读，不要提问。只输出播报内容。' },
            { role: 'user', content: `任务：${prompt.slice(0, 600)}\n产出文件：${files.join('、') || '无'}\n助手的回复：\n${content.slice(0, 4000)}` },
          ],
        }
        const response = await provider.completion(body, AbortSignal.timeout(12_000))
        if (!response.ok) return ''
        const data = await response.json()
        const usage = data.usage || {}
        used = (usage.prompt_tokens ?? usage.input_tokens ?? 0) + (usage.completion_tokens ?? usage.output_tokens ?? 0)
        const text = data.choices?.[0]?.message?.content ?? data.output_text ?? (data.output || []).flatMap(item => item.content || []).map(part => part.text || '').join('')
        return String(text || '').replace(/[#*_`>|[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
      } finally {
        tokenQuota.settle(reservation, Number.isSafeInteger(used) && used >= 0 ? used : 0)
      }
    },
    /** A finished spoken exchange, stored as a completed run so it shows up in the conversation. */
    async record(userId, conversationId, question, answer) {
      const run = await store.create({ userId, conversationId, prompt: question, model: 'seeduplex', files: [], idempotencyKey: `voice-${randomUUID()}`, requestHash: null })
      await store.emit(run, 'run.started')
      if (answer) await store.emit(run, 'message.delta', { blockId: 0, text: answer })
      await store.emit(run, 'run.completed', { content: answer })
      return run
    },
  }

  /**
   * Desktop sign-in, sign-up and sign-out. The cloud checks the password and
   * issues the account token; the local server keeps it for model calls and
   * account requests, opens a local session for the window, and tells the app
   * (desktop.onAuth) so it can keep the token in the keychain.
   */
  async function desktopAuth(req, res, url) {
    const cloudCall = async (path, body, token) => {
      const response = await fetch(`${desktop.url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept-Language': req.headers['accept-language'] || 'en', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body || {}) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Object.assign(httpError(response.status, data.error?.code || 'CLOUD_ERROR', data.error?.message || 'Request failed'), {})
      return data
    }
    const signIn = async (email, password) => {
      const { token, user } = await cloudCall('/api/client/login', { email, password })
      desktopToken = token
      identity.desktopSession(user, res)
      await desktop.onAuth?.({ token, user })
      return { user }
    }
    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      // Signed in only while the app holds an account token and a local session.
      if (!cloudToken() || identity.session(req, res).guest) { json(res, 200, {}); return true }
      return false // the cloud answers with the current plan
    }
    if (req.method !== 'POST') return false
    if (url.pathname === '/api/auth/login') {
      const body = await readJson(req, 4096)
      json(res, 200, await signIn(body.email, body.password))
      return true
    }
    if (url.pathname === '/api/auth/register') {
      const body = await readJson(req, 4096)
      await cloudCall('/api/auth/register', body)
      json(res, 201, await signIn(body.email, body.password))
      return true
    }
    if (url.pathname === '/api/auth/logout') {
      const token = cloudToken()
      if (token) await cloudCall('/api/auth/logout', {}, token).catch(() => {})
      desktopToken = ''
      identity.logout(req, res)
      await desktop.onAuth?.(null)
      json(res, 200, { ok: true })
      return true
    }
    return false
  }

  async function api(req, res, url) {
    if (desktop && url.pathname.startsWith('/api/auth/') && await desktopAuth(req, res, url)) return
    // A group's Skill installs into this Mac's own skills: the package comes from the cloud, the install happens here.
    const groupSkill = desktop && req.method === 'POST' && url.pathname.match(/^\/api\/groups\/([a-z0-9-]{3,32})\/resources\/([A-Za-z0-9_-]{1,64})\/install$/)
    if (groupSkill) {
      const { userId } = identity.session(req, res)
      let response
      try {
        response = await fetch(`${desktop.url.replace(/\/+$/, '')}/api/groups/${groupSkill[1]}/resources/${groupSkill[2]}/package`, { headers: { Authorization: `Bearer ${cloudToken()}`, Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) })
      } catch { throw httpError(502, 'CLOUD_UNREACHABLE', 'NeoHub could not be reached. Check your connection.') }
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw httpError(response.status, data.error?.code || 'SKILL_PACKAGE_FAILED', data.error?.message || '没能下载这个 Skill。')
      json(res, 201, { skill: await skillService.install(userId, { files: data.files }) })
      return
    }
    if (cloudProxy && await cloudProxy.route(req, res, url.pathname, url.search)) return
    if (url.pathname === '/api/health' && req.method === 'GET') {
      const health = await runtime.check()
      json(res, 200, { mode: 'local', runtime: health, activeRuns: active.size })
      return
    }
    if (url.pathname.startsWith('/api/auth/')) {
      if (url.pathname === '/api/auth/me' && req.method === 'GET') { json(res, 200, { user: identity.current(req), ...(config.demo ? { demo:true } : {}) }); return }
      if (req.method !== 'POST') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
      if (url.pathname === '/api/auth/invite-requests') { json(res, 202, identity.requestInvite(req, await readJson(req, 1024))); return }
      // Roomier than an invite request: the form carries a 2,000 character introduction.
      if (url.pathname === '/api/auth/register') { json(res, 201, await identity.register(req, res, await readJson(req, 4096))); return }
      if (url.pathname === '/api/auth/login') { json(res, 200, await identity.login(req, res, await readJson(req, 4096))); return }
      if (url.pathname === '/api/auth/logout') { json(res, 200, identity.logout(req, res)); return }
      throw httpError(404, 'NOT_FOUND', 'Not found')
    }
    if (url.pathname.startsWith('/api/admin/')) {
      const admin = identity.requireAdmin(req)
      // requireAdmin only says "this account works here"; each section states the
      // capability it needs, so an operator cannot reach the rest of the console.
      const needs = capability => identity.requireCapability(admin, capability)
      if (url.pathname === '/api/admin/invite-requests') {
        if (req.method !== 'GET') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
        needs('inviteRequests')
        json(res, 200, identity.inviteRequests.list({ q: url.searchParams.get('q') || '', status: url.searchParams.get('status') || 'all', page: url.searchParams.get('page') || 1, limit: url.searchParams.get('limit') || 25 }))
        return
      }
      const inviteRequest = url.pathname.match(/^\/api\/admin\/invite-requests\/([A-Za-z0-9_-]{1,128})$/)
      if (inviteRequest) {
        if (req.method !== 'PATCH') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
        needs('inviteRequests')
        json(res, 200, { request: identity.inviteRequests.update(inviteRequest[1], await readJson(req, 8192), admin.userId) })
        return
      }
      if (url.pathname === '/api/admin/users' && req.method === 'GET') {
        needs('users')
        const page = identity.listUsers({ q: url.searchParams.get('q') || '', page: url.searchParams.get('page') || 1, limit: url.searchParams.get('limit') || 25 })
        json(res, 200, { ...page, users: page.users.map(user => ({ ...user, usage: tokenQuota.usage(user.id) })) })
        return
      }
      const adminUser = url.pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{1,128})$/)
      if (adminUser && req.method === 'PATCH') {
        const body = await readJson(req, 4096)
        if (body.status === undefined && body.plan === undefined && body.weeklyTokenLimit === undefined && body.role === undefined) throw httpError(400, 'NOTHING_TO_UPDATE', '没有要修改的字段。')
        // Handing out roles is its own capability: an operator must not be able
        // to promote anyone, least of all itself.
        if (body.role !== undefined) needs('roles')
        if (body.status !== undefined || body.plan !== undefined || body.weeklyTokenLimit !== undefined) needs('users')
        const afterStatus = body.status === undefined ? undefined : identity.setUserStatus(adminUser[1], body.status, admin.userId)
        // The plan is applied before any limit change so the usage sent back reflects the new tier.
        const afterPlan = body.plan === undefined ? undefined : identity.setUserPlan(adminUser[1], body.plan, admin.userId)
        const afterRole = body.role === undefined ? undefined : identity.setUserRole(adminUser[1], body.role, admin.userId)
        const user = afterRole || afterPlan || afterStatus
        const usage = body.weeklyTokenLimit === undefined ? (afterPlan ? tokenQuota.usage(adminUser[1]) : undefined) : tokenQuota.setWeeklyLimit(adminUser[1], body.weeklyTokenLimit)
        json(res, 200, { ...(user ? { user } : {}), ...(usage ? { usage } : {}) })
        return
      }
      if (url.pathname === '/api/admin/invites') {
        needs('invites')
        if (req.method === 'GET') {
          json(res, 200, identity.invites.list({ status: url.searchParams.get('status') || 'all', page: url.searchParams.get('page') || 1, limit: url.searchParams.get('limit') || 25 }))
          return
        }
        if (req.method === 'POST') {
          const body = await readJson(req, 1024)
          json(res, 201, { invites: identity.invites.generate({ count: body.count, plan: body.plan ?? 'free', createdBy: admin.userId }) })
          return
        }
        throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
      }
      if (url.pathname === '/api/admin/lab-groups' || url.pathname.startsWith('/api/admin/lab-groups/')) { needs('groups'); await labGroups.adminRoute(req, res, url, json, admin); return }
      if (url.pathname === '/api/admin/analytics' && req.method === 'GET') { needs('analytics'); json(res, 200, analytics.dashboard({ days: url.searchParams.get('days') })); return }
      const adminInvite = url.pathname.match(/^\/api\/admin\/invites\/([A-Z0-9-]{1,32})$/)
      if (adminInvite && req.method === 'DELETE') { needs('invites'); json(res, 200, { invite: identity.invites.revoke(adminInvite[1]) }); return }
      throw httpError(404, 'NOT_FOUND', 'Not found')
    }
    // The desktop client signs in and calls models with its own bearer token.
    if (await clientApi.route(req, res, url, json)) return
    // Interest groups: public groups show a preview without an account; everything else checks it.
    if (await labGroups.route(req, res, url, json, identity)) return
    // Usage events from the website and the apps; the desktop's local server keeps none (the app reports to the cloud itself).
    if (!desktop && await analytics.route(req, res, url)) return
    const sessionIdentity = identity.session(req, res)
    const { userId } = sessionIdentity
    // The catalog reaches the upstream provider, so it stays behind a session.
    if (url.pathname === '/api/models' && req.method === 'GET') { json(res, 200, { ...(await provider.models()), contextWindow: config.contextWindow || 200_000 }); return }
    if (url.pathname === '/api/account' && req.method === 'GET') { json(res, 200, await identity.account(userId, sessionIdentity.sessionId)); return }
    if (url.pathname === '/api/account' && req.method === 'POST') { json(res, 200, { account: await identity.updateAccount(userId, await readJson(req, 4096)) }); return }
    if (url.pathname === '/api/account/usage' && req.method === 'GET') { json(res, 200, tokenQuota.usage(userId)); return }
    if (url.pathname === '/api/account/ledger' && req.method === 'GET') { json(res, 200, { ledger: tokenQuota.ledger(userId) }); return }
    if (await attachmentService.route(req, res, url, userId)) return
    if (await library.route(req, res, url, userId)) return
    if (await skillService.route(req, res, url, userId)) return
    if (url.pathname === '/api/conversations' && req.method === 'GET') {
      json(res, 200, store.listConversations(userId, { limit: url.searchParams.get('limit') ?? undefined, before: url.searchParams.get('before') ?? undefined }))
      return
    }
    const conversationMatch = url.pathname.match(/^\/api\/conversations\/([^/]{1,256})(?:\/(runs))?$/)
    if (conversationMatch) {
      const conversationId = decodeURIComponent(conversationMatch[1])
      if (!identifier.test(conversationId)) throw httpError(400, 'INVALID_CONVERSATION', 'Invalid conversation ID')
      if (conversationMatch[2] === 'runs') {
        if (req.method !== 'GET') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
        const page = store.listPage(userId, { conversationId, limit: url.searchParams.get('limit') ?? undefined, before: url.searchParams.get('before') ?? undefined })
        json(res, 200, { runs: page.runs.map(store.public), nextCursor: page.nextCursor })
        return
      }
      if (req.method === 'PATCH') { json(res, 200, { conversation: store.renameConversation(userId, conversationId, (await readJson(req, 4096)).title) }); return }
      if (req.method === 'DELETE') {
        // A running task owns the workspace; it must be cancelled first.
        json(res, 200, store.deleteConversation(userId, conversationId))
        return
      }
      throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
    }
    if (url.pathname === '/api/runs' && req.method === 'GET') { json(res, 200, { runs: store.list(userId).map(store.public) }); return }
    if (url.pathname === '/api/runs' && req.method === 'POST') {
      const body = await readJson(req)
      const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : (body.attachmentIds?.length || body.files?.length || body.libraryItemIds?.length) ? '请分析所附文件。' : ''
      const conversationId = body.conversationId
      const key = body.idempotencyKey || req.headers['idempotency-key']
      if (!prompt || prompt.length > 100_000) throw httpError(400, 'INVALID_PROMPT', 'Provide a task of 1–100000 characters')
      if (typeof conversationId !== 'string' || !identifier.test(conversationId)) throw httpError(400, 'INVALID_CONVERSATION', 'Invalid conversation ID')
      if (typeof key !== 'string' || !identifier.test(key)) throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Provide a unique task request ID')
      if (body.retryOf !== undefined && (typeof body.retryOf !== 'string' || !/^[a-f0-9-]{36}$/.test(body.retryOf))) throw httpError(400, 'INVALID_RETRY_SOURCE', 'Invalid source task for retry')
      const uploads = validateUploads(body.files)
      // Desktop only: how much the agent may do on this Mac without asking (see agent/permissions.js).
      if (body.permissionMode !== undefined && !(desktop && PERMISSION_MODES.includes(body.permissionMode))) throw httpError(400, 'INVALID_PERMISSION_MODE', 'Choose a permission mode of ask, auto or full')
      if (uploads.length && body.attachmentIds?.length) throw httpError(400, 'MIXED_ATTACHMENTS', 'Use prepared attachments or inline uploads in a single request')
      if (body.retryOf && (uploads.length || body.attachmentIds?.length || body.libraryItemIds?.length)) throw httpError(400, 'MIXED_RETRY_ATTACHMENTS', 'A retry reuses its original attachments; do not include other attachments')
      const requestHash = createHash('sha256').update(JSON.stringify({ conversationId, prompt, model: body.model || '', files: body.files || [], attachmentIds: body.attachmentIds || [], skillIds: body.skillIds || [], ...(body.libraryItemIds?.length ? { libraryItemIds: body.libraryItemIds } : {}), ...(body.retryOf ? { retryOf: body.retryOf } : {}), ...(body.permissionMode ? { permissionMode: body.permissionMode } : {}) })).digest('hex')
      // Serialize creation only, not execution: duplicate requests cannot race
      // past idempotency or the one-writer-per-workspace check.
      const creation = creating.then(async () => {
        if (shuttingDown) throw httpError(503, 'SHUTTING_DOWN', 'Server is stopping')
        const existing = store.idempotent(userId, key)
        if (existing) {
          if (existing.requestHash !== requestHash) throw httpError(409, 'IDEMPOTENCY_CONFLICT', 'This request ID belongs to another task')
          return existing
        }
        await assertCanStartRun(userId, conversationId)
        const model = await provider.resolveModel(body.model)
        let taskUploads = uploads
        let prepared, libraryIds = body.libraryItemIds
        if (body.retryOf) {
          const source = store.get(userId, body.retryOf)
          libraryIds = (source.library || []).map(item => item.id)
          if (source.conversationId !== conversationId) throw httpError(409, 'RETRY_CONVERSATION_MISMATCH', 'Retry the task in its original conversation')
          if (!TERMINAL.has(source.status)) throw httpError(409, 'RETRY_SOURCE_ACTIVE', 'Wait for the source task to finish before retrying')
          const sourceFiles = source.files || []
          const sourceIds = sourceFiles.filter(file => file.id).map(file => file.id)
          if (sourceIds.length && sourceIds.length !== sourceFiles.length) throw httpError(409, 'RETRY_ATTACHMENT_MISMATCH', 'The original attachments cannot be restored; upload them again')
          prepared = await attachmentService.resolveForRun(userId, conversationId, sourceIds)
          if (sourceFiles.length && !sourceIds.length) {
            try {
              const session = await store.session(userId, conversationId)
              taskUploads = validateUploads(await runFileOperation('read-uploads', { dataDir: config.dataDir, session, run: source }))
            } catch {
              throw httpError(409, 'RETRY_ATTACHMENTS_UNAVAILABLE', '原任务附件已缺失、发生变化或无法安全读取，请重新上传后执行。')
            }
          }
        } else prepared = await attachmentService.resolveForRun(userId, conversationId, body.attachmentIds || [])
        const skillSnapshots = await skillService.resolveForRun(userId, body.skillIds || [])
        const libraryInput = await library.resolveForRun(userId, libraryIds)
        const run = await store.create({ userId, conversationId, prompt, model, files: taskUploads.length ? taskUploads.map(({ name, size }) => ({ name, size })) : prepared.files, retryOf: body.retryOf,
          skills: skillSnapshots.filter(skill => skill.requested).map(({ id, name, description }) => ({ id, name, description })),
          library: libraryInput.refs, idempotencyKey: key, requestHash })
        execute(run, taskUploads.length ? taskUploads : prepared.uploads, skillSnapshots, prepared.context, libraryInput, body.permissionMode)
        return run
      })
      creating = creation.catch(() => {})
      json(res, 201, store.public(await creation))
      return
    }
    // 画图: a drawing request becomes a run in the conversation (server/image-tasks.js).
    if (url.pathname === '/api/images' && req.method === 'POST') {
      const body = await readJson(req, 64 * 1024)
      const conversationId = body.conversationId
      const key = body.idempotencyKey || req.headers['idempotency-key']
      if (typeof conversationId !== 'string' || !identifier.test(conversationId)) throw httpError(400, 'INVALID_CONVERSATION', 'Invalid conversation ID')
      if (typeof key !== 'string' || !identifier.test(key)) throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Provide a unique task request ID')
      const requestHash = createHash('sha256').update(JSON.stringify({ image: true, conversationId, prompt: body.prompt, ratio: body.ratio, clarity: body.clarity, count: body.count, style: body.style, reference: body.reference || null })).digest('hex')
      const creation = creating.then(async () => {
        const existing = store.idempotent(userId, key)
        if (existing) {
          if (existing.requestHash !== requestHash) throw httpError(409, 'IDEMPOTENCY_CONFLICT', 'This request ID belongs to another task')
          return existing
        }
        if (shuttingDown) throw httpError(503, 'SHUTTING_DOWN', 'Server is stopping')
        if (store.active(userId, conversationId)) throw httpError(409, 'CONVERSATION_BUSY', 'Wait for this conversation’s current task to finish')
        if (store.activeCount(userId) >= Math.max(1, config.maxConcurrentRunsPerUser || 1)) throw httpError(429, 'USER_RUN_CAPACITY', 'Wait for your current task to finish before starting another.')
        if (active.size >= config.maxConcurrentRuns) throw httpError(429, 'RUN_CAPACITY', 'Too many active tasks. Try again shortly.')
        return imageTasks.start(userId, conversationId, body, { idempotencyKey: key, requestHash })
      })
      creating = creation.catch(() => {})
      json(res, 201, store.public(await creation))
      return
    }
    const match = url.pathname.match(/^\/api\/runs\/([a-f0-9-]{36})(?:\/(events|cancel|approvals|artifacts|files)(?:\/([^/]+))?)?$/)
    if (!match) throw httpError(404, 'NOT_FOUND', 'Not found')
    const [, id, action, itemId] = match
    const run = store.get(userId, id)
    if (!action && req.method === 'GET') { json(res, 200, store.public(run)); return }
    if (action === 'events' && req.method === 'GET') { sse(req, res, run, Number(url.searchParams.get('after') || req.headers['last-event-id'] || 0)); return }
    if (action === 'cancel' && req.method === 'POST') {
      const state = active.get(run.id)
      if (state) {
        state.cancelRequested = true
        if (state.token) gateway.revoke(state.token)
        if (state.handle) await state.handle.cancel()
      }
      json(res, 202, { id: run.id, status: TERMINAL.has(run.status) ? run.status : 'cancelling' })
      return
    }
    if (action === 'approvals' && itemId && req.method === 'POST') {
      const { behavior } = await readJson(req, 4096)
      if (!['allow', 'deny'].includes(behavior)) throw httpError(400, 'INVALID_APPROVAL', 'Choose allow or deny')
      const state = active.get(run.id)
      if (!state?.handle || !run.approvals.some((approval) => approval.id === itemId)) throw httpError(409, 'APPROVAL_EXPIRED', 'This action is no longer awaiting approval')
      await state.handle.respondApproval(itemId, behavior)
      json(res, 200, { id: itemId, behavior })
      return
    }
    if (action === 'artifacts' && itemId && req.method === 'PUT') {
      if (!desktop) throw httpError(404, 'NOT_FOUND', 'Not found')
      json(res, 200, await saveArtifact(run, itemId, await readJson(req, 3 * 1024 * 1024)))
      return
    }
    if (action === 'artifacts' && itemId && req.method === 'GET' && url.searchParams.has('asset')) {
      // A picture a Markdown output names by relative path: another output of the same task.
      const from = run.artifacts.find(item => item.id === itemId)
      const name = from && resourceName(url.searchParams.get('asset'), from.name)
      const asset = name && run.artifacts.find(item => item.name === name)
      if (!asset) throw httpError(404, 'ARTIFACT_NOT_FOUND', 'File not found')
      await sendAsset(req, res, { name, content: (await artifactContent(run, asset.id)).content })
      return
    }
    if (action === 'artifacts' && itemId && req.method === 'GET') {
      const file = await artifactContent(run, itemId)
      const { artifact, content } = file
      if (url.searchParams.get('media') === '1') { await sendMedia(req, res, { name: artifact.name, content }); return }
      if (url.searchParams.get('preview') === '1') { json(res, 200, await previewArtifact(run, file)); return }
      const filename = artifact.name.split('/').at(-1)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': content.length,
        'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Cache-Control': 'private, no-store',
      })
      res.end(content)
      return
    }
    // Desktop: a file on this Mac one of the task's file tools read or changed, named by that tool call.
    if (action === 'files' && itemId) {
      if (!desktop) throw httpError(404, 'NOT_FOUND', 'Not found')
      const path = toolFilePath(run, itemId)
      const fileUrl = `/api/runs/${run.id}/files/${itemId}`
      if (req.method === 'PUT') {
        if (!TERMINAL.has(run.status) || store.active(run.userId, run.conversationId)) throw httpError(409, 'CONVERSATION_BUSY', '这个对话还有任务在进行，结束后再保存。')
        json(res, 200, await saveLocalFile(path, await readJson(req, 3 * 1024 * 1024)))
        return
      }
      if (req.method === 'GET' && url.searchParams.get('media') === '1') { await localFileInfo(path); await sendMedia(req, res, { name: path, path }); return }
      if (req.method === 'GET' && url.searchParams.has('asset')) {
        const asset = assetPath(path, url.searchParams.get('asset'))
        if (!asset) throw httpError(404, 'FILE_NOT_FOUND', '这个文件已被移动或删除。')
        await sendAsset(req, res, { name: asset, path: asset })
        return
      }
      if (req.method === 'GET' && url.searchParams.get('preview') === '1') { json(res, 200, await localFilePreview({ id: itemId, path, url: fileUrl, editable: TERMINAL.has(run.status) })); return }
    }
    throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      const decodedPath = posix.normalize(decodeURIComponent(url.pathname))
      const publicDocument = !decodedPath.startsWith('/api/') && !url.pathname.startsWith('/api/')
      validateLocalRequest(req, config.allowedOrigins || [], { publicDocument, allowedHosts: config.allowedHosts || [] })
      if (url.pathname.startsWith('/api/')) { await api(req, res, url); return }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed')
      const exhibit = /^\/showcase\/([a-z0-9-]+)\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/.exec(decodedPath)
      if (exhibit && !desktop) {
        const work = labGroups.showcase(...exhibit.slice(1))
        if (!work) throw httpError(404,'NOT_FOUND','Not found')
        const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
        res.writeHead(200, {
          'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex',
        })
        res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>${escape(work.name)} · NeoHub</title>
          <style>body{max-width:720px;margin:8vh auto;padding:0 6vw;background:#fff8e9;color:#1c1b19;font:17px/1.7 system-ui;overflow-wrap:anywhere}pre{white-space:pre-wrap;font:inherit}small{color:#1546af}</style>
          <small>NeoHub · v${work.version}</small><h1>${escape(work.name)}</h1><pre>${escape(work.body)}</pre>`)
        return
      }
      const dist = resolve(config.root, 'dist')
      let path = resolve(dist, `.${decodedPath}`)
      if (path !== dist && !path.startsWith(`${dist}${sep}`)) throw httpError(404, 'NOT_FOUND', 'Not found')
      let info
      try {
        info = await stat(path)
        if (info.isDirectory()) {
          path = join(path, 'index.html')
          info = await stat(path)
        }
        if (!info.isFile()) throw new Error('Not a file')
      }
      catch {
        if (!/^\/(?:new|chat|library|login|signup|(?:admin|groups)(?:\/[^/]+)?)?\/?$/.test(decodedPath)) throw httpError(404, 'NOT_FOUND', 'Not found')
        path = join(dist, 'index.html')
        info = undefined
      }
      const actual = await realpath(path).catch(() => { throw httpError(404, 'BUILD_REQUIRED', 'Frontend not built. Use npm run dev or npm run build.') })
      if (relative(dist, actual).startsWith('..')) throw httpError(404, 'NOT_FOUND', 'Not found')
      const stamp = info || await stat(actual)
      const cacheControl = immutableAsset(decodedPath) ? 'public, max-age=31536000, immutable' : 'no-cache'
      const shared = {
        'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cache-Control': cacheControl, 'Last-Modified': stamp.mtime.toUTCString(),
      }
      if (stamp.size > STREAM_LIMIT || extname(actual) === '.mp4') {
        // Identity is derived from the build output instead of the bytes: a
        // large file must not be read or hashed to answer a revalidation.
        const etag = `"${createHash('sha256').update(`${actual}:${stamp.mtimeMs}:${stamp.size}`).digest('base64url').slice(0, 27)}"`
        const headers = { ...shared, 'Content-Type': MIME[extname(actual)] || 'application/octet-stream', ETag: etag, 'Accept-Ranges': 'bytes' }
        if (etagMatches(req.headers['if-none-match'], etag)) { res.writeHead(304, headers); res.end(); return }
        const range = parseRange(req.headers.range, stamp.size, req.headers['if-range'], etag)
        if (range === 'unsatisfiable') { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stamp.size}` }); res.end(); return }
        const start = range ? range.start : 0
        const end = range ? range.end : stamp.size - 1
        res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stamp.size}` } : {}) })
        if (req.method === 'HEAD') { res.end(); return }
        const body = createReadStream(actual, { start, end })
        res.on('close', () => body.destroy())
        body.on('error', () => res.destroy())
        body.pipe(res)
        return
      }
      const entry = await staticEntry(actual, `${actual}:${stamp.mtimeMs}:${stamp.size}`)
      if (relative(dist, actual) === 'index.html') {
        let html = entry.content.toString('utf8')
        // The desktop app's pages know they are in the app, and where the website is.
        if (desktop) html = html.replace('<head>', `<head><meta name="fantasy-desktop" content="${encodeURI(desktop.url)}">`)
        await sendNegotiated(req, res, {
          headers: shared,
          body: Buffer.from(html),
          type: entry.type,
          vary: 'Accept-Encoding',
          robotsTag: 'noindex, nofollow',
        })
        return
      }
      const headers = {
        ...shared, 'Content-Type': entry.type, ETag: entry.etag, Vary: 'Accept-Encoding',
      }
      if (etagMatches(req.headers['if-none-match'], entry.etag)) {
        res.writeHead(304, headers)
        res.end()
        return
      }
      const accept = req.headers['accept-encoding'] || ''
      const encoding = entry.encodings ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '') : ''
      const body = encoding ? entry.encodings[encoding] : entry.content
      if (encoding) headers['Content-Encoding'] = encoding
      res.writeHead(200, { ...headers, 'Content-Length': body.length })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (error) {
      // Clients only see a generic message for unexpected failures; keep the cause in the server log.
      if (!error.status) console.error(`[${new Date().toISOString()}] ${req.method} ${String(req.url).split('?')[0]}`, error)
      // Messages follow the browser: English text for any browser not set to Chinese.
      json(res, error.status || 500, { error: { code: error.code || 'INTERNAL_ERROR', message: error.status ? errorMessage(error, languageFromAccept(req.headers['accept-language'])) : 'The server could not complete this request' } })
    }
  })
  server.headersTimeout = 15_000
  // WebSocket upgrades: only the lab-mode voice socket is served.
  // On the desktop, Build voice is relayed to the cloud and its tasks run here.
  const desktopVoice = desktop ? createDesktopVoice({ identity, cloudUrl: desktop.url, token: cloudToken, tasks: () => voiceTasks, publicRun: run => (run ? store.public(run) : null) }) : null
  server.on('upgrade', (req, socket, head) => { if (!(desktopVoice || voiceLab).handleUpgrade(req, socket, head)) socket.destroy() })
  server.requestTimeout = 60_000
  return {
    server, store, gateway,
    /** Desktop mode: a local session for the signed-in cloud account (see identity.desktopSession). */
    desktopSession: (account) => identity.desktopSession(account),
    async listen(port = config.port) {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, config.host, resolve) })
      return `http://${config.host}:${server.address().port}`
    },
    async close() {
      shuttingDown = true
      await creating
      for (const state of active.values()) {
        state.cancelRequested = true
        if (state.token) gateway.revoke(state.token)
        await state.handle?.cancel()
      }
      await Promise.allSettled([...active.values()].map((state) => state.done))
      await store.flush()
      await attachmentService.flush()
      await skillService.flush()
      await labGroups.close()
      await gateway.close()
      await voiceLab.close()
      await desktopVoice?.close()
      server.closeAllConnections()
      if (server.listening) await new Promise((resolve) => server.close(resolve))
      // Keep the shared connection open through the final store flush.
      await identity.close()
      await store.close()
      releaseDatabase(config.dataDir)
    },
  }
}
