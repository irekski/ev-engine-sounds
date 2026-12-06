// Canvas display: draw in CSS pixels on a backing store sized to CSS × devicePixelRatio
// (DPR capped at 2) so lines stay sharp instead of being CSS-upscaled from a small bitmap.
// If a frame overruns the ~30 fps budget, quality steps down so the page stays smooth;
// it steps back up after a stretch of cheap frames.

export const MAX_DPR = 2;
export const QUALITY_STEPS = [1, 0.75, 0.5];

export function cappedDpr(dpr, cap = MAX_DPR) {
  const v = Number(dpr);
  return Number.isFinite(v) && v > 0 ? Math.min(v, cap) : 1;
}

/**
 * Backing-store size and the scale that maps CSS pixels onto it.
 * quality is 0..1 and is multiplied into the (capped) DPR.
 */
export function backingSize(cssW, cssH, dpr, quality = 1, cap = MAX_DPR) {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const q = Math.min(1, Math.max(0.25, quality));
  const scale = cappedDpr(dpr, cap) * q;
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  return { width, height, scaleX: width / w, scaleY: height / h, scale, quality: q };
}

export class AdaptiveQuality {
  constructor(opts = {}) {
    this.steps = opts.steps || QUALITY_STEPS;
    this.index = 0;
    this.ema = 0;
    this.alpha = opts.alpha ?? 0.25;
    this.dropMs = opts.dropMs ?? 24; // 30 fps is 33 ms; drop before we start skipping frames
    this.raiseMs = opts.raiseMs ?? 12;
    this.dropAfter = opts.dropAfter ?? 3;
    this.raiseAfter = opts.raiseAfter ?? 60; // ~2 s at 30 fps
    this.slowStreak = 0;
    this.fastStreak = 0;
  }

  get quality() { return this.steps[this.index]; }

  /** Record one frame's draw time in milliseconds. Returns the (possibly new) quality. */
  record(dtMs) {
    const t = Math.max(0, dtMs);
    this.ema = this.ema === 0 ? t : this.ema + (t - this.ema) * this.alpha;
    if (t >= this.dropMs || this.ema >= this.dropMs) {
      this.slowStreak += 1;
      this.fastStreak = 0;
      if (this.slowStreak >= this.dropAfter && this.index < this.steps.length - 1) {
        this.index += 1;
        this.slowStreak = 0;
        this.ema = (this.raiseMs + this.dropMs) / 2; // sit between the two thresholds
      }
    } else if (t < this.raiseMs && this.ema < this.raiseMs) {
      this.fastStreak += 1;
      this.slowStreak = 0;
      if (this.fastStreak >= this.raiseAfter && this.index > 0) {
        this.index -= 1;
        this.fastStreak = 0;
        this.ema = (this.raiseMs + this.dropMs) / 2;
      }
    } else {
      this.slowStreak = 0;
      // don't reset fastStreak on a merely "ok" frame; only on a slow one
    }
    return this.quality;
  }
}

export class SceneSurface {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
      || canvas.getContext('2d', { alpha: false });
    this.maxDpr = opts.maxDpr ?? MAX_DPR;
    this.adapt = new AdaptiveQuality(opts.adapt);
    this.cssW = 0;
    this.cssH = 0;
    this.dpr = 1;
    this.size = backingSize(1, 1, 1, 1, this.maxDpr);
    this._onResize = () => this.fit();
    this._dprMql = null;
  }

  get quality() { return this.adapt.quality; }

  measure() {
    const c = this.canvas;
    const w = c.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1);
    const h = c.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 1);
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    return { w: Math.max(1, w), h: Math.max(1, h), dpr };
  }

  applyContext() {
    const { ctx, size } = this;
    ctx.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0);
    ctx.imageSmoothingEnabled = size.scaleX < this.dpr * 0.99 || size.scaleY < this.dpr * 0.99;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  }

  /** Resize the backing store if the CSS box, DPR or quality changed. Returns true if it changed. */
  fit(force = false) {
    const { w, h, dpr } = this.measure();
    const size = backingSize(w, h, dpr, this.adapt.quality, this.maxDpr);
    const changed = force
      || this.canvas.width !== size.width
      || this.canvas.height !== size.height
      || this.cssW !== w
      || this.cssH !== h
      || this.dpr !== dpr;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.size = size;
    if (changed) {
      this.canvas.width = size.width;
      this.canvas.height = size.height;
      this.applyContext();
    }
    return changed;
  }

  clear(color = '#0d1a16') {
    this.fit();
    this.applyContext();
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, 0, this.cssW, this.cssH);
  }

  /**
   * Fit, call `fn(ctx, cssW, cssH)`, then adjust quality from the draw time.
   * Drawing code should use CSS pixels; the context is already scaled.
   */
  draw(fn) {
    this.fit();
    this.applyContext();
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    fn(this.ctx, this.cssW, this.cssH);
    const dt = (typeof performance !== 'undefined' ? performance.now() : t0) - t0;
    const before = this.adapt.quality;
    const after = this.adapt.record(dt);
    if (after !== before) this.fit(true);
    return dt;
  }

  watch() {
    if (typeof window === 'undefined') return;
    window.addEventListener('resize', this._onResize);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', this._onResize);
    this._watchDpr();
  }

  unwatch() {
    if (typeof window === 'undefined') return;
    window.removeEventListener('resize', this._onResize);
    if (window.visualViewport) window.visualViewport.removeEventListener('resize', this._onResize);
    if (this._dprMql) {
      const m = this._dprMql;
      if (m.removeEventListener) m.removeEventListener('change', this._onResize);
      else if (m.removeListener) m.removeListener(this._onResize);
      this._dprMql = null;
    }
  }

  _watchDpr() {
    if (typeof window.matchMedia !== 'function') return;
    const attach = () => {
      if (this._dprMql) {
        const old = this._dprMql;
        if (old.removeEventListener) old.removeEventListener('change', onChange);
        else if (old.removeListener) old.removeListener(onChange);
      }
      const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      this._dprMql = mql;
      if (mql.addEventListener) mql.addEventListener('change', onChange);
      else if (mql.addListener) mql.addListener(onChange);
    };
    const onChange = () => { this.fit(); attach(); };
    attach();
  }
}
