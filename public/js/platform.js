// Browser plumbing: saved settings, screen wake lock, Media Session.

const KEY = 'coldstart.v1';

export const DEFAULTS = { units: 'kmh', volume: 55, sound: 'v8', scene: 'prairie', mode: 'auto', media: true, coast: 'smooth' };

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    const s = { ...DEFAULTS };
    if (raw.units === 'kmh' || raw.units === 'mph') s.units = raw.units;
    if (Number.isFinite(raw.volume)) s.volume = Math.min(100, Math.max(0, raw.volume));
    if (typeof raw.sound === 'string') s.sound = raw.sound;
    if (typeof raw.scene === 'string') s.scene = raw.scene;
    if (raw.mode === 'auto' || raw.mode === 'manual') s.mode = raw.mode;
    if (typeof raw.media === 'boolean') s.media = raw.media;
    if (raw.coast === 'smooth' || raw.coast === 'shift') s.coast = raw.coast;
    return s;
  } catch (e) {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode: fine */ }
}

// ---- Wake lock -------------------------------------------------------------
export class WakeKeeper {
  constructor() { this.lock = null; this.wanted = false; this.supported = !!(navigator.wakeLock && navigator.wakeLock.request); }
  async acquire() {
    this.wanted = true;
    if (!this.supported || this.lock) return !!this.lock;
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => { this.lock = null; });
      return true;
    } catch (e) { return false; }
  }
  async release() {
    this.wanted = false;
    if (this.lock) { try { await this.lock.release(); } catch (e) { /* ok */ } this.lock = null; }
  }
  /** The browser drops the lock when the tab is hidden; take it again when we come back. */
  rearmOnVisible() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.wanted && !this.lock) this.acquire();
    });
  }
}

// ---- Media Session ---------------------------------------------------------
// We start a real <audio> (engine MediaStream + a looping silent wav) so the OS may show a
// media player, and we resume the AudioContext on visibilitychange (see audio.js, app.js).
//
// IN-CAR / BACKGROUND — what is not guaranteed on an in-car browser (or Chromium in general):
//  1. Sound after the browser is minimized or another app (camera, nav) takes the screen.
//     We do everything Chrome usually needs; The car may still freeze or mute background tabs.
//  2. Media Session / "now playing" in the car's media player. Same APIs; unproven in-car.
//  3. Scroll-wheel next/previous-track reaching our handlers (Manual mode only).
//  4. Geolocation: Chromium typically throttles or pauses watchPosition while a tab is hidden.
//     When hidden we ease the last RPM down to idle rather than cutting the sound, and we
//     do not rely on new GPS fixes until the page is visible again.
export const media = {
  supported: typeof navigator !== 'undefined' && 'mediaSession' in navigator,
  setInfo(title, artist, artwork) {
    if (!this.supported || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: 'Engine sound', artwork });
    } catch (e) { /* ignore */ }
  },
  setPlaying(on) {
    if (!this.supported) return;
    try { navigator.mediaSession.playbackState = on ? 'playing' : 'paused'; } catch (e) { /* ignore */ }
  },
  setHandler(action, fn) {
    if (!this.supported) return;
    try { navigator.mediaSession.setActionHandler(action, fn); } catch (e) { /* action unsupported */ }
  },
};
