import test from 'node:test'
import assert from 'node:assert/strict'
import { activityItems, displayValue, toolPresentation, usageLabel } from '../src/lib/activityPresentation.js'
import { applyTimelineEvent } from '../src/lib/runTimeline.js'

test('process groups preserve interleaved narrative and stable identity as streaming grows', () => {
  const timeline = [
    { id: 'm1', type: 'model' }, { id: 'r1', type: 'thinking', text: 'Think' },
    { id: 't1', type: 'text', text: 'I will read it.' },
    { id: 'a', type: 'tool' }, { id: 'b', type: 'tool' },
    { id: 'm2', type: 'model' }, { id: 't2', type: 'text', text: 'The result.' },
  ]
  const items = activityItems(timeline)
  assert.deepEqual(items.map(item => item.kind), ['reasoning', 'text', 'tools', 'reasoning', 'text'])
  assert.deepEqual(items.flatMap(item => item.nodes.map(node => node.id)), timeline.map(node => node.id))
  assert.equal(activityItems(timeline.slice(0, 1))[0].id, items[0].id)
  assert.equal(activityItems(timeline.slice(0, 4))[2].id, items[2].id)
})

test('tool summaries describe real inputs and classify only explicit skill calls', () => {
  assert.equal(toolPresentation({ name: 'Write', input: { file_path: '/work/output/game.html', content: 'secret long code' } }, true).summary, '/work/output/game.html')
  assert.equal(toolPresentation({ name: 'Read', input: { file_path: '/skills/SKILL.md' } }).skill, false)
  assert.equal(toolPresentation({ name: 'Skill', input: { skill: 'design-review' } }).summary, 'design-review')
  assert.equal(toolPresentation({ name: 'Skill', input: {} }).skill, true)
  assert.equal(displayValue([{ type: 'text', text: 'line one' }, { type: 'text', text: 'line two' }]), 'line one\nline two')
})

test('streamed Write arguments remain file generation until the tool actually starts', () => {
  let timeline = applyTimelineEvent([], { type: 'tool.input.delta', data: { id: 'write', name: 'Write', text: '{"file_path":"slides.html","content":"<!doctype html>' } })
  assert.equal(toolPresentation(timeline[0], true).title, '正在生成文件内容')
  assert.equal(toolPresentation(timeline[0], true).summary, '写入文件 · 尚未执行')
  timeline = applyTimelineEvent(timeline, { type: 'tool.started', data: { id: 'write', name: 'Write', input: { file_path: 'slides.html', content: '<!doctype html>' } } })
  assert.equal(toolPresentation(timeline[0], true).title, '写入文件')
  assert.equal(toolPresentation(timeline[0], true).summary, 'slides.html')
})

test('interrupted argument generation never claims the tool executed', () => {
  for (const [name, zhLabel, enLabel] of [['Write', '写入文件', 'Write file'], ['Bash', '运行命令', 'Run command'], ['Skill', 'Skill', 'Skill']]) {
    let timeline = applyTimelineEvent([], { type: 'tool.input.delta', data: { id: name, name, text: '{' } })
    timeline = applyTimelineEvent(timeline, { type: 'run.failed', data: { message: 'Agent 执行超时。' } })
    const tool = toolPresentation(timeline[0], true)
    assert.match(tool.title, /生成已中断|准备已中断/)
    assert.equal(tool.summary, `${zhLabel} · 未执行`)
    assert.equal(toolPresentation(timeline[0]).summary, `${enLabel} · Not run`)
  }
})

test('new usage shows accounted tokens with an explicit estimate count', () => {
  assert.equal(usageLabel({ modelCalls: 2, cumulativeTokens: 3290 }, true), '调用 AI 2 次 · 用量 3,290 token')
  assert.equal(usageLabel({ modelCalls: 1, cumulativeTokens: 74583, estimated: true, estimationReason: 'request_incomplete', estimatedCalls: 1 }, true), '调用 AI 1 次 · 用量 74,583 token · 其中 1 次用量是估算的')
  assert.equal(usageLabel({ modelCalls: 1, cumulativeTokens: 74583, estimated: true, estimationReason: 'usage_missing', estimatedCalls: 1 }, true), '调用 AI 1 次 · 用量 74,583 token · 其中 1 次用量是估算的')
  assert.equal(usageLabel({ modelCalls: 2, cumulativeTokens: 75000, cumulativeEstimated: true, estimatedCalls: 1 }, true), '调用 AI 2 次 · 用量 75,000 token · 其中 1 次用量是估算的')
  assert.equal(usageLabel({ modelCalls: 2, cumulativeTokens: 75000, cumulativeEstimated: true, estimatedCalls: 1 }), '2 AI calls · 75,000 tokens · 1 estimated')
})

test('legacy estimates without the new accounting breakdown remain unverified', () => {
  assert.equal(usageLabel({ modelCalls: 2, cumulativeTokens: 75000, cumulativeEstimated: true }, true), '调用 AI 2 次 · 用量统计不完整')
  assert.equal(usageLabel({ modelCalls: 1, cumulativeTokens: 74583, estimated: true }), '1 AI calls · Complete usage unavailable')
})
