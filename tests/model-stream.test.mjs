import test from 'node:test'
import assert from 'node:assert/strict'
import { relayModelStream } from '../server/model-stream.js'

const frame = (delta, finish_reason = null, extra = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`
const done = 'data: [DONE]\n\n'
const response = (text) => new Response(text, { headers: { 'Content-Type': 'text/event-stream' } })
function openEndedResponse(text) {
  const state = { cancelled: false, readsAfterDone: 0 }
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(text)) },
    // This source deliberately never sends EOF. Disable prefetching so a
    // second read is a deterministic protocol error instead of a timed wait.
    pull() { state.readsAfterDone++; throw new Error('The model response is already complete; the HTTP connection is still open') },
    cancel() { state.cancelled = true },
  }, { highWaterMark: 0 })
  return { upstream: new Response(body, { headers: { 'content-type': 'text/event-stream' } }), state }
}
async function collect(upstream, options) {
  const chunks = []
  for await (const chunk of relayModelStream(upstream, options)) chunks.push(chunk)
  return chunks.join('')
}
async function failure(text, code, forwarded = false) {
  const chunks = []
  let completed = false
  await assert.rejects(async () => {
    for await (const chunk of relayModelStream(response(text), { onComplete: () => { completed = true } })) chunks.push(chunk)
  }, (error) => {
    assert.equal(error.code, code)
    assert.equal(error.status, 502)
    assert.deepEqual(Object.keys(error.diagnostics).sort(), ['contentType', 'finishReason', 'frameCount', 'hasContent', 'hasTools', 'kind'].sort())
    return true
  })
  assert.equal(chunks.length > 0, forwarded)
  assert.equal(completed, false)
}

test('empty, heartbeat, role and DONE only streams fail before forwarding', async () => {
  for (const text of ['', ': ping\n\n', done, frame({ role: 'assistant' }) + done, frame({ reasoning_content: '  ' }, 'stop') + done, frame({ content: '' }, 'stop') + done]) {
    await failure(text, 'MODEL_STREAM_EMPTY')
  }
})

test('thinking deltas are released before the provider sends body content', { timeout: 2000 }, async () => {
  let controller, completed = false
  const encoder = new TextEncoder()
  const upstream = new Response(new ReadableStream({ start(value) { controller = value } }), { headers: { 'content-type': 'text/event-stream' } })
  const iterator = relayModelStream(upstream, { onComplete: () => { completed = true } })
  const prefix = frame({ role: 'assistant' }) + frame({ reasoning_content: '检查' })
  controller.enqueue(encoder.encode(prefix))
  assert.equal((await iterator.next()).value, prefix)
  assert.equal(completed, false)
  const thinking = frame({ reasoning_content: '文件' })
  controller.enqueue(encoder.encode(thinking))
  assert.equal((await iterator.next()).value, thinking)
  const content = frame({ content: '已完成' })
  controller.enqueue(encoder.encode(content))
  assert.equal((await iterator.next()).value, content)
  assert.equal(completed, false)
  const terminal = frame({}, 'stop') + done
  controller.enqueue(encoder.encode(terminal)); controller.close()
  assert.equal((await iterator.next()).value, terminal)
  assert.equal(completed, true)
  assert.equal((await iterator.next()).done, true)
})

test('reasoning alone never completes a response, even after forwarding real thinking', async () => {
  await failure(frame({ reasoning_content: '检查文件' }) + frame({}, 'stop') + done, 'MODEL_STREAM_EMPTY', true)
  await failure(frame({ reasoning_content: '检查文件' }), 'MODEL_STREAM_EMPTY', true)
  // Terminal frames remain withheld until the final-answer validation passes.
  await failure(frame({ reasoning_content: '检查文件' }, 'stop') + done, 'MODEL_STREAM_EMPTY')
  await failure(frame({ reasoning_content: { text: 'invalid' } }), 'MODEL_STREAM_INVALID')
  // The pinned CCB adapter does not support this alternate provider field.
  await failure(frame({ reasoning: 'unsupported' }) + done, 'MODEL_STREAM_EMPTY')
})

test('valid stream preserves frames and waits for accounting before terminal frames', async () => {
  const prefix = ': heartbeat\n\n' + frame({ role: 'assistant' }) + frame({ content: '你好' })
  const tail = frame({}, 'stop') + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\n` + done
  const observed = []
  let completed = false
  const iterator = relayModelStream(response(prefix + tail), { onUsage: (usage) => observed.push(usage), onComplete: () => { completed = true } })
  assert.equal((await iterator.next()).value, prefix)
  assert.equal(completed, false)
  assert.equal((await iterator.next()).value, tail)
  assert.equal(completed, true)
  assert.deepEqual(observed, [{ prompt_tokens: 10, completion_tokens: 3 }])
  assert.equal((await iterator.next()).done, true)
})

