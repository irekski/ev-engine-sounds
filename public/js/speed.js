// Speed estimation from Geolocation fixes. Pure logic (no DOM), unit-tested.
//
// Preferred source: coords.speed (m/s) reported by the device.
// Fallback: distance / time between successive fixes (haversine), used when the
// browser reports speed as null/NaN (some in-car browsers do this).

const EARTH_R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const mpsToKmh = (v) => v * 3.6;
export const kmhToMph = (v) => v * 0.621371192;

export class SpeedTracker {
  constructor(opts = {}) {
    this.tau = opts.tau ?? 1.4; // seconds, smoothing time constant for new fixes
    this.deadZone = opts.deadZone ?? 0.7; // m/s (~2 km/h): GPS jitter when parked reads as 0
    this.maxMps = opts.maxMps ?? 120; // reject jumps above ~430 km/h
    this.maxAccuracy = opts.maxAccuracy ?? 80; // metres; worse fixes are ignored for the fallback
    this.staleAfter = opts.staleAfter ?? 4; // seconds without a fix before we start decaying
    this.staleTau = opts.staleTau ?? 2.5;
    this.spikeGate = opts.spikeGate ?? 8; // m/s: a single fix this far from the trend is held back until confirmed
    this.reset();
  }

  reset() {
    this.last = null; // last accepted fix {lat, lon, t}
    this.smoothed = 0; // m/s
    this.lastFixT = null; // seconds
    this.source = 'none'; // 'gps' | 'derived' | 'none'
    this.spike = null; // a suspicious fix waiting for a second opinion
  }

  /** fix: {lat, lon, speed, accuracy, t} where t is seconds (monotonic enough). Returns smoothed m/s. */
  push(fix) {
    const t = fix.t;
    let raw = null;
    if (Number.isFinite(fix.speed) && fix.speed >= 0) {
      raw = fix.speed;
      this.source = 'gps';
    } else if (this.last && Number.isFinite(fix.lat) && Number.isFinite(fix.lon)) {
      const acc = Number.isFinite(fix.accuracy) ? fix.accuracy : 0;
      const dt = t - this.last.t;
      if (dt >= 0.4 && acc <= this.maxAccuracy) {
        const d = haversineMeters(this.last.lat, this.last.lon, fix.lat, fix.lon);
        // a displacement inside the reported error circle is noise, not movement
        const v = d < Math.max(acc, 2) ? 0 : d / dt;
        if (v <= this.maxMps) {
          raw = v;
          this.source = 'derived';
        }
      } else if (dt < 0.4) {
        return this.smoothed; // too soon to say; keep the older anchor
      }
    }
    if (Number.isFinite(fix.lat) && Number.isFinite(fix.lon)) this.last = { lat: fix.lat, lon: fix.lon, t };
    if (raw === null) return this.smoothed;
    if (raw > this.maxMps) return this.smoothed;
    if (raw < this.deadZone) raw = 0;
    // Spike gate: one wild fix (multipath, tunnel exit) must not look like instant acceleration.
    // It is accepted only if the next fix agrees with it.
    if (this.lastFixT !== null && Math.abs(raw - this.smoothed) > this.spikeGate) {
      const confirmed = this.spike !== null && Math.abs(raw - this.spike) <= this.spikeGate * 0.5;
      this.spike = raw;
      if (!confirmed) { this.lastFixT = t; return this.smoothed; }
    }
    this.spike = null;
    const dtFix = this.lastFixT === null ? 99 : Math.max(0.05, t - this.lastFixT);
    const alpha = 1 - Math.exp(-dtFix / this.tau);
    this.smoothed = raw === 0 && this.smoothed < 1.2 ? 0 : this.smoothed + (raw - this.smoothed) * alpha;
    this.lastFixT = t;
    return this.smoothed;
  }

  /** Current estimate in m/s at time `now` (seconds). Decays to 0 when fixes stop arriving. */
  get(now) {
    if (this.lastFixT === null) return 0;
    const age = now - this.lastFixT;
    if (age <= this.staleAfter) return this.smoothed;
    const v = this.smoothed * Math.exp(-(age - this.staleAfter) / this.staleTau);
    return v < 0.3 ? 0 : v;
  }
}

/** Move `current` toward `target` by at most maxRate (units/s), with a gentle exponential feel. */
export function easeToward(current, target, dt, { tau = 0.35, maxRate = 45 } = {}) {
  const wanted = (target - current) * (1 - Math.exp(-dt / tau));
  const cap = maxRate * dt;
  const step = Math.max(-cap, Math.min(cap, wanted));
  const next = current + step;
  return Math.abs(target - next) < 0.05 ? target : next;
}
