// Virtual drivetrain: road speed -> gear -> engine RPM / load, modelled like a real gas car.
// Pure logic (no DOM), unit-tested. The audio engine and the gauge read the state it produces.
//
//   wheel RPM  = speed / (pi * tyre diameter) * 60
//   engine RPM = wheel RPM * gear ratio * final drive          (never below idle; clutch slips at a crawl)
//
// Shifting copies how an automatic behaves on the way up, and winds down smoothly on the way down:
//   * throttle is ESTIMATED from how fast the (smoothed) speed is changing, since GPS has no pedal
//   * gentle driving upshifts early (~2100-2500 rpm), hard acceleration holds gears near the redline
//   * an upshift cuts torque briefly, rpm falls to the next gear's value, then the engine "catches"
//   * default coastMode 'smooth': while slowing, stay in gear and let RPM ease down (no downshift,
//     no rev-match blip, no torque cut). Silent reset to 1st when stopped. A hard pedal still kickdowns.
//   * coastMode 'shift': downshifts as speed falls, with a rev-match blip (optional, in Settings)
//   * lifting off at speed = overrun (low load, quiet coast)

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;

// ---- geometry ----------------------------------------------------------------
export function gearCount(profile) { return profile.drivetrain.ratios.length; }
export function totalRatio(profile, gear) {
  const d = profile.drivetrain;
  return d.ratios[clamp(gear, 1, d.ratios.length) - 1] * d.finalDrive;
}
export function wheelRpm(profile, speedKmh) {
  return (Math.max(0, speedKmh) / 3.6 / (Math.PI * profile.drivetrain.tire)) * 60;
}
/** Engine RPM the road speed implies in a gear (floored at idle). */
export function rpmFor(profile, gear, speedKmh) {
  return Math.max(profile.drivetrain.idle, wheelRpm(profile, speedKmh) * totalRatio(profile, gear));
}
/** km/h at which a gear reaches a given engine rpm. */
export function speedAtRpm(profile, gear, rpm) {
  return (rpm / totalRatio(profile, gear) / 60) * Math.PI * profile.drivetrain.tire * 3.6;
}
export function gearTopKmh(profile, gear) { return speedAtRpm(profile, gear, profile.drivetrain.redline); }

// ---- throttle estimate & shift points ------------------------------------------
/**
 * Estimate how hard the driver is accelerating (0..1) from smoothed acceleration (km/h per second).
 * "Hard" is what a quick car manages at this speed (about 22 km/h/s from rest, fading with speed).
 */
export function estimateThrottle(accelKmhS, speedKmh, profile) {
  const vmax = profile.drivetrain.vmax;
  if (accelKmhS < -2.5) return 0; // braking / lifting
  if (accelKmhS < -0.8) return 0.04; // coasting down
  const hard = Math.max(6, 22 * (1 - speedKmh / (vmax * 1.15)));
  const a = Math.max(0, accelKmhS - 0.6); // dead zone: GPS wobble is not acceleration
  if (a <= 0) return 0.1; // steady cruise
  return clamp(0.1 + 0.9 * Math.pow(a / hard, 1.4), 0, 1);
}
/** Upshift when engine rpm exceeds this. Gentle: ~2100-2500. Flat out: close to the redline. */
export function upshiftRpm(profile, t) {
  const { redline } = profile.drivetrain;
  return 2100 + (redline * 0.95 - 2100) * Math.pow(clamp(t, 0, 1), 1.1);
}
/** Downshift when engine rpm falls below this (lower than any upshift lands, so it cannot hunt). */
export function downshiftRpm(profile, t) {
  return 1000 + 1100 * clamp(t, 0, 1);
}
export function shiftThresholds(profile, t) { return { up: upshiftRpm(profile, t), down: downshiftRpm(profile, t) }; }

export function shiftLightCount(profile, rpm, leds = 9) {
  const { redline } = profile.drivetrain;
  const lo = redline * 0.7;
  const hi = redline * 0.97;
  return clamp(Math.ceil(((rpm - lo) / (hi - lo)) * leds), 0, leds);
}

