const MAX_BUFFER = 2 * 1024 * 1024

class ResponsesProtocolError extends Error {
  constructor(code, message) { super(message); this.code = code; this.status = 502 }
}
const invalid = () => new ResponsesProtocolError('MODEL_RESPONSES_INVALID', '模型服务返回了无效的 Responses 响应，请重试。')
const incomplete = () => new ResponsesProtocolError('MODEL_RESPONSES_INCOMPLETE', '模型响应未完成，请重试。')
const oversized = () => new ResponsesProtocolError('STREAM_TOO_LARGE', '模型响应超过大小限制。')
const requestInvalid = () => Object.assign(new Error('当前任务包含无法转换为 Responses 协议的消息或工具。'), { code: 'MODEL_RESPONSES_REQUEST_INVALID', status: 400 })
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.length > 0

function inputContent(content, role) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) throw requestInvalid()
  return content.map(part => {
    if (part?.type === 'text' && typeof part.text === 'string') return { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text }
    if (part?.type === 'image_url' && role !== 'assistant') {
      const image = part.image_url
      const url = typeof image === 'string' ? image : image?.url
      if (!nonempty(url)) throw requestInvalid()
      return { type: 'input_image', image_url: url, ...(isObject(image) && image.detail !== undefined ? { detail: image.detail } : {}) }
    }
    throw requestInvalid()
  })
}

// Translate only supported Chat fields. In particular, Chat stream_options and
// nested function schemas are not valid Responses request fields.
export function toResponsesRequest(body) {
  if (!isObject(body) || !Array.isArray(body.messages) || !body.messages.length) throw requestInvalid()
  const input = []
  for (const message of body.messages) {
    if (!isObject(message)) throw requestInvalid()
    if (message.role === 'tool') {
      if (!nonempty(message.tool_call_id)) throw requestInvalid()
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: inputContent(message.content, 'tool') })
      continue
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(message.role) || message.function_call != null) throw requestInvalid()
    if (message.content != null && message.content !== '') input.push({ role: message.role, content: inputContent(message.content, message.role) })
    else if (message.role !== 'assistant' || !message.tool_calls?.length) input.push({ role: message.role, content: '' })
    if (message.tool_calls != null) {
      if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) throw requestInvalid()
      for (const tool of message.tool_calls) {
        if (tool?.type !== 'function' || !nonempty(tool.id) || !nonempty(tool.function?.name) || typeof tool.function.arguments !== 'string') throw requestInvalid()
        input.push({ type: 'function_call', call_id: tool.id, name: tool.function.name, arguments: tool.function.arguments })
      }
    }
  }
  const result = { model: body.model, input }
  for (const key of ['stream', 'temperature', 'top_p', 'parallel_tool_calls', 'store', 'metadata', 'user', 'prompt_cache_key', 'service_tier']) {
    if (body[key] !== undefined) result[key] = body[key]
  }
  const maxTokens = body.max_tokens ?? body.max_completion_tokens
  if (maxTokens !== undefined) result.max_output_tokens = maxTokens
  if (body.reasoning_effort !== undefined) result.reasoning = { effort: body.reasoning_effort }
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools)) throw requestInvalid()
    result.tools = body.tools.map(tool => {
      if (tool?.type !== 'function' || !nonempty(tool.function?.name)) throw requestInvalid()
      // Responses defaults to strict schemas; Chat permits optional fields.
      // Preserve the incoming tool contract unless strict was explicitly set.
      const converted = { type: 'function', name: tool.function.name, strict: tool.function.strict ?? false }
      for (const key of ['description', 'parameters']) if (tool.function[key] !== undefined) converted[key] = tool.function[key]
      return converted
    })
  }
  if (body.tool_choice !== undefined) {
    if (['auto', 'none', 'required'].includes(body.tool_choice)) result.tool_choice = body.tool_choice
    else if (body.tool_choice?.type === 'function' && nonempty(body.tool_choice.function?.name)) result.tool_choice = { type: 'function', name: body.tool_choice.function.name }
    else throw requestInvalid()
  }
  if (body.response_format !== undefined) {
    const format = body.response_format
    if (format?.type === 'json_schema' && isObject(format.json_schema)) result.text = { format: { type: 'json_schema', ...format.json_schema } }
    else if (['text', 'json_object'].includes(format?.type)) result.text = { format: { type: format.type } }
    else throw requestInvalid()
  }
  return result
}

