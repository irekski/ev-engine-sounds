// Headless Chrome checks: audio graph builds and makes sound, GPS paths drive the engine,
// Media Session handlers shift gears in manual mode, no console errors.
// Run: npm run test:browser
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import { serve } from '../scripts/serve.mjs';

const { server, port } = await serve(0);
const base = `http://127.0.0.1:${port}/`;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});
await browser.defaultBrowserContext().overridePermissions(base, ['geolocation']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let passed = 0;
const ok = (name) => { passed++; console.log('  ok  ' + name); };

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`console.${m.type()}: ${m.text()}`); });
await page.evaluateOnNewDocument(() => {
  window.__ms = {};
  const ms = navigator.mediaSession;
  if (ms) {
    const orig = ms.setActionHandler.bind(ms);
    ms.setActionHandler = (a, fn) => { window.__ms[a] = fn; return orig(a, fn); };
  }
});
await page.goto(base, { waitUntil: 'networkidle0' });

// 1. Offline render of every sound at idle / cruise / full-throttle redline
const offline = await page.evaluate(async () => {
  const { AudioEngine } = await import('/js/audio.js');
  const { PROFILES } = await import('/js/profiles.js');
  const { createDrivetrain, stepDrivetrain } = await import('/js/drivetrain.js');
  const out = [];
  for (const p of PROFILES) {
    for (const [label, speed, throttle] of [['idle', 0, 0], ['cruise', 70, 0.2], ['pull', 120, 1]]) {
      const sr = 48000;
      const ctx = new OfflineAudioContext(1, sr * 1.2, sr);
      const eng = new AudioEngine({ ctx });
      await eng.start();
      eng.setVolume(0.8);
      eng.setProfile(p);
      const s = createDrivetrain(p);
      for (let i = 0; i < 200; i++) stepDrivetrain(s, p, { speedKmh: speed, throttle, manual: false }, 0.02);
      eng.voice.out.gain.value = 1;
      eng.update(s);
      const buf = await ctx.startRendering();
      const d = buf.getChannelData(0);
      let sum = 0, peak = 0, bad = 0, cross = 0;
      const from = Math.floor(sr * 0.6);
      for (let i = from; i < d.length; i++) {
        const v = d[i];
        if (!Number.isFinite(v)) bad++;
        sum += v * v; peak = Math.max(peak, Math.abs(v));
        if (i > from && (d[i - 1] < 0) !== (v < 0)) cross++;
      }
      out.push({ id: p.id, label, rpm: Math.round(s.rpm), gear: s.gear, rms: Math.sqrt(sum / (d.length - from)), peak, bad, zcr: cross / ((d.length - from) / sr) / 2, nodes: eng.describe().voiceNodes });
    }
  }
  return out;
});
for (const r of offline) {
  assert.equal(r.bad, 0, `${r.id}/${r.label} has NaN/Infinity samples`);
  assert.ok(r.rms > 0.002, `${r.id}/${r.label} is silent (rms ${r.rms})`);
  assert.ok(r.peak <= 1.0001, `${r.id}/${r.label} clips (peak ${r.peak})`);
}
for (const id of new Set(offline.map((r) => r.id))) {
  const rows = offline.filter((r) => r.id === id);
  assert.ok(rows[2].zcr > rows[0].zcr * 1.1, `${id}: pitch should rise from idle to full pull (${rows[0].zcr.toFixed(0)} -> ${rows[2].zcr.toFixed(0)} Hz-ish)`);
}
console.table(offline.map((r) => ({ sound: r.id, state: r.label, rpm: r.rpm, gear: r.gear, rms: +r.rms.toFixed(3), peak: +r.peak.toFixed(2), 'zero-cross Hz': Math.round(r.zcr), nodes: r.nodes })));
ok('audio graph builds, is finite, non-silent, below clipping and rises in pitch for all 5 sounds');

