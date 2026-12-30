import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import MarkdownContent from './MarkdownContent'
import FilePreview, { FileCards } from './FilePreview'
import { isRunActive } from '../lib/agentClient'
import { isDesktop } from '../lib/desktop'
import { toolFiles } from '../lib/fileReferences'
import { approvalReason } from '../lib/permissionMode'
import { activityItems, displayValue, elapsedLabel, legacyTimeline, toolPresentation, usageLabel } from '../lib/activityPresentation'
import './agent-activity.css'

function ActivityIcon({ name = 'tool', className = '' }) {
  const paths = {
    tool: <><path d="M14 6a4 4 0 0 0-5 5l-6 6a2 2 0 0 0 3 3l6-6a4 4 0 0 0 5-5l-3 3-3-3z" /></>,
    atom: <><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)" /><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(120 12 12)" /><ellipse cx="12" cy="12" rx="10" ry="4" /><circle cx="12" cy="12" r="1" /></>,
    model: <><rect x="5" y="5" width="14" height="14" rx="3" /><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" /><path d="M9 9h6v6H9z" /></>,
    list: <><path d="m3 6 1.5 1.5L7 4M10 6h11M3 13l1.5 1.5L7 11m3 2h11M4 20h1m5 0h11" /></>,
    file: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8m-8 4h5" /></>,
    write: <><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7" /><path d="m16 3 5 5-9 9-5 1 1-5zM14 5l5 5" /></>,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>,
    terminal: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
    sparkles: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 2v4m-2-2h4" /></>,
    chevron: <path d="m9 5 7 7-7 7" />,
    check: <path d="m5 12 4 4L19 6" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
    warning: <><circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 4h.01" /></>,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></>,
    shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" /><path d="m8 12 3 3 5-6" /></>,
    panel: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M14 4v16" /></>,
  }
  return <svg className={className} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.tool}</svg>
}

function useDisclosure(defaultOpen = false) {
  const [choice, setChoice] = useState(null)
  const open = choice ?? defaultOpen
  return [open, () => setChoice(!open), setChoice]
}

function Disclosure({ title, summary, summaryFollow = false, icon, status, meta, open, onToggle, children, className = '', action }) {
  const id = useId()
  return <div className={`agent-step ${className}${action ? ' agent-step--action' : ''}`} data-state={status} data-expanded={open || undefined}>
    <button type="button" className="agent-step__row" aria-expanded={open} aria-controls={id} onClick={onToggle}>
      <span className="agent-step__leading"><ActivityIcon name={open ? 'chevron' : icon} className={open ? 'agent-step__chevron is-open' : 'agent-step__idle'} />{!open && <ActivityIcon name="chevron" className="agent-step__hover" />}</span>
      <span className="agent-step__title">{title}</span>
      {summary && <><span className="agent-step__separator" aria-hidden="true" /><span className={`agent-step__summary${summaryFollow ? ' agent-step__summary--tail' : ''}`} title={summary}><span>{summary}</span></span></>}
      <span className="agent-step__meta">{meta}{status === 'running' && <span className="agent-live-dot" />}{['failed', 'interrupted'].includes(status) && <ActivityIcon name={status === 'failed' ? 'warning' : 'stop'} />}</span>
    </button>
    {action}
    {open && <div id={id} className="agent-step__details">{children}</div>}
  </div>
}

function ToolStep({ node, zh, onExpand, file, onOpenFile }) {
  const [open, toggle] = useDisclosure()
  const tool = toolPresentation(node, zh)
  const preparing = node.status === 'running' && tool.notStarted
  const openLabel = file && `${zh ? '在右侧打开' : 'Open beside the chat:'} ${file.name}`
  return <Disclosure className={`agent-tool${tool.skill ? ' agent-tool--skill' : ''}`} title={tool.title} summary={tool.summary} icon={tool.icon} status={node.status} open={open} onToggle={() => { if (!open) onExpand?.(); toggle() }} meta={node.finishedAt ? elapsedLabel(node.startedAt, node.finishedAt) : ''}
    action={file && onOpenFile && <button type="button" className="agent-step__open" onClick={() => onOpenFile(file)} aria-label={openLabel} title={openLabel}><ActivityIcon name="panel" /></button>}>
    <div className="agent-io">
      {(node.input != null || node.inputText) && <section><span className="agent-io__label">{zh ? '输入' : 'Input'}</span><pre>{displayValue(node.input ?? node.inputText)}</pre></section>}
      {node.output != null && <section><span className="agent-io__label">{zh ? '输出' : 'Output'}</span><pre className={node.isError ? 'agent-error-text' : ''}>{displayValue(node.output)}</pre></section>}
      {node.output == null && <div className="agent-io__waiting">{tool.notStarted ? (preparing ? (zh ? 'NeoHub 正在准备这一步要用的内容，还没有执行。' : 'The AI is preparing this step. It has not run yet.') : (zh ? '准备这一步时中断了，这一步没有执行。' : 'Preparing this step was interrupted. It did not run.')) : node.status === 'running' ? (zh ? '正在等这一步的结果…' : 'Waiting for this step’s result…') : (zh ? '这一步没有返回结果' : 'This step returned no result')}</div>}
    </div>
  </Disclosure>
}

