import { PROFILES, getProfile } from './profiles.js';
import { SpeedTracker, easeToward } from './speed.js';
import { createDrivetrain, stepDrivetrain, stepDemoSpeed, shiftLightCount, formatSpeed } from './drivetrain.js';
import { AudioEngine } from './audio.js';
import { SCENES, makeScene } from './scenes.js';
import { SceneSurface } from './display.js';
import { CF_BEACON_TOKEN } from './config.js';
import { loadAnalytics } from './analytics.js';
import { loadSettings, saveSettings, WakeKeeper, media } from './platform.js';

const $ = (id) => document.getElementById(id);
const settings = loadSettings();
const wake = new WakeKeeper();
wake.rearmOnVisible();

const app = {
  started: false,
  demo: false,
  gps: 'idle', // idle | wait | ok | denied | lost | unsupported
  accuracy: null,
  watchId: null,
  profile: getProfile(settings.sound),
  dt: null,
  tracker: new SpeedTracker(),
  speed: 0, // km/h shown and fed to the drivetrain
  throttleTarget: 0,
  throttle: 0,
  pendingShift: 0,
  paused: false,
  engine: new AudioEngine({ mediaStream: settings.media }),
  scene: null,
  lastTick: 0,
  clockOffset: performance.now(),
};
app.dt = createDrivetrain(app.profile);
const nowSec = () => performance.now() / 1000;

/* ------------------------------------------------------------------ gauge */
const GA = { start: 135, sweep: 270, cx: 300, cy: 300 };
const rad = (d) => (d * Math.PI) / 180;
const pt = (angle, r) => [GA.cx + r * Math.cos(rad(angle)), GA.cy + r * Math.sin(rad(angle))];
function arcPath(a0, a1, r) {
  const [x0, y0] = pt(a0, r);
  const [x1, y1] = pt(a1, r);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const R_RING = 238;
let gaugeMax = 7000;
let arcLen = 0;

function buildGauge() {
  const d = app.profile.drivetrain;
  gaugeMax = Math.ceil(d.redline / 1000) * 1000;
  $('trackArc').setAttribute('d', arcPath(GA.start, GA.start + GA.sweep, R_RING));
  const redFrom = GA.start + GA.sweep * (d.redline * 0.9 / gaugeMax);
  $('redArc').setAttribute('d', arcPath(redFrom, GA.start + GA.sweep * (d.redline / gaugeMax), R_RING));
  const prog = $('progArc');
  prog.setAttribute('d', arcPath(GA.start, GA.start + GA.sweep, R_RING));
  arcLen = prog.getTotalLength ? prog.getTotalLength() : 1000;
  prog.style.strokeDasharray = `0 ${arcLen}`;
  const ticks = $('ticks');
  ticks.textContent = '';
  const ns = 'http://www.w3.org/2000/svg';
  const steps = gaugeMax / 500;
  for (let i = 0; i <= steps; i++) {
    const rpm = i * 500;
    const a = GA.start + GA.sweep * (rpm / gaugeMax);
    const big = i % 2 === 0;
    const [x0, y0] = pt(a, R_RING + 18);
    const [x1, y1] = pt(a, R_RING + (big ? 38 : 28));
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', x0); line.setAttribute('y1', y0); line.setAttribute('x2', x1); line.setAttribute('y2', y1);
    line.setAttribute('class', big ? 'tick big' : 'tick');
    ticks.appendChild(line);
  }
  // numbers sit inside the ring
  for (let k = 0; k <= gaugeMax / 1000; k++) {
    const a = GA.start + GA.sweep * ((k * 1000) / gaugeMax);
    const [x, y] = pt(a, R_RING - 40);
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', x); t.setAttribute('y', y);
    t.setAttribute('class', 'tick-n' + (k * 1000 >= d.redline * 0.9 ? ' red' : ''));
    t.textContent = String(k);
    ticks.appendChild(t);
  }
  const leds = $('leds');
  leds.textContent = '';
  for (let i = 0; i < 9; i++) {
    const r = document.createElementNS(ns, 'rect');
    r.setAttribute('x', 169 + i * 30); r.setAttribute('y', 168); r.setAttribute('width', 22); r.setAttribute('height', 11); r.setAttribute('rx', 2);
    r.setAttribute('class', 'led' + (i >= 7 ? ' l7' : i >= 4 ? ' l4' : ''));
    leds.appendChild(r);
  }
  ledEls = [...leds.children];
}
let ledEls = [];

/* ------------------------------------------------------------------ UI build */
function buildRack() {
  const ol = $('sounds');
  ol.textContent = '';
  PROFILES.forEach((p, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'snd'; b.dataset.id = p.id; b.title = p.blurb;
    b.setAttribute('aria-pressed', String(p.id === app.profile.id));
    b.innerHTML = `<span class="n">${String(i + 1).padStart(2, '0')}</span><span><span class="nm"></span><span class="tg"></span></span>`;
    b.querySelector('.nm').textContent = p.name;
    b.querySelector('.tg').textContent = p.tag;
    b.addEventListener('click', () => chooseSound(p.id));
    li.appendChild(b);
    ol.appendChild(li);
  });
  const sc = $('scenes');
  sc.textContent = '';
  SCENES.forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'scn'; b.dataset.id = s.id; b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(s.id === settings.scene));
    b.textContent = s.name;
    b.addEventListener('click', () => chooseScene(s.id));
    sc.appendChild(b);
  });
}