// 2. Live start in demo mode: context running, media-mode output, analyser sees signal
await page.click('#demoBtn');
await sleep(300);
let snap = await page.evaluate(() => window.__coldstart.snapshot());
assert.equal(snap.started, true);
assert.equal(snap.audio.state, 'running');
assert.equal(snap.audio.media, true, 'routes through the hidden <audio> element');
assert.ok(snap.audio.voiceNodes > 10);
ok(`live AudioContext running (media-mode output: ${snap.audio.media}, ${snap.audio.voiceNodes} nodes)`);
assert.equal(snap.audio.wantPlay, true);
assert.ok(snap.audio.keepAlivePlaying || snap.audio.streamPlaying, `expected a playing <audio> element: ${JSON.stringify(snap.audio)}`);
ok(`playing media element (stream=${snap.audio.streamPlaying}, keepAlive=${snap.audio.keepAlivePlaying})`);


const disp = snap.display;
assert.ok(disp, 'snapshot includes display metrics');
assert.equal(disp.quality, 1);
assert.equal(disp.cssW, 1280);
assert.equal(disp.cssH, 800);
assert.equal(disp.backingW, 1280); // default headless DPR is 1
assert.equal(disp.backingH, 800);
assert.equal(disp.scaleX, 1);
ok(`full-res canvas at DPR 1: backing ${disp.backingW}×${disp.backingH} (CSS ${disp.cssW}×${disp.cssH}), quality ${disp.quality}`);


const rev = await (await page.$('#rev')).boundingBox();
await page.mouse.move(rev.x + rev.width / 2, rev.y + rev.height / 2);
await page.mouse.down();
await sleep(3500);
const sig = await page.evaluate(async () => {
  const eng = window.__coldstart.app.engine;
  const an = eng.ctx.createAnalyser();
  an.fftSize = 2048;
  eng.comp.connect(an);
  await new Promise((r) => setTimeout(r, 300));
  const buf = new Float32Array(an.fftSize);
  an.getFloatTimeDomainData(buf);
  let s = 0; for (const v of buf) s += v * v;
  const el = eng.audioEl;
  return { rms: Math.sqrt(s / buf.length), audioPaused: el.paused, track: navigator.mediaSession && navigator.mediaSession.metadata && navigator.mediaSession.metadata.title, state: navigator.mediaSession && navigator.mediaSession.playbackState };
});
assert.ok(sig.rms > 0.003, `live output is silent (${sig.rms})`);
assert.equal(sig.audioPaused, false);
assert.equal(sig.track, 'Gravel Thunder');
ok(`live output has signal (rms ${sig.rms.toFixed(3)}), <audio> playing, Media Session shows "${sig.track}" (${sig.state})`);
snap = await page.evaluate(() => window.__coldstart.snapshot());
assert.ok(snap.speed > 20 && snap.rpm > 1500, JSON.stringify(snap));
await page.mouse.up();
ok(`demo drive: pedal moves the car (speed ${snap.speed.toFixed(0)} km/h, ${snap.rpm.toFixed(0)} rpm, gear ${snap.gear})`);

// 3. Sound switching builds each voice without errors
for (const id of ['i6', 'turbo', 'warp', 'maglev', 'v8']) {
  await page.click(`.snd[data-id="${id}"]`);
  await sleep(250);
}
snap = await page.evaluate(() => window.__coldstart.snapshot());
assert.ok(snap.audio.voiceNodes > 10);
ok('switching through all five sounds works');

