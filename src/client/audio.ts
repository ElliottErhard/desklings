// Tiny WebAudio synth — every sound is generated in code, no files (slop-proof
// rule). The context unlocks on the first user gesture (autoplay policy).

const STORE_KEY = 'desklings-muted';

// The music is a BED, not a soundtrack: it sits under a game whose whole sensory job is
// letting you hear a prop knock and spot a critter. Loud enough to set the late-night
// mood, quiet enough that you forget it's there. There is no on-screen mute (the corner
// button was removed; `M` toggles), so the default has to be genuinely unobtrusive.
const MUSIC_LEVEL = 0.14;
// How far the music ducks while the clock is in its last seconds, so the ticks cut.
const MUSIC_DUCK = 0.5;
const BAR_SECONDS = 4.8; // slow — roughly 50bpm in 4/4

class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastKnock = 0;
  private musicTimer: number | null = null;
  private bar = 0;
  muted = false;

  constructor() {
    try {
      this.muted = localStorage.getItem(STORE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  // Call from a pointerdown; creates/resumes the context and starts ambience + music.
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
      // Music rides its own bus under the master, so the urgency duck can pull the
      // music down without touching the SFX that the duck exists to make audible.
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = MUSIC_LEVEL;
      this.musicGain.connect(this.master);
      this.startAmbient();
      this.startMusic();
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

  // Picking a card off the intro — a soft, confident "yes".
  select(): void {
    this.tone(660, 0.1, 0.09, 'triangle');
    this.tone(990, 0.14, 0.05, 'sine', 0.04);
  }

  // The hunt begins: a breath in, then the room settles around you.
  huntStart(): void {
    this.noise(0.55, 500, 0.7, 0.06, 'lowpass');
    this.tone(196, 0.7, 0.07, 'triangle', 0.05, 294);
    this.tone(392, 0.5, 0.03, 'sine', 0.18);
  }

  // One per second over the last ten. `left` (10..1) tightens the pitch as it runs out,
  // so the clock is audible without ever having to look at it.
  tick(left: number): void {
    const t = Math.max(0, Math.min(10, left));
    this.tone(880 + (10 - t) * 55, 0.05, 0.09, 'square');
    if (t <= 3) this.tone(220, 0.08, 0.05, 'sine', 0.01);
  }

  // The clock hits zero. Deliberately NOT `fail()` (the wrecked-desk sting) — running
  // out of time and knocking the desk apart are different mistakes, and the game says so
  // on the lose screen. It should say so in the audio too.
  timeout(): void {
    this.tone(392, 0.5, 0.12, 'triangle', 0, 196);
    this.tone(261, 0.8, 0.1, 'sine', 0.12, 130);
    this.noise(0.7, 300, 0.6, 0.05, 'lowpass');
  }

  // The x-ray reveal on defeat: a low sweep as the camera finds what you missed.
  reveal(): void {
    this.tone(140, 0.9, 0.08, 'sine', 0, 420);
    this.noise(0.6, 1800, 0.5, 0.04, 'bandpass');
  }

  // The streak ticks over — the one sound that should feel like a reward you keep.
  streakUp(): void {
    [523.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, 0.35, 0.1, 'triangle', i * 0.07));
  }

  // A new personal best, on top of the catch chime — brighter, shorter, unmistakable.
  newBest(): void {
    [1046.5, 1318.5, 1567.98, 2093].forEach((f, i) => this.tone(f, 0.25, 0.06, 'sine', 0.3 + i * 0.05));
    this.noise(0.4, 6500, 0.7, 0.04, 'highpass');
  }

  // Opening/closing the index — a page turn, not a UI beep.
  page(): void {
    this.noise(0.18, 1600, 0.8, 0.07, 'bandpass');
    this.tone(420, 0.09, 0.04, 'sine', 0.02);
  }

  // Pull the music down while the clock is critical, so the ticks land. The SFX bus is
  // untouched — ducking everything would defeat the point.
  setUrgent(on: boolean): void {
    if (!this.ctx || !this.musicGain) return;
    this.musicGain.gain.setTargetAtTime(on ? MUSIC_LEVEL * MUSIC_DUCK : MUSIC_LEVEL, this.ctx.currentTime, 0.4);
  }

  // ---- internals -----------------------------------------------------------

  // Generative late-night bed. No files and no loop point: a four-chord minor-7th
  // progression on a soft filtered pad, with a few pentatonic bell notes sprinkled over
  // it and a brushed pulse for a heartbeat. Each bar is scheduled one bar ahead, so it
  // never repeats identically and never needs an asset.
  private startMusic(): void {
    if (!this.ctx || !this.musicGain || this.musicTimer !== null) return;
    // Am7 / Fmaj7 / Dm7 / Esus — cozy, unresolved, doesn't demand attention.
    const chords = [
      [220.0, 261.63, 329.63, 392.0],
      [174.61, 220.0, 261.63, 329.63],
      [146.83, 174.61, 220.0, 261.63],
      [164.81, 246.94, 329.63, 392.0],
    ];
    const bells = [440, 523.25, 587.33, 659.25, 783.99];

    const playBar = (): void => {
      if (!this.ctx || !this.musicGain) return;
      const chord = chords[this.bar % chords.length]!;
      const t = this.ctx.currentTime + 0.05;

      for (const f of chord) {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        // A few cents off unison per voice keeps the pad from sounding like a synth chord.
        osc.frequency.value = f * (1 + (Math.random() - 0.5) * 0.004);
        const filt = this.ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.value = 700;
        filt.Q.value = 0.6;
        const g = this.ctx.createGain();
        // Long swell and a long tail, so bars overlap and there is no seam.
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.05, t + 1.4);
        g.gain.linearRampToValueAtTime(0.0001, t + BAR_SECONDS * 1.2);
        osc.connect(filt).connect(g).connect(this.musicGain);
        osc.start(t);
        osc.stop(t + BAR_SECONDS * 1.3);
      }

      // One or two bells a bar, off the grid, never on beat one.
      const n = Math.random() < 0.55 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const when = t + 0.6 + Math.random() * (BAR_SECONDS - 1.2);
        const f = bells[Math.floor(Math.random() * bells.length)]!;
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = f * (Math.random() < 0.25 ? 2 : 1);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(0.035, when + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, when + 1.6);
        osc.connect(g).connect(this.musicGain);
        osc.start(when);
        osc.stop(when + 1.7);
      }

      // Brushed pulse on 1 and 3 — barely there, just enough to give the bed a pulse.
      if (this.noiseBuf) {
        for (const beat of [0, BAR_SECONDS / 2]) {
          const src = this.ctx.createBufferSource();
          src.buffer = this.noiseBuf;
          src.playbackRate.value = 0.5;
          const f = this.ctx.createBiquadFilter();
          f.type = 'bandpass';
          f.frequency.value = 1200;
          const g = this.ctx.createGain();
          const when = t + beat;
          g.gain.setValueAtTime(0.02, when);
          g.gain.exponentialRampToValueAtTime(0.0001, when + 0.18);
          src.connect(f).connect(g).connect(this.musicGain);
          src.start(when, Math.random() * 0.4, 0.25);
        }
      }

      this.bar++;
      this.musicTimer = window.setTimeout(playBar, BAR_SECONDS * 1000);
    };
    playBar();
  }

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
