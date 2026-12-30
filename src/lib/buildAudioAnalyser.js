class AudioAnalyserService {
  constructor() {
    this.audioCtx = null;
    this.micStream = null;
    this.micSource = null;
    this.analyser = null;
    this.synthGain = null;
    this.synthOscillator = null;
    this.dataArray = null;
    this.timeDataArray = null;
    this.isCapturing = false;
    this.isSynthesizing = false;
    this.synthInterval = null;
    this.simulatedVolume = 0;
  }
  initContext() {
    if (!this.audioCtx) {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      if (AudioCtxClass) {
        this.audioCtx = new AudioCtxClass();
      }
    }
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      this.audioCtx.resume();
    }
  }
  /** The shared AnalyserNode the particle canvas reads every frame. */
  ensureAnalyser() {
    this.initContext();
    if (!this.audioCtx) return null;
    if (!this.analyser) {
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.82;
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeDataArray = new Uint8Array(this.analyser.frequencyBinCount);
    }
    return this.analyser;
  }
  /**
   * Feed any node from this.audioCtx (e.g. lab-mode reply playback) into the
   * analyser, so the particles react to real speech, not a simulation.
   */
  attachSource(node) {
    if (!this.ensureAnalyser()) return false;
    this.externalSources = this.externalSources || new Set();
    node.connect(this.analyser);
    this.externalSources.add(node);
    this.isCapturing = true;
    return true;
  }
  detachSource(node) {
    if (!this.externalSources?.has(node)) return;
    try { node.disconnect(this.analyser); } catch { /* already disconnected */ }
    this.externalSources.delete(node);
    this.isCapturing = Boolean(this.micSource) || this.externalSources.size > 0;
  }
  /**
   * Start listening to microphone stream and connect to AnalyserNode
   */
  async startMic() {
    try {
      if (!this.ensureAnalyser()) return false;
      if (!this.micStream) {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      }
      if (this.micSource) {
        this.micSource.disconnect();
      }
      this.micSource = this.audioCtx.createMediaStreamSource(this.micStream);
      this.micSource.connect(this.analyser);
      this.isCapturing = true;
      return true;
    } catch (err) {
      console.warn("Microphone access denied or not available, fallback to audio simulation:", err);
      this.isCapturing = false;
      return false;
    }
  }
  /**
   * Stop microphone input
   */
  stopMic() {
    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    this.isCapturing = Boolean(this.externalSources?.size);
  }
  /**
   * Start simulated audio reaction (e.g. for AI speaking waveform simulation)
   */
  startSpeakingSimulation(intensity = 0.7) {
    this.isSynthesizing = true;
    this.simulatedVolume = intensity;
  }
  /**
   * Stop simulated audio reaction
   */
  stopSpeakingSimulation() {
    this.isSynthesizing = false;
    this.simulatedVolume = 0;
  }
  /**
   * Retrieve current normalized frequency & volume (0.0 to 1.0)
   */
  getAudioData() {
    if (this.isSynthesizing) {
      const now = performance.now() * 5e-3;
      const basePulse = Math.sin(now * 3) * 0.3 + Math.cos(now * 7) * 0.2 + 0.5;
      const vol = Math.max(0.1, Math.min(1, basePulse * this.simulatedVolume));
      const freqs = [];
      for (let i = 0; i < 32; i++) {
        const wave = Math.sin(now * 4 + i * 0.4) * 0.5 + 0.5;
        freqs.push(wave * vol);
      }
      return {
        volume: vol,
        rawVolume: vol * 255,
        frequencies: freqs,
        bass: vol * 1.2,
        mid: vol * 0.9,
        treble: vol * 0.6
      };
    }
    if (!this.analyser || !this.dataArray || !this.isCapturing) {
      return {
        volume: 0,
        rawVolume: 0,
        frequencies: new Array(32).fill(0),
        bass: 0,
        mid: 0,
        treble: 0
      };
    }
    this.analyser.getByteFrequencyData(this.dataArray);
    let sum = 0;
    let bassSum = 0;
    let midSum = 0;
    let trebleSum = 0;
    const len = this.dataArray.length;
    const subLen = Math.floor(len / 3);
    const sampledFreqs = [];
    const step = Math.max(1, Math.floor(len / 32));
    for (let i = 0; i < len; i++) {
      const val = this.dataArray[i];
      sum += val;
      if (i < subLen) bassSum += val;
      else if (i < subLen * 2) midSum += val;
      else trebleSum += val;
      if (i % step === 0 && sampledFreqs.length < 32) {
        sampledFreqs.push(val / 255);
      }
    }
    const avg = sum / len;
    const normalized = avg / 255;
    return {
      volume: Math.min(1, normalized * 2.2),
      // boost sensitivity slightly for dramatic UI
      rawVolume: avg,
      frequencies: sampledFreqs,
      bass: bassSum / subLen / 255,
      mid: midSum / subLen / 255,
      treble: trebleSum / (len - subLen * 2) / 255
    };
  }
  /**
   * Retrieve real-time amplitude time-domain waveform data (-1.0 to 1.0)
   */
  getWaveformData(sampleCount = 48) {
    if (this.isSynthesizing) {
      const now2 = performance.now() * 8e-3;
      const vol = this.simulatedVolume;
      const samples2 = [];
      for (let i = 0; i < sampleCount; i++) {
        const x = i / sampleCount * Math.PI * 4;
        const carrier = Math.sin(x * 2.5 + now2 * 5);
        const harmonic = Math.sin(x * 6 + now2 * 11) * 0.45;
        const envelope = Math.sin(i / (sampleCount - 1) * Math.PI);
        samples2.push((carrier + harmonic) * envelope * vol * 0.95);
      }
      return samples2;
    }
    if (this.analyser && this.timeDataArray && this.isCapturing) {
      this.analyser.getByteTimeDomainData(this.timeDataArray);
      const len = this.timeDataArray.length;
      const step = Math.max(1, Math.floor(len / sampleCount));
      const samples2 = [];
      for (let i = 0; i < sampleCount; i++) {
        const idx = Math.min(len - 1, i * step);
        const norm = (this.timeDataArray[idx] - 128) / 128;
        const envelope = Math.sin(i / (sampleCount - 1) * Math.PI);
        samples2.push(norm * envelope * 1.5);
      }
      return samples2;
    }
    const now = performance.now() * 3e-3;
    const samples = [];
    for (let i = 0; i < sampleCount; i++) {
      const x = i / sampleCount * Math.PI * 2;
      const breathWave = Math.sin(x * 2 + now * 2) * 0.08 * Math.sin(i / (sampleCount - 1) * Math.PI);
      samples.push(breathWave);
    }
    return samples;
  }
  destroy() {
    this.stopMic();
    this.stopSpeakingSimulation();
    if (this.audioCtx) {
      this.audioCtx.close();
      this.audioCtx = null;
    }
  }
  async dispose() {
    this.stopMic();
    this.stopSpeakingSimulation();
    const context = this.audioCtx;
    this.audioCtx = null;
    if (context && context.state !== "closed") await context.close();
  }
}
const audioAnalyser = new AudioAnalyserService();
export {
  AudioAnalyserService,
  audioAnalyser
};