// ---- state -----------------------------------------------------------------------
export function createDrivetrain(profile) {
  return {
    gear: 1,
    rpm: profile.drivetrain.idle,
    load: 0.12,
    hot: 0, // recent peak load (for lift detection)
    speed: 0, // km/h, as last seen
    accel: 0, // km/h per second, smoothed
    tEst: 0.1, // estimated throttle right now
    tShift: 0.1, // slower-moving throttle used for shift decisions
    cutT: 0, // seconds of "torque cut" left after a shift (audio ducks while > 0)
    blipT: 0, // rev-match blip time left after a downshift
    catchT: 0, // power surge time left after the cut ends on a hard upshift
    pendingCatch: false,
    sinceShift: 99,
    shiftEvent: 0, // +1 / -1 on the tick a shift happened, else 0
    shiftHard: false, // that shift was under hard throttle (audio can add a pop)
    liftEvent: false, // true on the tick the throttle was lifted at speed
    overrun: false, // coasting with the throttle closed at speed (crackle zone)
    limiter: false,
    manual: false,
  };
}

/**
 * Advance the drivetrain by dt seconds. Mutates and returns `s`.
 * input: { speedKmh, throttle 0..1 (pedal / rev button), manual: bool, shift: -1 | 0 | 1 (manual only) }
 */
export function stepDrivetrain(s, profile, input, dt) {
  const { idle, redline } = profile.drivetrain;
  const n = gearCount(profile);
  const speed = Math.max(0, input.speedKmh || 0);
  const pedal = clamp(input.throttle || 0, 0, 1);
  dt = clamp(dt, 0.001, 0.25);

  s.shiftEvent = 0;
  s.shiftHard = false;
  s.liftEvent = false;
  s.sinceShift += dt;
  const hadCut = s.cutT > 0;
  s.cutT = Math.max(0, s.cutT - dt);
  s.blipT = Math.max(0, s.blipT - dt);
  s.catchT = Math.max(0, s.catchT - dt);
  if (hadCut && s.cutT === 0 && s.pendingCatch) { s.catchT = 0.24; }
  if (s.cutT === 0) s.pendingCatch = false;

  // smoothed acceleration (km/h/s). A longer time constant keeps GPS wobble from looking like throttle.
  const inst = (speed - s.speed) / dt;
  s.accel += (clamp(inst, -40, 40) - s.accel) * (1 - Math.exp(-dt / 1.05));
  s.speed = speed;
  s.manual = !!input.manual;
  const smoothCoast = input.coastMode !== 'shift';

  // throttle: pedal wins when pressed, otherwise infer it from acceleration
  s.tEst = Math.max(estimateThrottle(s.accel, speed, profile), pedal);
  // shift decisions use a calmer copy: quick to rise (kickdown), slow to fall (no early upshift mid-pull)
  const k = s.tEst > s.tShift ? 0.25 : 1.4;
  s.tShift += (s.tEst - s.tShift) * (1 - Math.exp(-dt / k));

  const doShift = (to, cut, opts = {}) => {
    to = clamp(to, 1, n);
    if (to === s.gear) return;
    const up = to > s.gear;
    s.shiftEvent = up ? 1 : -1;
    s.shiftHard = s.tShift > 0.6;
    s.gear = to;
    s.sinceShift = 0;
    s.cutT = cut;
    s.pendingCatch = (opts.catchUp ?? up) && s.tShift > 0.35;
    s.blipT = (opts.blip ?? !up) ? 0.2 : 0;
  };

  // ---- gears ------------------------------------------------------------------
  if (s.manual) {
    if (input.shift && s.sinceShift > 0.12) {
      const up = input.shift > 0;
      doShift(s.gear + (up ? 1 : -1), up ? 0.16 : 0.12);
    }
  } else if (n > 1) {
    const th = shiftThresholds(profile, s.tShift);
    const rpmNow = rpmFor(profile, s.gear, speed);
    if (speed < 1.5 && pedal < 0.2) {
      // stopped: silently back to 1st — no cut, no blip, no shift event (the sound is already at idle)
      if (s.gear !== 1) { s.gear = 1; s.sinceShift = 0; s.cutT = 0; s.blipT = 0; s.pendingCatch = false; }
    } else if (s.gear < n && s.sinceShift > 0.8 && s.accel > -1.5 && rpmNow >= th.up) {
      // only if the next gear still pulls (does not land below the downshift point)
      const after = rpmFor(profile, s.gear + 1, speed);
      if (after > th.down + 150) doShift(s.gear + 1, lerp(0.22, 0.12, clamp(s.tShift, 0, 1)));
    } else if (s.gear > 1 && s.sinceShift > 0.5) {
      const lower = rpmFor(profile, s.gear - 1, speed);
      const kick = s.tShift > 0.75 && pedal > 0.6 && rpmNow < redline * 0.5;
      const lugging = !smoothCoast && rpmNow < th.down && speed > 1.5;
      // never drop into a gear that would immediately want to upshift again (hysteresis)
      // smooth coast: no lugging downshifts while slowing; a hard pedal still kickdowns
      if ((kick || lugging) && lower < th.up - 500 && lower < redline * 0.92) {
        doShift(s.gear - 1, kick && smoothCoast ? 0.08 : 0.12, { blip: !smoothCoast || !kick, catchUp: false });
      }
    }
  }

  // ---- load: how hard the engine is working ----------------------------------------
  const topSpeed = profile.drivetrain.vmax;
  let loadTarget = 0.1 + 0.2 * Math.min(1, speed / topSpeed) + 0.78 * s.tEst;
  const overrun = s.accel < -2.5 && pedal < 0.05 && speed > 8;
  if (overrun) loadTarget = 0.02;
  if (s.cutT > 0) loadTarget = 0.03; // torque cut: the engine unloads
  else if (s.catchT > 0) loadTarget = 1; // ...then catches
  else if (s.blipT > 0) loadTarget = Math.max(loadTarget, 0.75);
  loadTarget = clamp(loadTarget, 0, 1);
  const fast = s.cutT > 0 || s.catchT > 0 || s.blipT > 0;
  const prevLoad = s.load;
  s.load += (loadTarget - s.load) * (1 - Math.exp(-dt / (fast ? 0.035 : loadTarget > s.load ? 0.12 : 0.22)));
  s.overrun = overrun && s.load < 0.2;
  s.hot = Math.max(s.hot - dt * 0.4, s.load);
  if (!fast && s.hot > 0.55 && prevLoad >= 0.25 && s.load < 0.25 && s.rpm > idle + (redline - idle) * 0.25) {
    s.liftEvent = true;
    s.hot = 0;
  }

  // ---- RPM ----------------------------------------------------------------------
  const wheelDriven = rpmFor(profile, s.gear, speed);
  const ceiling = redline * 0.97;
  // Clutch slip: while the driveline is turning slowly the engine is free of the wheels, so the pedal revs it.
  const slip = clamp(1 - (wheelDriven - idle) / (idle * 1.2), 0, 1);
  const free = idle + pedal * (ceiling - idle);
  let target = wheelDriven + (Math.max(free, wheelDriven) - wheelDriven) * slip + pedal * 0.1 * (redline - wheelDriven) * (1 - slip);
  if (s.blipT > 0) target += redline * 0.07 * (s.blipT / 0.2); // rev-match overshoot
  let limited = false;
  if (target >= redline * 0.995) {
    target = redline;
    limited = s.manual || s.gear === n || slip > 0.5;
  }
  target = clamp(target, idle, redline);

  // Gentle easing so RPM winds down continuously with speed, instead of snapping to the next target
  const up = (s.blipT > 0 ? 14000 : 6200) * (0.45 + pedal + s.load * 0.5);
  const down = s.cutT > 0 ? 7000 : 2600;
  s.rpm += clamp(target - s.rpm, -down * dt, up * dt);
  s.rpm = clamp(s.rpm, idle, redline);
  s.limiter = limited && s.rpm >= redline * 0.985;
  return s;
}