test('DONE completes an open HTTP stream, cancels its reader and settles before terminal output', async () => {
  const prefix = frame({ content: '已完成' })
  const usage = { prompt_tokens: 10, completion_tokens: 3 }
  const tail = frame({}, 'stop') + `data: ${JSON.stringify({ choices: [], usage })}\n\n` + done
  const { upstream, state } = openEndedResponse(prefix + tail)
  const observed = []
  let completed = false
  const iterator = relayModelStream(upstream, {
    onUsage: value => observed.push(value),
    onComplete: () => { assert.equal(state.cancelled, true); completed = true },
  })
  assert.equal((await iterator.next()).value, prefix)
  assert.equal(completed, false)
  assert.equal((await iterator.next()).value, tail)
  assert.equal(completed, true)
  assert.deepEqual(observed, [usage])
  assert.equal((await iterator.next()).done, true)
  assert.equal(state.readsAfterDone, 0)
  assert.equal(upstream.body.locked, false)
})

test('DONE on an open HTTP stream does not bypass empty, finish or tool-argument validation', async () => {
  const invalidTool = frame({ tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'Read', arguments: '{"path":' } }] }, 'tool_calls')
  for (const [text, code] of [
    [done, 'MODEL_STREAM_EMPTY'],
    [frame({ content: 'unfinished' }) + done, 'MODEL_STREAM_INCOMPLETE'],
    [invalidTool + done, 'MODEL_STREAM_TOOL_INVALID'],
  ]) {
    const { upstream, state } = openEndedResponse(text)
    let completed = false
    await assert.rejects(collect(upstream, { atomicToolNames: ['Read'], onComplete: () => { completed = true } }), { code })
    assert.equal(completed, false)
    assert.equal(state.cancelled, true)
    assert.equal(state.readsAfterDone, 0)
    assert.equal(upstream.body.locked, false)
  }
})

test('an accounting failure after DONE remains a failure without releasing terminal output', async () => {
  const { upstream, state } = openEndedResponse(frame({ content: 'answer' }, 'stop') + done)
  const error = new Error('Accounting disk failure')
  const chunks = []
  await assert.rejects(async () => {
    for await (const chunk of relayModelStream(upstream, { onComplete() { throw error } })) chunks.push(chunk)
  }, caught => caught === error)
  assert.deepEqual(chunks, [])
  assert.equal(state.cancelled, true)
  assert.equal(state.readsAfterDone, 0)
})

test('frames after DONE are outside the completed response and are not consumed', async () => {
  const valid = frame({ content: 'answer' }, 'stop') + done
  const { upstream, state } = openEndedResponse(valid + 'data: invalid trailing payload\n\n')
  assert.equal(await collect(upstream), valid)
  assert.equal(state.cancelled, true)
  assert.equal(state.readsAfterDone, 0)
})

test('finish reason is required even with DONE; valid finish may omit DONE', async () => {
  await failure(frame({ content: 'partial' }), 'MODEL_STREAM_INCOMPLETE', true)
  await failure(frame({ content: 'partial' }) + done, 'MODEL_STREAM_INCOMPLETE', true)
  const text = frame({ content: 'answer' }, 'stop')
  assert.equal(await collect(response(text)), text)
})

