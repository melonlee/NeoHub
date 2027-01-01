import { audioAnalyser } from './buildAudioAnalyser.js'

const PLAYBACK_RATE = 24000
const FRAME_SAMPLES = 320 // 20 ms at 16 kHz

// Resamples the microphone (usually 48 kHz) to 16 kHz mono PCM16 and posts one
// 20 ms frame at a time. Runs on the audio thread, so capture never stalls.
const CAPTURE_WORKLET = `
class Pcm16kCapture extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.t = 0; this.prev = 0; this.frame = new Int16Array(${FRAME_SAMPLES}); this.n = 0 }
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (!input) return true
    let t = this.t
    while (t < input.length) {
      const i = Math.floor(t), f = t - i
      const a = i < 0 ? this.prev : input[i], b = i + 1 < input.length ? input[i + 1] : input[input.length - 1]
      const v = Math.max(-1, Math.min(1, a + (b - a) * f))
      this.frame[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff
      if (this.n === ${FRAME_SAMPLES}) { this.port.postMessage(this.frame.buffer, [this.frame.buffer]); this.frame = new Int16Array(${FRAME_SAMPLES}); this.n = 0 }
      t += this.step
    }
    this.t = t - input.length
    this.prev = input[input.length - 1]
    return true
  }
}
registerProcessor('pcm16k-capture', Pcm16kCapture)
`

/**
 * One lab-mode voice session. States: connecting → idle ⇄ listening →
 * thinking → speaking → idle; 'closed' at the end. Reply audio and the
 * microphone both feed the shared analyser that drives the particle canvas.
 */
