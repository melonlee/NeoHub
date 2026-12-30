const TERMINAL_EVENTS = new Set(['run.completed', 'run.failed', 'run.cancelled'])
const PROSE = new Set(['text', 'thinking'])

const timestamp = (event) => event.timestamp ?? null
const update = (timeline, id, type, patch) => {
  const index = timeline.findIndex((node) => node.id === id && node.type === type)
  if (index < 0) return [...timeline, { id, type, ...patch }]
  return timeline.map((node, position) => position === index ? { ...node, ...patch } : node)
}

function closeProse(timeline, event, exceptId) {
  return timeline.map((node) => PROSE.has(node.type) && node.status === 'running' && node.id !== exceptId
    ? { ...node, status: 'completed', finishedAt: timestamp(event) }
    : node)
}

function proseId(timeline, event, type) {
  const blockId = event.data?.blockId
  if (blockId !== undefined && blockId !== null) return `${type}:${blockId}`
  // Old logs have no block IDs. Only contiguous prose belongs to one block;
  // model requests and tools separate subsequent assistant turns.
  const last = timeline.at(-1)
  if (last?.type === type && last.status === 'running' && last.blockId === undefined) return last.id
  return `${type}:event-${event.seq ?? timeline.length}`
}

const MODEL_FIELDS = ['model', 'attempt', 'call', 'transport', 'durationMs', 'code', 'message', 'willRetry', 'retryDelayMs', 'retryMode', 'upstream', 'protocol', 'usage']
function modelFields(data) {
  return Object.fromEntries(MODEL_FIELDS.filter((key) => data[key] !== undefined).map((key) => [key, data[key]]))
}

/** The same ordered projection is used for live events and persisted history. */
export function applyTimelineEvent(timeline = [], event) {
  const data = event.data || {}
  const time = timestamp(event)
  if (event.type === 'message.delta' || event.type === 'thinking.delta') {
    if (typeof data.text !== 'string' || !data.text) return timeline
    const type = event.type === 'message.delta' ? 'text' : 'thinking'
    const id = proseId(timeline, event, type)
    const existing = timeline.find((node) => node.id === id && node.type === type)
    const next = closeProse(timeline, event, id)
    return update(next, id, type, {
      startedAt: existing?.startedAt ?? time,
      finishedAt: existing?.finishedAt ?? null,
      status: existing?.status ?? 'running',
      ...(data.blockId !== undefined ? { blockId: data.blockId } : {}),
      text: `${existing?.text || ''}${data.text}`,
    })
  }
  if (event.type === 'thinking.completed') {
    const id = data.blockId !== undefined ? `thinking:${data.blockId}` : timeline.findLast((node) => node.type === 'thinking' && node.status === 'running')?.id
    if (!id || !timeline.some((node) => node.type === 'thinking' && node.id === id)) return timeline
    return update(timeline, id, 'thinking', { status: 'completed', finishedAt: time })
  }
  if (['tool.input.delta', 'tool.started', 'tool.completed'].includes(event.type)) {
    const id = data.id ?? `tool:event-${event.seq ?? timeline.length}`
    const existing = timeline.find((node) => node.id === id && node.type === 'tool')
    const next = closeProse(timeline, event)
    const patch = { startedAt: existing?.startedAt ?? time, finishedAt: existing?.finishedAt ?? null, status: existing?.status ?? 'running' }
    if (data.name !== undefined) patch.name = data.name
    if (event.type === 'tool.input.delta') patch.inputText = `${existing?.inputText || ''}${data.text || ''}`
    if (data.input !== undefined) patch.input = data.input
    if (event.type === 'tool.completed') {
      patch.status = data.isError ? 'failed' : 'completed'
      patch.finishedAt = time
      patch.output = data.output
      patch.isError = Boolean(data.isError)
    }
    return update(next, id, 'tool', patch)
  }
  if (['model.request.started', 'model.request.completed', 'model.request.failed'].includes(event.type)) {
    const id = data.id ?? `model:event-${event.seq ?? timeline.length}`
    const existing = timeline.find((node) => node.id === id && node.type === 'model')
    const ended = event.type !== 'model.request.started'
    // Completion may arrive while the assistant is still emitting buffered
    // text. Only a newly started model request is a prose boundary.
    const next = event.type === 'model.request.started' ? closeProse(timeline, event) : timeline
    return update(next, id, 'model', {
      startedAt: existing?.startedAt ?? time,
      finishedAt: ended ? time : null,
      status: ended ? (event.type === 'model.request.failed' ? 'failed' : 'completed') : 'running',
      ...modelFields(data),
    })
  }
  if (TERMINAL_EVENTS.has(event.type)) {
    const next = timeline.map((node) => node.status === 'running'
      ? { ...node, status: event.type === 'run.completed' && PROSE.has(node.type) ? 'completed' : 'interrupted', finishedAt: time }
      : node)
    // Runtime results often repeat text already streamed. Old logs may only
    // have a final result; retain that content without duplicating live text.
    if (!next.some((node) => node.type === 'text') && typeof data.content === 'string' && data.content) {
      next.push({ id: `text:result-${event.seq ?? next.length}`, type: 'text', status: 'completed', startedAt: time, finishedAt: time, text: data.content })
    }
    return next
  }
  return timeline
}
