const MAX_BUFFER = 2 * 1024 * 1024
const MAX_TOOL_BUFFER = 64 * 1024

// Some models fill every optional tool field. Read.pages is PDF-only; a blank
// string is not a page range. Drop it before a held call reaches CCB. A call
// already streamed after thinking is left intact; the runtime treats blank
// pages as omitted as well.
function normalizeToolArguments(name, raw) {
  if (name !== 'Read') return raw
  let args
  try { args = JSON.parse(raw) } catch { return raw }
  if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(args, 'pages')) return raw
  if (args.pages != null && (typeof args.pages !== 'string' || args.pages.trim())) return raw
  const { pages, ...rest } = args
  return JSON.stringify(rest)
}

function rewriteBufferedToolArguments(text, choices) {
  const replacements = new Map()
  for (const [choiceIndex, choice] of choices) {
    for (const [toolIndex, tool] of choice.tools) {
      const next = normalizeToolArguments(tool.name, tool.arguments)
      if (next !== tool.arguments) replacements.set(`${choiceIndex}:${toolIndex}`, next)
    }
  }
  if (!replacements.size) return text
  const emitted = new Set()
  return text.split(/(\r\n\r\n|\n\n|\r\r)/).map(frame => {
    if (!frame.includes('data:')) return frame
    const newline = frame.includes('\r\n') ? '\r\n' : '\n'
    return frame.split(/\r\n|\n|\r/).map(line => {
      if (!(line === 'data' || line.startsWith('data:'))) return line
      const data = line.slice(5).replace(/^ /, '')
      if (!data || data === '[DONE]') return line
      let payload
      try { payload = JSON.parse(data) } catch { return line }
      if (!Array.isArray(payload?.choices)) return line
      let changed = false
      for (const [position, choice] of payload.choices.entries()) {
        const calls = choice?.delta?.tool_calls
        if (!Array.isArray(calls)) continue
        for (const tool of calls) {
          const key = `${choice?.index ?? position}:${tool?.index}`
          if (!replacements.has(key) || tool?.function?.arguments == null) continue
          tool.function.arguments = emitted.has(key) ? '' : replacements.get(key)
          emitted.add(key)
          changed = true
        }
      }
      return changed ? `data: ${JSON.stringify(payload)}` : line
    }).join(newline)
  }).join('')
}

