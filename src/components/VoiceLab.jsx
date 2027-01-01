import React, { useCallback, useEffect, useRef, useState } from 'react'
import { JarvisParticleCanvas } from './JarvisParticleCanvas'
import { audioAnalyser } from '../lib/buildAudioAnalyser'
import { jarvisSoundFX } from '../lib/buildSoundFX'
import { createVoiceLabSession } from '../lib/voiceLabClient'
import { cancelRun, getRun } from '../lib/agentClient'
import { PREVIEW_URL, PreviewContent } from './FilePreview'
import './voice-lab.css'

// Same particle vocabulary as the homepage demo, now driven by the live session.
const STATES = {
  off: { canvas: 'idle', structure: 'sphere', zh: 'Build 待命', en: 'Build standby' },
  connecting: { canvas: 'thinking', structure: 'grid', zh: '正在接通', en: 'Connecting' },
  idle: { canvas: 'idle', structure: 'sphere', zh: '等待你的声音', en: 'Waiting for your voice' },
  listening: { canvas: 'listening', structure: 'ring-vortex', zh: '正在聆听', en: 'Listening' },
  thinking: { canvas: 'thinking', structure: 'reactor-core', zh: '正在理解', en: 'Understanding' },
  speaking: { canvas: 'speaking', structure: 'quantum-cloud', zh: '正在回应', en: 'Responding' },
  muted: { canvas: 'idle', structure: 'sphere', zh: '麦克风已静音', en: 'Microphone muted' },
  working: { canvas: 'idle', structure: 'grid', zh: '任务进行中', en: 'Working on it' },
}
const BARS = 36

const ERRORS = {
  MIC_DENIED: { zh: '没有拿到麦克风权限。请在浏览器地址栏允许麦克风后重试。', en: 'Microphone access was blocked. Allow it in the address bar and try again.' },
  VOICE_UNAVAILABLE: { zh: 'Build 语音暂时用不了，可以先用 Chat 打字。', en: 'Build voice is not configured on this server.' },
  VOICE_BUSY: { zh: '你已经在另一个窗口开启了 Build。', en: 'Build is already open in another window.' },
  TOKEN_QUOTA_EXCEEDED: { zh: '本周额度已用完，下周重置。', en: 'Your allowance resets next week.' },
  VOICE_NOT_INCLUDED: { zh: '请联系管理员开通 Build 语音权限。', en: 'Build voice requires creator access.' },
  VOICE_QUOTA_EXCEEDED: { zh: '本周的 Build 语音额度已用完，下周重置后可以继续。', en: 'This week’s Build voice allowance is used up.' },
}

const fmt = (value, zh) => Number(value || 0).toLocaleString(zh ? 'zh-CN' : 'en-US')

function PhoneIcon({ hangUp = false }) {
  // One handset; turned 135° it reads as "hang up", like a phone call screen.
  return <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={hangUp ? { transform: 'rotate(135deg)' } : undefined}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /></svg>
}

function MicIcon({ off = false }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />{off && <path d="M3 3l18 18" />}</svg>
}

/** Live waveform from the shared analyser: microphone while listening, reply audio while speaking. */
function Waveform({ state }) {
  const ref = useRef(null)
  useEffect(() => {
    let frame
    const bars = [...(ref.current?.children || [])]
    const draw = () => {
      const { frequencies = [], volume = 0 } = audioAnalyser.getAudioData()
      const gain = state === 'listening' ? 26 : state === 'speaking' ? 22 : state === 'thinking' ? 8 : 3
      bars.forEach((bar, index) => {
        const envelope = 0.45 + Math.sin((index / (BARS - 1)) * Math.PI) * 0.55
        const band = frequencies[Math.floor((index / BARS) * frequencies.length)] || 0
        const idle = state === 'thinking' ? (Math.sin(performance.now() / 90 + index * 0.6) + 1) / 2 : 0.15
        bar.style.setProperty('--voice-level', ((band * 0.7 + volume * 0.3 + idle * 0.25) * envelope * gain).toFixed(2))
      })
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [state])
  return <div ref={ref} className={`voice-lab__wave is-${state}`} aria-hidden="true">{Array.from({ length: BARS }, (_, index) => <i key={index} />)}</div>
}

/** Preview data for one produced file; refetched when `version` changes (the file was rewritten). */
function usePreview(file, version = 0) {
  const [state, setState] = useState({ data: null, error: '' })
  useEffect(() => {
    if (!file) return undefined
    setState({ data: null, error: '' })
    if (!PREVIEW_URL.test(file.previewUrl || '')) { setState({ data: null, error: 'unavailable' }); return undefined }
    const controller = new AbortController()
    fetch(file.previewUrl, { signal: controller.signal, credentials: 'same-origin' })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error?.message || 'Preview failed'); return body })
      .then(data => setState({ data, error: '' }))
      .catch(error => { if (!controller.signal.aborted) setState({ data: null, error: error.message }) })
    return () => controller.abort()
  }, [file?.id, file?.previewUrl, version])
  return state
}

