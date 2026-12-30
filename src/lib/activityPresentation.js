// Keep narrative in the transcript. Only adjacent process blocks share a disclosure.
// This mirrors JoyAgent Work's messageActivityGroups without coupling to its Vue runtime.
export function activityItems(timeline = []) {
  const items = []
  for (const node of timeline) {
    if (!node || !['text', 'thinking', 'tool', 'model'].includes(node.type)) continue
    if (['text', 'thinking'].includes(node.type) && !node.text?.trim()) continue
    const kind = node.type === 'model' || node.type === 'thinking' ? 'reasoning' : node.type === 'tool' ? 'tools' : 'text'
    const previous = items.at(-1)
    if (kind !== 'text' && previous?.kind === kind) previous.nodes.push(node)
    else items.push({ id: `${kind}:${node.id}`, kind, nodes: [node] })
  }
  return items
}

export function displayValue(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every((part) => part?.type === 'text')) return value.map((part) => part.text || '').join('\n')
  return JSON.stringify(value, null, 2)
}

export function toolPresentation(node, zh = false) {
  const input = node.input && typeof node.input === 'object' ? node.input : {}
  const name = node.name || (zh ? '操作' : 'Action')
  const skill = /^(?:skill|skill_view|skill_run|skill_list|skill_manage)$/i.test(name)
  const notStarted = node.input === undefined && node.output === undefined && ['running', 'interrupted'].includes(node.status)
  const path = input.file_path || input.path || input.file || ''
  const labels = zh ? { Read: '读取文件', Write: '写入文件', Edit: '编辑文件', Glob: '查找文件', Grep: '在文件里搜索', Bash: '运行命令', WebFetch: '打开网页', WebSearch: '搜索网页' } : { Read: 'Read file', Write: 'Write file', Edit: 'Edit file', Glob: 'Find files', Grep: 'Search in files', Bash: 'Run command', WebFetch: 'Open webpage', WebSearch: 'Search the web' }
  let title = skill ? (zh ? '使用技能' : 'Use skill') : labels[name] || name
  let summary = skill ? input.skill || input.name || name : input.description || input.command || path || input.pattern || input.query || input.url || name
  if (node.isError) summary = displayValue(node.output).trim().split('\n')[0] || summary
  if (notStarted) {
    const interrupted = node.status === 'interrupted'
    title = name === 'Write'
      ? (zh ? (interrupted ? '文件内容生成已中断' : '正在生成文件内容') : (interrupted ? 'File generation interrupted' : 'Generating file content'))
      : (zh ? (interrupted ? '下一步操作准备已中断' : '正在准备下一步操作') : (interrupted ? 'Next step interrupted' : 'Preparing the next step'))
    summary = `${labels[name] || name} · ${zh ? (interrupted ? '未执行' : '尚未执行') : 'Not run'}`
  }
  return { title, summary: String(summary), name, skill, notStarted, icon: skill ? 'sparkles' : ({ Read: 'file', Write: 'write', Edit: 'write', Glob: 'search', Grep: 'search', Bash: 'terminal', WebFetch: 'search', WebSearch: 'search' }[name] || 'tool') }
}

export function usageLabel(usage, zh = false) {
  if (!(usage?.modelCalls > 0)) return ''
  const calls = zh ? `调用 AI ${usage.modelCalls} 次` : `${usage.modelCalls} AI calls`
  const tokens = usage.cumulativeTokens > 0 ? ` · ${zh ? '用量 ' : ''}${usage.cumulativeTokens.toLocaleString()} ${zh ? 'token' : 'tokens'}` : ''
  const estimatedCalls = Number.isSafeInteger(usage.estimatedCalls) ? usage.estimatedCalls : 0
  // Gateway estimates are charged conservatively. Keep the accounted total
  // visible and identify how many calls used the reservation estimate instead
  // of hiding all later exact usage behind a permanent warning.
  if (estimatedCalls > 0) return `${calls}${tokens} · ${zh ? `其中 ${estimatedCalls} 次用量是估算的` : `${estimatedCalls} estimated`}`
  if (usage.estimated || usage.cumulativeEstimated) return `${calls} · ${zh ? '用量统计不完整' : 'Complete usage unavailable'}`
  return `${calls}${tokens}`
}

export function elapsedLabel(start, end, now = Date.now()) {
  if (start == null || start === '') return ''
  const from = new Date(start).getTime()
  const to = end ? new Date(end).getTime() : now
  if (!Number.isFinite(from) || !Number.isFinite(to)) return ''
  const seconds = Math.max(0, (to - from) / 1000)
  if (seconds < 1) return `${seconds.toFixed(1)}s`
  if (seconds < 60) return `${Math.floor(seconds)}s`
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`
}

export function legacyTimeline(run) {
  // Old snapshots without an event projection have no recoverable interleaving.
  // Keep their known tools and answer visible; the server replays real logs on restart.
  return [...(run.tools || []).map((tool) => ({ ...tool, type: 'tool' })), ...(run.content ? [{ id: 'legacy-answer', type: 'text', status: 'completed', text: run.content }] : [])]
}
