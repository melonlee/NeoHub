import { jsx } from "react/jsx-runtime";
import { useEffect, useRef } from "react";
import { audioAnalyser } from "../lib/buildAudioAnalyser";
import { jarvisSoundFX } from "../lib/buildSoundFX";
const DEFAULT_PARTICLE_ZOOM = 1.68;
const JarvisParticleCanvas = ({
  state = "idle",
  theme = "monochrome",
  structure = "sphere",
  density = 1e3,
  sensitivity = 1.6,
  breathingSpeed = 1,
  className = "",
  charPulseTrigger = 0,
  presentationOnly = false
}) => {
  const canvasRef = useRef(null);
  const animFrameRef = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const structureRef = useRef(structure);
  structureRef.current = structure;
  const sensitivityRef = useRef(sensitivity);
  sensitivityRef.current = sensitivity;
  const breathingSpeedRef = useRef(breathingSpeed);
  breathingSpeedRef.current = breathingSpeed;
  const charPulseRef = useRef(charPulseTrigger);
  charPulseRef.current = charPulseTrigger;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;
    let width = canvas.width = canvas.parentElement?.clientWidth || 420;
    let height = canvas.height = canvas.parentElement?.clientHeight || 420;
    const handleResize = () => {
      if (!canvas || !canvas.parentElement) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.parentElement.getBoundingClientRect();
      const size = Math.min(rect.width, rect.height) || 400;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      width = size;
      height = size;
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    const resizeObserver = typeof ResizeObserver !== "undefined" && canvas.parentElement ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(canvas.parentElement);
    const MIN_ZOOM = 0.55;
    const MAX_ZOOM = 2.6;
    let targetZoom = DEFAULT_PARTICLE_ZOOM;
    let currentZoom = DEFAULT_PARTICLE_ZOOM;
    const particleCount = Math.max(400, Math.min(1800, density));
    const particles = [];
    const baseSphereRadius = width * 0.32;
    const phiRatio = (1 + Math.sqrt(5)) / 2;
    for (let i = 0; i < particleCount; i++) {
      const iNorm = i / particleCount;
      const theta = Math.acos(1 - 2 * (i + 0.5) / particleCount);
      const phi = 2 * Math.PI * i / phiRatio;
      const radiusOffset = (Math.random() - 0.5) * 16;
      const radius = baseSphereRadius + radiusOffset;
      const layerCount = 3;
      const itemsPerLayer = Math.ceil(particleCount / layerCount);
      const side = Math.ceil(Math.sqrt(itemsPerLayer));
      const layerIdx = Math.floor(i / itemsPerLayer);
      const inLayerIdx = i % itemsPerLayer;
      const row = Math.floor(inLayerIdx / side);
      const col = inLayerIdx % side;
      const normX = (col / Math.max(1, side - 1) - 0.5) * 2;
      const normY = (row / Math.max(1, side - 1) - 0.5) * 2;
      const normZ = (layerIdx / Math.max(1, layerCount - 1) - 0.5) * 2;
      const gridX = normX * (baseSphereRadius * 1.05);
      const gridY = normY * (baseSphereRadius * 1.05);
      const gridZ = normZ * (baseSphereRadius * 0.65);
      const polarBand = Math.floor((1 - Math.cos(theta)) * 0.5 * 31);
      const harmonicNoise = Math.floor(Math.sin(phi * 3 + i * 0.5) * 5);
      const freqBand = Math.max(0, Math.min(31, polarBand + harmonicNoise));
      particles.push({
        origTheta: theta,
        origPhi: phi,
        origRadius: radius,
        origGridX: gridX,
        origGridY: gridY,
        origGridZ: gridZ,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        disp: 0,
        repulseX: 0,
        repulseY: 0,
        baseSize: Math.random() < 0.2 ? 2.4 : Math.random() < 0.6 ? 1.7 : 1.1,
        shimmerPhase: Math.random() * Math.PI * 2,
        shimmerSpeed: 0.02 + Math.random() * 0.04,
        freqBand,
        trail: []
      });
    }
    let rotX = 0;
    let rotY = 0;
    let rotZ = 0;
    let time = 0;
    let targetPointerX = -1e3;
    let targetPointerY = -1e3;
    let pointerX = -1e3;
    let pointerY = -1e3;
    let isPointerActive = false;
    let pointerHoverIntensity = 0;
    let initialPinchDist = 0;
    let initialPinchZoom = DEFAULT_PARTICLE_ZOOM;
    const updatePointerPosition = (clientX, clientY) => {
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      targetPointerX = clientX - rect.left;
      targetPointerY = clientY - rect.top;
      isPointerActive = true;
    };
    const handlePointerMove = (e) => {
      updatePointerPosition(e.clientX, e.clientY);
    };
    const handlePointerDown = (e) => {
      updatePointerPosition(e.clientX, e.clientY);
    };
    const handlePointerLeave = () => {
      isPointerActive = false;
      targetPointerX = -1e3;
      targetPointerY = -1e3;
    };
    const handleWheel = (e) => {
      e.preventDefault();
      const delta = Math.max(-1, Math.min(1, -e.deltaY)) * 0.12;
      targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom + delta));
      if (!presentationOnly) jarvisSoundFX.playParticleDisturbance(0.15);
    };
    const getPinchDistance = (t1, t2) => {
      return Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
    };
    const handleTouchStart = (e) => {
      if (e.touches.length >= 2) {
        initialPinchDist = getPinchDistance(e.touches[0], e.touches[1]);
        initialPinchZoom = targetZoom;
      } else if (e.touches.length === 1) {
        updatePointerPosition(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const handleTouchMove = (e) => {
      if (e.touches.length >= 2 && initialPinchDist > 0) {
        e.preventDefault();
        const currentDist = getPinchDistance(e.touches[0], e.touches[1]);
        const scaleRatio = currentDist / initialPinchDist;
        targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, initialPinchZoom * scaleRatio));
      } else if (e.touches.length === 1) {
        updatePointerPosition(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const handleTouchEnd = (e) => {
      if (e.touches.length < 2) {
        initialPinchDist = 0;
      }
      if (e.touches.length === 0) {
        isPointerActive = false;
        targetPointerX = -1e3;
        targetPointerY = -1e3;
      }
    };
    const handleDoubleClick = (e) => {
      e.preventDefault();
      if (Math.abs(targetZoom - DEFAULT_PARTICLE_ZOOM) < 0.15) {
        targetZoom = 1.75;
      } else {
        targetZoom = DEFAULT_PARTICLE_ZOOM;
      }
      if (!presentationOnly) jarvisSoundFX.playParticleDisturbance(0.25);
    };
    if (!presentationOnly) {
      canvas.addEventListener("pointermove", handlePointerMove);
      canvas.addEventListener("pointerdown", handlePointerDown);
      canvas.addEventListener("pointerleave", handlePointerLeave);
      canvas.addEventListener("wheel", handleWheel, { passive: false });
      canvas.addEventListener("dblclick", handleDoubleClick);
      canvas.addEventListener("touchstart", handleTouchStart, { passive: false });
      canvas.addEventListener("touchmove", handleTouchMove, { passive: false });
      canvas.addEventListener("touchend", handleTouchEnd);
      canvas.addEventListener("touchcancel", handleTouchEnd);
    }
    const getColorPalette = (currentTheme) => {
      switch (currentTheme) {
        case "jarvis-cyan":
          return {
            primary: [0, 225, 255],
            // Bright electric cyan
            accent: [120, 245, 255],
            // Hologram light blue
            glow: "rgba(0, 225, 255, 0.45)",
            core: "rgba(0, 210, 255, 0.25)",
            ring: "rgba(0, 225, 255, 0.3)",
            isDark: false
          };
        case "stark-gold":
          return {
            primary: [255, 170, 0],
            // Stark arc gold
            accent: [255, 75, 45],
            // Iron Man crimson
            glow: "rgba(255, 170, 0, 0.5)",
            core: "rgba(255, 140, 0, 0.22)",
            ring: "rgba(255, 190, 40, 0.35)",
            isDark: false
          };
        case "quantum-emerald":
          return {
            primary: [16, 218, 146],
            // Quantum Emerald
            accent: [110, 255, 200],
            // Mint spark
            glow: "rgba(16, 218, 146, 0.45)",
            core: "rgba(16, 218, 146, 0.2)",
            ring: "rgba(16, 218, 146, 0.3)",
            isDark: false
          };
        case "cyber-violet":
          return {
            primary: [168, 85, 247],
            // Cyber Violet
            accent: [236, 72, 153],
            // Hot Pink
            glow: "rgba(168, 85, 247, 0.45)",
            core: "rgba(168, 85, 247, 0.2)",
            ring: "rgba(236, 72, 153, 0.3)",
            isDark: false
          };
        case "monochrome":
        default:
          return {
            primary: [40, 45, 55],
            // Sleek graphite / slate dark dots (matches screenshot)
            accent: [100, 110, 130],
            // Mid grey sparkles
            glow: "rgba(40, 45, 55, 0.2)",
            core: "rgba(40, 45, 55, 0.08)",
            ring: "rgba(60, 70, 85, 0.25)",
            isDark: false
          };
      }
    };
    const AUDIO_ATTACK_FACTOR = 0.08;
    const AUDIO_DECAY_FACTOR = 0.045;
    const SPECTRUM_DAMPING_FACTOR = 0.065;
    const PARTICLE_SPRING_DAMPING = 0.095;
    let smoothVolume = 0;
    let smoothBass = 0;
    let smoothMid = 0;
    const dampedFrequencies = new Float32Array(32).fill(0);
    let lastCharPulseValue = 0;
    let charPulseEnergy = 0;
    let charPulseWavePhase = 0;
    let prevState = stateRef.current;
    let collapseProgress = 0;
    let explosionEnergy = 0;
    let explosionShockwaves = [];
    let blastFlash = 0;
    let speakingGradientTransition = 0;
    let gridMorphProgress = structureRef.current === "grid" ? 1 : 0;
    let prevStructure = structureRef.current;
    const rayCount = 16;
    let radialRaysAngle = 0;
    const rayLengths = new Float32Array(rayCount).fill(0);
    const waveformSampleCount = 48;
    const dampedWaveform = new Float32Array(waveformSampleCount).fill(0);
    const render = () => {
      time += 0.016;
      const currentState = stateRef.current;
      const currentTheme = themeRef.current;
      const currentStructure = structureRef.current;
      const userSensitivity = sensitivityRef.current;
      const currentBreathingSpeed = breathingSpeedRef.current;
      const currentCharPulse = charPulseRef.current;
      if (currentState === "speaking") {
        speakingGradientTransition += (1 - speakingGradientTransition) * 0.08;
      } else {
        speakingGradientTransition += (0 - speakingGradientTransition) * 0.06;
      }
      if (currentStructure !== prevStructure) {
        if (prevStructure === "sphere" && currentStructure === "grid" || prevStructure === "grid" && currentStructure === "sphere") {
          if (!presentationOnly) jarvisSoundFX.playParticleDisturbance(0.4);
        }
        prevStructure = currentStructure;
      }
      const targetGridMorph = currentStructure === "grid" ? 1 : 0;
      gridMorphProgress += (targetGridMorph - gridMorphProgress) * 0.075;
      if (currentState !== prevState) {
        if (prevState === "thinking" && (currentState === "speaking" || currentState === "idle")) {
          explosionEnergy = 0.55;
          blastFlash = 0.45;
          explosionShockwaves.push(
            { radius: baseSphereRadius * 0.4, maxRadius: baseSphereRadius * 1.45, alpha: 0.65, speed: 4.8 }
          );
        }
        prevState = currentState;
      }
      if (currentState === "thinking") {
        collapseProgress += (1 - collapseProgress) * 0.055;
      } else {
        collapseProgress += (0 - collapseProgress) * 0.12;
      }
      if (explosionEnergy > 1e-3) {
        explosionEnergy *= 0.92;
      } else {
        explosionEnergy = 0;
      }
      if (blastFlash > 1e-3) {
        blastFlash *= 0.9;
      } else {
        blastFlash = 0;
      }
      if (currentCharPulse !== lastCharPulseValue) {
        lastCharPulseValue = currentCharPulse;
        charPulseEnergy = Math.min(0.6, charPulseEnergy + 0.18);
        charPulseWavePhase = 0;
      } else {
        charPulseEnergy *= 0.88;
      }
      charPulseWavePhase += 0.12;
      const palette = getColorPalette(currentTheme);
      const audio = audioAnalyser.getAudioData();
      const targetVolume = audio.volume * userSensitivity;
      const volFactor = targetVolume > smoothVolume ? AUDIO_ATTACK_FACTOR : AUDIO_DECAY_FACTOR;
      smoothVolume += (targetVolume - smoothVolume) * volFactor;
      const targetBass = audio.bass * userSensitivity;
      const bassFactor = targetBass > smoothBass ? AUDIO_ATTACK_FACTOR : AUDIO_DECAY_FACTOR;
      smoothBass += (targetBass - smoothBass) * bassFactor;
      const targetMid = audio.mid * userSensitivity;
      const midFactor = targetMid > smoothMid ? AUDIO_ATTACK_FACTOR : AUDIO_DECAY_FACTOR;
      smoothMid += (targetMid - smoothMid) * midFactor;
      const rawFrequencies = audio.frequencies;
      for (let b = 0; b < 32; b++) {
        const rawBin = (rawFrequencies[b] || 0) * userSensitivity;
        const binFactor = rawBin > dampedFrequencies[b] ? AUDIO_ATTACK_FACTOR : AUDIO_DECAY_FACTOR;
        dampedFrequencies[b] += (rawBin - dampedFrequencies[b]) * binFactor;
      }
      const rawWaveform = audioAnalyser.getWaveformData(waveformSampleCount);
      for (let w = 0; w < waveformSampleCount; w++) {
        const rawVal = (rawWaveform[w] || 0) * userSensitivity;
        const wFactor = Math.abs(rawVal) > Math.abs(dampedWaveform[w]) ? 0.38 : 0.18;
        dampedWaveform[w] += (rawVal - dampedWaveform[w]) * wFactor;
      }
      if (isPointerActive) {
        pointerHoverIntensity += (1 - pointerHoverIntensity) * 0.16;
        if (pointerX < -500) {
          pointerX = targetPointerX;
          pointerY = targetPointerY;
        } else {
          pointerX += (targetPointerX - pointerX) * 0.22;
          pointerY += (targetPointerY - pointerY) * 0.22;
        }
      } else {
        pointerHoverIntensity += (0 - pointerHoverIntensity) * 0.08;
        pointerX += (targetPointerX - pointerX) * 0.15;
        pointerY += (targetPointerY - pointerY) * 0.15;
      }
      ctx.clearRect(0, 0, width, height);
      const centerX = width / 2;
      const centerY = height / 2;
      currentZoom += (targetZoom - currentZoom) * 0.14;
      const breathingFrequency = 1.6 * currentBreathingSpeed;
      const breathingPhase = Math.sin(time * breathingFrequency);
      const respirationCurve = breathingPhase >= 0 ? Math.pow(breathingPhase, 1.15) : -Math.pow(Math.abs(breathingPhase), 0.9);
      const idleBreathingStrength = currentState === "idle" ? 0.065 : 0.035;
      const breathingScale = 1 + respirationCurve * idleBreathingStrength + charPulseEnergy * 0.025;
      const breathingBrightness = 0.88 + respirationCurve * 0.14 + charPulseEnergy * 0.2 + collapseProgress * 0.35 + blastFlash * 0.4;
      const collapseScale = 1 - collapseProgress * 0.65;
      const burstScale = 1 + explosionEnergy * 0.22;
      const compositeScale = collapseScale * burstScale * currentZoom * (currentState === "idle" ? 1 + respirationCurve * 0.025 : 1);
      let rotationSpeedY = 3e-3;
      let rotationSpeedX = 15e-4;
      let stateExpansion = 0;
      let waveExcitation = 0;
      if (pointerHoverIntensity > 0.02) {
        const normPtrX = (pointerX - centerX) / (width * 0.5);
        const normPtrY = (pointerY - centerY) / (height * 0.5);
        rotY += normPtrX * 6e-3 * pointerHoverIntensity;
        rotX -= normPtrY * 5e-3 * pointerHoverIntensity;
        if (pointerHoverIntensity > 0.08) {
          if (!presentationOnly) jarvisSoundFX.playParticleDisturbance(pointerHoverIntensity);
        }
      }
      switch (currentState) {
        case "idle":
          rotationSpeedY = 25e-4 * currentBreathingSpeed;
          rotationSpeedX = 12e-4 * currentBreathingSpeed;
          stateExpansion = respirationCurve * 6.5 * currentBreathingSpeed;
          waveExcitation = 0.05 + Math.abs(respirationCurve) * 0.03;
          break;
        case "listening":
          rotationSpeedY = 4e-3 + smoothVolume * 0.018;
          rotationSpeedX = 2e-3 + smoothBass * 0.012;
          stateExpansion = smoothVolume * 22 + Math.sin(time * 5) * 3;
          waveExcitation = 0.25 + smoothVolume * 0.55;
          break;
        case "thinking":
          const spinAcceleration = 1 + collapseProgress * 2.2;
          rotationSpeedY = 0.022 * spinAcceleration * currentBreathingSpeed;
          rotationSpeedX = 0.012 * spinAcceleration * currentBreathingSpeed;
          stateExpansion = Math.sin(time * 12) * 4;
          waveExcitation = 0.5;
          break;
        case "speaking":
          rotationSpeedY = 45e-4 + smoothMid * 8e-3;
          rotationSpeedX = 25e-4 + smoothBass * 6e-3;
          stateExpansion = smoothVolume * 16 + Math.sin(time * 3) * 3;
          waveExcitation = 0.18 + smoothVolume * 0.35;
          break;
      }
      rotY += rotationSpeedY;
      rotX += rotationSpeedX;
      rotZ += 6e-4;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);
      const cosZ = Math.cos(rotZ);
      const sinZ = Math.sin(rotZ);
      if (blastFlash > 0.05) {
        const flashGrad = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, baseSphereRadius * 1.1);
        flashGrad.addColorStop(0, `rgba(255, 255, 255, ${(blastFlash * 0.3).toFixed(2)})`);
        flashGrad.addColorStop(0.5, `rgba(${palette.accent[0]}, ${palette.accent[1]}, ${palette.accent[2]}, ${(blastFlash * 0.15).toFixed(2)})`);
        flashGrad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = flashGrad;
        ctx.beginPath();
        ctx.arc(centerX, centerY, baseSphereRadius * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      if (explosionShockwaves.length > 0) {
        ctx.save();
        for (let sIdx = explosionShockwaves.length - 1; sIdx >= 0; sIdx--) {
          const sw = explosionShockwaves[sIdx];
          sw.radius += sw.speed;
          sw.alpha *= 0.94;
          ctx.strokeStyle = `rgba(${palette.accent[0]}, ${palette.accent[1]}, ${palette.accent[2]}, ${sw.alpha.toFixed(2)})`;
          ctx.lineWidth = Math.max(0.8, (1 - sw.radius / sw.maxRadius) * 2);
          ctx.beginPath();
          ctx.arc(centerX, centerY, sw.radius, 0, Math.PI * 2);
          ctx.stroke();
          if (sw.radius >= sw.maxRadius || sw.alpha < 0.02) {
            explosionShockwaves.splice(sIdx, 1);
          }
        }
        ctx.restore();
      }
      const focalLength = 340;
      const len = particles.length;
      for (let i = 0; i < len; i++) {
        const p = particles[i];
        const freqVal = dampedFrequencies[p.freqBand] || 0;
        let theta = p.origTheta;
        let phi = p.origPhi;
        let r = p.origRadius;
        if (currentStructure === "reactor-core") {
          const layer = i % 5 - 2;
          theta = Math.PI / 2 + layer * 0.15;
          r = p.origRadius * (0.6 + i % 7 * 0.08);
        } else if (currentStructure === "ring-vortex") {
          theta = Math.PI / 2 + Math.sin(phi * 3 + time) * 0.35;
          r = p.origRadius * (0.8 + Math.cos(phi * 2) * 0.25);
        } else if (currentStructure === "quantum-cloud") {
          theta += Math.sin(phi * 5 + time * 0.55) * 0.2;
          r = p.origRadius * (0.72 + Math.sin(phi * 3 + p.origTheta * 4 + time * 0.7) * 0.22);
        }
        const harmonicWave = Math.sin(theta * 4 + phi * 3 + time * 2) * waveExcitation * 5;
        const charRipple = Math.sin(theta * 6 - charPulseWavePhase * 4) * charPulseEnergy * 3.5;
        const breathingResonance = 0.85 + respirationCurve * 0.15;
        const acousticBlast = freqVal * smoothVolume * 9 * breathingResonance;
        const quantumJitter = Math.sin(time * 20 + i * 2) * 1.2 * collapseProgress;
        const explosionBlast = (1 + Math.sin(theta * 4 + phi * 2) * 0.25) * explosionEnergy * 14;
        const equatorProximity = 1 - Math.abs(Math.cos(theta));
        const waveSampleIdx = Math.min(
          waveformSampleCount - 1,
          Math.max(0, Math.floor((phi / (Math.PI * 2) + 1) % 1 * waveformSampleCount))
        );
        const waveformAcousticResonance = Math.abs(dampedWaveform[waveSampleIdx] || 0) * equatorProximity * 13 * breathingResonance;
        const targetRadius = (r * compositeScale + stateExpansion + harmonicWave + acousticBlast + waveformAcousticResonance + charRipple + quantumJitter + explosionBlast) * breathingScale;
        const springSpeed = explosionEnergy > 0.1 ? 0.18 : PARTICLE_SPRING_DAMPING;
        p.disp += (targetRadius - (r + p.disp)) * springSpeed;
        const currentR = Math.max(12, r + p.disp);
        const sx = currentR * Math.sin(theta) * Math.cos(phi);
        const sy = currentR * Math.cos(theta);
        const sz = currentR * Math.sin(theta) * Math.sin(phi);
        const matrixScanWave = Math.sin(p.origGridX * 0.025 + p.origGridY * 0.025 + time * 3.2) * (waveExcitation * 12 + charPulseEnergy * 7);
        const matrixAcousticElevate = freqVal * smoothVolume * 16 * breathingResonance;
        const gx = p.origGridX * compositeScale;
        const gy = p.origGridY * compositeScale;
        const gz = (p.origGridZ + matrixScanWave + matrixAcousticElevate) * compositeScale * breathingScale;
        const mx = sx * (1 - gridMorphProgress) + gx * gridMorphProgress;
        const my = sy * (1 - gridMorphProgress) + gy * gridMorphProgress;
        const mz = sz * (1 - gridMorphProgress) + gz * gridMorphProgress;
        const x1 = mx * cosY + mz * sinY;
        const y1 = my;
        const z1 = -mx * sinY + mz * cosY;
        const x2 = x1;
        const y2 = y1 * cosX - z1 * sinX;
        const z2 = y1 * sinX + z1 * cosX;
        const x3 = x2 * cosZ - y2 * sinZ;
        const y3 = x2 * sinZ + y2 * cosZ;
        const z3 = z2;
        p.x = x3;
        p.y = y3;
        p.z = z3;
        const scale = focalLength / (focalLength + z3);
        const projX = centerX + x3 * scale;
        const projY = centerY + y3 * scale;
        const depthNorm = (z3 + baseSphereRadius) / (baseSphereRadius * 2);
        const clampedDepth = Math.max(0.15, Math.min(1, depthNorm));
        let targetAttractX = 0;
        let targetAttractY = 0;
        let pointerStimulation = 0;
        if (pointerHoverIntensity > 0.01) {
          const distCursorToCenter = Math.hypot(pointerX - centerX, pointerY - centerY);
          const gravityFieldReach = baseSphereRadius * 1.55;
          if (distCursorToCenter < gravityFieldReach) {
            const centerProximity = Math.max(0, 1 - distCursorToCenter / gravityFieldReach);
            const dx = pointerX - projX;
            const dy = pointerY - projY;
            const distToCursor = Math.hypot(dx, dy);
            const particleAttractDist = Math.max(130, baseSphereRadius * 0.95);
            if (distToCursor < particleAttractDist && distToCursor > 0.5) {
              const proximity = 1 - distToCursor / particleAttractDist;
              const gravityCurve = Math.pow(proximity, 1.4);
              const nx = dx / distToCursor;
              const ny = dy / distToCursor;
              const depthWeight = 0.5 + clampedDepth * 0.7;
              const pullForce = baseSphereRadius * 0.24 * gravityCurve * pointerHoverIntensity * depthWeight * (0.65 + centerProximity * 0.35);
              const swirlStrength = Math.sin(time * 3.5 + p.shimmerPhase) * 3.5 * proximity;
              targetAttractX = nx * pullForce + -ny * swirlStrength;
              targetAttractY = ny * pullForce + nx * swirlStrength;
              pointerStimulation = proximity * pointerHoverIntensity * depthWeight;
            }
          }
        }
        p.repulseX += (targetAttractX - p.repulseX) * 0.16;
        p.repulseY += (targetAttractY - p.repulseY) * 0.16;
        const finalProjX = projX + p.repulseX;
        const finalProjY = projY + p.repulseY;
        const shimmer = Math.sin(time * 3 + p.shimmerPhase) * 0.2 + 0.8;
        const isSpur = i % 23 === 0;
        let alpha = clampedDepth * shimmer * breathingBrightness + pointerStimulation * 0.35;
        if (currentState === "speaking" || currentState === "listening") {
          alpha = Math.min(1, alpha * (1 + freqVal * 0.8));
        }
        if (collapseProgress > 0.1) {
          alpha = Math.min(1, alpha * (1 + collapseProgress * 0.5));
        }
        if (explosionEnergy > 0.05) {
          alpha = Math.min(1, alpha * (1 + explosionEnergy * 0.5));
        }
        let rad = p.baseSize * scale * (0.8 + clampedDepth * 0.5) + pointerStimulation * 0.8;
        if (isSpur) {
          rad *= 1.3;
        }
        if (freqVal > 0.4) {
          rad += freqVal * 0.6;
        }
        const normY = Math.max(-1, Math.min(1, y3 / (baseSphereRadius * compositeScale || 1)));
        const normZ = Math.max(-1, Math.min(1, z3 / (baseSphereRadius * compositeScale || 1)));
        const idDispersion = (i * 37 + i % 11 * 23) % 100 / 100;
        const rotHarmonic = Math.sin(phi * 2 + time * 0.8);
        const spatialWarmth = Math.max(
          0,
          Math.min(
            1,
            0.5 + normY * 0.3 + normZ * 0.25 + rotHarmonic * 0.12 + (idDispersion - 0.5) * 0.2 + pointerStimulation * 0.35 + freqVal * 0.3
          )
        );
        let coldR = 0, coldG = 0, coldB = 0;
        let warmR = 0, warmG = 0, warmB = 0;
        if (currentTheme === "jarvis-cyan") {
          coldR = 0;
          coldG = 160;
          coldB = 235;
          warmR = 255;
          warmG = 145;
          warmB = 30;
        } else if (currentTheme === "stark-gold") {
          coldR = 255;
          coldG = 220;
          coldB = 130;
          warmR = 245;
          warmG = 55;
          warmB = 35;
        } else if (currentTheme === "quantum-emerald") {
          coldR = 0;
          coldG = 165;
          coldB = 160;
          warmR = 195;
          warmG = 240;
          warmB = 45;
        } else if (currentTheme === "cyber-violet") {
          coldR = 75;
          coldG = 45;
          coldB = 230;
          warmR = 245;
          warmG = 65;
          warmB = 145;
        } else {
          coldR = 48;
          coldG = 68;
          coldB = 92;
          warmR = 150;
          warmG = 135;
          warmB = 120;
        }
        const mappedBaseR = coldR + (warmR - coldR) * spatialWarmth;
        const mappedBaseG = coldG + (warmG - coldG) * spatialWarmth;
        const mappedBaseB = coldB + (warmB - coldB) * spatialWarmth;
        const useAccent = isSpur || freqVal > 0.6 && currentState !== "idle" || pointerStimulation > 0.45;
        let baseR = useAccent ? palette.accent[0] : mappedBaseR;
        let baseG = useAccent ? palette.accent[1] : mappedBaseG;
        let baseB = useAccent ? palette.accent[2] : mappedBaseB;
        const normFreq = Math.max(0, Math.min(1, p.freqBand / 31));
        let thermalR = 0, thermalG = 0, thermalB = 0;
        if (normFreq < 0.48) {
          const t = normFreq / 0.48;
          thermalR = Math.round(235 + (255 - 235) * t);
          thermalG = Math.round(28 + (140 - 28) * t);
          thermalB = Math.round(42 + (25 - 42) * t);
        } else {
          const t = (normFreq - 0.48) / 0.52;
          thermalR = Math.round(255 + (0 - 255) * t);
          thermalG = Math.round(140 + (195 - 140) * t);
          thermalB = Math.round(25 + (255 - 25) * t);
        }
        const activeBandEnergy = freqVal * (0.8 + smoothVolume * 1.6);
        const voiceEmissionThermal = currentState === "speaking" ? 0.65 : currentState === "listening" ? 0.35 : 0;
        const dynamicThermalWeight = Math.min(1, activeBandEnergy * 0.95 + voiceEmissionThermal + charPulseEnergy * 0.35);
        const finalR = Math.round(baseR * (1 - dynamicThermalWeight) + thermalR * dynamicThermalWeight);
        const finalG = Math.round(baseG * (1 - dynamicThermalWeight) + thermalG * dynamicThermalWeight);
        const finalB = Math.round(baseB * (1 - dynamicThermalWeight) + thermalB * dynamicThermalWeight);
        const rgb = [finalR, finalG, finalB];
        const isTrailCandidate = isSpur || i % 8 === 0 && (freqVal > 0.3 || currentState === "speaking") || pointerStimulation > 0.2;
        if (isTrailCandidate) {
          p.trail.unshift({ x: finalProjX, y: finalProjY, alpha, rad });
          if (p.trail.length > 3) {
            p.trail.pop();
          }
          if (p.trail.length >= 2) {
            const trailLen = p.trail.length;
            ctx.beginPath();
            ctx.moveTo(finalProjX, finalProjY);
            for (let t = 1; t < trailLen; t++) {
              ctx.lineTo(p.trail[t].x, p.trail[t].y);
            }
            const trailAlpha = alpha * 0.28;
            ctx.strokeStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${trailAlpha.toFixed(3)})`;
            ctx.lineWidth = Math.max(0.4, rad * 0.55);
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.stroke();
          }
        } else {
          if (p.trail.length > 0) p.trail.length = 0;
        }
        ctx.beginPath();
        ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
        ctx.arc(finalProjX, finalProjY, Math.max(0.5, rad), 0, Math.PI * 2);
        ctx.fill();
        if ((isSpur || speakingGradientTransition > 0.3) && clampedDepth > 0.7) {
          const glowAlpha = (clampedDepth - 0.7) * 0.4 * (isSpur ? 1 : speakingGradientTransition);
          ctx.shadowColor = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${glowAlpha.toFixed(2)})`;
          ctx.shadowBlur = 4;
          ctx.beginPath();
          ctx.arc(finalProjX, finalProjY, rad * 0.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      }
      if (pointerHoverIntensity > 0.05) {
        ctx.save();
        const pulseRing = 18 + Math.sin(time * 8) * 3;
        ctx.strokeStyle = `rgba(${palette.accent[0]}, ${palette.accent[1]}, ${palette.accent[2]}, ${(pointerHoverIntensity * 0.4).toFixed(2)})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(pointerX, pointerY, pulseRing, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        const crossLen = 5;
        ctx.beginPath();
        ctx.moveTo(pointerX - pulseRing - crossLen, pointerY);
        ctx.lineTo(pointerX - pulseRing + 2, pointerY);
        ctx.moveTo(pointerX + pulseRing - 2, pointerY);
        ctx.lineTo(pointerX + pulseRing + crossLen, pointerY);
        ctx.moveTo(pointerX, pointerY - pulseRing - crossLen);
        ctx.lineTo(pointerX, pointerY - pulseRing + 2);
        ctx.moveTo(pointerX, pointerY + pulseRing - 2);
        ctx.lineTo(pointerX, pointerY + pulseRing + crossLen);
        ctx.stroke();
        ctx.fillStyle = `rgba(${palette.accent[0]}, ${palette.accent[1]}, ${palette.accent[2]}, ${(pointerHoverIntensity * 0.7).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(pointerX, pointerY, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      animFrameRef.current = requestAnimationFrame(render);
    };
    animFrameRef.current = requestAnimationFrame(render);
    return () => {
      window.removeEventListener("resize", handleResize);
      resizeObserver?.disconnect();
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointerleave", handlePointerLeave);
      canvas.removeEventListener("wheel", handleWheel);
      canvas.removeEventListener("dblclick", handleDoubleClick);
      canvas.removeEventListener("touchstart", handleTouchStart);
      canvas.removeEventListener("touchmove", handleTouchMove);
      canvas.removeEventListener("touchend", handleTouchEnd);
      canvas.removeEventListener("touchcancel", handleTouchEnd);
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, [density, presentationOnly]);
  return /* @__PURE__ */ jsx(
    "div",
    {
      className: `relative flex items-center justify-center select-none ${className}`,
      children: /* @__PURE__ */ jsx(
        "canvas",
        {
          ref: canvasRef,
          "data-default-zoom": DEFAULT_PARTICLE_ZOOM,
          className: "w-full h-full max-w-[480px] max-h-[480px] object-contain pointer-events-auto cursor-crosshair touch-none transition-transform duration-300"
        }
      )
    }
  );
};
export {
  DEFAULT_PARTICLE_ZOOM,
  JarvisParticleCanvas
};