// 4. Manual mode registers next/previous-track handlers; auto mode does not
let handlers = await page.evaluate(() => ({ next: !!window.__ms.nexttrack, prev: !!window.__ms.previoustrack }));
assert.deepEqual(handlers, { next: false, prev: false });
await page.click('#settingsBtn');
await page.click('#settings [data-mode="manual"]');
await page.keyboard.press('Escape');
handlers = await page.evaluate(() => ({ next: !!window.__ms.nexttrack, prev: !!window.__ms.previoustrack }));
assert.deepEqual(handlers, { next: true, prev: true });
await page.click('.snd[data-id="v8"]');
await sleep(300);
const g0 = (await page.evaluate(() => window.__coldstart.snapshot())).gear;
await page.evaluate(() => window.__ms.nexttrack());
await sleep(200);
await page.evaluate(() => window.__ms.nexttrack());
await sleep(300);
const g2 = (await page.evaluate(() => window.__coldstart.snapshot())).gear;
assert.equal(g2, g0 + 2);
await page.evaluate(() => window.__ms.previoustrack());
await sleep(300);
const g1 = (await page.evaluate(() => window.__coldstart.snapshot())).gear;
assert.equal(g1, g2 - 1);
await page.click('#settingsBtn');
await page.click('#settings [data-mode="auto"]');
await page.keyboard.press('Escape');
handlers = await page.evaluate(() => ({ next: window.__ms.nexttrack, prev: window.__ms.previoustrack }));
assert.deepEqual(handlers, { next: null, prev: null });
ok(`Manual mode: next/previous track shifts gears (${g0} -> ${g2} -> ${g1}); handlers cleared again in Auto`);

// 5. Settings persist in localStorage, no cookies
const store = await page.evaluate(() => ({ ls: localStorage.getItem('coldstart.v1'), cookie: document.cookie }));
assert.ok(JSON.parse(store.ls).mode === 'auto');
assert.equal(store.cookie, '');
ok('settings saved in localStorage, zero cookies');
await page.close();

// 6. Real GPS path: speed from the Geolocation API (coords.speed) drives the engine
let p2 = await browser.newPage();
await p2.setViewport({ width: 1280, height: 800 });
p2.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
p2.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`console.${m.type()}: ${m.text()}`); });
const cdp = await p2.createCDPSession();
await cdp.send('Emulation.setGeolocationOverride', { latitude: 45.4215, longitude: -75.6972, accuracy: 8, speed: 25 });
await p2.goto(base, { waitUntil: 'networkidle0' });
await p2.click('#startBtn');
// Chrome only emits a fix when the override changes, so re-send it once a second like a real receiver would
for (let i = 0; i < 7; i++) {
  await cdp.send('Emulation.setGeolocationOverride', { latitude: 45.4215 + i * 1e-6, longitude: -75.6972, accuracy: 8, speed: 25 });
  await sleep(1000);
}
let s2 = await p2.evaluate(() => ({ ...window.__coldstart.snapshot(), status: document.getElementById('statusText').textContent }));
assert.equal(s2.gps, 'ok');
assert.ok(Math.abs(s2.speed - 90) < 8, `speed from coords.speed was ${s2.speed}`);
assert.ok(s2.rpm > 1500);
ok(`GPS coords.speed 25 m/s -> ${s2.speed.toFixed(0)} km/h, gear ${s2.gear}, ${s2.rpm.toFixed(0)} rpm, status "${s2.status}"`);

// 7. Fallback: no coords.speed, positions only (derived from successive fixes)
await cdp.send('Emulation.clearGeolocationOverride');
let lat = 45.4215;
const deg = 1 / 111195;
for (let i = 0; i < 9; i++) {
  lat += 20 * deg; // 20 m per step...
  await cdp.send('Emulation.setGeolocationOverride', { latitude: lat, longitude: -75.6972, accuracy: 6 });
  await sleep(1000); // ...per second = 72 km/h
}
const s3 = await p2.evaluate(() => ({ ...window.__coldstart.snapshot(), src: window.__coldstart.app.tracker.source }));
console.log('  fallback snapshot', JSON.stringify({ speed: +s3.speed.toFixed(1), src: s3.src, gps: s3.gps }));
assert.ok(s3.src === 'derived' || s3.src === 'gps');
assert.ok(s3.speed > 40 && s3.speed < 100, `derived speed ${s3.speed}`);
ok(`position-only fixes -> derived speed ${s3.speed.toFixed(0)} km/h (true 72), source "${s3.src}"`);