function ThinkingStep({ node, zh, playback, cancelled }) {
  const running = node.status === 'running'
  const [open, toggle] = useDisclosure(running)
  const bodyRef = useRef(null)
  const follow = useRef(true)
  useEffect(() => {
    if (!open || !running || !follow.current) return
    const frame = requestAnimationFrame(() => { if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight })
    return () => cancelAnimationFrame(frame)
  }, [node.text, running, open])
  useEffect(() => {
    const body = bodyRef.current
    if (!body || !open || !running) return undefined
    const observer = new ResizeObserver(() => { if (follow.current) body.scrollTop = body.scrollHeight })
    if (body.firstElementChild) observer.observe(body.firstElementChild)
    return () => observer.disconnect()
  }, [open, running])
  const lines = (node.text || '').trim().split('\n').filter(Boolean)
  const summary = open ? '' : running ? lines.at(-1) : lines[0]
  return <Disclosure className="agent-thinking" title={zh ? '深度思考' : 'Thinking'} summary={summary} summaryFollow={running && !open} icon="atom" status={node.status} open={open} onToggle={toggle} meta={node.finishedAt ? elapsedLabel(node.startedAt, node.finishedAt) : ''}>
    <div className="agent-thinking__body" ref={bodyRef} onScroll={() => { const body = bodyRef.current; follow.current = body.scrollHeight - body.scrollTop - body.clientHeight <= 40 }}>
      <MarkdownContent content={node.text} smooth={playback} streaming={running} cancelled={cancelled} className={`agent-thinking__text${running ? ' is-streaming' : ''}`} language={zh ? 'zh' : 'en'} />
    </div>
  </Disclosure>
}

function ModelStep({ node, zh, retryStarted, active }) {
  const [open, toggle] = useDisclosure()
  const retried = node.status === 'failed' && node.willRetry
  const status = retried ? 'retried' : node.status
  const meta = retried ? (retryStarted ? (zh ? '已重试' : 'Retried') : active ? (zh ? '等待重试' : 'Retry pending') : (zh ? '重试未执行' : 'Retry not started')) : node.durationMs != null ? `${(node.durationMs / 1000).toFixed(1)}s` : ''
  return <Disclosure className="agent-model" title={zh ? '调用 AI' : 'AI call'} summary={node.model} icon="model" status={status} open={open} onToggle={toggle} meta={meta}>
    <dl className="agent-model__details">
      <div><dt>{zh ? '模型' : 'Model'}</dt><dd>{node.model || '—'}</dd></div>
      <div><dt>{zh ? '调用' : 'Call'}</dt><dd>{node.call ? `#${node.call}` : '—'}{node.attempt > 1 ? (zh ? ' · 自动重试' : ' · Automatic retry') : ''}</dd></div>
      <div><dt>{zh ? '响应方式' : 'Response'}</dt><dd>{['nonstreaming', 'json', 'nonstream'].includes(node.transport) ? (zh ? '一次性返回（备用方式）' : 'All at once (fallback)') : (zh ? '边生成边显示' : 'Streaming')}</dd></div>
      {node.message && <div className={retried ? '' : 'agent-error-text'}><dt>{zh ? '说明' : 'Details'}</dt><dd>{node.message}</dd></div>}
      {node.upstream?.requestId && <div><dt>Request ID</dt><dd>{node.upstream.requestId}</dd></div>}
    </dl>
  </Disclosure>
}

