// Tiny retro sound effects, synthesised with the Web Audio API (no audio files).
// Muted until the user turns sound on; the AudioContext is created on that click.

let ctx: AudioContext | null = null
let master: GainNode | null = null

function audio(): { ac: AudioContext; out: GainNode } | null {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as any).webkitAudioContext
    if (!AC) return null
    ctx = new AC() as AudioContext
    master = ctx.createGain()
    master.gain.value = 0.35
    master.connect(ctx.destination)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return { ac: ctx, out: master! }
}

function envelope(ac: AudioContext, peak: number, attack: number, decay: number, at = ac.currentTime) {
  const g = ac.createGain()
  g.gain.setValueAtTime(0.0001, at)
  g.gain.exponentialRampToValueAtTime(peak, at + attack)
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay)
  return g
}

function noise(ac: AudioContext, seconds: number) {
  const buf = ac.createBuffer(1, Math.ceil(ac.sampleRate * seconds), ac.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  const src = ac.createBufferSource()
  src.buffer = buf
  return src
}

export const sfx = {
  /** Call from the click that turns sound on (browsers require a user gesture). */
  unlock() {
    audio()
  },

  /** Soft key click, for file edits. */
  click() {
    const a = audio()
    if (!a) return
    const { ac, out } = a
    const t = ac.currentTime
    for (const [i, f] of [1900, 1500].entries()) {
      const o = ac.createOscillator()
      o.type = 'square'
      o.frequency.value = f
      const g = envelope(ac, 0.05, 0.002, 0.03, t + i * 0.06)
      o.connect(g).connect(out)
      o.start(t + i * 0.06)
      o.stop(t + i * 0.06 + 0.05)
    }
  },

  /** Bonk and buzz, for a failed run. */
  bonk() {
    const a = audio()
    if (!a) return
    const { ac, out } = a
    const t = ac.currentTime
    const o = ac.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(320, t)
    o.frequency.exponentialRampToValueAtTime(70, t + 0.22)
    o.connect(envelope(ac, 0.5, 0.004, 0.25)).connect(out)
    o.start(t)
    o.stop(t + 0.3)
    const buzz = ac.createOscillator()
    buzz.type = 'square'
    buzz.frequency.value = 92
    buzz.connect(envelope(ac, 0.07, 0.01, 0.18, t + 0.05)).connect(out)
    buzz.start(t + 0.05)
    buzz.stop(t + 0.3)
  },

  /** Wobbly boing, for a wasted read or context bloat. */
  boing() {
    const a = audio()
    if (!a) return
    const { ac, out } = a
    const t = ac.currentTime
    const o = ac.createOscillator()
    o.type = 'triangle'
    o.frequency.setValueAtTime(180, t)
    o.frequency.exponentialRampToValueAtTime(560, t + 0.12)
    o.frequency.exponentialRampToValueAtTime(210, t + 0.5)
    const lfo = ac.createOscillator()
    lfo.frequency.value = 14
    const depth = ac.createGain()
    depth.gain.value = 40
    lfo.connect(depth).connect(o.frequency)
    o.connect(envelope(ac, 0.35, 0.01, 0.5)).connect(out)
    o.start(t)
    lfo.start(t)
    o.stop(t + 0.55)
    lfo.stop(t + 0.55)
  },

  /** Thermal-printer zip, for the receipt. */
  zip() {
    const a = audio()
    if (!a) return
    const { ac, out } = a
    const t = ac.currentTime
    const dur = 1.1
    const src = noise(ac, dur)
    const band = ac.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.value = 2600
    band.Q.value = 1.4
    // The print head stutters: gate the noise with a fast square LFO.
    const gate = ac.createGain()
    gate.gain.value = 0.5
    const lfo = ac.createOscillator()
    lfo.type = 'square'
    lfo.frequency.value = 34
    const lfoDepth = ac.createGain()
    lfoDepth.gain.value = 0.5
    lfo.connect(lfoDepth).connect(gate.gain)
    const env = ac.createGain()
    env.gain.setValueAtTime(0.0001, t)
    env.gain.exponentialRampToValueAtTime(0.3, t + 0.05)
    env.gain.setValueAtTime(0.3, t + dur - 0.15)
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(band).connect(gate).connect(env).connect(out)
    // Low motor hum underneath.
    const motor = ac.createOscillator()
    motor.type = 'sawtooth'
    motor.frequency.value = 110
    const motorLp = ac.createBiquadFilter()
    motorLp.type = 'lowpass'
    motorLp.frequency.value = 400
    motor.connect(motorLp).connect(envelope(ac, 0.05, 0.05, dur - 0.05)).connect(out)
    src.start(t)
    lfo.start(t)
    motor.start(t)
    src.stop(t + dur)
    lfo.stop(t + dur)
    motor.stop(t + dur)
  },
}