const runFile = (run, file) => ({ id: file.id, name: file.name, size: file.size, runId: run.id, downloadUrl: `/api/runs/${run.id}/artifacts/${file.id}`, previewUrl: `/api/runs/${run.id}/artifacts/${file.id}?preview=1` })
const PRIMARY = [/\.html?$/i, /\.(pdf|pptx)$/i, /\.(md|docx)$/i, /\.(png|jpe?g|webp|gif|svg)$/i]
const primaryFile = files => [...files].sort((a, b) => (PRIMARY.findIndex(p => p.test(a.name)) + 1 || 9) - (PRIMARY.findIndex(p => p.test(b.name)) + 1 || 9))[0]

/** The particles project a produced file: a beam rises from the sphere and the file materializes above it. */
function Projection({ file, zh, language, onClose }) {
  const { data, error } = usePreview(file)
  return (
    <div className="voice-lab__projection" role="region" aria-label={`${zh ? '投影' : 'Projection'}: ${file.name}`}>
      {/* A cone of light from the sphere: soft fill, shimmering rays, specks rising to the screen. */}
      <span className="voice-lab__beam" aria-hidden="true"><i /><i /></span>
      <div key={file.id} className="voice-lab__screen">
        <span className="voice-lab__corners" aria-hidden="true"><i /><i /><i /><i /></span>
        <header>
          <i className="voice-lab__screen-dot" aria-hidden="true" />
          <strong title={file.name}>{file.name.split('/').pop()}</strong>
          <span>{zh ? '说“关闭”即可收起' : 'Say “close” to dismiss'}</span>
          {file.downloadUrl && <a href={file.downloadUrl} download={file.name.split('/').pop()}>{zh ? '下载' : 'Download'}</a>}
          <button type="button" onClick={onClose} aria-label={zh ? '关闭投影' : 'Close projection'}>×</button>
        </header>
        <div className="voice-lab__screen-body">
          {error ? <p className="voice-lab__screen-note">{zh ? '这个文件暂时无法投影，可以下载查看。' : 'This file cannot be projected; download it instead.'}</p>
            : !data ? <p className="voice-lab__screen-note">{zh ? '正在投影…' : 'Projecting…'}</p>
            : <PreviewContent file={file} data={data} language={language} />}
        </div>
      </div>
    </div>
  )
}

/** A live, non-interactive miniature of the main file while the task runs. */
function Thumbnail({ file, version, onOpen, zh }) {
  const { data } = usePreview(file, version)
  if (!data || !['html', 'svg', 'image'].includes(data.kind)) return null
  return (
    <button type="button" className="voice-lab__thumb" onClick={onOpen} aria-label={`${zh ? '投影' : 'Project'} ${file.name}`}>
      <span aria-hidden="true"><PreviewContent file={file} data={data} /></span>
    </button>
  )
}

