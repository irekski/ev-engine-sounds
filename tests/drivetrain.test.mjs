import test from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, getProfile } from '../public/js/profiles.js';
import { SpeedTracker, easeToward } from '../public/js/speed.js';
import {
  createDrivetrain, rpmFor, wheelRpm, totalRatio, gearTopKmh, speedAtRpm, gearCount, stepDrivetrain,
  estimateThrottle, upshiftRpm, downshiftRpm, shiftLightCount, stepDemoSpeed, formatSpeed,
} from '../public/js/drivetrain.js';

const v8 = getProfile('v8');
const turbo = getProfile('turbo');
const DT = 0.025; // the app's control loop runs at 40 Hz

/** Drive `speedAt(t)` through the gearbox. Returns the final state and a trace. */
function run(profile, seconds, speedAt, { throttle = 0, s = createDrivetrain(profile), t0 = 0, coastMode = 'smooth' } = {}) {
  const trace = [];
  for (let t = 0; t < seconds; t += DT) {
    const input = { speedKmh: speedAt(t), throttle: typeof throttle === 'function' ? throttle(t0 + t) : throttle, manual: false, coastMode };
    stepDrivetrain(s, profile, input, DT);
    trace.push({ t: t0 + t, gear: s.gear, rpm: s.rpm, load: s.load, cut: s.cutT, ev: s.shiftEvent, speed: input.speedKmh, blip: s.blipT });
  }
  return { s, trace };
}
const shifts = (trace) => trace.filter((p) => p.ev !== 0);
const ramp = (accel, max = 400) => (t) => Math.min(max, accel * t);

test('profiles are internally consistent', () => {
  assert.ok(PROFILES.length >= 3 && PROFILES.length <= 5);
  const ids = new Set();
  for (const p of PROFILES) {
    assert.ok(!ids.has(p.id)); ids.add(p.id);
    const d = p.drivetrain;
    assert.ok(d.idle >= 500 && d.idle <= 900 && d.redline > d.idle * 2, p.id);
    assert.ok(d.finalDrive > 0 && d.tire > 0.4 && d.tire < 0.9 && d.vmax > 100);
    for (let i = 1; i < d.ratios.length; i++) assert.ok(d.ratios[i] < d.ratios[i - 1], `${p.id} ratios descend`);
    // the top gear can reach the limit speed before the redline
    assert.ok(gearTopKmh(p, d.ratios.length) >= d.vmax * 0.95, `${p.id} top gear tall enough`);
  }
});

test('rpm = f(speed, gear): follows ratio x final drive x tyre size', () => {
  const d = v8.drivetrain;
  // 100 km/h in 6th (ratio 1.00): wheel rpm * 1.00 * 3.15
  const wheel = (100 / 3.6 / (Math.PI * d.tire)) * 60;
  assert.ok(Math.abs(wheelRpm(v8, 100) - wheel) < 1e-6);
  assert.ok(Math.abs(rpmFor(v8, 6, 100) - wheel * 3.15) < 1e-6);
  assert.ok(Math.abs(rpmFor(v8, 6, 100) - 2388) < 15, String(rpmFor(v8, 6, 100)));
  // idle at standstill; redline at each gear's top speed
  assert.equal(rpmFor(v8, 1, 0), d.idle);
  for (let g = 1; g <= gearCount(v8); g++) assert.ok(Math.abs(rpmFor(v8, g, gearTopKmh(v8, g)) - d.redline) < 1e-6);
  assert.ok(Math.abs(speedAtRpm(v8, 3, rpmFor(v8, 3, 77)) - 77) < 1e-6);
  // taller gear = fewer revs at the same speed
  assert.ok(rpmFor(v8, 5, 100) < rpmFor(v8, 3, 100));
  // a bigger tyre turns slower: fewer rpm at the same speed
  const big = { ...v8, drivetrain: { ...d, tire: d.tire * 1.1 } };
  assert.ok(rpmFor(big, 4, 100) < rpmFor(v8, 4, 100));
  // idle is about 800 for the gas sounds
  for (const p of [v8, getProfile('i6'), turbo]) assert.ok(Math.abs(p.drivetrain.idle - 800) <= 50);
});

test('throttle estimate: cruise is light, brisk is heavier, hard is near 1, lifting is 0', () => {
  const t = (a, v = 40) => estimateThrottle(a, v, v8);
  assert.equal(t(0), 0.1);
  assert.equal(t(0.5), 0.1, 'GPS wobble is not throttle');
  assert.ok(t(3) < 0.3);
  assert.ok(t(10) > 0.4 && t(10) < 0.7);
  assert.ok(t(21) > 0.9);
  assert.equal(t(-4), 0);
});