test('HTTP 200 errors and invalid JSON are explicit failures without leaking upstream data', async () => {
  for (const body of ['data: {"error":{"message":"SECRET"}}\n\n', 'event: error\ndata: SECRET\n\n']) {
    await assert.rejects(collect(response(body)), (error) => {
      assert.equal(error.code, 'MODEL_STREAM_ERROR')
      assert.doesNotMatch(JSON.stringify(error.diagnostics) + error.message, /SECRET/)
      return true
    })
  }
  await failure('data: broken-json\n\n', 'MODEL_STREAM_INVALID')
  await failure(frame({ content: 'partial' }) + 'event: error\ndata: failure\n\n', 'MODEL_STREAM_ERROR', true)
})

test('fragmented UTF8 and CRLF frames are decoded correctly', async () => {
  const text = (frame({ content: '你好🌍' }) + frame({}, 'stop') + done).replaceAll('\n', '\r\n')
  const bytes = new TextEncoder().encode(text)
  const upstream = new Response(new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close() } }), { headers: { 'content-type': 'text/event-stream' } })
  assert.equal(await collect(upstream), text)
})

test('tool fragments require complete id, name and object JSON arguments', async () => {
  const start = frame({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":' } }] })
  const end = frame({ tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] }, 'tool_calls') + done
  assert.equal(await collect(response(start + end)), start + end)
  await failure(start + frame({}, 'tool_calls') + done, 'MODEL_STREAM_TOOL_INVALID', true)
  for (const tool of [
    { function: { name: 'Read', arguments: '{}' } },
    { id: '1', function: { arguments: '{}' } },
    { id: '1', function: { name: 'Read', arguments: 'null' } },
    { id: '1', function: { name: 'Read', arguments: '[]' } },
  ]) await failure(frame({ tool_calls: [{ index: 0, ...tool }] }, 'tool_calls') + done, 'MODEL_STREAM_TOOL_INVALID')
})

test('length finish does not release terminal content as a successful answer', async () => {
  await failure(frame({ content: 'truncated' }, 'length') + done, 'MODEL_STREAM_TRUNCATED')
})

test('JSON response to a streaming request is normalized with terminal accounting', async () => {
  let completed = false
  const usage = []
  const payload = { id: 'r1', choices: [{ index: 0, message: { role: 'assistant', content: 'answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }
  const iterator = relayModelStream(Response.json(payload), { onComplete: () => { completed = true }, onUsage: (value) => usage.push(value) })
  const chunk = (await iterator.next()).value
  assert.equal(completed, true)
  assert.match(chunk, /"object":"chat.completion.chunk"/)
  assert.match(chunk, /"delta":\{"role":"assistant","content":"answer"\}/)
  assert.match(chunk, /data: \[DONE\]/)
  assert.doesNotMatch(chunk, /"message":/)
  assert.deepEqual(usage, [payload.usage])
  assert.equal((await iterator.next()).done, true)
})

test('JSON errors and incomplete JSON tool responses fail explicitly', async () => {
  await assert.rejects(collect(Response.json({ error: { message: 'private' } })), { code: 'MODEL_STREAM_ERROR' })
  await assert.rejects(collect(Response.json({ choices: [{ message: { role: 'assistant', content: 'answer' } }] })), { code: 'MODEL_STREAM_INCOMPLETE' })
  const payload = { choices: [{ index: 0, message: { role: 'assistant', tool_calls: [{ id: 'tool1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }] }, finish_reason: 'tool_calls' }] }
  assert.match(await collect(Response.json(payload)), /"index":0/)
})

test('pre-content buffering and individual frames have bounded memory', async () => {
  await failure(': ' + 'a'.repeat(2 * 1024 * 1024) + '\n\n', 'STREAM_TOO_LARGE')
  await failure(': ' + 'a'.repeat(1024 * 1024) + '\n\n: ' + 'b'.repeat(1024 * 1024) + '\n\n', 'STREAM_TOO_LARGE')
})

test('transport termination preserves safe diagnostic code', async () => {
  const upstream = new Response(new ReadableStream({ start(controller) { controller.error(new Error('secret transport detail')) } }), { headers: { 'content-type': 'text/event-stream' } })
  await assert.rejects(collect(upstream), (error) => {
    assert.equal(error.code, 'MODEL_STREAM_INCOMPLETE')
    assert.equal(error.diagnostics.kind, 'transport')
    assert.doesNotMatch(error.message, /secret/)
    return true
  })
})

test('model inactivity preserves an actionable timeout diagnostic without private details', async () => {
  const upstream = new Response(new ReadableStream({ start(controller) { controller.error(new DOMException('private upstream detail', 'TimeoutError')) } }), { headers: { 'content-type': 'text/event-stream' } })
  await assert.rejects(collect(upstream), error => {
    assert.equal(error.code, 'MODEL_RESPONSE_TIMEOUT')
    assert.equal(error.diagnostics.kind, 'timeout')
    assert.match(error.message, /长时间没有返回/)
    assert.doesNotMatch(error.message, /private/)
    return true
  })
})

test('missing choice indexes are compatible with positional choices', async () => {
  const text = 'data: {"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\n'
  assert.equal(await collect(response(text)), text)
})

test('refusals and legacy function calls cannot be mistaken for a valid CCB answer', async () => {
  await failure(frame({ refusal: 'declined' }, 'stop') + done, 'MODEL_STREAM_REFUSAL')
  await failure(frame({ function_call: { name: 'Read', arguments: '{}' } }, 'function_call') + done, 'MODEL_STREAM_UNSUPPORTED_TOOL')
})

test('accounting callback failure is preserved and terminal content is withheld', async () => {
  const error = new Error('Accounting disk failure')
  const chunks = []
  await assert.rejects(async () => {
    for await (const chunk of relayModelStream(response(frame({ content: 'answer' }, 'stop')), { onComplete() { throw error } })) chunks.push(chunk)
  }, (caught) => caught === error)
  assert.deepEqual(chunks, [])
})

test('valid terminal frame without trailing newline becomes a complete SSE frame', async () => {
  const text = frame({ content: 'answer' }, 'stop').trimEnd()
  assert.equal(await collect(response(text)), text + '\n\n')
})

function joinedToolArguments(text) {
  const parts = []
  for (const frameText of text.split(/\n\n/)) {
    const line = frameText.split('\n').find(value => value.startsWith('data:'))
    if (!line || line.slice(5).trim() === '[DONE]') continue
    const payload = JSON.parse(line.slice(5).trim())
    for (const choice of payload.choices || []) {
      for (const tool of choice.delta?.tool_calls || []) if (tool.function?.arguments) parts.push(tool.function.arguments)
    }
  }
  return parts.join('')
}

test('a held Read call drops a blank pages field and preserves a real PDF range', async () => {
  const blank = frame({ tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"/tmp/agent-intro.html","limit":58,"offset":190,"pages":""}' } }] }, 'tool_calls') + done
  const blankText = await collect(response(blank), { atomicToolNames: ['Read'] })
  assert.deepEqual(JSON.parse(joinedToolArguments(blankText)), { file_path: '/tmp/agent-intro.html', limit: 58, offset: 190 })
  assert.match(blankText, /read-1/)
  assert.doesNotMatch(blankText, /"pages"/)
  const ranged = frame({ tool_calls: [{ index: 0, id: 'read-pdf', type: 'function', function: { name: 'Read', arguments: '{"file_path":"report.pdf","pages":"1-5"}' } }] }, 'tool_calls') + done
  assert.equal(await collect(response(ranged), { atomicToolNames: ['Read'] }), ranged)
  const split = frame({ tool_calls: [{ index: 0, id: 'read-2', type: 'function', function: { name: 'Read', arguments: '{"file_path":"/tmp/a.html","pages":' } }] })
    + frame({ tool_calls: [{ index: 0, function: { arguments: '"   "}' } }] }, 'tool_calls') + done
  assert.deepEqual(JSON.parse(joinedToolArguments(await collect(response(split), { atomicToolNames: ['Read'] }))), { file_path: '/tmp/a.html' })
})

test('thinking already released to the worker is not rewritten around a later Read call', async () => {
  const text = frame({ reasoning_content: '检查文件' }) + frame({ tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"a.html","pages":""}' } }] }, 'tool_calls') + done
  assert.equal(await collect(response(text), { atomicToolNames: ['Read'] }), text)
})