/** The Agent task started by voice: request, live step, files, and what to do next. */
function TaskCard({ task, zh, onPreview, onCancel, onOpenConversation }) {
  const running = task.status === 'running'
  const label = running ? (task.step ? (zh ? `第 ${task.steps} 步 · ${task.step}` : `Step ${task.steps} · ${task.step}`) : (zh ? '准备中…' : 'Preparing…'))
    : task.status === 'completed' ? (zh ? '已完成' : 'Done') : task.status === 'failed' ? (zh ? '没有完成' : 'Failed') : (zh ? '已停止' : 'Stopped')
  return (
    <aside className={`voice-lab__task is-${task.status}`} aria-live="polite">
      <header>
        <span className="voice-lab__task-dot" aria-hidden="true" />
        <strong>{label}</strong>
        {running && <button type="button" onClick={onCancel}>{zh ? '取消任务' : 'Cancel'}</button>}
      </header>
      <p title={task.prompt}>{task.prompt}</p>
      {running && task.log.length > 0 && (
        <ol className="voice-lab__steps">{task.log.map((step, index) => <li key={step.n} className={index === task.log.length - 1 ? 'is-current' : ''}>{step.label}</li>)}</ol>
      )}
      {task.files.length > 0 && <Thumbnail file={primaryFile(task.files)} version={`${task.files.length}-${task.status}-${task.steps}`} onOpen={() => onPreview(primaryFile(task.files))} zh={zh} />}
      {task.files.length > 0 && (
        <ul>{task.files.map(file => <li key={file.id}><button type="button" onClick={() => onPreview(file)} title={file.name}><span>{file.name.split('/').pop()}</span><em>{zh ? '投影' : 'Project'}</em></button></li>)}</ul>
      )}
      {!running && task.status === 'completed' && task.files.length > 0 && <small className="voice-lab__task-tip">{zh ? '试试说“打开看看”' : 'Try saying “open it”'}</small>}
      {!running && <button type="button" className="voice-lab__task-open" onClick={onOpenConversation}>{zh ? '在对话中查看完整记录 →' : 'Open the full conversation →'}</button>}
    </aside>
  )
}

