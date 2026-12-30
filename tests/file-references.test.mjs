import test from 'node:test'
import assert from 'node:assert/strict'
import { referencedFile, toolFiles } from '../src/lib/fileReferences.js'

test('resolves real generated file links while rejecting unrelated schemes and ambiguous basenames', () => {
  const file = { name: 'report.html', downloadUrl: '/api/runs/r/artifacts/id' }
  for (const href of ['report.html', '/workspace/outputs/r/report.html', 'sandbox:/workspace/outputs/r/report.html', 'file:///workspace/report.html']) assert.equal(referencedFile(href, [file]), file)
  for (const href of ['https://example.com/report.html', '//example.com/report.html', 'javascript:report.html', 'other.html', '%E0']) assert.equal(referencedFile(href, [file]), null)
  assert.equal(referencedFile('report.html', [file, { ...file }]), null)
})

test('a file on this Mac answers only to its own path or bare name', () => {
  const local = { id: 'local:/Users/me/Downloads/notes/plan.md', name: 'plan.md', path: '/Users/me/Downloads/notes/plan.md' }
  for (const href of ['file:///Users/me/Downloads/notes/plan.md', '/Users/me/Downloads/notes/plan.md', 'plan.md']) assert.equal(referencedFile(href, [local]), local)
  assert.equal(referencedFile('/Users/me/Desktop/plan.md', [local]), null)
  const output = { name: 'plan.md', downloadUrl: '/api/runs/r/artifacts/id' }
  assert.equal(referencedFile('/Users/me/Downloads/notes/plan.md', [output, local]), local)
})

test('the files a task read or changed resolve to its outputs, its uploads, or (on the desktop) the file itself', () => {
  const runId = '1c207712-4cfe-4c69-b1ed-2342b427d9e2'
  const tool = (id, name, file_path, extra = {}) => ({ id, name, input: { file_path }, status: 'completed', isError: false, ...extra })
  const run = {
    id: runId,
    tools: [
      tool('read', 'Read', '/Users/me/Downloads/infra.md'),
      tool('edit-1', 'Edit', '/Users/me/Downloads/infra.md'),
      tool('write', 'Write', `/Users/me/FantasyAI/chat/outputs/${runId}/report.md`),
      tool('pending', 'Write', `/Users/me/FantasyAI/chat/outputs/${runId}/later.md`),
      tool('upload', 'Read', `/Users/me/FantasyAI/chat/uploads/${runId}/brief.pdf`),
      tool('edit-2', 'Edit', '/Users/me/Downloads/infra.md'),
      tool('notes', 'Read', '/Users/me/notes.txt'),
      tool('failed', 'Write', '/Users/me/denied.md', { isError: true, status: 'failed' }),
      tool('relative', 'Write', 'scratch.md'),
      { id: 'bash', name: 'Bash', input: { command: 'ls' }, status: 'completed' },
    ],
  }
  const report = { id: 'a1', name: 'report.md', previewUrl: `/api/runs/${runId}/artifacts/a1?preview=1` }
  const brief = { id: 'b1', name: 'brief.pdf', previewUrl: '/api/attachments/b1/preview' }
  const { byTool, changed, files } = toolFiles(run, { artifacts: [report], uploads: [brief], local: true })
  const infra = byTool.get('read')
  assert.deepEqual(infra, { id: 'local:/Users/me/Downloads/infra.md', name: 'infra.md', path: '/Users/me/Downloads/infra.md', detail: '/Users/me/Downloads', previewUrl: `/api/runs/${runId}/files/edit-2?preview=1` })
  assert.equal(byTool.get('edit-1'), infra, 'every call naming a path opens the same file, through the newest call')
  assert.equal(byTool.get('write'), report)
  assert.equal(byTool.get('upload'), brief)
  for (const id of ['pending', 'failed', 'relative', 'bash']) assert.equal(byTool.has(id), false, id)
  assert.deepEqual(changed, [infra], 'only files it wrote or edited, and never its outputs')
  assert.deepEqual(files.map(file => file.name), ['infra.md', 'notes.txt'])

  const web = toolFiles(run, { artifacts: [report], uploads: [brief] })
  assert.deepEqual([...web.byTool.keys()], ['write', 'upload'])
  assert.deepEqual(web.changed, [])
})
