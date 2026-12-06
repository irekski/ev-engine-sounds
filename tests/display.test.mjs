import test from 'node:test';
import assert from 'node:assert/strict';
import { cappedDpr, backingSize, AdaptiveQuality, QUALITY_STEPS, MAX_DPR } from '../public/js/display.js';

test('cappedDpr: valid values, cap at 2, fallback for junk', () => {
  assert.equal(cappedDpr(1), 1);
  assert.equal(cappedDpr(2), 2);
  assert.equal(cappedDpr(3), 2);
  assert.equal(cappedDpr(2.5, 2), 2);
  assert.equal(cappedDpr(3, 3), 3);
  assert.equal(cappedDpr(0), 1);
  assert.equal(cappedDpr(-1), 1);
  assert.equal(cappedDpr(NaN), 1);
  assert.equal(cappedDpr(undefined), 1);
});

test('backingSize: CSS × DPR, DPR capped at 2, quality scales it down', () => {
  const a = backingSize(1280, 800, 1, 1);
  assert.deepEqual({ width: a.width, height: a.height, scaleX: a.scaleX, scaleY: a.scaleY }, { width: 1280, height: 800, scaleX: 1, scaleY: 1 });

  const b = backingSize(1280, 800, 2, 1);
  assert.equal(b.width, 2560);
  assert.equal(b.height, 1600);
  assert.equal(b.scaleX, 2);
  assert.equal(b.scaleY, 2);

  const c = backingSize(1280, 800, 3, 1); // cap
  assert.equal(c.width, 2560);
  assert.equal(c.height, 1600);
  assert.equal(c.scaleX, 2);

  const d = backingSize(1280, 800, 2, 0.5);
  assert.equal(d.width, 1280); // 2 * 0.5 = 1 device pixel per CSS pixel
  assert.equal(d.height, 800);

  const e = backingSize(1280, 800, 1, 0.5);
  assert.equal(e.width, 640);
  assert.equal(e.height, 400);
  assert.equal(e.scaleX, 0.5);
});

test('backingSize: rounding stays consistent with scaleX/scaleY so CSS pixels map onto whole backing pixels', () => {
  const s = backingSize(100, 100, 1.5, 1);
  assert.equal(s.width, 150);
  assert.equal(s.height, 150);
  assert.equal(s.scaleX, 1.5);
  const odd = backingSize(333, 177, 2, 0.75);
  assert.equal(odd.width, Math.round(333 * 1.5));
  assert.equal(odd.height, Math.round(177 * 1.5));
  assert.equal(odd.scaleX, odd.width / 333);
  assert.equal(odd.scaleY, odd.height / 177);
  // never zero
  const tiny = backingSize(0, 0, 1, 1);
  assert.ok(tiny.width >= 1 && tiny.height >= 1);
});

test('AdaptiveQuality: starts at 1 and stays there when frames are cheap', () => {
  const q = new AdaptiveQuality();
  assert.equal(q.quality, 1);
  assert.deepEqual(QUALITY_STEPS, [1, 0.75, 0.5]);
  assert.equal(MAX_DPR, 2);
  for (let i = 0; i < 200; i++) q.record(4);
  assert.equal(q.quality, 1);
});

test('AdaptiveQuality: several slow frames drop a step; a long stretch of cheap ones raises it back', () => {
  const q = new AdaptiveQuality({ dropAfter: 3, raiseAfter: 10, dropMs: 24, raiseMs: 12 });
  q.record(30); q.record(30);
  assert.equal(q.quality, 1, 'two slow frames are not enough');
  q.record(30);
  assert.equal(q.quality, 0.75);
  q.record(40); q.record(40); q.record(40);
  assert.equal(q.quality, 0.5);
  q.record(40); q.record(40); q.record(40);
  assert.equal(q.quality, 0.5, 'does not fall through the floor');
  // EMA sits mid-threshold after a drop, so the first few cheap frames only pull it down
  for (let i = 0; i < 20; i++) q.record(5);
  assert.equal(q.quality, 0.75);
  for (let i = 0; i < 20; i++) q.record(5);
  assert.equal(q.quality, 1);
});

test('AdaptiveQuality: does not hunt when times sit between the raise and drop thresholds', () => {
  const q = new AdaptiveQuality({ dropAfter: 3, raiseAfter: 8, dropMs: 24, raiseMs: 12 });
  q.record(30); q.record(30); q.record(30);
  assert.equal(q.quality, 0.75);
  for (let i = 0; i < 80; i++) q.record(18);
  assert.equal(q.quality, 0.75);
});

test('AdaptiveQuality: a single spike does not drop quality by itself', () => {
  const q = new AdaptiveQuality({ dropAfter: 3, dropMs: 24 });
  q.record(8); q.record(80); q.record(8); q.record(8);
  assert.equal(q.quality, 1);
});