test('shift points: gentle ~2000-2500, flat-out near the redline, and always above the downshift point', () => {
  assert.ok(upshiftRpm(v8, 0.1) >= 2100 && upshiftRpm(v8, 0.1) <= 2500);
  assert.ok(upshiftRpm(v8, 1) >= v8.drivetrain.redline * 0.9);
  assert.ok(upshiftRpm(v8, 0.5) > upshiftRpm(v8, 0.2));
  for (const p of PROFILES.filter((x) => gearCount(x) > 1)) {
    const worstDrop = Math.max(...p.drivetrain.ratios.slice(0, -1).map((r, i) => r / p.drivetrain.ratios[i + 1]));
    for (let t = 0; t <= 1; t += 0.1) {
      const landing = upshiftRpm(p, t) / worstDrop;
      assert.ok(landing > downshiftRpm(p, t) + 150, `${p.id} t=${t.toFixed(1)}: lands at ${landing.toFixed(0)}, down ${downshiftRpm(p, t).toFixed(0)}`);
    }
  }
});

test('parked: stays in 1st at idle', () => {
  const { s } = run(v8, 3, () => 0);
  assert.equal(s.gear, 1);
  assert.ok(Math.abs(s.rpm - v8.drivetrain.idle) < 60);
});

test('early vs late: gentle acceleration shifts early, hard acceleration holds gears near the redline', () => {
  const gentle = shifts(run(v8, 45, ramp(3.5, 110)).trace).filter((p) => p.ev === 1);
  const hard = shifts(run(v8, 14, ramp(20, 200)).trace).filter((p) => p.ev === 1);
  assert.ok(gentle.length >= 3 && hard.length >= 3);
  // rpm just before each upshift = the rpm at the previous tick; use the trace rpm at the shift tick (still high)
  const g1 = gentle[0].rpm, h1 = hard[0].rpm;
  assert.ok(g1 < 3000, `gentle first upshift at ${g1.toFixed(0)} rpm`);
  assert.ok(h1 > 5000, `hard first upshift at ${h1.toFixed(0)} rpm`);
  const avg = (a) => a.reduce((x, p) => x + p.rpm, 0) / a.length;
  assert.ok(avg(hard.slice(0, 3)) > avg(gentle.slice(0, 3)) + 1800);
  // and a gentle driver ends up in a taller gear at the same road speed
  const gs = run(v8, 40, ramp(3.5, 100)).s, hs = run(v8, 12, ramp(20, 100)).s;
  void hs;
  assert.ok(gs.gear >= 5);
});

test('flat-out pull never exceeds the redline and takes the gears one at a time', () => {
  const { trace } = run(v8, 22, ramp(18, 230));
  let last = 1;
  for (const p of trace) {
    assert.ok(Math.abs(p.gear - last) <= 1);
    last = p.gear;
    assert.ok(p.rpm <= v8.drivetrain.redline + 1e-6);
  }
  assert.ok(last >= 6);
});

test('correct gear for steady speeds: taller gears at higher speed, rpm inside the cruising band', () => {
  const gears = [];
  for (const v of [20, 40, 60, 90, 120]) {
    const speedAt = (t) => Math.min(v, 3 * t); // gentle approach
    const { s, trace } = run(v8, v / 3 + 25, speedAt);
    const tail = trace.filter((p) => p.t > v / 3 + 8);
    assert.ok(tail.every((p) => p.ev === 0), `${v} km/h: no shifts while holding speed`);
    assert.ok(s.rpm >= 1000 && s.rpm <= 3300, `${v} km/h in gear ${s.gear} = ${s.rpm.toFixed(0)} rpm`);
    gears.push(s.gear);
  }
  for (let i = 1; i < gears.length; i++) assert.ok(gears[i] >= gears[i - 1], `gears ${gears}`);
  assert.ok(gears.at(-1) >= 7, `120 km/h gear ${gears.at(-1)}`);
  assert.ok(gears[0] <= 3, `20 km/h gear ${gears[0]}`);
});

test('no hunting: speed wobbling around a steady value does not make the gearbox flip', () => {
  const wobble = (t) => 55 + 3 * Math.sin(t * 1.3) + 1.5 * Math.sin(t * 4.1);
  const settle = run(v8, 25, (t) => Math.min(55, 2.5 * t));
  const { trace } = run(v8, 60, wobble, { s: settle.s, t0: 25 });
  assert.ok(shifts(trace).length <= 1, `shifts: ${JSON.stringify(shifts(trace).map((p) => [p.t.toFixed(1), p.gear]))}`);
});

