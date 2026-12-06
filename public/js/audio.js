// Web Audio engine. Everything audible is generated here from oscillators, shaped
// noise and filters, driven by the profile data in profiles.js. No samples, no files.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;

function makeNoiseBuffer(ctx, seconds = 2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  // slightly pink-ish: one-pole low-pass mixed with white, so it is less hissy
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    last = last * 0.55 + w * 0.45;
    d[i] = w * 0.5 + last * 0.9;
  }
  return buf;
}

function makeDriveCurve(k = 3) {
  const n = 1024;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}

class Voice {
  constructor(ctx, profile, out, shared) {
    this.ctx = ctx;
    this.profile = profile;
    this.v = profile.voice;
    this.shared = shared; // { noise, curve }
    this.spool = 0;
    this.nodes = [];
    this.oscs = [];
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(out);
    this.build();
  }

  track(n) { this.nodes.push(n); return n; }

  build() {
    const { ctx, v, shared } = this;
    const sum = this.track(ctx.createGain());
    this.layers = [];
    for (const l of v.layers) {
      const o = this.track(ctx.createOscillator());
      if (l.harmonics) {
        const imag = new Float32Array(l.harmonics);
        o.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(imag.length), imag));
      } else {
        o.type = l.sine ? 'sine' : l.wave || 'sine';
      }
      if (l.detune) o.detune.value = l.detune;
      const g = this.track(ctx.createGain());
      g.gain.value = l.gain;
      o.connect(g).connect(sum);
      o.start();
      this.oscs.push(o);
      this.layers.push({ o, g, cfg: l });
    }

    // lope: slow amplitude pulse at the engine cycle rate (the V8 "burble")
    const lope = this.track(ctx.createGain());
    lope.gain.value = 1;
    this.lope = null;
    if (v.lope) {
      const lfo = this.track(ctx.createOscillator());
      lfo.type = 'sine';
      lfo.frequency.value = 6;
      const depth = this.track(ctx.createGain());
      depth.gain.value = 0;
      lfo.connect(depth).connect(lope.gain);
      lfo.start();
      this.oscs.push(lfo);
      this.lope = { lfo, depth, gain: lope };
    }
    sum.connect(lope);

    // pitch wobble (FM) for the synth sounds
    this.fm = null;
    if (v.fm) {
      const lfo = this.track(ctx.createOscillator());
      lfo.frequency.value = v.fm.rateHz;
      const depth = this.track(ctx.createGain());
      depth.gain.value = v.fm.depthCents;
      lfo.connect(depth);
      for (const l of this.layers) depth.connect(l.o.detune);
      lfo.start();
      this.oscs.push(lfo);
    }

    const pre = this.track(ctx.createGain());
    pre.gain.value = v.drive.base;
    const shaper = this.track(ctx.createWaveShaper());
    shaper.curve = shared.curve;
    shaper.oversample = '2x';
    lope.connect(pre).connect(shaper);
    const post = this.track(ctx.createGain());
    shaper.connect(post);

    // intake / mechanical noise
    const ns = this.track(ctx.createBufferSource());
    ns.buffer = shared.noise;
    ns.loop = true;
    const nbp = this.track(ctx.createBiquadFilter());
    nbp.type = 'bandpass';
    nbp.Q.value = v.noise.q;
    const ng = this.track(ctx.createGain());
    ng.gain.value = v.noise.gain;
    ns.connect(nbp).connect(ng).connect(post);
    ns.start(0, Math.random() * 1.5);
    this.noiseSrc = ns;

    const filter = this.track(ctx.createBiquadFilter());
    filter.type = 'lowpass';
    filter.frequency.value = v.filter.base;
    filter.Q.value = v.filter.q;
    post.connect(filter);

    const level = this.track(ctx.createGain());
    level.gain.value = 0.0;
    const cut = this.track(ctx.createGain()); // torque cut on shifts
    const chop = this.track(ctx.createGain()); // rev limiter chop
    filter.connect(level).connect(cut).connect(chop).connect(this.out);

    const chopLfo = this.track(ctx.createOscillator());
    chopLfo.type = 'square';
    chopLfo.frequency.value = 13;
    const chopDepth = this.track(ctx.createGain());
    chopDepth.gain.value = 0;
    chopLfo.connect(chopDepth).connect(chop.gain);
    chopLfo.start();
    this.oscs.push(chopLfo);

    // turbo whistle
    this.whistle = null;
    if (v.turbo) {
      const wo = this.track(ctx.createOscillator());
      wo.type = 'sine';
      wo.frequency.value = v.turbo.whistleLow;
      const wo2 = this.track(ctx.createOscillator());
      wo2.type = 'sine';
      wo2.frequency.value = v.turbo.whistleLow * 1.5;
      const wg = this.track(ctx.createGain());
      wg.gain.value = 0;
      const wg2 = this.track(ctx.createGain());
      wg2.gain.value = 0.35;
      wo.connect(wg);
      wo2.connect(wg2).connect(wg);
      wg.connect(this.out);
      wo.start();
      wo2.start();
      this.oscs.push(wo, wo2);
      this.whistle = { wo, wo2, wg };
    }

    this.f = { sum, lope, pre, post, ng, nbp, filter, level, cut, chop, chopLfo, chopDepth };
  }

  /** Called ~40x/s with the drivetrain state. */
  update(s, now) {
    const { v, profile } = this;
    const d = profile.drivetrain;
    const norm = clamp((s.rpm - d.idle) / (d.redline - d.idle), 0, 1);
    const load = clamp(s.load, 0, 1);
    let base;
    if (v.kind === 'ice') {
      // uneven idle: a little slow wobble on the pitch, fading as the revs rise
      const wob = Math.sin(now * 7.3) * Math.sin(now * 2.9 + 1.3) * 0.016 * (1 - norm);
      base = (s.rpm / 60) * d.fireOrder * (1 + wob);
    } else {
      base = lerp(v.pitch.low, v.pitch.high, Math.pow(norm, v.pitch.curve));
    }
    const TC = 0.08;
    for (const l of this.layers) {
      l.o.frequency.setTargetAtTime(Math.max(5, base * l.cfg.ratio), now, TC);
      if (l.cfg.loadGain) l.g.gain.setTargetAtTime(l.cfg.gain + l.cfg.loadGain * load, now, 0.1);
    }
    const f = this.f;
    if (this.lope) {
      const depth = v.lope.depth * (1 - 0.65 * norm) * (0.6 + 0.4 * (1 - load * 0.5));
      this.lope.lfo.frequency.setTargetAtTime((s.rpm / 120) * v.lope.orderPerCycle * 2, now, TC);
      this.lope.depth.gain.setTargetAtTime(depth * 0.5, now, 0.1);
      this.lope.gain.gain.setTargetAtTime(1 - depth * 0.5, now, 0.1);
    }
    f.pre.gain.setTargetAtTime(v.drive.base + v.drive.loadGain * load, now, 0.1);
    f.filter.frequency.setTargetAtTime(
      clamp(v.filter.base + v.filter.rpmSpan * norm + v.filter.loadSpan * load, 80, 15000), now, 0.1);
    f.nbp.frequency.setTargetAtTime(clamp(base * v.noise.freqRatio, 150, 9000), now, 0.1);
    f.ng.gain.setTargetAtTime(v.noise.gain + v.noise.loadGain * load, now, 0.1);
    const lvl = lerp(v.level.idle, v.level.full, clamp(norm * 0.55 + load * 0.45, 0, 1));
    f.level.gain.setTargetAtTime(lvl * 0.55, now, 0.1);
    f.cut.gain.setTargetAtTime(s.cutT > 0 ? 0.35 : 1, now, 0.07);
    // rev limiter: square-wave chop between ~0.4 and 1.0
    f.chop.gain.setTargetAtTime(s.limiter ? 0.7 : 1, now, 0.04);
    f.chopDepth.gain.setTargetAtTime(s.limiter ? 0.3 : 0, now, 0.04);

    if (this.whistle && v.turbo) {
      const target = clamp(load * (0.25 + norm * 0.9), 0, 1);
      const dt = this.lastNow ? clamp(now - this.lastNow, 0.001, 0.2) : 0.04;
      this.spool += (target - this.spool) * (1 - Math.exp(-dt / (target > this.spool ? 0.7 : 0.28)));
      const hz = lerp(v.turbo.whistleLow, v.turbo.whistleHigh, this.spool);
      this.whistle.wo.frequency.setTargetAtTime(hz, now, 0.1);
      this.whistle.wo2.frequency.setTargetAtTime(hz * 1.5, now, 0.1);
      this.whistle.wg.gain.setTargetAtTime(Math.pow(this.spool, 1.6) * v.turbo.gain, now, 0.1);
    }
    this.lastNow = now;

    // No one-shot pops, crackles or blow-offs: those read as a ragged downshift when slowing.
    // Pitch and gain are all ramped with setTargetAtTime above so parameter changes stay click-free.
    void s.liftEvent;
  }

  oneShotNoise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.shared.noise;
    return src;
  }

  pops(now, count, strength) {
    const { ctx } = this;
    let t = now + 0.04;
    for (let i = 0; i < count; i++) {
      const src = this.oneShotNoise();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 500 + Math.random() * 1100;
      bp.Q.value = 1.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(strength * (0.6 + Math.random() * 0.8), t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07 + Math.random() * 0.05);
      src.connect(bp).connect(g).connect(this.out);
      src.start(t, Math.random() * 1.5, 0.2);
      src.onended = () => { try { g.disconnect(); } catch (e) { /* already gone */ } };
      t += 0.05 + Math.random() * 0.14;
    }
  }

  blowOff(now, amount) {
    const { ctx } = this;
    const src = this.oneShotNoise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(4200, now);
    bp.frequency.exponentialRampToValueAtTime(1300, now + 0.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(0.28 * amount, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(bp).connect(g).connect(this.out);
    src.start(now, Math.random() * 1.5, 0.6);
    this.spool *= 0.35;
  }

  fadeIn(now, sec = 0.25) {
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(this.out.gain.value, now);
    this.out.gain.linearRampToValueAtTime(1, now + sec);
  }

  fadeOutAndDispose(now, sec = 0.2) {
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(this.out.gain.value, now);
    this.out.gain.linearRampToValueAtTime(0, now + sec);
    setTimeout(() => this.dispose(), sec * 1000 + 80);
  }

  dispose() {
    for (const o of this.oscs) { try { o.stop(); } catch (e) { /* not started */ } }
    try { this.noiseSrc.stop(); } catch (e) { /* ok */ }
    for (const n of this.nodes) { try { n.disconnect(); } catch (e) { /* ok */ } }
    try { this.out.disconnect(); } catch (e) { /* ok */ }
  }
}

export class AudioEngine {
  /**
   * opts.ctx: inject a context (tests use an OfflineAudioContext)
   * opts.mediaStream: route the graph through a MediaStreamDestination into a real <audio>
   *   element, and start a looping silent track, so the browser treats us as media playback.
   *   Needed for Media Session and (we hope) background play in the in-car browser.
   *   Needs in-car verification; Chromium often will not keep GPS or timers running while hidden.
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.ctx = opts.ctx || null;
    this.voice = null;
    this.volume = 0.7;
    this.mediaMode = false;
    this.audioEl = null;      // engine sound, srcObject = MediaStream
    this.keepAliveEl = null;  // looping silent wav, registers as a media player
    this.keepAliveUrl = null;
    this.keepAliveSrc = null; // MediaElementSource, created once
    this.streamDest = null;
    this._wantPlay = false;
  }

  static supported() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  async start() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
    }
    const ctx = this.ctx;
    this.shared = { noise: makeNoiseBuffer(ctx), curve: makeDriveCurve(3) };
    this.master = ctx.createGain();
    this.master.gain.value = this.curve(this.volume);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14;
    this.comp.knee.value = 8;
    this.comp.ratio.value = 10;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.12;
    this.bus = ctx.createGain();
    this.bus.connect(this.master).connect(this.comp);
    // Resume first so play() of the media elements, called in the same user gesture, is allowed.
    if (ctx.state === 'suspended' && ctx.resume && !ctx.startRendering) await ctx.resume();
    await this.routeOutput(!!this.opts.mediaStream);
  }

  /** A real <audio> element, visually hidden (not display:none — some browsers then skip Media Session). */
  _makeAudioEl() {
    const el = document.createElement('audio');
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('autoplay', '');
    el.preload = 'auto';
    el.controls = false;
    el.muted = false;
    el.volume = 1;
    el.setAttribute('aria-hidden', 'true');
    el.tabIndex = -1;
    Object.assign(el.style, {
      position: 'fixed', width: '2px', height: '2px', opacity: '0.01',
      pointerEvents: 'none', left: '0', bottom: '0', zIndex: '-1', overflow: 'hidden',
    });
    document.body.appendChild(el);
    el.addEventListener('pause', () => {
      if (this._wantPlay) this._playEl(el);
    });
    el.addEventListener('ended', () => {
      if (this._wantPlay) this._playEl(el);
    });
    return el;
  }

  _playEl(el) {
    if (!el || !this._wantPlay) return Promise.resolve();
    try {
      const p = el.play();
      return p && p.catch ? p.catch(() => {}) : Promise.resolve();
    } catch (e) { return Promise.resolve(); }
  }

  /**
   * Output the engine through a MediaStream <audio> element, and start a looping silent
   * track so the page shows up as a media player even if the live stream is ignored.
   */
  async routeOutput(media) {
    const ctx = this.ctx;
    if (!ctx) return;
    try { this.comp.disconnect(); } catch (e) { /* first call */ }
    if (ctx.startRendering) { this.comp.connect(ctx.destination); return; } // OfflineAudioContext in tests
    this.mediaMode = false;
    this._wantPlay = true;
    const canMedia = media && typeof document !== 'undefined' && ctx.createMediaStreamDestination;

    if (canMedia) {
      try {
        this._ensureKeepAlive(ctx);
        if (ctx.createMediaStreamDestination) {
          if (!this.streamDest) this.streamDest = ctx.createMediaStreamDestination();
          this.comp.connect(this.streamDest);
          if (!this.audioEl) this.audioEl = this._makeAudioEl();
          this.audioEl.srcObject = this.streamDest.stream;
          await this._playEl(this.audioEl);
        }
        // Also go to the speakers: some browsers play a MediaStream <audio>, some do not.
        // Destination + stream can double the sound, so only use destination if the
        // stream element is not actually playing.
        const streamPlaying = this.audioEl && !this.audioEl.paused && !this.audioEl.muted;
        if (!streamPlaying) this.comp.connect(ctx.destination);
        this.mediaMode = !!(this.keepAliveEl && !this.keepAliveEl.paused) || streamPlaying;
        return;
      } catch (e) { /* fall through to direct + keepalive */ }
    }
    if (this.audioEl) { try { this.audioEl.pause(); } catch (e) { /* ok */ } this.audioEl.srcObject = null; }
    this.comp.connect(ctx.destination);
    if (media && typeof document !== 'undefined') {
      try {
        this._ensureKeepAlive(ctx);
        this.mediaMode = !!(this.keepAliveEl && !this.keepAliveEl.paused);
      } catch (e) { /* ok */ }
    }
  }

  _ensureKeepAlive(ctx) {
    if (typeof document === 'undefined') return;
    if (!this.keepAliveUrl) this.keepAliveUrl = makeSilentWavUrl();
    if (!this.keepAliveEl) {
      this.keepAliveEl = this._makeAudioEl();
      this.keepAliveEl.loop = true;
      this.keepAliveEl.src = this.keepAliveUrl;
    }
    this._playEl(this.keepAliveEl);
    // Hook the looping element into the graph so the AudioContext is tied to a playing
    // media element (Chrome is much less likely to suspend it). The wav is inaudible.
    if (!this.keepAliveSrc && ctx.createMediaElementSource && this.keepAliveEl) {
      try {
        this.keepAliveSrc = ctx.createMediaElementSource(this.keepAliveEl);
        const g = ctx.createGain();
        g.gain.value = 0;
        this.keepAliveSrc.connect(g).connect(ctx.destination);
      } catch (e) { /* already connected, or not allowed */ }
    }
  }

  /** Re-assert playing after a visibility change or a "no sound?" tap. Never throws. */
  async ensurePlaying() {
    this._wantPlay = true;
    const ctx = this.ctx;
    if (ctx && ctx.resume && ctx.state === 'suspended' && !ctx.startRendering) {
      try { await ctx.resume(); } catch (e) { /* ok */ }
    }
    await this._playEl(this.audioEl);
    await this._playEl(this.keepAliveEl);
    // If the stream element failed to start, make sure the graph still reaches the speakers.
    if (this.comp && ctx && this.audioEl && this.audioEl.paused) {
      try { this.comp.connect(ctx.destination); } catch (e) { /* already connected */ }
    }
  }

  async setWantPlay(on) {
    this._wantPlay = !!on;
    if (on) {
      await this.ensurePlaying();
    } else {
      if (this.audioEl) try { this.audioEl.pause(); } catch (e) { /* ok */ }
      if (this.keepAliveEl) try { this.keepAliveEl.pause(); } catch (e) { /* ok */ }
      if (this.ctx && this.ctx.suspend) try { await this.ctx.suspend(); } catch (e) { /* ok */ }
    }
  }

  curve(v) { return Math.pow(clamp(v, 0, 1), 2.2) * 1.1; }

  setVolume(v) {
    this.volume = clamp(v, 0, 1);
    if (this.master) this.master.gain.setTargetAtTime(this.curve(this.volume), this.ctx.currentTime, 0.03);
  }

  setProfile(profile) {
    if (!this.ctx) { this.pending = profile; return; }
    const now = this.ctx.currentTime;
    if (this.voice) this.voice.fadeOutAndDispose(now, 0.18);
    this.voice = new Voice(this.ctx, profile, this.bus, this.shared);
    this.voice.fadeIn(now, 0.25);
    this.profile = profile;
  }

  update(state) {
    if (!this.voice) return;
    this.voice.update(state, this.ctx.currentTime);
  }

  /** Summary used by the self-test in headless Chrome. */
  describe() {
    return {
      state: this.ctx && this.ctx.state,
      sampleRate: this.ctx && this.ctx.sampleRate,
      media: this.mediaMode,
      voiceNodes: this.voice ? this.voice.nodes.length : 0,
      oscillators: this.voice ? this.voice.oscs.length : 0,
      streamPlaying: !!(this.audioEl && !this.audioEl.paused),
      keepAlivePlaying: !!(this.keepAliveEl && !this.keepAliveEl.paused),
      wantPlay: this._wantPlay,
    };
  }

  async suspend() { return this.setWantPlay(false); }
  async resume() { return this.setWantPlay(true); }

  dispose() {
    this._wantPlay = false;
    if (this.voice) this.voice.dispose();
    this.voice = null;
    if (this.audioEl) { try { this.audioEl.pause(); } catch (e) { /* ok */ } this.audioEl.remove(); this.audioEl = null; }
    if (this.keepAliveEl) { try { this.keepAliveEl.pause(); } catch (e) { /* ok */ } this.keepAliveEl.remove(); this.keepAliveEl = null; }
    if (this.keepAliveUrl) { try { URL.revokeObjectURL(this.keepAliveUrl); } catch (e) { /* ok */ } this.keepAliveUrl = null; }
    if (this.ctx && this.ctx.close && !(typeof OfflineAudioContext !== 'undefined' && this.ctx instanceof OfflineAudioContext)) this.ctx.close();
  }
}

/** A few seconds of inaudible PCM, as a blob URL, so a looping <audio> counts as playing media. */
function makeSilentWavUrl(seconds = 4, sampleRate = 22050) {
  const n = Math.floor(sampleRate * seconds);
  const buf = new ArrayBuffer(44 + n * 2);
  const view = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  view.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, 'data');
  view.setUint32(40, n * 2, true);
  // 1-LSB dither: some browsers treat a file of exact zeros as "not playing" and pause it.
  for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, ((i * 13) % 3) - 1, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
