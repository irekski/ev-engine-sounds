import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeedTracker, haversineMeters, easeToward, mpsToKmh, kmhToMph } from '../public/js/speed.js';

test('haversine: 0.001 deg of latitude is ~111 m', () => {
  const d = haversineMeters(45, -75, 45.001, -75);
  assert.ok(Math.abs(d - 111.2) < 0.5, String(d));
  assert.equal(haversineMeters(45, -75, 45, -75), 0);
});

test('unit helpers', () => {
  assert.equal(mpsToKmh(10), 36);
  assert.ok(Math.abs(kmhToMph(100) - 62.137) < 0.01);
});

test('uses coords.speed when the device provides it, smoothing toward it', () => {
  const tr = new SpeedTracker();
  let v = 0;
  for (let i = 0; i < 12; i++) v = tr.push({ lat: 45, lon: -75, speed: 20, accuracy: 5, t: i });
  assert.ok(v > 19 && v <= 20, String(v));
  assert.equal(tr.source, 'gps');
});

test('falls back to distance/time when speed is null, within ~5%', () => {
  const tr = new SpeedTracker({ tau: 0.5 });
  const mps = 25; // 90 km/h heading north
  const degPerM = 1 / 111195;
  let v = 0;
  for (let i = 0; i < 15; i++) v = tr.push({ lat: 45 + i * mps * degPerM, lon: -75, speed: null, accuracy: 4, t: i });
  assert.equal(tr.source, 'derived');
  assert.ok(Math.abs(v - mps) / mps < 0.05, String(v));
});

test('fallback ignores GPS jitter while parked', () => {
  const tr = new SpeedTracker();
  let v = 0;
  for (let i = 0; i < 20; i++) {
    const jitter = (i % 2 ? 1 : -1) * 2e-5; // ~2 m wobble
    v = tr.push({ lat: 45 + jitter, lon: -75, speed: NaN, accuracy: 10, t: i });
  }
  assert.equal(v, 0);
});

test('fallback rejects impossible jumps and very inaccurate fixes', () => {
  const tr = new SpeedTracker();
  tr.push({ lat: 45, lon: -75, speed: null, accuracy: 5, t: 0 });
  const v1 = tr.push({ lat: 46, lon: -75, speed: null, accuracy: 5, t: 1 }); // 111 km in 1 s
  assert.equal(v1, 0);
  const v2 = tr.push({ lat: 46.0003, lon: -75, speed: null, accuracy: 500, t: 3 });
  assert.equal(v2, 0);
});

test('a standstill reading from the device snaps to 0 instead of trailing forever', () => {
  const tr = new SpeedTracker();
  for (let i = 0; i < 10; i++) tr.push({ lat: 45, lon: -75, speed: 15, accuracy: 5, t: i });
  let v = 15;
  for (let i = 10; i < 30; i++) v = tr.push({ lat: 45, lon: -75, speed: 0, accuracy: 5, t: i });
  assert.equal(v, 0);
});

test('stale fixes decay to zero (tunnel / lost signal) rather than freezing the engine', () => {
  const tr = new SpeedTracker();
  for (let i = 0; i < 10; i++) tr.push({ lat: 45, lon: -75, speed: 20, accuracy: 5, t: i });
  const fresh = tr.get(11);
  assert.ok(fresh > 15);
  assert.ok(tr.get(16) < fresh);
  assert.equal(tr.get(60), 0);
});

test('easeToward approaches the target, respects the rate cap, and lands exactly', () => {
  let v = 0;
  v = easeToward(v, 100, 0.05, { tau: 0.01, maxRate: 40 });
  assert.ok(Math.abs(v - 2) < 1e-9); // 40 km/h/s * 0.05 s
  for (let i = 0; i < 400; i++) v = easeToward(v, 100, 0.05);
  assert.equal(v, 100);
  assert.equal(easeToward(3, 0, 0.05, { tau: 0.001, maxRate: 1000 }), 0);
});