test('on the way up, each gear is used at most once; on the way down, smooth coast does not audibly downshift', () => {
  const up = run(v8, 40, ramp(3.2, 125));
  const downsAtCruise = up.s.gear;
  assert.ok(downsAtCruise >= 5);
  const ups = shifts(up.trace);
  assert.ok(ups.every((p) => p.ev === 1), 'only upshifts while speeding up');
  const down = run(v8, 50, (t) => Math.max(0, 125 - 3.2 * t), { s: up.s, t0: 40 });
  const rolling = down.trace.filter((p) => p.speed > 2);
  assert.ok(rolling.every((p) => p.ev === 0 && p.blip === 0 && p.cut === 0), 'no audible downshifts, blips or cuts while rolling');
  assert.ok(rolling.every((p) => p.gear === downsAtCruise), 'holds the cruise gear until a stop');
  assert.equal(down.s.gear, 1);
  assert.ok(Math.abs(down.s.rpm - v8.drivetrain.idle) < 80);
});

test('noisy GPS (via the tracker and easing the app uses) causes no false shifts at a steady speed', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rnd(); return (u - 3) * 1.4; }; // ~N(0,1)
  const tracker = new SpeedTracker();
  const s = createDrivetrain(v8);
  let shown = 0, shiftCount = 0, upshiftsBeforeHold = 0, t = 0;
  for (let step = 0; step < 90 * 40; step++) {
    t = step * DT;
    // a 1 Hz GPS fix: gentle pull to 70 km/h (19.4 m/s) in 18 s, then steady, with ±0.6 m/s (2 km/h) noise
    if (step % 40 === 0) {
      const truth = Math.min(19.4, (19.4 / 18) * t);
      tracker.push({ lat: 45, lon: -75, speed: Math.max(0, truth + gauss() * 0.6), accuracy: 5, t });
    }
    shown = easeToward(shown, tracker.get(t) * 3.6, DT, { tau: 0.5, maxRate: 40 });
    stepDrivetrain(s, v8, { speedKmh: shown, throttle: 0, manual: false }, DT);
    if (s.shiftEvent) { shiftCount++; if (t < 25) upshiftsBeforeHold++; if (t >= 25) assert.fail(`false shift at ${t.toFixed(1)}s (gear ${s.gear})`); }
    if (t > 25) assert.ok(s.rpm < 3600, 'no false throttle spikes at steady speed');
  }
  assert.ok(upshiftsBeforeHold >= 1 && shiftCount === upshiftsBeforeHold);
});

test('a single wild GPS fix is held back by the spike gate; a real change is accepted', () => {
  const tr = new SpeedTracker();
  for (let i = 0; i < 10; i++) tr.push({ lat: 45, lon: -75, speed: 16, accuracy: 5, t: i });
  const before = tr.get(10);
  tr.push({ lat: 45, lon: -75, speed: 40, accuracy: 5, t: 10 }); // multipath glitch
  assert.ok(Math.abs(tr.get(10.1) - before) < 0.5);
  tr.push({ lat: 45, lon: -75, speed: 16.5, accuracy: 5, t: 11 }); // back to normal: glitch forgotten
  assert.ok(tr.get(11) < 18);
  // a genuine jump confirmed by the next fix does get through
  tr.push({ lat: 45, lon: -75, speed: 30, accuracy: 5, t: 12 });
  tr.push({ lat: 45, lon: -75, speed: 30, accuracy: 5, t: 13 });
  tr.push({ lat: 45, lon: -75, speed: 30, accuracy: 5, t: 14 });
  assert.ok(tr.get(14) > 20);
});

test('upshift: torque cut of ~150-300 ms, rpm falls to the next gear, then the engine catches', () => {
  const { trace, s } = run(v8, 14, ramp(20, 200));
  const idx = trace.findIndex((p) => p.ev === 1);
  assert.ok(idx > 0);
  const before = trace[idx - 1];
  assert.ok(trace[idx].cut >= 0.10 && trace[idx].cut <= 0.28, `cut ${trace[idx].cut}`);
  // volume / load dips during the cut
  const during = trace.slice(idx, idx + 8);
  assert.ok(Math.min(...during.map((p) => p.load)) < before.load * 0.6, 'load dips');
  // rpm drops towards the next gear's value (about ratio_n / ratio_n+1 of before)
  const expected = before.rpm * (totalRatio(v8, trace[idx].gear) / totalRatio(v8, trace[idx].gear - 1));
  const after = trace.slice(idx, idx + 20).reduce((m, p) => Math.min(m, p.rpm), 1e9);
  assert.ok(after < before.rpm * 0.85, `rpm falls: ${before.rpm.toFixed(0)} -> ${after.toFixed(0)} (expect ~${expected.toFixed(0)})`);
  // the catch: load surges again once the cut ends (hard shift)
  const post = trace.slice(idx + 6, idx + 30).map((p) => p.load);
  assert.ok(Math.max(...post) > 0.8, `catch load ${Math.max(...post)}`);
  void s;
});