// 8. mph toggle
await p2.click('#unitsBtn');
const mph = await p2.evaluate(() => document.getElementById('unitText').textContent);
assert.equal(mph, 'MPH');
ok('mph toggle');
await p2.close();

// 9. Static page content requirements
const p3 = await browser.newPage();
await p3.goto(base, { waitUntil: 'networkidle0' });
const html = await p3.evaluate(() => ({
  text: document.body.textContent.replace(/\s+/g, " "),
  robots: document.querySelector('meta[name=robots]').content,
  external: [...document.querySelectorAll('script[src],link[href],img[src]')].map((e) => e.src || e.href).filter((u) => !u.startsWith(location.origin)),
}));
assert.ok(html.text.includes('Set up while parked. Keep the volume sensible.'));
assert.ok(html.text.includes('Your location never leaves your device. We only count anonymous visits by country. No cookies.'));
assert.match(html.robots, /noindex/);
assert.deepEqual(html.external, [], 'no third-party requests while the beacon token is empty');
ok('page copy, noindex, no third-party requests (beacon token empty)');
const beacon = await p3.evaluate(() => document.querySelectorAll('script[data-cf-beacon]').length);
assert.equal(beacon, 0, 'analytics beacon must not load without a token');
ok('Cloudflare Web Analytics beacon is NOT injected while the token placeholder is empty');
await p3.close();

// analytics on: injection logic with a fake token (script is only inserted, the request is blocked)
const p4 = await browser.newPage();
await p4.setRequestInterception(true);
const blocked = [];
p4.on('request', (r) => { if (r.url().includes('cloudflareinsights')) { blocked.push(r.url()); r.abort(); } else r.continueRequestOverride ? r.continue() : r.continue(); });
await p4.goto(base + '?test-beacon=1', { waitUntil: 'networkidle0' });
const tag = await p4.evaluate(async () => {
  const { loadAnalytics } = await import('/js/analytics.js');
  loadAnalytics('0123456789abcdef'.repeat(2));
  loadAnalytics('0123456789abcdef'.repeat(2)); // idempotent
  const el = document.querySelectorAll('script[data-cf-beacon]');
  return { n: el.length, src: el[0] && el[0].src, cfg: el[0] && el[0].getAttribute('data-cf-beacon'), bad: (() => { const b = document.querySelectorAll('script[data-cf-beacon]').length; loadAnalytics('<script>'); return document.querySelectorAll('script[data-cf-beacon]').length - b; })() };
});
assert.equal(tag.n, 1);
assert.equal(tag.src, 'https://static.cloudflareinsights.com/beacon.min.js');
assert.match(JSON.parse(tag.cfg).token, /^[0-9a-f]{32}$/);
assert.equal(tag.bad, 0, 'malformed token ignored');
ok('with a token the Cloudflare beacon script is added once (and malformed tokens are ignored)');
await p4.close();

// 10. Full-resolution backing store at DPR 2, and a resize
const p5 = await browser.newPage();
await p5.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 });
p5.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await p5.goto(base, { waitUntil: 'networkidle0' });
await p5.click('#demoBtn');
await sleep(400);
let d2 = await p5.evaluate(() => window.__coldstart.snapshot().display);
assert.equal(d2.cssW, 1280);
assert.equal(d2.cssH, 800);
assert.equal(d2.dpr, 2);
assert.equal(d2.quality, 1);
assert.equal(d2.backingW, 2560, JSON.stringify(d2));
assert.equal(d2.backingH, 1600);
assert.equal(d2.scaleX, 2);
ok(`DPR 2: backing ${d2.backingW}×${d2.backingH} = CSS × 2, quality 1`);

await p5.setViewport({ width: 800, height: 600, deviceScaleFactor: 2 });
await sleep(300);
d2 = await p5.evaluate(() => window.__coldstart.snapshot().display);
assert.equal(d2.cssW, 800);
assert.equal(d2.cssH, 600);
assert.equal(d2.backingW, 1600, JSON.stringify(d2));
assert.equal(d2.backingH, 1200);
ok(`resize to 800×600 @ DPR 2: backing ${d2.backingW}×${d2.backingH}`);