// Do not expose provider payloads in diagnostics: responses can contain prompts,
// reasoning, credentials or tool arguments.
export async function* relayModelStream(upstream, { onUsage, onComplete, atomicToolNames = [] } = {}) {
  const contentType = upstream.headers.get('content-type') || 'application/json'
  const state = { contentType, frameCount: 0, finishReason: null, hasContent: false, hasTools: false }
  const choices = new Map()
  let pending = '', terminal = false, forwarded = false, done = false, completing = false
  let hasReasoning = false
  // Keep small, tool-only responses private until validated. A broken argument
  // stream can then retry the same model request without exposing half a call
  // to the worker. Text, thinking and long file writes remain live streams.
  const holdToolResponse = () => state.hasTools && !state.hasContent && !hasReasoning
    && pending.length <= MAX_TOOL_BUFFER
    && [...choices.values()].every(choice => [...choice.tools.values()].every(tool =>
      atomicToolNames.some(name => name.startsWith(tool.name))))
  const fail = (code, message, kind) => {
    const error = new Error(message)
    error.code = code
    error.status = 502
    error.diagnostics = { ...state, kind }
    // Keep internal retry/accounting signals available without expanding the
    // public diagnostic shape or exposing hidden reasoning to the worker.
    Object.defineProperties(error.diagnostics, {
      hasReasoning: { value: hasReasoning, enumerable: false },
      forwarded: { value: forwarded, enumerable: false },
    })
    return error
  }
  const invalid = () => fail('MODEL_STREAM_INVALID', '模型服务返回了无法识别的响应，请重试。', 'invalid')
  const inspectPayload = (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalid()
    if (payload.error) throw fail('MODEL_STREAM_ERROR', '模型服务在生成过程中返回错误，请稍后重试。', 'upstream_error')
    if (!Array.isArray(payload.choices)) throw invalid()
    if (payload.usage) onUsage?.(payload.usage)
    let semantic = false
    for (const [position, choice] of payload.choices.entries()) {
      const index = choice?.index ?? position
      if (!choice || !Number.isSafeInteger(index) || index < 0) throw invalid()
      let entry = choices.get(index)
      if (!entry) { entry = { finished: false, tools: new Map() }; choices.set(index, entry) }
      const delta = choice.delta ?? {}
      if (!delta || typeof delta !== 'object' || Array.isArray(delta)) throw invalid()
      if (delta.role != null && delta.role !== 'assistant') throw invalid()
      if (entry.finished && Object.keys(delta).some((key) => key !== 'role' && delta[key] != null && delta[key] !== '')) throw invalid()
      if (delta.refusal != null && delta.refusal !== '') throw fail('MODEL_STREAM_REFUSAL', '模型拒绝了本次请求，请调整任务内容。', 'refusal')
      for (const field of ['content']) {
        if (delta[field] != null && typeof delta[field] !== 'string') throw invalid()
        if (delta[field]?.trim()) { state.hasContent = true; semantic = true }
      }
      // CCB maps reasoning_content to public thinking deltas. Release these
      // immediately, but never count reasoning alone as a completed answer.
      // Once forwarded, a later failure must not replay this model request.
      if (delta.reasoning_content != null && typeof delta.reasoning_content !== 'string') throw invalid()
      if (delta.reasoning_content?.trim()) { hasReasoning = true; semantic = true }
      if (delta.tool_calls != null) {
        if (!Array.isArray(delta.tool_calls)) throw invalid()
        for (const tool of delta.tool_calls) {
          if (!tool || !Number.isSafeInteger(tool.index) || tool.index < 0 || (tool.type != null && tool.type !== 'function')) throw invalid()
          let value = entry.tools.get(tool.index)
          if (!value) { value = { id: '', name: '', arguments: '' }; entry.tools.set(tool.index, value) }
          if (tool.id != null) { if (typeof tool.id !== 'string') throw invalid(); value.id += tool.id }
          if (tool.function != null && (typeof tool.function !== 'object' || Array.isArray(tool.function))) throw invalid()
          for (const field of ['name', 'arguments']) {
            if (tool.function?.[field] != null) { if (typeof tool.function[field] !== 'string') throw invalid(); value[field] += tool.function[field] }
          }
          state.hasTools = true; semantic = true
        }
      }
      if (delta.function_call != null) throw fail('MODEL_STREAM_UNSUPPORTED_TOOL', '模型返回了不受支持的旧版工具调用格式，请使用支持 tool_calls 的模型。', 'unsupported_tool')
      if (choice.finish_reason != null) {
        if (typeof choice.finish_reason !== 'string' || !choice.finish_reason) throw invalid()
        entry.finished = true
        entry.finishReason = choice.finish_reason
        state.finishReason = choice.finish_reason
        terminal = true
      }
    }
    return semantic
  }
  async function* frames() {
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      const decoder = new TextDecoder()
      let body = ''
      if (upstream.body) for await (const chunk of upstream.body) {
        body += decoder.decode(chunk, { stream: true })
        if (body.length > MAX_BUFFER) throw fail('STREAM_TOO_LARGE', '模型响应超过大小限制。', 'oversized')
      }
      body += decoder.decode()
      let payload
      try { payload = JSON.parse(body) } catch { throw invalid() }
      if (payload?.error) throw fail('MODEL_STREAM_ERROR', '模型服务在生成过程中返回错误，请稍后重试。', 'upstream_error')
      if (!payload || !Array.isArray(payload.choices)) throw invalid()
      const converted = payload.choices.map((choice, position) => {
        if (!choice?.message || typeof choice.message !== 'object') throw invalid()
        const delta = { ...choice.message }
        if (Array.isArray(delta.tool_calls)) delta.tool_calls = delta.tool_calls.map((tool, index) => ({ ...tool, index }))
        return { ...choice, message: undefined, index: choice.index ?? position, delta }
      })
      yield `data: ${JSON.stringify({ ...payload, object: 'chat.completion.chunk', choices: converted })}\n\n`
      yield 'data: [DONE]\n\n'
      return
    }
    if (!upstream.body) return
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true })
      let separator
      while ((separator = /\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
        const end = separator.index + separator[0].length
        if (end > MAX_BUFFER) throw fail('STREAM_TOO_LARGE', '模型流响应超过大小限制。', 'oversized')
        yield buffer.slice(0, end)
        buffer = buffer.slice(end)
      }
      if (buffer.length > MAX_BUFFER) throw fail('STREAM_TOO_LARGE', '模型流响应超过大小限制。', 'oversized')
    }
    buffer += decoder.decode()
    if (buffer) yield buffer + '\n\n'
  }
  try {
    for await (const frame of frames()) {
      state.frameCount += 1
      const lines = frame.split(/\r\n|\n|\r/)
      const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim()
      if (event === 'error') throw fail('MODEL_STREAM_ERROR', '模型服务在生成过程中返回错误，请稍后重试。', 'upstream_error')
      const dataLines = lines.filter((line) => line === 'data' || line.startsWith('data:'))
      let semantic = false
      if (dataLines.length) {
        const data = dataLines.map((line) => line.slice(5).replace(/^ /, '')).join('\n').trim()
        if (data === '[DONE]') { done = true; terminal = true }
        else if (data) {
          if (done) throw invalid()
          let payload
          try { payload = JSON.parse(data) } catch { throw invalid() }
          semantic = inspectPayload(payload)
        }
      }
      if (!forwarded || terminal) {
        pending += frame
        if (pending.length > MAX_BUFFER) throw fail('STREAM_TOO_LARGE', '模型流响应超过大小限制。', 'oversized')
        if (semantic && !terminal && !holdToolResponse()) { forwarded = true; yield pending; pending = '' }
      } else yield frame
      // DONE ends the SSE response even if HTTP stays open. Closing the
      // frame iterator cancels/releases its source reader; validate and
      // settle below before exposing any buffered terminal frames.
      if (done) break
    }
    if (!state.hasContent && !state.hasTools) throw fail('MODEL_STREAM_EMPTY', '模型服务返回了空响应，请重试。', 'empty')
    if (!choices.size || [...choices.values()].some((choice) => !choice.finished)) throw fail('MODEL_STREAM_INCOMPLETE', '模型响应意外中断，未收到结束标记，请重试。', 'incomplete')
    for (const choice of choices.values()) {
      if (choice.finishReason === 'length') throw fail('MODEL_STREAM_TRUNCATED', '模型输出达到长度上限，任务未完成。请缩小任务范围后重试。', 'truncated')
      for (const tool of choice.tools.values()) {
        if (!tool.name.trim() || ('id' in tool && !tool.id.trim())) throw fail('MODEL_STREAM_TOOL_INVALID', '模型返回了不完整的工具调用，任务已停止。', 'invalid_tool')
        let args
        try { args = JSON.parse(tool.arguments) } catch { throw fail('MODEL_STREAM_TOOL_INVALID', '模型返回的工具参数不完整，任务已停止。', 'invalid_tool') }
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw fail('MODEL_STREAM_TOOL_INVALID', '模型返回的工具参数格式无效，任务已停止。', 'invalid_tool')
      }
    }
    if (!forwarded) pending = rewriteBufferedToolArguments(pending, choices)
    completing = true
    await onComplete?.()
    if (pending) yield pending
  } catch (error) {
    if (completing || error.diagnostics) throw error
    if (error.name === 'TimeoutError') throw fail('MODEL_RESPONSE_TIMEOUT', '模型服务长时间没有返回新内容，本次生成已停止，请重试。', 'timeout')
    throw fail('MODEL_STREAM_INCOMPLETE', '模型响应连接意外中断，请重试。', 'transport')
  }
}
