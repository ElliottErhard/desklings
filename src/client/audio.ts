// Tiny WebAudio synth — every sound is generated in code, no files (slop-proof
// rule). The context unlocks on the first user gesture (autoplay policy).

const STORE_KEY = 'desklings-muted';

class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastKnock = 0;
  muted = false;

  constructor() {
    try {
      this.muted = localStorage.getItem(STORE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  // Call from a pointerdown; creates/resumes the context and starts ambience.
  unlock(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.startAmbient();
    }
    void this.ctx.resume();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(STORE_KEY, this.muted ? '1' : '0');
    } catch {
      // Private-mode storage failures shouldn't kill the toggle.
    }
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  // ---- one-shots ----------------------------------------------------------

  // Soft rustle when picking something up.
  grab(): void {
    this.noise(0.09, 1300, 0.9, 0.14);
  }

  // Velocity-scaled thock for prop impacts (0..1).
  knock(v: number): void {
    const now = performance.now();
    if (now - this.lastKnock < 80) return;
    this.lastKnock = now;
    this.tone(78 + v * 46, 0.13, 0.22 * v, 'sine', 0, 55);
    this.noise(0.05, 700, 1, 0.1 * v, 'lowpass');
  }

  // Gentle set-down on release.
  drop(): void {
    this.knock(0.45);
  }

  // Rising chime arpeggio + sparkle for the catch.
  catch(): void {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      this.tone(f, 0.5, 0.13, 'sine', i * 0.09);
      this.tone(f * 2, 0.3, 0.03, 'triangle', i * 0.09);
    });
    this.noise(0.5, 5200, 0.6, 0.05, 'highpass');
  }

  // Downward sting when a prop tumbles off the desk.
  lose(): void {
    this.tone(300, 0.38, 0.16, 'sawtooth', 0, 140);
    this.tone(150, 0.38, 0.1, 'triangle', 0.04, 78);
  }

  // Sadder double-fall when the hunt resets.
  fail(): void {
    this.tone(260, 0.4, 0.15, 'sawtooth', 0, 130);
    this.tone(196, 0.55, 0.15, 'sawtooth', 0.22, 98);
  }

  // Light-switch click.
  click(): void {
    this.tone(1500, 0.05, 0.12, 'square');
    this.noise(0.03, 2600, 1, 0.08, 'highpass');
  }

  // Phone vibrate against the desk.
  buzz(): void {
    this.tone(70, 0.28, 0.14, 'square', 0, 60);
    this.tone(140, 0.28, 0.06, 'triangle');
  }

  // Soft UI blip (monitor tap).
  blip(): void {
    this.tone(880, 0.12, 0.1, 'sine');
    this.tone(1320, 0.12, 0.05, 'sine', 0.05);
  }

  // Wet splash for a coffee spill.
  splash(): void {
    this.noise(0.35, 900, 0.7, 0.14, 'lowpass');
    this.noise(0.25, 2400, 0.8, 0.06, 'bandpass');
  }

  // Keyboard keycap clack.
  clack(v = 0.6): void {
    this.tone(2100 + Math.random() * 700, 0.03, 0.06 * v, 'square');
    this.noise(0.025, 3200, 1, 0.05 * v, 'highpass');
  }

  // Leafy rustle when the plant is brushed.
  rustle(): void {
    this.noise(0.18, 3400, 0.6, 0.09, 'highpass');
  }

  // Soft "fwip" when a tissue pops up.
  pop(): void {
    this.tone(520, 0.09, 0.09, 'sine', 0, 940);
    this.noise(0.05, 2000, 1, 0.04, 'bandpass');
  }

  // Bass thump from the speaker.
  thump(): void {
    this.tone(60, 0.24, 0.2, 'sine', 0, 40);
    this.tone(120, 0.12, 0.06, 'triangle');
  }

  // ---- internals -----------------------------------------------------------

  // Very quiet room tone: low filtered noise + a faint mains-ish hum.
  private startAmbient(): void {
    if (!this.ctx || !this.master || !this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 200;
    const g = this.ctx.createGain();
    g.gain.value = 0.012;
    src.connect(f).connect(g).connect(this.master);
    src.start();
    const hum = this.ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 92;
    const hg = this.ctx.createGain();
    hg.gain.value = 0.005;
    hum.connect(hg).connect(this.master);
    hum.start();
  }

  private noise(dur: number, freq: number, q: number, gain: number, type: BiquadFilterType = 'bandpass'): void {
    if (!this.ctx || !this.master || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.7 + Math.random() * 0.6;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.4, dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType, when = 0, slideTo = 0): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo > 0) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }
}

export const sfx = new Sfx();