// adaptive quality: inject slow draw times and confirm the backing store shrinks, then recovers
const dropped = await p5.evaluate(() => {
  const surface = (() => {
    // the surface is closed over in app.js; drive it via the same AdaptiveQuality by
    // recording times through a hook if present, otherwise poke the canvas via __coldstart
    return window.__coldstart.surface;
  })();
  if (!surface) return { ok: false, reason: 'no surface hook' };
  const saved = { raiseAfter: surface.adapt.raiseAfter };
  surface.adapt.raiseAfter = 8;
  const before = { q: surface.quality, w: surface.canvas.width };
  for (let i = 0; i < 6; i++) surface.adapt.record(40);
  surface.fit(true);
  const mid = { q: surface.quality, w: surface.canvas.width };
  for (let i = 0; i < 40; i++) surface.adapt.record(4);
  surface.fit(true);
  const after = { q: surface.quality, w: surface.canvas.width };
  surface.adapt.raiseAfter = saved.raiseAfter;
  return { ok: true, before, mid, after, cssW: surface.cssW, dpr: surface.dpr };
});
assert.equal(dropped.ok, true, dropped.reason || 'surface hook missing');
assert.equal(dropped.before.q, 1);
assert.ok(dropped.mid.q < 1, `quality did not drop: ${JSON.stringify(dropped)}`);
assert.ok(dropped.mid.w < dropped.before.w);
assert.equal(dropped.after.q, 1);
assert.equal(dropped.after.w, dropped.before.w);
ok(`adaptive quality: ${dropped.before.w}px → ${dropped.mid.w}px at q=${dropped.mid.q} → ${dropped.after.w}px at q=1`);
await p5.close();


// 11. Layout: large gauge, compact rev button — in-car display sizes and a shrunk window, plus the phone
async function measure(page) {
  return page.evaluate(() => {
    const g = document.getElementById('gauge').getBoundingClientRect();
    const r = document.getElementById('rev').getBoundingClientRect();
    return { gw: g.width, gh: g.height, rw: r.width, rh: r.height, vw: innerWidth, vh: innerHeight };
  });
}
async function layoutPage(viewport) {
  const pg = await browser.newPage();
  await pg.setViewport(viewport);
  pg.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await pg.goto(base, { waitUntil: 'networkidle0' });
  await pg.click('#demoBtn');
  await sleep(400);
  const m = await measure(pg);
  await pg.close();
  return m;
}
const car = await layoutPage({ width: 1280, height: 800, deviceScaleFactor: 1 });
assert.ok(car.gh >= 520, `1280x800 gauge too short: ${JSON.stringify(car)}`);
assert.ok(car.rh <= 80, `1280x800 rev too tall: ${JSON.stringify(car)}`);
assert.ok(car.gh > car.rh * 6, `1280x800 gauge should dominate the rev button: ${JSON.stringify(car)}`);
ok(`1280×800 layout: gauge ${car.gw.toFixed(0)}×${car.gh.toFixed(0)}, rev ${car.rw.toFixed(0)}×${car.rh.toFixed(0)}`);

const carBig = await layoutPage({ width: 1920, height: 1200, deviceScaleFactor: 1 });
assert.ok(carBig.gh >= 800, `1920x1200 gauge too short: ${JSON.stringify(carBig)}`);
assert.ok(carBig.rh <= 90, `1920x1200 rev too tall: ${JSON.stringify(carBig)}`);
ok(`1920×1200 layout: gauge ${carBig.gw.toFixed(0)}×${carBig.gh.toFixed(0)}, rev ${carBig.rw.toFixed(0)}×${carBig.rh.toFixed(0)}`);