function ActivityGroup({ item, active, zh, playback, cancelled, files, onOpenFile }) {
  const running = active && (item.nodes.some((node) => node.status === 'running') || (item.nodes.at(-1)?.status === 'failed' && item.nodes.at(-1)?.willRetry))
  const singleTool = item.kind === 'tools' && item.nodes.length === 1
  const [open, toggle, setChoice] = useDisclosure(singleTool || (item.kind === 'reasoning' && running))
  const id = useId()
  const hasThinking = item.nodes.some((node) => node.type === 'thinking')
  const title = item.kind === 'tools' ? (zh ? `${item.nodes.length} 步操作` : `${item.nodes.length} steps`) : hasThinking ? (running ? (zh ? '正在思考' : 'Thinking') : (zh ? '思考过程' : 'Thinking process')) : (running ? (zh ? '等待 NeoHub 回应' : 'Waiting for the AI') : (zh ? '调用 AI' : 'AI calls'))
  return <div className="agent-process" data-active={running || undefined}>
    {!singleTool && <button className="agent-process__toggle" type="button" onClick={toggle} aria-expanded={open} aria-controls={id}><ActivityIcon name={item.kind === 'tools' ? 'list' : hasThinking ? 'atom' : 'model'} /><span>{title}</span><ActivityIcon name="chevron" className={open ? 'is-open' : ''} />{running && <span className="agent-live-dot" />}</button>}
    {(open || singleTool) && <div className={`agent-process__body${singleTool ? ' agent-process__body--single' : ''}`} id={id}>{item.nodes.map((node) => <Step key={node.id} node={node} zh={zh} active={active} playback={playback} cancelled={cancelled} file={files?.get(node.id)} onOpenFile={onOpenFile} onExpand={() => setChoice(true)} retryStarted={item.nodes.some((other) => other.type === 'model' && other.call === node.call + 1 && other.attempt > node.attempt)} />)}</div>}
  </div>
}

function Step({ node, zh, onExpand, retryStarted, active, playback, cancelled, file, onOpenFile }) {
  if (node.type === 'thinking') return <ThinkingStep node={node} zh={zh} playback={playback} cancelled={cancelled} />
  if (node.type === 'model') return <ModelStep node={node} zh={zh} retryStarted={retryStarted} active={active} />
  return <ToolStep node={node} zh={zh} onExpand={onExpand} file={file} onOpenFile={onOpenFile} />
}

function ApprovalCard({ run, approval, zh, onApproval }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const approve = async (behavior) => {
    setPending(true); setError('')
    try { await onApproval(run.id, approval.id, behavior) }
    catch (failure) { setError(failure.message); setPending(false) }
  }
  return <div className="agent-approval" role="region" aria-label={zh ? '操作确认' : 'Action approval'}>
    <div className="agent-approval__heading"><ActivityIcon name="shield" /><strong>{zh ? '需要你的确认' : 'Your approval is needed'}</strong><span>{toolPresentation({ name: approval.toolName, input: approval.input }, zh).title}</span></div>
    {approvalReason(approval.reason, zh) && <p className="agent-approval__reason">{approvalReason(approval.reason, zh)}</p>}
    <p>{zh ? 'NeoHub 要执行下面这个操作，需要你同意。允许：只执行这一次，然后继续任务。拒绝：这一步不执行，NeoHub 会换个办法或停下来说明。看不懂时可以先拒绝，再在对话里问它这一步要做什么。' : 'The AI wants to run the action below and needs your OK. Allow: it runs this once and the task continues. Deny: this step is skipped, and the AI tries another way or stops to explain. Not sure what it does? Deny, then ask in the chat.'}</p>
    <pre>{displayValue(approval.input)}</pre>
    {error && <p role="alert" className="agent-error-text">{error}</p>}
    <div className="agent-approval__actions"><button type="button" disabled={pending || !onApproval} onClick={() => approve('deny')}>{zh ? '拒绝' : 'Deny'}</button><button type="button" disabled={pending || !onApproval} onClick={() => approve('allow')}>{pending ? (zh ? '正在提交…' : 'Submitting…') : (zh ? '允许一次' : 'Allow once')}</button></div>
  </div>
}

