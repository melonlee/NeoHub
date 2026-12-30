import test from 'node:test'
import assert from 'node:assert/strict'
import { toResponsesRequest, responsesToChatResponse } from '../server/model-responses.js'
import { relayModelStream } from '../server/model-stream.js'

const encoder = new TextEncoder()
const event = (type, data = {}) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n'
const sse = (events) => new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } })
const call = (id, callId, name, args = '') => ({ type: 'function_call', id, call_id: callId, name, arguments: args })
const message = (id, text) => ({ type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] })
const completed = (output, extra = {}) => event('response.completed', { response: { id: 'resp_1', object: 'response', status: 'completed', output, ...extra } })
async function chunks(response) {
  const text = await response.text()
  return text.split(/\n\n/).filter(Boolean).flatMap(frame => {
    const data = frame.split('\n').find(line => line.startsWith('data:'))?.slice(5).trim()
    return !data || data === '[DONE]' ? [] : [JSON.parse(data)]
  })
}
async function validated(response) {
  let output = ''
  for await (const value of relayModelStream(response)) output += value
  return output
}
const combinedToolArguments = (values, index) => values.flatMap(value => value.choices || [])
  .flatMap(choice => choice.delta?.tool_calls || []).filter(tool => tool.index === index)
  .map(tool => tool.function?.arguments || '').join('')

test('maps conversation roles, completed tool calls and image-bearing tool results without mutation', () => {
  const body = { model: 'gpt-test', stream: true, max_tokens: 8192, reasoning_effort: 'low', messages: [
    { role: 'system', content: 'Keep files in the workspace.' },
    { role: 'developer', content: 'Use the selected skill.' },
    { role: 'user', content: [{ type: 'text', text: 'Describe this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==', detail: 'high' } }] },
    { role: 'assistant', content: 'I will read it.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.png"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: [{ type: 'text', text: 'File image:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,eA==' } }] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'Write', arguments: '{"path":"a.txt","content":"done"}' } }] },
    { role: 'tool', tool_call_id: 'call_2', content: 'Saved' },
  ] }
  const before = structuredClone(body)
  const result = toResponsesRequest(body)
  assert.deepEqual(result.input, [
    { role: 'system', content: 'Keep files in the workspace.' },
    { role: 'developer', content: 'Use the selected skill.' },
    { role: 'user', content: [{ type: 'input_text', text: 'Describe this' }, { type: 'input_image', image_url: 'data:image/png;base64,eA==', detail: 'high' }] },
    { role: 'assistant', content: 'I will read it.' },
    { type: 'function_call', call_id: 'call_1', name: 'Read', arguments: '{"path":"a.png"}' },
    { type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_text', text: 'File image:' }, { type: 'input_image', image_url: 'data:image/png;base64,eA==' }] },
    { type: 'function_call', call_id: 'call_2', name: 'Write', arguments: '{"path":"a.txt","content":"done"}' },
    { type: 'function_call_output', call_id: 'call_2', output: 'Saved' },
  ])
  assert.equal(result.max_output_tokens, 8192)
  assert.deepEqual(result.reasoning, { effort: 'low' })
  assert.equal(result.stream, true)
  assert.deepEqual(body, before)
  for (const key of ['messages', 'max_tokens', 'reasoning_effort']) assert.equal(key in result, false)
})

test('flattens function tools and named tool choice while preserving supported sampling options', () => {
  const result = toResponsesRequest({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: false,
    max_completion_tokens: 4096, temperature: 0.4, top_p: 0.8, parallel_tool_calls: false, store: false,
    tools: [{ type: 'function', function: { name: 'Write', description: 'Save a file', parameters: { type: 'object' }, strict: false } }],
    tool_choice: { type: 'function', function: { name: 'Write' } }, stream_options: { include_usage: true },
  })
  assert.deepEqual(result.tools, [{ type: 'function', name: 'Write', description: 'Save a file', parameters: { type: 'object' }, strict: false }])
  assert.deepEqual(result.tool_choice, { type: 'function', name: 'Write' })
  assert.equal(result.max_output_tokens, 4096)
  assert.equal(result.stream, false)
  assert.equal(result.temperature, 0.4)
  assert.equal(result.top_p, 0.8)
  assert.equal(result.parallel_tool_calls, false)
  assert.equal(result.store, false)
  assert.equal('stream_options' in result, false)
  for (const toolChoice of ['auto', 'required', 'none']) {
    assert.equal(toResponsesRequest({ messages: [{ role: 'user', content: 'hi' }], tool_choice: toolChoice }).tool_choice, toolChoice)
  }
})

test('rejects unsupported request content instead of dropping user information', () => {
  for (const messages of [
    [{ role: 'function', content: 'old tool result' }],
    [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'x' } }] }],
    [{ role: 'tool', content: 'missing call id' }],
  ]) assert.throws(() => toResponsesRequest({ model: 'm', messages }), { code: 'MODEL_RESPONSES_REQUEST_INVALID' })
})

