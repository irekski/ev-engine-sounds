// Sound profiles. Every sound here is synthesized live with the Web Audio API
// from the numbers below: there are no audio files and nothing third-party.
//
// drivetrain: how speed turns into RPM and gears (used by drivetrain.js, unit-tested)
//   idle / redline  RPM range
//   ratios          gearbox ratios, 1st..top (real-car style numbers)
//   finalDrive      differential ratio
//   tire            tyre diameter in metres
//   vmax            top speed the demo car / gauge is scaled for, km/h
//   => wheel RPM = speed / (pi * tire) * ratio * finalDrive, and engine RPM follows from the gear
//   fireOrder       combustion sounds: base pitch = rpm / 60 * fireOrder (cylinders / 2 for a 4-stroke)
//                   (synth sounds use voice.pitch instead)
// voice: how the oscillators/filters are laid out (used by audio.js)

export const PROFILES = [
  {
    id: 'v8',
    name: 'Gravel Thunder',
    tag: 'V8 rumble',
    blurb: 'Cross-plane lope, a deep burble at idle and crackle when you lift.',
    // 8-speed automatic, 3.15 final drive, 255/45R19-ish tyres
    drivetrain: { idle: 800, redline: 6400, ratios: [4.71, 3.14, 2.11, 1.67, 1.29, 1.0, 0.84, 0.67], finalDrive: 3.15, tire: 0.70, vmax: 250, fireOrder: 4 },
    voice: {
      kind: 'ice',
      layers: [
        { harmonics: [0, 1, 0.55, 0.62, 0.3, 0.34, 0.16, 0.18, 0.08, 0.08, 0.04], ratio: 1, gain: 0.5 },
        { harmonics: [0, 1, 0.4, 0.5, 0.2, 0.25, 0.1], ratio: 1.0045, gain: 0.34 },
        { sine: true, ratio: 0.5, gain: 0.5 },
      ],
      lope: { depth: 0.38, orderPerCycle: 1 },
      noise: { gain: 0.05, loadGain: 0.16, freqRatio: 2.2, q: 0.7 },
      filter: { base: 260, rpmSpan: 2300, loadSpan: 2200, q: 0.9 },
      drive: { base: 1.4, loadGain: 2.6 },
      level: { idle: 0.55, full: 1.0 },
      crackle: 1,
    },
  },
  {
    id: 'i6',
    name: 'Silk Six',
    tag: 'Inline-6',
    blurb: 'Smooth, even and a little urgent near the top of the rev range.',
    // 6-speed, 3.46 final drive
    drivetrain: { idle: 800, redline: 7000, ratios: [4.11, 2.32, 1.55, 1.18, 1.0, 0.85], finalDrive: 3.46, tire: 0.68, vmax: 250, fireOrder: 3 },
    voice: {
      kind: 'ice',
      layers: [
        { harmonics: [0, 1, 0.5, 0.3, 0.45, 0.14, 0.2, 0.08, 0.1, 0.04], ratio: 1, gain: 0.55 },
        { harmonics: [0, 1, 0.2, 0.35, 0.1, 0.15], ratio: 2.003, gain: 0.22 },
        { sine: true, ratio: 0.5, gain: 0.2 },
      ],
      lope: { depth: 0.1, orderPerCycle: 1 },
      noise: { gain: 0.04, loadGain: 0.1, freqRatio: 3.0, q: 1.1 },
      filter: { base: 420, rpmSpan: 3600, loadSpan: 2600, q: 1.2 },
      drive: { base: 1.1, loadGain: 1.6 },
      level: { idle: 0.45, full: 0.95 },
      crackle: 0.35,
    },
  },
  {
    id: 'turbo',
    name: 'Whistler',
    tag: 'Turbo four',
    blurb: 'Raspy little four with a turbo spooling up and a blow-off sigh.',
    // 6-speed hot hatch, 3.9 final drive
    drivetrain: { idle: 800, redline: 6500, ratios: [3.6, 2.19, 1.41, 1.0, 0.83, 0.69], finalDrive: 3.9, tire: 0.66, vmax: 240, fireOrder: 2 },
    voice: {
      kind: 'ice',
      layers: [
        { harmonics: [0, 1, 0.7, 0.5, 0.42, 0.3, 0.22, 0.15, 0.1], ratio: 1, gain: 0.5 },
        { harmonics: [0, 1, 0.3, 0.4, 0.2], ratio: 0.997, gain: 0.28 },
        { sine: true, ratio: 0.5, gain: 0.24 },
      ],
      lope: { depth: 0.12, orderPerCycle: 1 },
      noise: { gain: 0.06, loadGain: 0.12, freqRatio: 2.6, q: 0.8 },
      filter: { base: 340, rpmSpan: 3000, loadSpan: 2800, q: 1.0 },
      drive: { base: 1.3, loadGain: 2.0 },
      level: { idle: 0.45, full: 0.9 },
      turbo: { whistleLow: 1500, whistleHigh: 5200, gain: 0.07, bov: true },
      crackle: 0.6,
    },
  },
  {
    id: 'warp',
    name: 'Drift Drive',
    tag: 'Sci-fi hum',
    blurb: 'A stacked, shimmering hum that climbs like a ship leaving orbit.',
    // single-speed (no shifting): final drive chosen so the redline lands at vmax
    drivetrain: { idle: 600, redline: 8000, ratios: [1], finalDrive: 4.18, tire: 0.72, vmax: 260, fireOrder: 1.6 },
    voice: {
      kind: 'synth',
      layers: [
        { wave: 'sawtooth', ratio: 0.5, gain: 0.2, detune: -9 },
        { wave: 'sawtooth', ratio: 0.5, gain: 0.2, detune: 9 },
        { wave: 'sawtooth', ratio: 1.0, gain: 0.12, detune: 0 },
        { wave: 'sine', ratio: 2.0, gain: 0.14, detune: 4 },
        { wave: 'triangle', ratio: 3.01, gain: 0.07, detune: 0, loadGain: 0.08 },
      ],
      pitch: { low: 80, high: 620, curve: 1.15 },
      fm: { rateHz: 0.4, depthCents: 14 },
      noise: { gain: 0.015, loadGain: 0.09, freqRatio: 6, q: 0.5 },
      filter: { base: 380, rpmSpan: 4200, loadSpan: 3400, q: 3.2 },
      drive: { base: 0.8, loadGain: 1.2 },
      level: { idle: 0.45, full: 0.85 },
    },
  },
  {
    id: 'maglev',
    name: 'Maglev',
    tag: 'Electric whine',
    blurb: 'Clean inverter whine that rises with speed, like a train leaving the platform.',
    drivetrain: { idle: 500, redline: 9000, ratios: [1], finalDrive: 5.31, tire: 0.72, vmax: 230, fireOrder: 2.4 },
    voice: {
      kind: 'synth',
      layers: [
        { wave: 'sine', ratio: 1, gain: 0.26, detune: 0 },
        { wave: 'sine', ratio: 2, gain: 0.12, detune: 3 },
        { wave: 'triangle', ratio: 4, gain: 0.05, detune: -3, loadGain: 0.08 },
        { wave: 'sine', ratio: 6.02, gain: 0.025, detune: 0, loadGain: 0.05 },
      ],
      pitch: { low: 170, high: 1500, curve: 1.0 },
      fm: { rateHz: 5.5, depthCents: 5 },
      noise: { gain: 0.006, loadGain: 0.035, freqRatio: 8, q: 1.6 },
      filter: { base: 1200, rpmSpan: 6000, loadSpan: 3500, q: 0.7 },
      drive: { base: 0.5, loadGain: 0.6 },
      level: { idle: 0.35, full: 0.8 },
    },
  },
];

export function getProfile(id) {
  return PROFILES.find((p) => p.id === id) || PROFILES[0];
}