function chatUsage(usage) {
  if (!isObject(usage)) return undefined
  const input = usage.input_tokens ?? usage.prompt_tokens
  const output = usage.output_tokens ?? usage.completion_tokens
  if (![input, output, input + output].every(value => Number.isSafeInteger(value) && value >= 0)) return undefined
  return {
    prompt_tokens: input, completion_tokens: output, total_tokens: input + output,
    ...(isObject(usage.input_tokens_details) ? { prompt_tokens_details: usage.input_tokens_details } : {}),
    ...(isObject(usage.output_tokens_details) ? { completion_tokens_details: usage.output_tokens_details } : {}),
  }
}

async function* readEvents(reader, contentType) {
  if (!reader) throw incomplete()
  const decoder = new TextDecoder()
  let buffer = ''
  if (!contentType.toLowerCase().includes('text/event-stream')) {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      if (Buffer.byteLength(buffer, 'utf8') > MAX_BUFFER) throw oversized()
    }
    buffer += decoder.decode()
    let response
    try { response = JSON.parse(buffer) } catch { throw invalid() }
    yield { type: 'response.completed', response }
    return
  }
  const parse = frame => {
    if (Buffer.byteLength(frame, 'utf8') > MAX_BUFFER) throw oversized()
    const lines = frame.split(/\r\n|\r|\n/)
    const data = lines.filter(line => line === 'data' || line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n').trim()
    if (!data || data === '[DONE]') return null
    let payload
    try { payload = JSON.parse(data) } catch { throw invalid() }
    if (!isObject(payload)) throw invalid()
    const eventType = lines.find(line => line.startsWith('event:'))?.slice(6).trim()
    if (payload.type && eventType && payload.type !== eventType) throw invalid()
    return { ...payload, type: payload.type || eventType }
  }
  for (;;) {
    const { value, done } = await reader.read()
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
    let separator
    while ((separator = /\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
      const end = separator.index + separator[0].length
      const payload = parse(buffer.slice(0, end))
      buffer = buffer.slice(end)
      if (payload) yield payload
    }
    if (Buffer.byteLength(buffer, 'utf8') > MAX_BUFFER) throw oversized()
    if (done) break
  }
  if (buffer.trim()) { const payload = parse(buffer); if (payload) yield payload }
}

async function* chatPayloads(reader, contentType, fallbackModel) {
  let id = 'responses-adapter', model = fallbackModel, roleSent = false, totalBytes = 0, toolCount = 0, completed = false
  const byId = new Map(), byIndex = new Map(), tools = []
  const chunk = (delta, finishReason = null, usage) => {
    if (!roleSent) { delta = { role: 'assistant', ...delta }; roleSent = true }
    return { id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finishReason }], ...(usage ? { usage } : {}) }
  }
  const addBytes = text => { totalBytes += Buffer.byteLength(text, 'utf8'); if (totalBytes > MAX_BUFFER) throw oversized() }
  const itemFor = (event, item) => {
    const itemId = item?.id ?? event.item_id
    const index = event.output_index
    if (itemId !== undefined && !nonempty(itemId)) throw invalid()
    if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw invalid()
    if (itemId === undefined && index === undefined) throw invalid()
    const knownById = itemId === undefined ? undefined : byId.get(itemId)
    const knownByIndex = index === undefined ? undefined : byIndex.get(index)
    if (knownById && knownByIndex && knownById !== knownByIndex) throw invalid()
    const value = knownById || knownByIndex || { parts: new Map() }
    if (itemId !== undefined) {
      if (value.id && value.id !== itemId) throw invalid()
      value.id = itemId; byId.set(itemId, value)
    }
    if (index !== undefined) byIndex.set(index, value)
    if (byId.size > 4096 || byIndex.size > 4096) throw oversized()
    return value
  }
  const toolFor = value => {
    if (value.kind && value.kind !== 'function_call') throw invalid()
    value.kind = 'function_call'
    if (!value.tool) { value.tool = { index: toolCount++, callId: '', name: '', args: '', emitted: 0, started: false }; tools.push(value.tool) }
    return value.tool
  }
  const emitTool = tool => {
    const output = []
    if (!tool.callId || !tool.name) return output
    if (!tool.started) {
      tool.started = true
      output.push(chunk({ tool_calls: [{ index: tool.index, id: tool.callId, type: 'function', function: { name: tool.name, arguments: '' } }] }))
    }
    if (tool.args.length > tool.emitted) {
      output.push(chunk({ tool_calls: [{ index: tool.index, function: { arguments: tool.args.slice(tool.emitted) } }] }))
      tool.emitted = tool.args.length
    }
    return output
  }
  const appendTool = (tool, text, full = false) => {
    if (typeof text !== 'string') throw invalid()
    if (full && !text.startsWith(tool.args)) throw invalid()
    const suffix = full ? text.slice(tool.args.length) : text
    addBytes(suffix); tool.args += suffix
    return emitTool(tool)
  }
  const appendText = (value, contentIndex, text, full = false, reasoning = false) => {
    const kind = reasoning ? 'reasoning' : 'message'
    if (value.kind && value.kind !== kind) throw invalid()
    if (!Number.isSafeInteger(contentIndex) || contentIndex < 0 || typeof text !== 'string') throw invalid()
    value.kind = kind
    const previous = value.parts.get(contentIndex) || ''
    if (full && !text.startsWith(previous)) throw invalid()
    const suffix = full ? text.slice(previous.length) : text
    addBytes(suffix); value.parts.set(contentIndex, previous + suffix)
    return suffix ? [chunk({ [reasoning ? 'reasoning_content' : 'content']: suffix })] : []
  }
  const snapshot = (item, outputIndex) => {
    if (!isObject(item)) throw invalid()
    const value = itemFor({ output_index: outputIndex }, item)
    if (item.type === 'reasoning') {
      // Only public summaries are displayable. Never relay encrypted_content,
      // reasoning_text or other private reasoning payloads.
      if (item.summary === undefined) return []
      if (!Array.isArray(item.summary)) throw invalid()
      return item.summary.flatMap((part, index) => {
        if (part?.type !== 'summary_text') throw invalid()
        return appendText(value, index, part.text, true, true)
      })
    }
    if (item.type === 'function_call') {
      const tool = toolFor(value)
      for (const [source, target] of [['call_id', 'callId'], ['name', 'name']]) {
        if (item[source] !== undefined) {
          if (typeof item[source] !== 'string' || (tool[target] && tool[target] !== item[source])) throw invalid()
          tool[target] = item[source]
        }
      }
      return item.arguments !== undefined ? appendTool(tool, item.arguments, true) : emitTool(tool)
    }
    if (item.type === 'message') {
      if (!Array.isArray(item.content)) throw invalid()
      return item.content.flatMap((part, index) => {
        if (part?.type === 'refusal') throw new ResponsesProtocolError('MODEL_RESPONSES_REFUSAL', '模型拒绝了本次请求，请调整任务内容。')
        if (part?.type !== 'output_text') throw invalid()
        return appendText(value, index, part.text, true)
      })
    }
    throw invalid()
  }
  for await (const event of readEvents(reader, contentType)) {
    const response = event.response
    if (response?.id) id = response.id
    if (response?.model) model = response.model
    if (event.error || event.type === 'error' || event.type === 'response.failed' || response?.status === 'failed') {
      throw new ResponsesProtocolError('MODEL_RESPONSES_FAILED', '模型服务在生成过程中返回错误，请稍后重试。')
    }
    if (event.type === 'response.incomplete' || response?.status === 'incomplete' || response?.status === 'cancelled') throw incomplete()
    if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
      for (const output of snapshot(event.item, event.output_index)) yield output
    } else if (event.type === 'response.function_call_arguments.delta' || event.type === 'response.function_call_arguments.done') {
      const tool = toolFor(itemFor(event))
      for (const output of appendTool(tool, event.type.endsWith('.delta') ? event.delta : event.arguments, event.type.endsWith('.done'))) yield output
    } else if (event.type === 'response.output_text.delta' || event.type === 'response.output_text.done') {
      for (const output of appendText(itemFor(event), event.content_index ?? 0, event.type.endsWith('.delta') ? event.delta : event.text, event.type.endsWith('.done'))) yield output
    } else if (event.type === 'response.reasoning_summary_text.delta' || event.type === 'response.reasoning_summary_text.done') {
      for (const output of appendText(itemFor(event), event.summary_index ?? 0, event.type.endsWith('.delta') ? event.delta : event.text, event.type.endsWith('.done'), true)) yield output
    } else if (event.type === 'response.reasoning_summary_part.added' || event.type === 'response.reasoning_summary_part.done') {
      if (event.part?.type === 'summary_text') for (const output of appendText(itemFor(event), event.summary_index ?? 0, event.part.text, true, true)) yield output
    } else if (event.type === 'response.content_part.added' || event.type === 'response.content_part.done') {
      if (event.part?.type === 'refusal') throw new ResponsesProtocolError('MODEL_RESPONSES_REFUSAL', '模型拒绝了本次请求，请调整任务内容。')
      if (event.part?.type === 'output_text') for (const output of appendText(itemFor(event), event.content_index ?? 0, event.part.text, true)) yield output
    } else if (event.type === 'response.completed') {
      if (!isObject(response) || response.status !== 'completed' || !Array.isArray(response.output)) throw incomplete()
      for (const [index, item] of response.output.entries()) for (const output of snapshot(item, index)) yield output
      const confirmedCalls = new Set(response.output.filter(item => item.type === 'function_call').map(item => item.call_id))
      if (confirmedCalls.size !== tools.length) throw invalid()
      for (const tool of tools) {
        if (!tool.callId || !tool.name || !confirmedCalls.has(tool.callId)) throw invalid()
        let args
        try { args = JSON.parse(tool.args) } catch { throw incomplete() }
        if (!isObject(args)) throw invalid()
      }
      completed = true
      yield chunk({}, tools.length ? 'tool_calls' : 'stop', chatUsage(response.usage))
      return
    }
  }
  if (!completed) throw incomplete()
}

