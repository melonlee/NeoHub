import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { checkSandbox, createSandbox, isHostPath, isWorkspacePath, resolveExecutable } from './sandbox.js'
import { createPublicNetworkProxy, isPublicWebUrl } from './network-proxy.js'
import { commandRisk, permissionMode } from './permissions.js'

const TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'WebFetch', 'WebSearch']

const WEB_PROMPT = `Public Internet access is available through WebFetch and WebSearch; ignore any tool note that web search is US-only or unavailable. When the task needs live or external information, do not stop, refuse, or answer from memory, and do not ask the user to look it up. Use WebSearch, then find and call a public keyless HTTP API or open-data endpoint with WebFetch if search is empty, blocked, or not enough. Prefer official endpoints that need no account, API key, or login. Ask WebFetch for the exact fields you need. If one public endpoint fails, try another before saying the data is unavailable. If WebFetch cannot return those fields, request approval for one Bash call that fetches the same public URL. Never invent missing live values, hunt for keys, or call authenticated services.`
const PRIVATE_NETWORK_PROMPT = `Never access localhost, private networks, cloud metadata endpoints, or other internal hosts.`
const TOOL_NOTES_PROMPT = `Use the configured model and no external accounts. When calling Read, omit pages unless the file is a PDF and you need a real 1-indexed range such as "1-5"; never pass an empty pages value.`
// The desktop agent works on the user's own Mac; what it may do unasked follows the permission mode.
const DESKTOP_MODE_PROMPTS = {
  ask: 'The user approves each shell command, each edit outside the workspace and each Internet request before it runs: call the tool directly instead of asking in prose. If an action is denied, do not retry it; continue another way or explain what you need.',
  auto: 'Tools run without asking; the user approves only risky commands, such as deleting files, administrator rights, system changes, installing software, or pushing and publishing. If an action is denied, do not retry it; continue another way or explain what you need.',
  full: 'You have full access to this Mac and the network, and no action is approved one by one, so act carefully: change or delete the user\'s files only as the task requires and prefer reversible steps.',
}

export function buildAgentSystemPrompt({ outputDir, workspaceDir, skills = [], requestedSkills = [], desktop = null } = {}) {
  const skillPrompt = skills.length
    ? ` Available skills: ${skills.map(skill => `${skill.name}: ${skill.description}`).join('; ')}. These are the only skills available in this run. Ignore outdated skill catalogs in previous messages; do not call unlisted skills mentioned in prior history or skill instructions. Use Read, Write and Edit for local deliverables. Use the Skill tool to load applicable instructions before applying a skill; skill resources are read-only.${requestedSkills?.length ? ` The user explicitly selected these skills; invoke each through the Skill tool before completing the task: ${requestedSkills.join(', ')}.` : ''}`
    : ''
  const intro = "You are the task execution agent for NeoHub. Complete the user's task using the available tools, inspect results and correct errors."
  if (desktop) {
    const { home, mode } = desktop
    return `${intro} You are running on the user's own Mac. Their home folder is ${home}; their Desktop, Documents and Downloads are ${home}/Desktop, ${home}/Documents and ${home}/Downloads. Work on the user's files wherever the task points, using absolute paths. This conversation's workspace is ${workspaceDir}: keep scratch files there, save new deliverables in ${outputDir} unless the user names another place, and link to the files you create or change in your final answer. Never read credentials, keychains, SSH keys or .env files. Do not start background services or detached processes. ${DESKTOP_MODE_PROMPTS[mode]} ${WEB_PROMPT}${mode === 'full' ? '' : ` ${PRIVATE_NETWORK_PROMPT}`} ${TOOL_NOTES_PROMPT}${skillPrompt}`
  }
  return `${intro} Only access the current workspace. Save deliverables in ${outputDir}; link to those files in your final answer. Never read credentials, other users' data, or .env files. Ask permission before executing Bash. Do not start background services or detached processes. ${WEB_PROMPT} ${PRIVATE_NETWORK_PROMPT} ${TOOL_NOTES_PROMPT}${skillPrompt}`
}