export function createVoiceLabSession({ excerpt = '', onState, onUserText, onReplyText, onTurn, onReady, onTask, onProjection, onError, onClose } = {}) {
  let socket, ctx, workletNode, sink, playGain
  let state = 'connecting', muted = false, closed = false
  let nextAt = 0, audioDone = false, replyText = ''
  // Smoothed level of the microphone itself (after echo cancellation): tells a
  // real interruption from the reply leaking back in through the speakers.
  let micLevel = 0
  const ECHO_LEVEL = 0.012
  const sources = new Set()
  const setState = next => { if (next !== state && !closed) { state = next; onState?.(next) } }

  const playing = () => sources.size > 0
  function stopPlayback() {
    for (const source of sources) { try { source.stop() } catch { /* already ended */ } }
    sources.clear()
    nextAt = 0
  }
  function settleAfterReply() {
    if (audioDone && !playing() && (state === 'speaking' || state === 'thinking')) setState('idle')
  }
  function play(buffer) {
    const usable = buffer.byteLength - (buffer.byteLength % 2)
    if (!usable || !ctx) return
    const pcm = new Int16Array(buffer, 0, usable / 2)
    const floats = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i += 1) floats[i] = pcm[i] / 0x8000
    const clip = ctx.createBuffer(1, floats.length, PLAYBACK_RATE)
    clip.copyToChannel(floats, 0)
    const source = ctx.createBufferSource()
    source.buffer = clip
    source.connect(playGain)
    // Chunks are queued back to back; a short lead absorbs network jitter.
    const at = Math.max(ctx.currentTime + 0.04, nextAt)
    source.start(at)
    nextAt = at + clip.duration
    sources.add(source)
    source.onended = () => { sources.delete(source); settleAfterReply() }
    setState('speaking')
  }

  function handleEvent(event) {
    switch (event.type) {
      case 'ready': setState('idle'); if (muted) send({ type: 'mute' }); onReady?.(event); break
      case 'user.start':
        // Barge-in: the user talks over the reply, so drop what is queued. A
        // quiet microphone means the "speech" is our own reply echoing back.
        if (playing()) {
          if (micLevel < ECHO_LEVEL) break
          stopPlayback(); send({ type: 'cancel' })
        }
        setState('listening')
        break
      case 'user.partial': onUserText?.(event.text, false); break
      case 'user.final': onUserText?.(event.text, true); replyText = ''; audioDone = false; setState('thinking'); break
      case 'reply.delta': replyText += event.text; onReplyText?.(replyText, false); break
      case 'reply.done': onReplyText?.(replyText, true); break
      case 'audio.start': audioDone = false; break
      case 'audio.done': audioDone = true; settleAfterReply(); break
      case 'turn.done': onTurn?.(event); if (!playing()) { audioDone = true; settleAfterReply() } break
      case 'task.started': case 'task.step': case 'task.file': case 'task.done': onTask?.(event); break
      case 'announce': replyText = event.text; onReplyText?.(replyText, true); break
      case 'projection.open': onProjection?.(event.file); break
      case 'projection.close': onProjection?.(null); break
      case 'canceled': stopPlayback(); setState('idle'); break
      case 'error': onError?.(event); break
      case 'closed': break
      default: break
    }
  }
  const send = value => { if (socket?.readyState === WebSocket.OPEN) socket.send(typeof value === 'string' || value instanceof ArrayBuffer ? value : JSON.stringify(value)) }

  async function start() {
    // A refused WebSocket handshake hides its reason from the page, so check the
    // voice allowance first (and spare free accounts a microphone prompt).
    try {
      const usage = await fetch('/api/account/usage', { credentials: 'same-origin' }).then(response => (response.ok ? response.json() : null))
      if (usage?.voice && usage.voice.remaining <= 0) throw Object.assign(new Error('VOICE_QUOTA'), { code: usage.voice.limit ? 'VOICE_QUOTA_EXCEEDED' : 'VOICE_NOT_INCLUDED' })
    } catch (error) { if (error.code) throw error }
    const micReady = await audioAnalyser.startMic()
    if (!micReady) throw Object.assign(new Error('MIC_DENIED'), { code: 'MIC_DENIED' })
    ctx = audioAnalyser.audioCtx
    await ctx.resume()
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }))
    try { await ctx.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }
    workletNode = new AudioWorkletNode(ctx, 'pcm16k-capture')
    // The worklet must sit in a rendered graph to run; a muted sink keeps it silent.
    sink = ctx.createGain(); sink.gain.value = 0
    audioAnalyser.micSource.connect(workletNode); workletNode.connect(sink); sink.connect(ctx.destination)
    playGain = ctx.createGain()
    playGain.connect(ctx.destination)
    audioAnalyser.attachSource(playGain)

    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/lab/voice`)
    socket.binaryType = 'arraybuffer'
    if (excerpt) socket.onopen = () => send({ type: 'task.excerpt', text: excerpt })
    socket.onmessage = message => {
      if (message.data instanceof ArrayBuffer) play(message.data)
      else { try { handleEvent(JSON.parse(message.data)) } catch { /* ignore malformed */ } }
    }
    socket.onclose = event => { if (!closed) { stop(); onClose?.(event.code) } }
    socket.onerror = () => onError?.({ code: 'SOCKET_ERROR', message: '' })
    workletNode.port.onmessage = message => {
      const frame = new Int16Array(message.data)
      let sum = 0
      for (let i = 0; i < frame.length; i += 4) sum += (frame[i] / 0x8000) ** 2
      micLevel = micLevel * 0.8 + Math.sqrt(sum / (frame.length / 4)) * 0.2
      if (!muted && socket.readyState === WebSocket.OPEN) socket.send(message.data)
    }
  }

  function setMuted(value) {
    if (muted === value) return
    muted = value
    send({ type: muted ? 'mute' : 'unmute' })
    if (muted && state === 'listening') setState('idle')
  }

  function stop() {
    if (closed) return
    closed = true
    stopPlayback()
    send({ type: 'close' })
    try { socket?.close() } catch { /* ignore */ }
    try { audioAnalyser.micSource?.disconnect(workletNode) } catch { /* ignore */ }
    workletNode?.disconnect(); sink?.disconnect()
    if (playGain) { audioAnalyser.detachSource(playGain); playGain.disconnect() }
    audioAnalyser.stopMic()
  }

  return { start, stop, setMuted, cancelTask: () => send({ type: 'cancel_task' }), reportProjection: (open, name) => send({ type: 'projected', open, name }), interrupt: () => { if (playing()) { stopPlayback(); send({ type: 'cancel' }); setState('idle') } }, get state() { return state }, get muted() { return muted } }
}