test('preserves Chat optional tool fields by disabling implicit Responses strict mode', () => {
  for (const [strict, expected] of [[undefined, false], [false, false], [true, true], [null, false]]) {
    const parameters = { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' } }, required: ['path'] }
    const result = toResponsesRequest({ model: 'm', messages: [{ role: 'user', content: 'read' }],
      tools: [{ type: 'function', function: { name: 'Read', parameters, ...(strict !== undefined ? { strict } : {}) } }],
    })
    assert.equal(result.tools[0].strict, expected)
    assert.deepEqual(result.tools[0].parameters.required, ['path'])
  }
})

test('streams interleaved tools with stable call ids and indexes, without repeating done snapshots', async () => {
  const first = call('fc_1', 'call_a', 'Read')
  const second = call('fc_2', 'call_b', 'Write')
  const upstream = sse([
    event('response.created', { response: { id: 'resp_1', model: 'm', status: 'in_progress' } }),
    event('response.output_item.added', { output_index: 1, item: first }),
    event('response.function_call_arguments.delta', { item_id: 'fc_1', output_index: 1, delta: '{"path":' }),
    event('response.output_item.added', { output_index: 3, item: second }),
    event('response.function_call_arguments.delta', { item_id: 'fc_2', output_index: 3, delta: '{"path":"b","content":' }),
    event('response.function_call_arguments.delta', { item_id: 'fc_1', output_index: 1, delta: '"a"}' }),
    event('response.function_call_arguments.done', { item_id: 'fc_1', output_index: 1, arguments: '{"path":"a"}' }),
    event('response.function_call_arguments.delta', { item_id: 'fc_2', output_index: 3, delta: '"hello"}' }),
    event('response.output_item.done', { output_index: 3, item: { ...second, arguments: '{"path":"b","content":"hello"}' } }),
    completed([{ type: 'reasoning', id: 'r1', summary: [] }, { ...first, arguments: '{"path":"a"}' }, message('m1', ''), { ...second, arguments: '{"path":"b","content":"hello"}' }], {
      usage: { input_tokens: 11, prompt_tokens: 999, output_tokens: 7, input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 } },
    }),
  ])
  const values = await chunks(responsesToChatResponse(upstream, { stream: true, model: 'm' }))
  assert.equal(combinedToolArguments(values, 0), '{"path":"a"}')
  assert.equal(combinedToolArguments(values, 1), '{"path":"b","content":"hello"}')
  const starts = values.flatMap(value => value.choices || []).flatMap(choice => choice.delta?.tool_calls || []).filter(tool => tool.id)
  assert.deepEqual(starts.map(tool => [tool.index, tool.id, tool.function.name]), [[0, 'call_a', 'Read'], [1, 'call_b', 'Write']])
  assert.equal(values.at(-1).choices[0].finish_reason, 'tool_calls')
  assert.deepEqual(values.at(-1).usage, { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, prompt_tokens_details: { cached_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 2 } })
})

test('releases text before completion and appends only the missing terminal suffix', async () => {
  let source
  const upstream = new Response(new ReadableStream({ start(controller) { source = controller } }), { headers: { 'content-type': 'text/event-stream' } })
  const reader = responsesToChatResponse(upstream).body.getReader()
  source.enqueue(encoder.encode(event('response.output_text.delta', { item_id: 'm1', output_index: 0, content_index: 0, delta: '你好' })))
  const first = new TextDecoder().decode((await reader.read()).value)
  assert.match(first, /你好/)
  source.enqueue(encoder.encode(event('response.output_text.done', { item_id: 'm1', output_index: 0, content_index: 0, text: '你好世界' }) + completed([message('m1', '你好世界')])))
  source.close()
  let tail = ''; for (;;) { const next = await reader.read(); if (next.done) break; tail += new TextDecoder().decode(next.value) }
  assert.match(tail, /世界/)
  assert.doesNotMatch(tail, /你好/)
  assert.match(tail, /"finish_reason":"stop"/)
  assert.match(tail, /data: \[DONE\]/)
})