// The outer gateway still owns inactivity, budgets and completion validation.
// This adapter never invents a successful finish when Responses terminates early.
export function responsesToChatResponse(upstream, { stream = true, model = '' } = {}) {
  if (!upstream.ok) return upstream
  const reader = upstream.body?.getReader()
  const iterator = chatPayloads(reader, upstream.headers.get('content-type') || 'application/json', model)
  const encoder = new TextEncoder()
  let cancelled = false, readerReleased = false
  const closeReader = async reason => {
    if (!reader || readerReleased) return
    try { await reader.cancel(reason) } finally {
      if (!readerReleased) { readerReleased = true; reader.releaseLock() }
    }
  }
  async function* encode() {
    let jsonResult
    try {
      if (stream) {
        for await (const payload of iterator) yield 'data: ' + JSON.stringify(payload) + '\n\n'
        yield 'data: [DONE]\n\n'
      } else {
        let content = '', reasoning = '', finishReason, usage, id, responseModel
        const tools = new Map()
        for await (const payload of iterator) {
          id = payload.id; responseModel = payload.model
          const choice = payload.choices[0], delta = choice.delta
          content += delta.content || ''
          reasoning += delta.reasoning_content || ''
          for (const tool of delta.tool_calls || []) {
            if (!tools.has(tool.index)) tools.set(tool.index, { id: '', type: 'function', function: { name: '', arguments: '' } })
            const current = tools.get(tool.index)
            current.id += tool.id || ''
            current.function.name += tool.function?.name || ''
            current.function.arguments += tool.function?.arguments || ''
          }
          if (choice.finish_reason) finishReason = choice.finish_reason
          if (payload.usage) usage = payload.usage
        }
        jsonResult = { id, object: 'chat.completion', model: responseModel, choices: [{ index: 0, message: { role: 'assistant', content: content || null, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(tools.size ? { tool_calls: [...tools.values()] } : {}) }, finish_reason: finishReason }], ...(usage ? { usage } : {}) }
        yield JSON.stringify(jsonResult)
      }
    } catch (error) {
      // Transport failures, timeouts and AbortError retain their identity.
      // Only our protocol errors become safe provider error payloads.
      if (!(error instanceof ResponsesProtocolError)) throw error
      const payload = { error: { code: error.code, message: error.message } }
      yield stream ? 'data: ' + JSON.stringify(payload) + '\n\n' : JSON.stringify(payload)
    } finally {
      try { await closeReader() } catch { /* Preserve the original stream error. */ }
    }
  }
  const encoded = encode()
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const next = await encoded.next()
        if (cancelled) return
        if (next.done) controller.close()
        else controller.enqueue(encoder.encode(next.value))
      } catch (error) { if (!cancelled) controller.error(error) }
    },
    async cancel(reason) {
      cancelled = true
      try { await closeReader(reason) } finally { await encoded.return() }
    },
  })
  const headers = new Headers(upstream.headers)
  headers.set('content-type', stream ? 'text/event-stream' : 'application/json')
  headers.delete('content-length'); headers.delete('content-encoding')
  return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers })
}