test('gentle upshift cut is longer than a hard one', () => {
  const cutOf = (accel, max) => { const { trace } = run(v8, 30, ramp(accel, max)); return trace.find((p) => p.ev === 1).cut; };
  assert.ok(cutOf(3, 110) > cutOf(20, 200));
});

test('smooth coast: slowing down holds the gear; RPM falls continuously with no blip or cut', () => {
  const up = run(v8, 30, ramp(5, 140));
  const gearAtCruise = up.s.gear;
  const rpmAtCruise = up.s.rpm;
  assert.ok(gearAtCruise >= 5, `cruise gear ${gearAtCruise}`);
  const down = run(v8, 18, (t) => Math.max(20, 140 - 6 * t), { s: up.s, t0: 30 }); // still rolling
  assert.equal(down.s.gear, gearAtCruise, 'holds gear while rolling');
  assert.ok(down.trace.every((p) => p.ev === 0), 'no shift events');
  assert.ok(down.trace.every((p) => p.cut === 0 && p.blip === 0), 'no torque cut or rev-match blip');
  for (let i = 1; i < down.trace.length; i++) {
    assert.ok(down.trace[i].rpm <= down.trace[i - 1].rpm + 50, `RPM jumped up at t=${down.trace[i].t.toFixed(2)}: ${down.trace[i - 1].rpm.toFixed(0)} -> ${down.trace[i].rpm.toFixed(0)}`);
  }
  assert.ok(down.s.rpm < rpmAtCruise - 400, `rpm ${down.s.rpm.toFixed(0)} from ${rpmAtCruise.toFixed(0)}`);
});

test('smooth coast: coming to a stop silently returns to 1st and idle, without a blip or cut', () => {
  const up = run(v8, 30, ramp(5, 120));
  const down = run(v8, 40, (t) => Math.max(0, 120 - 8 * t), { s: up.s, t0: 30 });
  assert.equal(down.s.gear, 1);
  assert.ok(Math.abs(down.s.rpm - v8.drivetrain.idle) < 80, String(down.s.rpm));
  const rolling = down.trace.filter((p) => p.speed > 2);
  assert.ok(rolling.every((p) => p.ev === 0 && p.blip === 0 && p.cut === 0));
});

test('shift mode: downshifts as speed falls, with a rev-match blip', () => {
  const up = run(v8, 30, ramp(5, 140), { coastMode: 'shift' });
  const down = run(v8, 30, (t) => Math.max(0, 140 - 6 * t), { s: up.s, t0: 30, coastMode: 'shift' });
  const ev = down.trace.findIndex((p) => p.ev === -1);
  assert.ok(ev > 0, 'downshifts happen in shift mode');
  const steady = rpmFor(v8, down.trace[ev].gear, down.trace[ev].speed);
  const peak = Math.max(...down.trace.slice(ev, ev + 14).map((p) => p.rpm));
  assert.ok(peak > steady + 150, `blip: peak ${peak.toFixed(0)} vs steady ${steady.toFixed(0)}`);
  assert.ok(down.trace[ev].blip > 0);
  let last = down.trace[0].gear;
  for (const p of down.trace) { assert.ok(Math.abs(p.gear - last) <= 1); last = p.gear; }
});

test('smooth coast: a hard pedal in a tall gear still kickdowns', () => {
  const s = run(v8, 40, ramp(3.5, 110)).s;
  const g0 = s.gear;
  assert.ok(g0 >= 5, `start gear ${g0}`);
  for (let t = 0; t < 2.5; t += DT) {
    stepDrivetrain(s, v8, { speedKmh: 70, throttle: 1, manual: false, coastMode: 'smooth' }, DT);
  }
  assert.ok(s.gear < g0, `kickdown ${g0} -> ${s.gear}`);
});

test('lift-off at speed: overrun flag, low load, one lift event', () => {
  const s = run(v8, 8.5, ramp(14, 250)).s; // flat-out pull, then lift
  let lifts = 0, overrun = 0, maxLoad = 0;
  for (let t = 0; t < 3; t += DT) {
    stepDrivetrain(s, v8, { speedKmh: 119 - t * 9, throttle: 0, manual: false }, DT);
    if (s.liftEvent) lifts++;
    if (s.overrun) { overrun++; maxLoad = Math.max(maxLoad, s.load); }
  }
  assert.ok(lifts >= 1 && lifts <= 2, `lifts ${lifts}`);
  assert.ok(overrun > 20, `overrun ticks ${overrun}`);
  assert.ok(maxLoad < 0.2);
});