export default function VoiceLab({ brief = '', language = 'zh', onClose, onTaskPending, closing = false, exitRequest = 0, locked = false }) {
  const zh = language === 'zh'
  const [excerpt, setExcerpt] = useState(brief)
  const [status, setStatus] = useState('off')
  const [muted, setMuted] = useState(false)
  const [userText, setUserText] = useState('')
  const [replyText, setReplyText] = useState('')
  const [error, setError] = useState('')
  const [pulse, setPulse] = useState(0)
  const [voice, setVoice] = useState(null)
  const [task, setTask] = useState(null)
  const [projection, setProjection] = useState(null)
  const sessionRef = useRef(null)
  // Set once the session has a conversation worth opening (something said or made).
  const conversationRef = useRef({ id: null, used: false })
  const onTaskPendingRef = useRef(onTaskPending)
  onTaskPendingRef.current = onTaskPending
  const working = task?.status === 'running'
  const view = muted && status !== 'off' && status !== 'connecting' && status !== 'speaking' ? 'muted' : working && (status === 'idle' || status === 'muted') ? 'working' : status
  const look = STATES[view] || STATES.off
  const t = value => (zh ? value.zh : value.en)

  const stop = useCallback(() => {
    sessionRef.current?.stop()
    sessionRef.current = null
    setStatus('off'); setMuted(false)
  }, [])

  const taskRef = useRef(null)
  taskRef.current = task
  const pendingRunRef = useRef(null)
  const registerPendingTask = useCallback(() => {
    // A task still running keeps going in the workspace; the app tells the user when it is done.
    const running = taskRef.current?.status === 'running' ? taskRef.current : null
    if (!running || pendingRunRef.current === running.runId) return
    pendingRunRef.current = running.runId
    onTaskPendingRef.current?.({ runId: running.runId, prompt: running.prompt, conversationId: conversationRef.current.id })
  }, [])
  const exit = useCallback(() => {
    sessionRef.current?.stop(); sessionRef.current = null
    registerPendingTask()
    onClose?.(conversationRef.current.used ? conversationRef.current.id : null)
  }, [onClose, registerPendingTask])

  // Opened by voice (the server already knows) or by hand (tell it, so "close" works by voice too).
  const project = useCallback((file, { fromServer = false } = {}) => {
    setProjection(file)
    if (!fromServer) sessionRef.current?.reportProjection(Boolean(file), file?.name)
    if (file) setPulse(value => value + 1)
  }, [])

  // The sidebar's Chat switch: leave exactly as the exit button does.
  const exitRequestRef = useRef(exitRequest)
  useEffect(() => {
    if (exitRequest === exitRequestRef.current) return
    exitRequestRef.current = exitRequest
    if (!closing) exit()
  }, [exitRequest, closing, exit])

  const start = useCallback(async () => {
    if (sessionRef.current) return
    setError(''); setUserText(''); setReplyText(''); setStatus('connecting')
    const session = createVoiceLabSession({
      excerpt,
      // A new question starts with a clean slate; the previous answer leaves the screen.
      onState: next => { setStatus(next); if (next === 'listening') setReplyText('') },
      onReady: event => { conversationRef.current = { id: event.conversationId, used: false }; if (event.voice) setVoice(event.voice) },
      onTurn: event => { if (event.voice) setVoice(event.voice) },
      onTask: event => {
        conversationRef.current.used = true
        setPulse(value => value + 1)
        setTask(current => {
          if (event.type === 'task.started') return { runId: event.runId, prompt: event.prompt, status: 'running', step: '', steps: 0, log: [], files: [] }
          if (!current || current.runId !== event.runId) return current
          if (event.type === 'task.step') return { ...current, step: event.step, steps: event.count, log: [...current.log, { n: event.count, label: event.step }].slice(-4) }
          if (event.type === 'task.file') return current.files.some(file => file.id === event.file.id) ? current : { ...current, files: [...current.files, event.file] }
          return { ...current, status: event.status, files: event.files.length ? event.files : current.files }
        })
      },
      onProjection: file => project(file, { fromServer: true }),
      onUserText: (text, final) => { setUserText(text); setPulse(value => value + 1); if (final) conversationRef.current.used = true },
      onReplyText: (text, done) => { setReplyText(text); if (!done) setPulse(value => value + 1) },
      onError: event => setError(t(ERRORS[event.code] || { zh: event.message || 'Build 出了点问题，稍后再试。', en: 'Something went wrong in Build.' })),
      onClose: () => { sessionRef.current = null; setStatus('off') },
    })
    sessionRef.current = session
    try { await session.start() } catch (failure) {
      session.stop(); sessionRef.current = null; setStatus('off')
      setError(t(ERRORS[failure.code] || { zh: 'Build 没能打开，稍后再试。', en: 'Build could not start. Try again shortly.' }))
    }
  }, [zh, excerpt]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleMic = useCallback(() => {
    if (!sessionRef.current) { start(); return }
    const next = !muted
    sessionRef.current.setMuted(next)
    setMuted(next)
  }, [muted, start])

  // After a hang-up the task carries on; follow it by polling so the card still completes.
  useEffect(() => {
    if (!task || task.status !== 'running' || status !== 'off') return undefined
    const timer = setInterval(async () => {
      try {
        const run = await getRun(task.runId)
        const files = (run.artifacts || []).map(file => runFile(run, file))
        if (['completed', 'failed', 'cancelled'].includes(run.status)) setTask(current => current?.runId === run.id ? { ...current, status: run.status, files: files.length ? files : current.files } : current)
        else if (files.length) setTask(current => current?.runId === run.id && current.files.length !== files.length ? { ...current, files } : current)
      } catch { /* try again on the next tick */ }
    }, 4000)
    return () => clearInterval(timer)
  }, [task?.runId, task?.status, status]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the procedural sound bed in step with the particles.
  useEffect(() => { if (status !== 'off') jarvisSoundFX.setState(look.canvas) }, [status, look.canvas])
  useEffect(() => () => { registerPendingTask(); sessionRef.current?.stop(); jarvisSoundFX.dispose() }, [registerPendingTask])

  useEffect(() => {
    const onKey = event => {
      // Esc closes the projection first; only a second Esc leaves the lab.
      if (closing) return
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); if (projection) project(null); else exit() }
      if (event.code === 'Space' && !locked && !event.repeat && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(event.target.tagName)) { event.preventDefault(); toggleMic() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closing, exit, projection, project, toggleMic, locked])

  const live = status !== 'off' && status !== 'connecting'
  return (
    <section className={`voice-lab${closing ? ' is-closing' : ''}`} role="dialog" aria-modal="true" aria-label="Build">
      <header className="voice-lab__top">
        <span className={`voice-lab__sensor is-${view}`}><i />5500K Build · {t(look)}</span>
        <div className="voice-lab__top-actions">
          {voice && <span className="voice-lab__quota" title={zh ? '本周 Build 语音额度' : 'Build voice allowance this week'}>{zh ? '本周语音' : 'Voice this week'} {fmt(voice.used, zh)} / {fmt(voice.limit, zh)}</span>}
          <button type="button" className="voice-lab__exit" onClick={exit}>{zh ? '退出 Build' : 'Exit Build'}<kbd>Esc</kbd></button>
        </div>
      </header>

      {task && !projection && <TaskCard task={task} zh={zh} onPreview={file => project(file)} onCancel={() => sessionRef.current ? sessionRef.current.cancelTask() : cancelRun(task.runId).catch(() => {})} onOpenConversation={exit} />}

      <div className={`voice-lab__stage${projection ? ' is-projecting' : ''}`}>
        {projection && <Projection file={projection} zh={zh} language={language} onClose={() => project(null)} />}
        <JarvisParticleCanvas state={look.canvas} structure={look.structure} density={1400} sensitivity={look.canvas === 'thinking' ? 2.2 : 1.4} breathingSpeed={look.canvas === 'thinking' ? 1.65 : 0.9} charPulseTrigger={pulse} className="voice-lab__canvas" />
      </div>

      <div className="voice-lab__bottom">
        <Waveform state={look.canvas} />
        <div className="voice-lab__captions" aria-live="polite">
          {userText && <p className="voice-lab__user">{userText}</p>}
          {replyText ? <p className="voice-lab__reply">{replyText}</p> : locked ? (
            // Free accounts see what Build is for before anything can fail on them.
            <p className="voice-lab__hint">
              <strong>{zh ? 'Build 需要创作者权限' : 'Build requires creator access'}</strong>
              <span>{zh ? '请联系管理员为账号开通创作者权限。' : 'Ask your administrator to grant creator access.'}</span>
            </p>
          ) : (
            <p className="voice-lab__hint">
              <strong>{t(look)}</strong>
              <span>{live ? (zh ? <>直接说你想做什么，比如“做一个背化学元素的小游戏”。按 <kbd>空格键</kbd> 静音</> : <>Just say what you want to make, like “a game for memorising chemical elements”. Press <kbd>Space</kbd> to mute</>) : (zh ? <>点下方按钮或按 <kbd>空格键</kbd> 接通，然后说出你想做什么</> : <>Tap the button below or press <kbd>Space</kbd>, then say what you want to make</>)}</span>
            </p>
          )}
        </div>
        {excerpt && <span className="voice-lab__quota" title={excerpt}>{zh ? '文件任务附带摘录' : 'File task excerpt'} · {excerpt.slice(0,28)} {status === 'off' && <button type="button" className="lab-link" onClick={() => setExcerpt('')}>{zh ? '移除' : 'Remove'}</button>}</span>}
        {error && <p className="voice-lab__error" role="alert">{error}</p>}
        {/* A phone-call control: one button dials and hangs up; mute sits beside it during a call. */}
        {locked ? (
          <div className="voice-lab__actions">
            <button type="button" className="voice-lab__upgrade" onClick={() => exit()}>{zh ? '返回对话' : 'Back to chat'}</button>
          </div>
        ) : <div className={`voice-lab__actions${live ? ' is-live' : ''}`}>
          {live && <button type="button" className={`voice-lab__round${muted ? ' is-muted' : ''}`} onClick={toggleMic} aria-pressed={muted} aria-label={muted ? (zh ? '取消静音' : 'Unmute') : (zh ? '静音' : 'Mute')} title={zh ? '静音（空格键）' : 'Mute (Space)'}><MicIcon off={muted} /></button>}
          <button type="button" className={`voice-lab__call${live ? ' is-hangup' : ''}${status === 'connecting' ? ' is-connecting' : ''}`} onClick={live || status === 'connecting' ? stop : start} aria-label={live || status === 'connecting' ? (zh ? '挂断' : 'Hang up') : (zh ? '开始对话' : 'Start talking')}>
            <PhoneIcon hangUp={live || status === 'connecting'} />
          </button>
          {status === 'speaking' ? <button type="button" className="voice-lab__round voice-lab__round--text" onClick={() => sessionRef.current?.interrupt()}>{zh ? '打断' : 'Stop'}</button> : live && <span className="voice-lab__round voice-lab__round--spacer" aria-hidden="true" />}
        </div>}
        {!locked && <span className="voice-lab__call-label">{live ? (zh ? '通话中 · 点红色按钮挂断' : 'In call · red button hangs up') : status === 'connecting' ? (zh ? '正在接通…' : 'Connecting…') : (zh ? '点击开始对话' : 'Tap to start')}</span>}
      </div>
    </section>
  )
}