const shrunk = await layoutPage({ width: 1100, height: 560, deviceScaleFactor: 1 });
assert.ok(shrunk.gh >= 340, `shrunk 1100x560 gauge too short: ${JSON.stringify(shrunk)}`);
assert.ok(shrunk.rh <= 70, `shrunk rev too tall: ${JSON.stringify(shrunk)}`);
assert.ok(shrunk.gh > shrunk.rh * 5, `shrunk gauge should still dominate: ${JSON.stringify(shrunk)}`);
ok(`1100×560 (shrunk window) layout: gauge ${shrunk.gw.toFixed(0)}×${shrunk.gh.toFixed(0)}, rev ${shrunk.rw.toFixed(0)}×${shrunk.rh.toFixed(0)}`);

const phoneL = await layoutPage({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
assert.ok(phoneL.gh >= 240, `phone gauge too short: ${JSON.stringify(phoneL)}`);
assert.ok(phoneL.rh >= 56 && phoneL.rh <= 120, `phone rev should stay mid-size: ${JSON.stringify(phoneL)}`);
ok(`phone 390×844 layout: gauge ${phoneL.gw.toFixed(0)}×${phoneL.gh.toFixed(0)}, rev ${phoneL.rw.toFixed(0)}×${phoneL.rh.toFixed(0)}`);

// 12. Background play: media session stays "playing" and the sound eases to idle when the page is hidden
const pHid = await browser.newPage();
await pHid.setViewport({ width: 1280, height: 800 });
pHid.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await pHid.goto(base, { waitUntil: 'networkidle0' });
await pHid.click('#demoBtn');
await sleep(300);
const revBox = await (await pHid.$('#rev')).boundingBox();
await pHid.mouse.move(revBox.x + revBox.width / 2, revBox.y + revBox.height / 2);
await pHid.mouse.down();
await sleep(2500);
await pHid.mouse.up();
const beforeHide = await pHid.evaluate(() => window.__coldstart.snapshot());
assert.ok(beforeHide.speed > 20, `need some speed before hide, got ${beforeHide.speed}`);
assert.equal(beforeHide.audio.state, 'running');
assert.ok(beforeHide.audio.keepAlivePlaying || beforeHide.audio.streamPlaying);

await pHid.evaluate(() => window.__coldstart.setPageHidden(true));
await sleep(2500);
const hiddenSnap = await pHid.evaluate(() => window.__coldstart.snapshot());
assert.equal(hiddenSnap.hidden, true);
assert.equal(hiddenSnap.audio.state, 'running', `AudioContext was suspended when hidden: ${JSON.stringify(hiddenSnap.audio)}`);
assert.ok(hiddenSnap.audio.wantPlay, 'engine should still want to play while hidden');
assert.ok(hiddenSnap.audio.keepAlivePlaying || hiddenSnap.audio.streamPlaying, `media element stopped while hidden: ${JSON.stringify(hiddenSnap.audio)}`);
assert.ok(hiddenSnap.speed < beforeHide.speed - 5, `speed should ease down while hidden (GPS frozen): ${beforeHide.speed.toFixed(1)} -> ${hiddenSnap.speed.toFixed(1)}`);
assert.ok(hiddenSnap.rpm > 0, 'sound must not cut out');
ok(`hidden tab: context ${hiddenSnap.audio.state}, speed ${beforeHide.speed.toFixed(0)} → ${hiddenSnap.speed.toFixed(0)} km/h, rpm ${hiddenSnap.rpm.toFixed(0)}, keepAlive=${hiddenSnap.audio.keepAlivePlaying} stream=${hiddenSnap.audio.streamPlaying}`);

await pHid.evaluate(() => window.__coldstart.setPageHidden(false));
await sleep(400);
const shownAgain = await pHid.evaluate(() => window.__coldstart.snapshot());
assert.equal(shownAgain.hidden, false);
assert.equal(shownAgain.audio.state, 'running');
ok('visible again: AudioContext still running');
await pHid.close();

await browser.close();
server.close();


const real = [...new Set(errors)];
console.log(real.length ? 'CONSOLE ERRORS/WARNINGS:\n' + real.join('\n') : 'no console errors or warnings');
assert.equal(real.length, 0);
console.log(`\n${passed} browser checks passed`);