function chooseSound(id) {
  app.profile = getProfile(id);
  settings.sound = app.profile.id; saveSettings(settings);
  const keepManual = app.dt.manual;
  app.dt = createDrivetrain(app.profile);
  app.dt.manual = keepManual;
  document.querySelectorAll('.snd').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
  buildGauge();
  if (app.started) app.engine.setProfile(app.profile);
  updateMedia();
  cue(`${app.profile.name}: ${app.profile.blurb}`);
}

function chooseScene(id) {
  settings.scene = id; saveSettings(settings);
  document.querySelectorAll('.scn').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.id === id)));
  app.scene = makeScene(id);
  if (!app.scene) surface.clear();
}

let cueTimer = 0;
function cue(text, ms = 4500) {
  $('cue').textContent = text;
  clearTimeout(cueTimer);
  cueTimer = setTimeout(() => { $('cue').textContent = ''; }, ms);
}

function setUnits(u) {
  settings.units = u; saveSettings(settings);
  document.body.dataset.units = u;
  $('unitText').textContent = u === 'mph' ? 'MPH' : 'KM/H';
  document.querySelectorAll('[data-units]').forEach((b) => { if (b.matches('[role=radio]')) b.setAttribute('aria-checked', String(b.dataset.units === u)); });
}

function setMode(m) {
  settings.mode = m; saveSettings(settings);
  app.dt.manual = m === 'manual';
  document.body.classList.toggle('manual', m === 'manual');
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
  if (m === 'manual') cue('Manual: you pick every gear. Scroll-wheel shifting needs an in-car test (see Settings).');
  armMediaKeys();
}

function setVolume(v) {
  settings.volume = v; saveSettings(settings);
  $('volume').style.setProperty('--fill', v + '%');
  $('volumeOut').textContent = v;
  app.engine.setVolume(v / 100);
}

function setStatus(kind, text) {
  $('status').dataset.s = kind;
  $('statusText').textContent = text;
}

function refreshStatus() {
  if (!app.started) return setStatus('idle', 'Ready');
  if (app.demo) return setStatus('demo', 'Demo drive');
  switch (app.gps) {
    case 'ok': return setStatus('ok', app.accuracy ? `GPS ±${Math.round(app.accuracy)} m` : 'GPS locked');
    case 'wait': return setStatus('wait', 'Finding GPS');
    case 'lost': return setStatus('wait', 'GPS lost');
    case 'denied': return setStatus('bad', 'Location blocked');
    case 'unsupported': return setStatus('bad', 'No GPS here');
    default: return setStatus('idle', 'Ready');
  }
}