export function createCcbRuntime({ command, args = [], sandboxMode = 'auto', runtimeReadPaths = [], maxTurns = 16, timeoutMs = 1800000, idleTimeoutMs = 300000, hostAccess = false } = {}) {
  return {
    async check() {
      const sandbox = await checkSandbox(sandboxMode)
      try {
        await resolveExecutable(command)
        if (args[0] && path.isAbsolute(args[0])) { try { await access(args[0]) } catch { throw new Error('CCB runtime 入口文件不存在，请重新运行 npm run agent:setup。') } }
        return { available: sandbox.available, sandbox, reason: sandbox.reason }
      }
      catch (error) { return { available: false, sandbox, reason: error.message } }
    },
    async start(context) {
      for (const key of ['workspaceDir', 'homeDir', 'configDir', 'tmpDir', 'outputDir']) await mkdir(context[key], { recursive: true, mode: 0o700 })
      const selectedSkills = context.skills || []
      const allowedTools = selectedSkills.length ? [...TOOLS, 'Skill'] : TOOLS
      const skillNames = new Set(selectedSkills.map(skill => skill.name))
      // Desktop only: the user's permission mode for this task. The website's agent has none.
      const mode = hostAccess ? permissionMode(context.permissionMode) : null
      const home = os.homedir()
      const system = buildAgentSystemPrompt({ ...context, desktop: mode ? { home, mode } : null })
      const settings = { disableAllHooks: true, poorMode: true, autoMemoryEnabled: false, promptSuggestionEnabled: false, webSearchAdapter: 'bing', webFetchAdapter: 'http', permissions: { ask: allowedTools, disableBypassPermissionsMode: 'disable' }, sandbox: { enabled: false, autoAllowBashIfSandboxed: false } }
      const cliArgs = [...args, '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default', '--tools', allowedTools.join(','), '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', context.skillsDir ? 'project' : '', '--settings', JSON.stringify(settings), '--model', context.model, '--max-turns', String(maxTurns), '--system-prompt', system]
      if (context.skillsDir) cliArgs.push('--add-dir', context.skillsDir)
      if (context.resumeSessionId) cliArgs.push('--resume', context.resumeSessionId)
      let networkProxy, sandbox
      try {
        // Full access reaches the network directly; every other agent only through the public-egress proxy.
        if (mode !== 'full') networkProxy = await createPublicNetworkProxy()
        sandbox = await createSandbox({ command, args: cliArgs, context, runtimeReadPaths, networkProxyPort: networkProxy?.port, mode: sandboxMode, hostAccess, fullAccess: mode === 'full' })
        const proxy = networkProxy ? {
          HTTP_PROXY: networkProxy.url, HTTPS_PROXY: networkProxy.url, ALL_PROXY: networkProxy.url,
          http_proxy: networkProxy.url, https_proxy: networkProxy.url, all_proxy: networkProxy.url,
          NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
        } : {}
        const env = {
          // On the desktop the agent's shell is the user's: the real home (so ~/Desktop is theirs) and Homebrew's tools.
          PATH: `${path.dirname(await resolveExecutable(command))}:${hostAccess ? '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:' : ''}/usr/bin:/bin:/usr/sbin:/sbin`, HOME: hostAccess ? home : context.homeDir, TMPDIR: context.tmpDir,
          XDG_CONFIG_HOME: context.configDir, XDG_CACHE_HOME: path.join(context.homeDir, '.cache'), CLAUDE_CONFIG_DIR: context.configDir,
          LANG: 'en_US.UTF-8', TERM: 'dumb', NO_COLOR: '1', SHELL: '/bin/bash',
          ...proxy, WEB_SEARCH_ADAPTER: 'bing',
          OPENAI_BASE_URL: context.gatewayUrl, OPENAI_API_KEY: context.gatewayToken, OPENAI_MODEL: context.model,
          CLAUDE_CODE_USE_OPENAI: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          // The host terminates immediately on result. CCB must flush the
          // transcript before emitting it so the next turn can resume reliably.
          CLAUDE_CODE_EAGER_FLUSH: '1', CLAUDE_CODE_DISABLE_POLICY_SKILLS: '1',
          // The reviewed CCB patch uses this same catalog for discovery and
          // invocation. Its bundled helpers are not platform-enabled skills.
          FANTASYAI_SKILL_CATALOG: JSON.stringify(selectedSkills.map(({ name, path: skillPath }) => ({ name, path: skillPath }))),
          CLAUDE_CODE_DISABLE_SESSION_DATA_UPLOAD: '1', CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
        }
        const child = spawn(sandbox.command, sandbox.args, { cwd: context.workspaceDir, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
        const closed = new Promise(resolve => child.once('close', resolve))
        const decoder = new StringDecoder('utf8')
        let resolveCompletion, rejectCompletion, stopped = false, result, modelFailure, streamText = '', buffer = '', stderr = '', sessionId = context.resumeSessionId
        let serial = Promise.resolve(), idleTimer, idleGeneration = 0
        const approvals = new Map(), tools = new Map(), messageBlocks = new Map()
        let currentMessageId, messageSequence = 0
        const completion = new Promise((resolve, reject) => { resolveCompletion = resolve; rejectCompletion = reject })
        const refreshIdleTimeout = () => {
          const generation = ++idleGeneration
          clearTimeout(idleTimer)
          if (stopped || approvals.size) return
          idleTimer = setTimeout(() => {
            serial = serial.then(() => {
              // Persistence can delay this callback behind fresh progress or
              // an approval. Clearing the timer cannot remove queued work.
              if (stopped || approvals.size || generation !== idleGeneration) return
              return finish(Object.assign(new Error('NeoHub 好一会儿没有进展，这次先停下了。可以重新发一次，或者把要求说得更具体。'), { code: 'AGENT_IDLE_TIMEOUT' }))
            }).catch(finish)
          }, idleTimeoutMs)
          idleTimer.unref?.()
        }
        const emit = (type, data) => {
          // Empty protocol frames are not progress. Long tool arguments are:
          // the model may still be producing an HTML file before Write runs.
          if ((['message.delta', 'thinking.delta', 'tool.input.delta'].includes(type) && data?.text)
            || ['tool.started', 'tool.completed', 'approval.resolved'].includes(type)) refreshIdleTimeout()
          return context.emit(type, data)
        }
        const blockFor = (messageId, index, type) => {
          if (!messageBlocks.has(messageId)) messageBlocks.set(messageId, new Map())
          const blocks = messageBlocks.get(messageId)
          if (!blocks.has(index)) blocks.set(index, { blockId: `${messageId}:${index}`, type, text: '', completed: false })
          const block = blocks.get(index)
          if (type) block.type = type
          return block
        }
        const emitText = async (block, text) => {
          if (typeof text !== 'string' || !text) return
          block.text += text
          if (block.type === 'text') streamText += text
          await emit(block.type === 'thinking' ? 'thinking.delta' : 'message.delta', { blockId: block.blockId, text })
        }
        const completeThinking = async block => {
          if (block?.type !== 'thinking' || block.completed || !block.text) return
          block.completed = true
          await emit('thinking.completed', { blockId: block.blockId })
        }
        const send = message => { if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n') }
        const terminate = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error } } }
        const finish = async error => {
          if (stopped) return
          stopped = true; clearTimeout(timer); clearTimeout(idleTimer); approvals.clear(); terminate()
          await closed
          await networkProxy?.close()
          // The Linux backend proxies the gateway through unix sockets in a
          // temporary directory; release them with the run, not at exit.
          await sandbox.cleanup?.()
          // The transcript is flushed eagerly, so a failed turn can still be
          // resumed by the host; carry its session id with the error.
          if (error) rejectCompletion(Object.assign(error instanceof Error ? error : new Error(String(error)), sessionId ? { sessionId } : {}))
          else resolveCompletion({ sessionId, content: streamText })
        }
        const permissionResponse = async (id, behavior, input, message) => {
          send({ type: 'control_response', response: { subtype: 'success', request_id: id, response: behavior === 'allow' ? { behavior, updatedInput: input } : { behavior: 'deny', message: message || 'The tool policy for NeoHub denied this action.' } } })
          await emit('approval.resolved', { id, behavior })
        }
        // A tool call is allowed, denied or put to the user. The website's agent stays in its workspace
        // and asks before every command; on the desktop the permission mode decides (see permissions.js).
        // `reason` tells the user why an approval is needed.
        const ALLOW = { behavior: 'allow' }, DENY = { behavior: 'deny' }
        const decide = async (tool, input = {}) => {
          if (tool === 'Skill') {
            const name = String(input.skill || '').trim().replace(/^\//, '')
            return skillNames.has(name) ? ALLOW : { behavior: 'deny', message: 'This skill is not enabled for this user.' }
          }
          if (mode === 'full') return ALLOW
          if (tool === 'WebFetch' || tool === 'WebSearch') {
            if (tool === 'WebFetch' && !isPublicWebUrl(input.url)) return { behavior: 'deny', message: 'Only public Internet destinations are allowed.' }
            return mode === 'ask' ? { behavior: 'ask', reason: 'network' } : ALLOW
          }
          if (tool === 'Bash') {
            if (mode !== 'auto') return { behavior: 'ask', ...(mode ? { reason: 'command' } : {}) }
            const reason = commandRisk(input.command)
            return reason ? { behavior: 'ask', reason } : ALLOW
          }
          const target = input.file_path ?? input.path ?? (['Glob', 'Grep'].includes(tool) ? '.' : null)
          if (target === null) return DENY
          if (await isWorkspacePath(target, context.workspaceDir)) return ALLOW
          if (!mode) return DENY
          // Desktop: edits anywhere in the user's home (asked first in ask mode), reads anywhere on the disk.
          if (tool === 'Write' || tool === 'Edit') {
            if (!await isHostPath(target, context.workspaceDir)) return DENY
            return mode === 'ask' ? { behavior: 'ask', reason: 'outside-write' } : ALLOW
          }
          return await isHostPath(target, context.workspaceDir, { anywhere: true }) ? ALLOW : DENY
        }
        const handleMessage = async message => {
          if (stopped) return
          if (message.session_id) sessionId = message.session_id
          if (message.type === 'control_request') {
            const request = message.request || {}, id = message.request_id
            if (request.subtype !== 'can_use_tool' || !allowedTools.includes(request.tool_name)) { await permissionResponse(id, 'deny', request.input, 'Tool is not enabled.'); return }
            const decision = await decide(request.tool_name, request.input || {})
            if (decision.behavior === 'ask') {
              approvals.set(id, request)
              refreshIdleTimeout()
              await emit('approval.required', { id, toolName: request.tool_name, input: request.input, ...(decision.reason ? { reason: decision.reason } : {}) })
            } else await permissionResponse(id, decision.behavior, request.input, decision.message)
          } else if (message.type === 'stream_event') {
            const event = message.event || {}
            if (event.type === 'message_start') currentMessageId = event.message?.id || `stream-message-${++messageSequence}`
            if (event.type?.startsWith('content_block_')) {
              currentMessageId ||= `stream-message-${++messageSequence}`
              const index = Number.isSafeInteger(event.index) ? event.index : 0
              const delta = event.delta || {}, content = event.content_block || {}
              const type = event.type === 'content_block_start' ? content.type : delta.type === 'text_delta' ? 'text' : delta.type === 'thinking_delta' ? 'thinking' : undefined
              const block = blockFor(currentMessageId, index, type)
              if (event.type === 'content_block_start') {
                if (content.type === 'tool_use' && content.id) {
                  block.toolId = content.id; block.name = content.name
                  await emit('tool.input.delta', { id: content.id, name: content.name, text: '' })
                } else if (content.type === 'text' || content.type === 'thinking') await emitText(block, content.text ?? content.thinking)
              } else if (event.type === 'content_block_delta') {
                if (delta.type === 'text_delta' || delta.type === 'thinking_delta') await emitText(block, delta.text ?? delta.thinking)
                if (delta.type === 'input_json_delta' && block.toolId && typeof delta.partial_json === 'string') await emit('tool.input.delta', { id: block.toolId, name: block.name, text: delta.partial_json })
              } else if (event.type === 'content_block_stop') await completeThinking(block)
            }
            if (event.type === 'message_stop') for (const block of messageBlocks.get(currentMessageId)?.values() || []) await completeThinking(block)
            if (event.usage) await emit('usage.updated', event.usage)
          } else if (message.type === 'assistant' && (message.error != null || message.isApiErrorMessage === true || message.api_error || message.apiError)) {
            // CCB's SDK serializes synthetic provider failures as assistant
            // messages with error metadata (an Error may become {}). They are
            // failures, not model prose; keep raw upstream text out of answers.
            // Wait for result so CCB can flush its transcript normally.
            modelFailure = Object.assign(new Error('AI 服务这次没有完整回应，请再试一次。'), { code: 'AGENT_MODEL_ERROR' })
          } else if (message.type === 'assistant') {
            const messageId = message.message?.id || `assistant-message-${++messageSequence}`
            for (const [index, block] of (message.message?.content || []).entries()) {
              if (block.type === 'text' || block.type === 'thinking') {
                const tracked = blockFor(messageId, index, block.type)
                const text = block.type === 'thinking' ? block.thinking : block.text
                // The final assistant message repeats streamed content. Only
                // append an unseen suffix; message_start alone is not proof that
                // a content block was actually delivered.
                if (typeof text === 'string' && text.startsWith(tracked.text)) await emitText(tracked, text.slice(tracked.text.length))
                await completeThinking(tracked)
              }
              if (block.type === 'tool_use' && !tools.has(block.id)) { tools.set(block.id, block.name); await emit('tool.started', { id: block.id, name: block.name, input: block.input }) }
            }
            if (message.message?.usage) await emit('usage.updated', message.message.usage)
          } else if (message.type === 'user') {
            for (const block of message.message?.content || []) if (block.type === 'tool_result') await emit('tool.completed', { id: block.tool_use_id, name: tools.get(block.tool_use_id) || 'tool', output: block.content, isError: Boolean(block.is_error) })
          } else if (message.type === 'result') {
            result = message
            const failed = Boolean(modelFailure || message.is_error || message.subtype !== 'success')
            if (!failed && !streamText && typeof message.result === 'string') await emitText(blockFor(`result-${++messageSequence}`, 0, 'text'), message.result)
            if (message.usage) await emit('usage.updated', message.usage)
            const detail = Array.isArray(message.errors) ? message.errors.filter(value => typeof value === 'string').join('; ').split(context.gatewayToken).join('[redacted]').slice(0, 1000) : ''
            await finish(modelFailure || (failed ? new Error(`Agent 执行未完成：${String(message.subtype || 'error')}${detail ? ` — ${detail}` : ''}`) : undefined))
          }
        }
        const enqueue = line => { serial = serial.then(async () => { let message; try { message = JSON.parse(line) } catch { throw new Error('Agent 返回了无效的 stream-json 协议。') } await handleMessage(message) }).catch(finish) }
        child.stdout.on('data', chunk => {
          buffer += decoder.write(chunk)
          if (buffer.length > 8 * 1024 * 1024) { void finish(new Error('Agent 输出超过协议缓冲上限。')); return }
          let index
          while ((index = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1); if (line) enqueue(line) }
        })
        child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000) })
        child.stdin.on('error', () => { /* close/error handles lifecycle */ })
        child.on('error', () => { void finish(new Error('无法启动 Agent worker。')) })
        child.on('close', () => {
          buffer += decoder.end()
          if (buffer.trim()) enqueue(buffer.trim())
          serial = serial.then(() => { if (!stopped) return finish(new Error(result ? 'Agent 未完成执行。' : `Agent worker 提前退出${stderr.includes('sandbox') ? '（沙箱限制）' : ''}。`)) }).catch(finish)
        })
        const timer = setTimeout(() => { serial = serial.then(() => finish(Object.assign(new Error('这次做得太久，已经超时停下。可以把任务拆小一点再试。'), { code: 'AGENT_RUN_TIMEOUT' }))).catch(finish) }, timeoutMs)
        timer.unref?.()
        refreshIdleTimeout()
        send({ type: 'user', uuid: randomUUID(), session_id: sessionId || '', message: { role: 'user', content: context.prompt }, parent_tool_use_id: null })
        return {
          completion,
          async cancel() { serial = serial.then(() => finish(Object.assign(new Error('任务已取消。'), { name: 'AbortError' }))).catch(finish); await serial },
          async respondApproval(id, behavior) {
            if (!['allow', 'deny'].includes(behavior)) throw new Error('无效的审批决定。')
            const response = serial.then(async () => { const request = approvals.get(id); if (!request || stopped) throw new Error('审批请求已失效。'); approvals.delete(id); await permissionResponse(id, behavior, request.input) })
            serial = response.catch(() => {})
            await response
          },
        }
      } catch (error) {
        await networkProxy?.close()
        await sandbox?.cleanup?.()
        throw error
      }
    },
  }
}