test('streams public reasoning summaries once without exposing encrypted or raw reasoning', async t => {
  let source
  const upstream = new Response(new ReadableStream({ start(controller) { source = controller } }), { headers: { 'content-type': 'text/event-stream' } })
  const reader = responsesToChatResponse(upstream).body.getReader()
  source.enqueue(encoder.encode(event('response.reasoning_summary_text.delta', { item_id: 'r1', output_index: 0, summary_index: 0, delta: '检查' })))
  const deadline = setTimeout(() => source.close(), 1000)
  t.after(() => clearTimeout(deadline))
  const first = new TextDecoder().decode((await reader.read()).value)
  clearTimeout(deadline)
  assert.match(first, /"reasoning_content":"检查"/)
  source.enqueue(encoder.encode(
    event('response.reasoning_text.delta', { item_id: 'r1', output_index: 0, delta: 'RAW_SECRET' })
    + event('response.reasoning_summary_text.done', { item_id: 'r1', output_index: 0, summary_index: 0, text: '检查文件' })
    + event('response.output_item.done', { output_index: 0, item: { type: 'reasoning', id: 'r1', encrypted_content: 'ENCRYPTED_SECRET', summary: [{ type: 'summary_text', text: '检查文件' }] } })
    + completed([{ type: 'reasoning', id: 'r1', encrypted_content: 'ENCRYPTED_SECRET', summary: [{ type: 'summary_text', text: '检查文件' }] }, message('m1', '完成')])
  ))
  source.close()
  let tail = ''; for (;;) { const next = await reader.read(); if (next.done) break; tail += new TextDecoder().decode(next.value) }
  assert.match(tail, /"reasoning_content":"文件"/)
  assert.doesNotMatch(tail, /检查|SECRET/)
  assert.match(tail, /"content":"完成"/)
  assert.match(await validated(new Response(first + tail, { headers: { 'content-type': 'text/event-stream' } })), /"finish_reason":"stop"/)
})

test('terminal-only public summaries map to Chat reasoning in JSON without becoming a standalone answer', async () => {
  const reasoning = { type: 'reasoning', id: 'r1', summary: [{ type: 'summary_text', text: '简要检查' }], encrypted_content: 'SECRET' }
  const body = await responsesToChatResponse(Response.json({ status: 'completed', output: [reasoning, message('m1', '答案')] }), { stream: false }).json()
  assert.equal(body.choices[0].message.reasoning_content, '简要检查')
  assert.equal(body.choices[0].message.content, '答案')
  assert.doesNotMatch(JSON.stringify(body), /SECRET/)
  await assert.rejects(validated(responsesToChatResponse(sse([completed([reasoning])]))), { code: 'MODEL_STREAM_EMPTY' })
})

test('terminal-only output becomes complete, validated Chat SSE', async () => {
  const upstream = sse([completed([message('m1', 'All done.'), call('fc_1', 'call_1', 'Write', '{"file_path":"a.html","content":"<h1>Hello</h1>"}')], { model: 'm', usage: { input_tokens: 4, output_tokens: 9 } })])
  const output = await validated(responsesToChatResponse(upstream))
  assert.match(output, /All done\./)
  assert.match(output, /"id":"call_1"/)
  assert.match(output, /"finish_reason":"tool_calls"/)
  assert.match(output, /"prompt_tokens":4/)
})

test('converts completed Responses JSON to both Chat JSON and SSE', async () => {
  const payload = { id: 'resp_json', object: 'response', status: 'completed', model: 'm', output: [message('m1', 'Done'), call('fc_1', 'call_1', 'Read', '{"path":"a"}')], usage: { input_tokens: 3, output_tokens: 2 } }
  const response = responsesToChatResponse(Response.json(payload), { stream: false })
  assert.equal(response.headers.get('content-type'), 'application/json')
  const body = await response.json()
  assert.equal(body.object, 'chat.completion')
  assert.equal(body.id, 'resp_json')
  assert.deepEqual(body.choices[0], { index: 0, message: { role: 'assistant', content: 'Done', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }] }, finish_reason: 'tool_calls' })
  assert.deepEqual(body.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 })
  assert.match(await validated(responsesToChatResponse(Response.json(payload))), /"finish_reason":"tool_calls"/)
})

test('collects streamed Responses into Chat JSON when the caller requested JSON', async () => {
  const response = responsesToChatResponse(sse([
    event('response.output_text.delta', { item_id: 'm1', output_index: 0, content_index: 0, delta: 'hello' }),
    completed([message('m1', 'hello world')]),
  ]), { stream: false, model: 'fallback-model' })
  const body = await response.json()
  assert.equal(body.model, 'fallback-model')
  assert.equal(body.choices[0].message.content, 'hello world')
})