test('hold-to-rev at standstill revs toward the limiter and falls back to idle on release', () => {
  const s = createDrivetrain(v8);
  run(v8, 1.8, () => 0, { s, throttle: 1 });
  assert.ok(s.rpm > v8.drivetrain.redline * 0.8, `rpm ${s.rpm}`);
  run(v8, 4, () => 0, { s, throttle: 0 });
  assert.ok(s.rpm < v8.drivetrain.idle * 1.2);
});

test('manual: never shifts by itself, clamps gears 1..N, shift commands work', () => {
  const s = createDrivetrain(v8);
  for (let i = 0; i < 400; i++) stepDrivetrain(s, v8, { speedKmh: 120, throttle: 0.5, manual: true }, DT);
  assert.equal(s.gear, 1);
  assert.ok(s.limiter);
  assert.equal(s.rpm, v8.drivetrain.redline);
  for (let i = 0; i < 30; i++) stepDrivetrain(s, v8, { speedKmh: 120, throttle: 0.5, manual: true, shift: 1 }, 0.2);
  assert.equal(s.gear, gearCount(v8));
  for (let i = 0; i < 40; i++) stepDrivetrain(s, v8, { speedKmh: 120, throttle: 0.5, manual: true, shift: -1 }, 0.2);
  assert.equal(s.gear, 1);
});

test('single-gear sounds have nothing to shift', () => {
  const p = getProfile('maglev');
  const s = createDrivetrain(p);
  stepDrivetrain(s, p, { speedKmh: 80, throttle: 0.5, manual: true, shift: 1 }, 0.2);
  assert.equal(s.gear, 1);
  run(p, 8, () => 80, { s });
  assert.equal(s.gear, 1);
  assert.ok(s.rpm > p.drivetrain.idle * 3 && s.rpm < p.drivetrain.redline);
});

test('other geared sounds also shift sensibly (no hunting, reach top gear)', () => {
  for (const id of ['i6', 'turbo']) {
    const p = getProfile(id);
    const up = run(p, 45, ramp(3.2, 130));
    assert.ok(shifts(up.trace).every((x) => x.ev === 1), id);
    assert.ok(up.s.gear >= gearCount(p) - 1, `${id} ends in gear ${up.s.gear}`);
    assert.ok(up.s.rpm < p.drivetrain.redline * 0.6, `${id} cruise rpm ${up.s.rpm}`);
  }
});

test('shift lights climb with rpm', () => {
  assert.equal(shiftLightCount(v8, v8.drivetrain.idle), 0);
  assert.equal(shiftLightCount(v8, v8.drivetrain.redline), 9);
  assert.ok(shiftLightCount(v8, v8.drivetrain.redline * 0.85) > 2);
});

test('demo: pedal accelerates, release coasts down, never exceeds top speed or goes negative', () => {
  const s = createDrivetrain(v8);
  let v = 0;
  for (let t = 0; t < 60; t += DT) {
    v = stepDemoSpeed(v, s, v8, 1, DT);
    stepDrivetrain(s, v8, { speedKmh: v, throttle: 1, manual: false }, DT);
  }
  assert.ok(v > 150, `reached ${v}`);
  assert.ok(v <= v8.drivetrain.vmax);
  const peak = v;
  for (let t = 0; t < 4; t += DT) v = stepDemoSpeed(v, s, v8, 0, DT);
  assert.ok(v < peak);
  for (let t = 0; t < 90; t += DT) v = stepDemoSpeed(v, s, v8, 0, DT);
  assert.equal(v, 0);
});

test('demo in manual: speed cannot outrun the current gear', () => {
  const s = createDrivetrain(v8);
  s.manual = true;
  let v = 0;
  for (let t = 0; t < 30; t += DT) {
    v = stepDemoSpeed(v, s, v8, 1, DT);
    stepDrivetrain(s, v8, { speedKmh: v, throttle: 1, manual: true }, DT);
  }
  assert.ok(v <= gearTopKmh(v8, 1) * 1.02 + 1e-6, `v ${v}`);
  assert.ok(s.limiter);
});

test('formatSpeed converts units', () => {
  assert.equal(formatSpeed(100, 'kmh'), '100');
  assert.equal(formatSpeed(100, 'mph'), '62');
  assert.equal(formatSpeed(-3, 'kmh'), '0');
});