/** Stationary demo: the pedal accelerates a virtual car, releasing it coasts down. */
export function stepDemoSpeed(speedKmh, s, profile, throttle, dt) {
  const n = gearCount(profile);
  const { redline, idle, vmax } = profile.drivetrain;
  const rpmFrac = clamp((s.rpm - idle) / (redline - idle), 0, 1);
  // lower gears pull harder; a very tall gear at low revs lugs
  const gearPull = 1.25 - 0.55 * (s.gear / n);
  const lug = clamp(0.35 + rpmFrac * 1.1, 0.35, 1);
  const a = throttle * 24 * gearPull * lug * Math.max(0.05, 1 - speedKmh / (vmax * 0.95));
  const drag = 2.2 + speedKmh * 0.016 + (throttle > 0 ? 0 : 3.5);
  const next = speedKmh + (a - drag * (a > 0 && speedKmh > 0.5 ? 0.35 : 1)) * dt;
  // in manual the car cannot outrun the gear it is in (it sits on the limiter instead)
  const cap = s.manual ? gearTopKmh(profile, s.gear) * 1.02 : vmax;
  return clamp(next, 0, Math.max(cap, 0));
}

export function formatSpeed(kmh, units) {
  const v = units === 'mph' ? kmh * 0.621371192 : kmh;
  return String(Math.round(Math.max(0, v)));
}