/* ------------------------------------------------------------------ GPS */
function startGps() {
  if (app.watchId !== null) return;
  if (!('geolocation' in navigator)) { app.gps = 'unsupported'; setDemo(true, 'This browser has no location. Demo drive is on.'); return; }
  app.gps = 'wait';
  app.tracker.reset();
  app.watchId = navigator.geolocation.watchPosition(
    (p) => {
      const c = p.coords;
      app.gps = 'ok';
      app.accuracy = c.accuracy;
      // A fix's timestamp can lag; we use our own clock for smoothing and staleness.
      app.tracker.push({ lat: c.latitude, lon: c.longitude, speed: c.speed, accuracy: c.accuracy, t: nowSec() });
      refreshStatus();
    },
    (err) => {
      if (err.code === err.PERMISSION_DENIED) {
        app.gps = 'denied';
        stopGps();
        setDemo(true, 'Location is blocked, so Demo drive is on. Allow location in the browser to use real speed.');
      } else {
        app.gps = 'wait'; // timeout / unavailable: keep trying
      }
      refreshStatus();
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
  refreshStatus();
}
function stopGps() {
  if (app.watchId !== null) { navigator.geolocation.clearWatch(app.watchId); app.watchId = null; }
}

function setDemo(on, message) {
  app.demo = on;
  $('demoToggle').checked = on;
  document.body.classList.toggle('demo', on);
  $('revSub').textContent = on ? 'drives the pretend car' : 'blips the engine';
  if (on) { stopGps(); app.speed = app.tracker.get(nowSec()) * 3.6; }
  else if (app.started) { startGps(); }
  if (message) cue(message, 7000);
  refreshStatus();
}

/* ------------------------------------------------------------------ start */
async function start(demo) {
  if (app.started) return;
  try {
    if (!AudioEngine.supported()) throw new Error('no-audio');
    await app.engine.start();
    app.engine.setVolume(settings.volume / 100);
    app.engine.setProfile(app.profile);
  } catch (e) {
    cue('This browser could not start audio. Try the phone over Bluetooth.', 9000);
    return;
  }
  app.started = true;
  app.pageHidden = document.visibilityState !== 'visible';
  document.body.classList.remove('is-intro');
  wake.acquire().then(() => updateWakeInfo());
  setMode(settings.mode);
  armMediaKeys();
  updateMedia();
  media.setPlaying(true);
  await app.engine.ensurePlaying();
  updateMedia();
  if (demo) setDemo(true); else { setDemo(false); }
  refreshStatus();
  $('rev').focus({ preventScroll: true });
}

/* Keep the AudioContext and the media elements running when the page is hidden or minimized.
   Chromium typically pauses watchPosition in a hidden tab, so we ease the last RPM down to idle
   instead of cutting the sound. Whether this survives the in-car browser being minimized is unproven. */
function setPageHidden(hidden) {
  app.pageHidden = !!hidden;
  if (!app.started || app.paused) return;
  // Never suspend on hide. Re-assert playing (and Media Session) on both hide and show.
  app.engine.ensurePlaying();
  updateMedia();
  media.setPlaying(true);
}
document.addEventListener('visibilitychange', () => {
  setPageHidden(document.visibilityState !== 'visible');
});

function updateWakeInfo() {
  $('wakeInfo').textContent = wake.supported
    ? (wake.lock ? 'Screen is being kept awake while the engine runs.' : 'Asked the browser to keep the screen on.')
    : 'This browser cannot keep the screen on by itself. Set the screen to stay awake in the car or phone settings.';
}

/* ------------------------------------------------------------------ media session */
function updateMedia() {
  media.setInfo(app.profile.name, 'Coldstart', [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
  ]);
}
function armMediaKeys() {
  const manual = settings.mode === 'manual' && settings.media;
  media.setHandler('nexttrack', manual ? () => { app.pendingShift = 1; } : null);
  media.setHandler('previoustrack', manual ? () => { app.pendingShift = -1; } : null);
  media.setHandler('play', () => setPaused(false));
  media.setHandler('pause', () => setPaused(true));
}
function setPaused(p) {
  app.paused = p;
  media.setPlaying(!p);
  app.engine.setWantPlay(!p);
  if (!p) updateMedia();
}

/* ------------------------------------------------------------------ control loop (audio-rate logic, independent of rAF so it keeps running if the page is hidden) */
function tick() {
  const t = performance.now();
  const elapsed = (t - app.lastTick) / 1000 || 0.025;
  // Background tabs get their timers throttled; use more of the real elapsed time so a hide
  // still eases to idle in a few seconds instead of stalling mid-note.
  const dt = Math.min(app.pageHidden ? 1 : 0.2, elapsed);
  app.lastTick = t;
  if (!app.started || app.paused) return;

  app.throttle += (app.throttleTarget - app.throttle) * (1 - Math.exp(-dt / 0.09));
  if (Math.abs(app.throttle - app.throttleTarget) < 0.01) app.throttle = app.throttleTarget;

  if (app.pageHidden && !app.throttleTarget) {
    // GPS usually freezes while the page is hidden (Chromium). Hold the last speed briefly,
    // then ease to idle so the engine winds down instead of cutting out.
    app.speed = easeToward(app.speed, 0, dt, { tau: 2.2, maxRate: 30 });
  } else if (app.demo) {
    app.speed = stepDemoSpeed(app.speed, app.dt, app.profile, app.throttle, dt);
  } else {
    app.speed = easeToward(app.speed, app.tracker.get(nowSec()) * 3.6, dt, { tau: 0.5, maxRate: 40 });
    if (app.gps === 'ok' && nowSec() - (app.tracker.lastFixT ?? nowSec()) > 6) { app.gps = 'lost'; refreshStatus(); }
    else if (app.gps === 'lost' && nowSec() - app.tracker.lastFixT <= 6) { app.gps = 'ok'; refreshStatus(); }
  }
  const shift = app.pendingShift; app.pendingShift = 0;
  stepDrivetrain(app.dt, app.profile, { speedKmh: app.speed, throttle: app.throttle, manual: settings.mode === 'manual', shift, coastMode: settings.coast || 'smooth' }, dt);
  app.engine.update(app.dt);
}

/* ------------------------------------------------------------------ render loop */
const canvas = $('scene');
const surface = new SceneSurface(canvas);
surface.watch();
surface.fit();
let lastDraw = 0, lastUi = 0, sceneT = 0, lastFrame = performance.now();
const els = { speed: $('speedText'), rpm: $('rpmText'), gear: $('gearText'), prog: $('progArc'), marker: $('marker'), shift: $('shiftGear') };
let shown = { speed: '', rpm: '', gear: '', lit: -1 };

function frame(ts) {
  requestAnimationFrame(frame);
  const s = app.dt;
  const d = app.profile.drivetrain;
  // gauge + numbers at ~30 Hz is plenty
  if (ts - lastUi > 33) {
    lastUi = ts;
    const sp = formatSpeed(app.speed, settings.units);
    if (sp !== shown.speed) { els.speed.textContent = sp; shown.speed = sp; }
    const rp = Math.round(s.rpm / 10) * 10;
    const rpTxt = `${rp.toLocaleString('en-CA').replace(/\u00a0/g, ' ')} RPM`;
    if (rpTxt !== shown.rpm) { els.rpm.textContent = rpTxt; shown.rpm = rpTxt; }
    const g = (settings.mode === 'manual' ? 'M' : 'D') + s.gear;
    if (g !== shown.gear) { els.gear.textContent = g; els.shift.textContent = s.gear; shown.gear = g; }
    const frac = Math.min(1, Math.max(0, s.rpm / gaugeMax));
    els.prog.style.strokeDasharray = `${(arcLen * frac).toFixed(1)} ${arcLen}`;
    els.prog.classList.toggle('hot', s.rpm > d.redline * 0.9);
    els.marker.style.transform = `rotate(${(GA.sweep * frac + GA.start + 90).toFixed(2)}deg)`;
    const lit = shiftLightCount(app.profile, s.rpm);
    if (lit !== shown.lit) { ledEls.forEach((e, i) => e.classList.toggle('on', i < lit)); shown.lit = lit; }
    document.body.classList.toggle('limiter', !!s.limiter && s.rpm > d.redline * 0.97);
  }
  // scene at ~30 fps, drawn in CSS pixels on a DPR-sized backing store (see display.js)
  if (app.scene && ts - lastDraw > 32) {
    const dtS = Math.min(0.1, (ts - lastFrame) / 1000);
    lastFrame = ts; sceneT += dtS; lastDraw = ts;
    const rev = Math.max(0, Math.min(1, (s.rpm - d.idle) / (d.redline - d.idle)));
    surface.draw((ctx, w, h) => app.scene.draw(ctx, w, h, dtS, app.speed, rev, sceneT));
  }
}

/* ------------------------------------------------------------------ events */
function bind() {
  $('startBtn').addEventListener('click', () => start(false));
  $('demoBtn').addEventListener('click', () => start(true));
  $('unitsBtn').addEventListener('click', () => setUnits(settings.units === 'kmh' ? 'mph' : 'kmh'));
  const hit = $('unitHit');
  hit.addEventListener('click', () => setUnits(settings.units === 'kmh' ? 'mph' : 'kmh'));
  hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hit.click(); } });
  $('volume').addEventListener('input', (e) => setVolume(Number(e.target.value)));
  $('demoToggle').addEventListener('change', (e) => setDemo(e.target.checked));
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('#settings [data-units]').forEach((b) => b.addEventListener('click', () => setUnits(b.dataset.units)));
  $('upBtn').addEventListener('click', () => { app.pendingShift = 1; });
  $('downBtn').addEventListener('click', () => { app.pendingShift = -1; });
  const dlg = $('settings');
  $('settingsBtn').addEventListener('click', () => { updateWakeInfo(); dlg.showModal ? dlg.showModal() : dlg.setAttribute('open', ''); });
  $('mediaToggle').checked = settings.media;
  $('mediaToggle').addEventListener('change', (e) => {
    settings.media = e.target.checked; saveSettings(settings);
    if (app.started) app.engine.routeOutput(settings.media);
    armMediaKeys();
  });
  const coastEl = $('coastToggle');
  if (coastEl) {
    coastEl.checked = (settings.coast || 'smooth') === 'smooth';
    coastEl.addEventListener('change', (e) => {
      settings.coast = e.target.checked ? 'smooth' : 'shift';
      saveSettings(settings);
    });
  }
  $('fixAudio').addEventListener('click', async () => {
    try {
      if (!app.started) { $('audioInfo').textContent = 'Press Start engine first.'; return; }
      await app.engine.resume();
      app.engine.routeOutput(settings.media);
      app.engine.setProfile(app.profile);
      app.paused = false;
      $('audioInfo').textContent = `Restarted (${app.engine.ctx.state}${app.engine.mediaMode ? ', media mode' : ''}).`;
    } catch (e) { $('audioInfo').textContent = 'Could not restart audio in this browser.'; }
  });

  // Hold-to-rev: pointer events cover touch + mouse; Space/Enter works for keyboards.
  const rev = $('rev');
  const press = (on) => { app.throttleTarget = on ? 1 : 0; rev.classList.toggle('down', on); };
  rev.addEventListener('pointerdown', (e) => { e.preventDefault(); try { rev.setPointerCapture(e.pointerId); } catch (x) { /* ok */ } press(true); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => rev.addEventListener(ev, () => press(false)));
  rev.addEventListener('contextmenu', (e) => e.preventDefault());
  rev.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(true); } });
  rev.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') press(false); });
  window.addEventListener('blur', () => press(false));

  // Keyboard / hardware media keys (desktop testing and some in-car keyboards)
  window.addEventListener('keydown', (e) => {
    if (settings.mode !== 'manual') return;
    if (e.key === 'ArrowUp' || e.key === 'MediaTrackNext' || e.key === ']') app.pendingShift = 1;
    if (e.key === 'ArrowDown' || e.key === 'MediaTrackPrevious' || e.key === '[') app.pendingShift = -1;
  });
}

/* ------------------------------------------------------------------ boot */
loadAnalytics(CF_BEACON_TOKEN);
buildRack();
buildGauge();
setUnits(settings.units);
$('volume').value = settings.volume;
$('volume').style.setProperty('--fill', settings.volume + '%');
$('volumeOut').textContent = settings.volume;
document.body.classList.toggle('manual', settings.mode === 'manual');
document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === settings.mode)));
app.dt.manual = settings.mode === 'manual';
app.scene = makeScene(settings.scene);
bind();
refreshStatus();
requestAnimationFrame(frame);
setInterval(tick, 25);

// Handle for the headless tests and for debugging in the car (open the console / remote debugger).
window.__coldstart = {
  app, settings, surface, setPageHidden,
  snapshot: () => ({
    speed: app.speed, rpm: app.dt.rpm, gear: app.dt.gear, load: app.dt.load,
    demo: app.demo, gps: app.gps, started: app.started, hidden: !!app.pageHidden, audio: app.engine.describe(),
    display: {
      cssW: surface.cssW, cssH: surface.cssH, dpr: surface.dpr, quality: surface.quality,
      backingW: canvas.width, backingH: canvas.height,
      scaleX: surface.size.scaleX, scaleY: surface.size.scaleY,
    },
  }),
};