test('failed, incomplete and error events never produce successful terminal frames or leak provider messages', async () => {
  for (const [type, extra] of [
    ['response.failed', { response: { status: 'failed', error: { message: 'SECRET' } } }],
    ['response.incomplete', { response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }],
    ['error', { error: { message: 'SECRET' } }],
    ['response.completed', { response: { status: 'in_progress', output: [message('m1', 'partial')] } }],
  ]) {
    const converted = responsesToChatResponse(sse([event(type, extra)]))
    const text = await converted.text()
    assert.doesNotMatch(text, /SECRET|"finish_reason":"stop"|"finish_reason":"tool_calls"|\[DONE\]/)
    assert.match(text, /"error"/)
    await assert.rejects(validated(new Response(text, { headers: { 'content-type': 'text/event-stream' } })))
  }
  const body = await responsesToChatResponse(Response.json({ status: 'failed', error: { message: 'SECRET' } }), { stream: false }).json()
  assert.ok(body.error)
  assert.doesNotMatch(JSON.stringify(body), /SECRET/)
})

test('truncated streams and inconsistent tool snapshots fail instead of executing incomplete calls', async () => {
  const base = call('fc_1', 'call_1', 'Write')
  for (const upstream of [
    sse([event('response.output_item.added', { output_index: 0, item: base }), event('response.function_call_arguments.delta', { item_id: 'fc_1', output_index: 0, delta: '{"content":' })]),
    sse([completed([{ ...base, arguments: '{"content":' }])]),
    sse([event('response.output_item.added', { output_index: 0, item: { ...base, arguments: '{"content":"a"}' } }), completed([{ ...base, arguments: '{"content":"b"}' }])]),
    sse([completed([{ ...base, call_id: '', arguments: '{}' }])]),
    sse([event('response.output_item.added', { output_index: 0, item: { ...base, arguments: '{}' } }), completed([])]),
    sse([completed([{ ...base, arguments: '{}' }, call('fc_2', 'call_1', 'Write', '{}')])]),
  ]) {
    const output = await responsesToChatResponse(upstream).text()
    assert.match(output, /"error"/)
    assert.doesNotMatch(output, /"finish_reason":"tool_calls"|\[DONE\]/)
  }
})

test('preserves non-success HTTP responses for gateway retry and request-id handling', () => {
  const upstream = new Response('provider error', { status: 503, headers: { 'x-request-id': 'req_12345678' } })
  assert.equal(responsesToChatResponse(upstream), upstream)
})

test('fragmented UTF8 and CRLF events remain readable', async () => {
  const bytes = encoder.encode(completed([message('m1', '中文🌍')]).replaceAll('\n', '\r\n'))
  const upstream = new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close() } }), { headers: { 'content-type': 'text/event-stream' } })
  assert.match(await validated(responsesToChatResponse(upstream)), /中文🌍/)
})

test('downstream cancellation cancels the upstream reader and abort errors retain their identity', async () => {
  let cancelled
  const reason = new Error('caller cancelled')
  const upstream = new Response(new ReadableStream({ cancel(value) { cancelled = value } }), { headers: { 'content-type': 'text/event-stream' } })
  await responsesToChatResponse(upstream).body.cancel(reason)
  assert.equal(cancelled, reason)
  assert.equal(upstream.body.locked, false, 'cancelling before the first pull must release the source reader')
  const aborted = new DOMException('request cancelled', 'AbortError')
  const broken = new Response(new ReadableStream({ start(controller) { controller.error(aborted) } }), { headers: { 'content-type': 'text/event-stream' } })
  await assert.rejects(responsesToChatResponse(broken).text(), error => error === aborted)
})

test('bounds individual frames, completed JSON and cumulative content to 2 MiB', async () => {
  const huge = 'x'.repeat(2 * 1024 * 1024 + 1)
  for (const upstream of [
    sse([completed([message('m1', huge)])]),
    Response.json({ status: 'completed', output: [message('m1', huge)] }),
    sse([0, 1, 2].map(index => event('response.output_text.delta', { item_id: 'm1', output_index: 0, content_index: 0, delta: huge.slice(0, 800000) }))),
  ]) {
    const output = await responsesToChatResponse(upstream).text()
    assert.match(output, /"error"/)
    assert.doesNotMatch(output, /"finish_reason":"stop"|\[DONE\]/)
  }
})