export default function AgentActivity({ run, language = 'en', onApproval, onRetry, retryDisabled }) {
  const zh = language === 'zh'
  const active = isRunActive(run)
  const [now, setNow] = useState(Date.now)
  const [preview, setPreview] = useState(null)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState('')
  useEffect(() => {
    if (!active) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  const timeline = useMemo(() => run?.timeline?.length ? run.timeline : run ? legacyTimeline(run) : [], [run?.timeline, run?.tools, run?.content])
  const items = useMemo(() => activityItems(timeline), [timeline])
  const artifacts = useMemo(() => (run?.artifacts || []).map(file => ({ ...file, downloadUrl: `/api/runs/${run.id}/artifacts/${file.id}`, previewUrl: `/api/runs/${run.id}/artifacts/${file.id}?preview=1` })), [run?.artifacts, run?.id])
  const touched = useMemo(() => toolFiles(run, { artifacts, uploads: run?.files || [], local: isDesktop }), [run?.tools, run?.files, run?.id, artifacts])
  const linkable = useMemo(() => [...artifacts, ...touched.files], [artifacts, touched])
  // A file on this Mac stays open while the task keeps changing it, showing each new version.
  const shown = preview?.path ? touched.files.find(file => file.path === preview.path) || preview : preview
  if (!run) return null
  const labels = zh ? { queued: '等待执行', running: '正在处理', waiting_approval: '等待你的确认', completed: '已完成', failed: '没有完成', cancelled: '已停止' } : { queued: 'Queued', running: 'Working', waiting_approval: 'Awaiting approval', completed: 'Completed', failed: 'Task incomplete', cancelled: 'Stopped' }
  const lastRunning = timeline.findLast((node) => node.status === 'running' && node.type !== 'model') || timeline.findLast((node) => node.status === 'running')
  const liveLabel = lastRunning?.type === 'thinking' ? (zh ? '正在思考' : 'Thinking') : lastRunning?.type === 'tool' ? (lastRunning.input === undefined ? (zh ? '正在准备下一步' : 'Preparing the next step') : toolPresentation(lastRunning, zh).title) : lastRunning?.type === 'text' ? (zh ? '正在输出' : 'Writing') : (zh ? '等待 NeoHub 回应' : 'Waiting for the AI')
  const elapsed = elapsedLabel(run.startedAt || run.createdAt, run.finishedAt || (!active ? run.updatedAt : undefined), now)
  const status = <div className={`agent-status agent-status--${run.status}`} role="status" aria-live="polite">
      {active ? <span className="agent-status__spinner" aria-hidden="true" /> : <ActivityIcon name={run.status === 'completed' ? 'check' : run.status === 'cancelled' ? 'stop' : run.status === 'waiting_approval' ? 'shield' : 'warning'} />}
      <span className={active ? 'agent-status__shimmer' : undefined}>{run.status === 'running' ? liveLabel : labels[run.status] || run.status}</span>
      {!active && elapsed && <><span aria-hidden="true">·</span><span className="agent-status__time" aria-live="off">{elapsed}</span></>}
      {!active && run.usage?.modelCalls > 0 && <span className="agent-status__usage">{usageLabel(run.usage, zh)}</span>}
      {run.connection === 'reconnecting' && active && <span className="agent-status__connection">{zh ? '重新连接中…' : 'Reconnecting…'}</span>}
    </div>
  return <section className="agent-activity" aria-label={zh ? 'NeoHub 的工作过程' : 'What the AI did'}>
    <div className="agent-timeline">
      {items.map((item) => item.kind === 'text'
        ? <MarkdownContent key={item.id} content={item.nodes[0].text} smooth={run.livePlayback} streaming={active && item.nodes[0].status === 'running'} cancelled={['failed', 'cancelled'].includes(run.status)} className={`agent-answer${active && item.nodes[0].status === 'running' ? ' is-streaming' : ''}`} language={language} files={linkable} onFilePreview={setPreview} />
        : <ActivityGroup key={item.id} item={item} active={active} zh={zh} playback={run.livePlayback} cancelled={['failed', 'cancelled'].includes(run.status)} files={touched.byTool} onOpenFile={setPreview} />)}
    </div>
    {(run.approvals || []).map((approval) => <ApprovalCard key={approval.id} run={run} approval={approval} zh={zh} onApproval={onApproval} />)}
    <FileCards files={artifacts} label={zh ? '生成的文件' : 'Generated files'} language={language} onPreview={setPreview}/>
    <FileCards files={touched.changed} label={zh ? '修改的文件' : 'Changed files'} language={language} onPreview={setPreview}/>
    <FilePreview file={shown} onClose={() => setPreview(null)} language={language}/>
    {run.status === 'failed' && <div className="agent-failure" role="alert"><ActivityIcon name="warning" /><div><strong>{zh ? '这次没有完成' : 'This didn’t finish'}</strong><p>{typeof run.error === 'string' ? run.error : run.error?.message || (zh ? '这次没做完，可以再试一次。' : 'This didn’t finish. You can try again.')}</p>{run.artifacts?.length > 0 && <p>{zh ? '已经生成的文件还在上面，可以打开或下载。' : 'Files made so far are still above to open or download.'}</p>}</div></div>}
    {['failed', 'cancelled'].includes(run.status) && onRetry && <div className="agent-retry"><button type="button" disabled={retrying || retryDisabled} onClick={async () => { setRetrying(true); setRetryError(''); try { await onRetry(run) } catch (e) { setRetryError(e.message) } finally { setRetrying(false) } }}>{retrying ? (zh ? '正在提交…' : 'Submitting…') : (zh ? '再试一次' : 'Try again')}</button><span>{zh ? '会用当前选择的模型重新开始，之前做过的步骤（比如运行命令）可能会再做一遍。' : 'Starts again with the selected model; earlier steps, such as commands, may run again.'}</span>{retryError && <p role="alert">{retryError}</p>}</div>}
    {status}
  </section>
}
