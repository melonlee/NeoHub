class JarvisSoundFXService {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.isEnabled = true;
    // The continuous low hum read as noise in lab mode; cue sounds stay on.
    this.ambient = false;
    this.volume = 0.35;
    // Master FX volume multiplier
    // Idle ambient drone nodes
    this.idleOsc1 = null;
    this.idleOsc2 = null;
    this.idleFilter = null;
    this.idleGain = null;
    this.idleLfo = null;
    this.idleLfoGain = null;
    // Thinking pulse telemetry timer
    this.thinkingTimer = null;
    this.currentState = "idle";
    this.lastChirpTime = 0;
  }
  initAudio() {
    if (!this.ctx) {
      const AudioCtxClass = window.AudioContext || window.webkitAudioContext;
      if (AudioCtxClass) {
        this.ctx = new AudioCtxClass();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.isEnabled ? this.volume : 0, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {
      });
    }
  }
  setEnabled(enabled) {
    this.isEnabled = enabled;
    if (this.masterGain && this.ctx) {
      const targetGain = enabled ? this.volume : 0;
      this.masterGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.05);
    }
    if (enabled && this.ambient && !this.idleGain) {
      this.startIdleHum();
    }
  }
  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      const targetGain = this.isEnabled ? this.volume : 0;
      this.masterGain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.05);
    }
  }
  /**
   * Continuous subtle low-frequency electrical magnetic reactor hum
   */
  startIdleHum() {
    this.initAudio();
    if (!this.ctx || !this.masterGain) return;
    if (this.idleOsc1) return;
    try {
      this.idleOsc1 = this.ctx.createOscillator();
      this.idleOsc2 = this.ctx.createOscillator();
      this.idleFilter = this.ctx.createBiquadFilter();
      this.idleGain = this.ctx.createGain();
      this.idleOsc1.type = "sine";
      this.idleOsc1.frequency.setValueAtTime(54, this.ctx.currentTime);
      this.idleOsc2.type = "triangle";
      this.idleOsc2.frequency.setValueAtTime(108, this.ctx.currentTime);
      this.idleFilter.type = "lowpass";
      this.idleFilter.frequency.setValueAtTime(160, this.ctx.currentTime);
      this.idleFilter.Q.setValueAtTime(2.5, this.ctx.currentTime);
      this.idleLfo = this.ctx.createOscillator();
      this.idleLfoGain = this.ctx.createGain();
      this.idleLfo.type = "sine";
      this.idleLfo.frequency.setValueAtTime(0.2, this.ctx.currentTime);
      this.idleLfoGain.gain.setValueAtTime(35, this.ctx.currentTime);
      this.idleLfo.connect(this.idleFilter.frequency);
      this.idleLfo.start();
      this.idleGain.gain.setValueAtTime(0.045, this.ctx.currentTime);
      this.idleOsc1.connect(this.idleFilter);
      this.idleOsc2.connect(this.idleFilter);
      this.idleFilter.connect(this.idleGain);
      this.idleGain.connect(this.masterGain);
      this.idleOsc1.start();
      this.idleOsc2.start();
    } catch (e) {
      console.warn("Audio idle hum failed to start:", e);
    }
  }
  /**
   * Update audio ambient profile based on Jarvis state machine
   */
  setState(state) {
    this.initAudio();
    const prev = this.currentState;
    this.currentState = state;
    if (!this.ctx || !this.masterGain) return;
    if (this.ambient && !this.idleGain) {
      this.startIdleHum();
    }
    if (this.idleGain) {
      const now = this.ctx.currentTime;
      if (state === "idle") {
        this.idleGain.gain.setTargetAtTime(0.045, now, 0.2);
        if (this.idleFilter) {
          this.idleFilter.frequency.setTargetAtTime(160, now, 0.3);
        }
      } else if (state === "listening") {
        this.idleGain.gain.setTargetAtTime(0.025, now, 0.2);
        if (this.idleFilter) {
          this.idleFilter.frequency.setTargetAtTime(220, now, 0.2);
        }
      } else if (state === "thinking") {
        this.idleGain.gain.setTargetAtTime(0.065, now, 0.15);
        if (this.idleFilter) {
          this.idleFilter.frequency.setTargetAtTime(380, now, 0.25);
        }
      } else if (state === "speaking") {
        this.idleGain.gain.setTargetAtTime(0.015, now, 0.2);
      }
    }
    if (state === "thinking") {
      this.startThinkingPulses();
    } else {
      this.stopThinkingPulses();
    }
    if (state === "listening" && prev !== "listening") {
      this.playListeningChime();
    }
    if (prev === "thinking" && (state === "speaking" || state === "idle")) {
      this.playShockwaveBurst();
    }
  }
  /**
   * Procedural computing telemetry pulses (Iron Man Jarvis Data Flow blips)
   */
  startThinkingPulses() {
    this.stopThinkingPulses();
    if (!this.isEnabled) return;
    let step = 0;
    const playNextPulse = () => {
      if (this.currentState !== "thinking") return;
      this.playTelemetryBlip(step);
      step++;
      const delay = Math.max(75, 170 - Math.min(95, step * 4));
      this.thinkingTimer = window.setTimeout(playNextPulse, delay);
    };
    playNextPulse();
  }
  stopThinkingPulses() {
    if (this.thinkingTimer !== null) {
      clearTimeout(this.thinkingTimer);
      this.thinkingTimer = null;
    }
  }
  /**
   * Single quantum computing telemetry blip
   */
  playTelemetryBlip(step) {
    if (!this.ctx || !this.masterGain || !this.isEnabled) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      const baseFreqs = [740, 880, 1175, 1318, 1568, 1760, 2093, 2349];
      const freq = baseFreqs[(step + Math.floor(Math.random() * 3)) % baseFreqs.length];
      osc.type = Math.random() < 0.6 ? "sine" : "triangle";
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * (1 + (Math.random() * 0.15 - 0.07)), now + 0.04);
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(freq, now);
      filter.Q.setValueAtTime(3, now);
      gain.gain.setValueAtTime(1e-3, now);
      gain.gain.linearRampToValueAtTime(0.04, now + 8e-3);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + 0.045);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.05);
    } catch (e) {
    }
  }
  /**
   * Listening activation tone
   */
  playListeningChime() {
    if (!this.ctx || !this.masterGain || !this.isEnabled) return;
    try {
      const now = this.ctx.currentTime;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(587.33, now);
      osc1.frequency.exponentialRampToValueAtTime(880, now + 0.14);
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(1174.66, now);
      osc2.frequency.exponentialRampToValueAtTime(1760, now + 0.14);
      gain.gain.setValueAtTime(1e-3, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + 0.22);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(this.masterGain);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.25);
      osc2.stop(now + 0.25);
    } catch (e) {
    }
  }
  /**
   * Holographic plasma shockwave & release burst on model response
   */
  playShockwaveBurst() {
    if (!this.ctx || !this.masterGain || !this.isEnabled) return;
    try {
      const now = this.ctx.currentTime;
      const subOsc = this.ctx.createOscillator();
      const subGain = this.ctx.createGain();
      subOsc.type = "sine";
      subOsc.frequency.setValueAtTime(140, now);
      subOsc.frequency.exponentialRampToValueAtTime(42, now + 0.35);
      subGain.gain.setValueAtTime(0.08, now);
      subGain.gain.exponentialRampToValueAtTime(1e-4, now + 0.4);
      subOsc.connect(subGain);
      subGain.connect(this.masterGain);
      subOsc.start(now);
      subOsc.stop(now + 0.42);
      const noiseBuffer = this.ctx.createBuffer(1, this.ctx.sampleRate * 0.25, this.ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < noiseBuffer.length; i++) {
        output[i] = Math.random() * 2 - 1;
      }
      const whiteNoise = this.ctx.createBufferSource();
      whiteNoise.buffer = noiseBuffer;
      const noiseFilter = this.ctx.createBiquadFilter();
      noiseFilter.type = "bandpass";
      noiseFilter.frequency.setValueAtTime(600, now);
      noiseFilter.frequency.exponentialRampToValueAtTime(3200, now + 0.15);
      noiseFilter.Q.setValueAtTime(3.5, now);
      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(1e-3, now);
      noiseGain.gain.linearRampToValueAtTime(0.05, now + 0.04);
      noiseGain.gain.exponentialRampToValueAtTime(1e-4, now + 0.25);
      whiteNoise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(this.masterGain);
      whiteNoise.start(now);
      whiteNoise.stop(now + 0.28);
    } catch (e) {
    }
  }
  /**
   * Tactile electrostatic particle disturbance shimmer on pointer interaction
   */
  playParticleDisturbance(intensity = 0.5) {
    const nowMs = performance.now();
    if (nowMs - this.lastChirpTime < 80) return;
    this.lastChirpTime = nowMs;
    if (!this.ctx || !this.masterGain || !this.isEnabled) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const freq = 1400 + Math.random() * 1200;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.7, now + 0.035);
      const level = Math.min(0.025, 8e-3 + intensity * 0.015);
      gain.gain.setValueAtTime(level, now);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + 0.038);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.04);
    } catch (e) {
    }
  }
  /**
   * UI tactile button click
   */
  playUiClick() {
    if (!this.ctx || !this.masterGain || !this.isEnabled) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1200, now);
      osc.frequency.exponentialRampToValueAtTime(600, now + 0.025);
      gain.gain.setValueAtTime(0.03, now);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + 0.03);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.035);
    } catch (e) {
    }
  }
  destroy() {
    this.stopThinkingPulses();
    if (this.idleOsc1) {
      try {
        this.idleOsc1.stop();
        this.idleOsc2?.stop();
        this.idleLfo?.stop();
      } catch (e) {
      }
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {
      });
      this.ctx = null;
    }
  }
  async dispose() {
    this.stopThinkingPulses();
    if (this.idleOsc1) {
      try {
        this.idleOsc1.stop();
        this.idleOsc2?.stop();
        this.idleLfo?.stop();
      } catch {
      }
    }
    this.idleOsc1 = null;
    this.idleOsc2 = null;
    this.idleLfo = null;
    // Forget nodes of the closed context so the next session starts a fresh hum.
    this.idleGain = null;
    this.idleFilter = null;
    this.currentState = null;
    const context = this.ctx;
    this.ctx = null;
    this.masterGain = null;
    if (context && context.state !== "closed") await context.close();
  }
}
const jarvisSoundFX = new JarvisSoundFXService();
export {
  JarvisSoundFXService,
  jarvisSoundFX
};
