// Headless screenshots: car-display landscape and a phone in portrait.
// Usage: node scripts/shots.mjs [outDir]   (default docs)
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import { serve } from './serve.mjs';

const out = process.argv.find((a, i, x) => i && x[i-1] === '--out') || process.argv[2] && !process.argv[2].startsWith('--') && process.argv[2] || 'docs';
const suffix = (() => { const i = process.argv.indexOf('--suffix'); return i >= 0 ? process.argv[i + 1] : ''; })();
await mkdir(out, { recursive: true });
const { server, port } = await serve(0);
const base = `http://127.0.0.1:${port}/`;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(viewport, scene, sound) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`console.${m.type()}: ${m.text()}`); });
  await page.evaluateOnNewDocument((sc, sn) => {
    localStorage.setItem('coldstart.v1', JSON.stringify({ scene: sc, sound: sn, volume: 40, media: true }));
  }, scene, sound);
  await page.goto(base, { waitUntil: 'networkidle0' });
  return page;
}

async function drive(page, seconds) {
  const rev = await page.$('#rev');
  const box = await rev.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(seconds * 1000);
}

const car = { width: 1280, height: 800, deviceScaleFactor: 1 };
const phone = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

// 1. Car landscape: intro
let page = await openPage(car, 'prairie', 'v8');
await sleep(600);
await page.screenshot({ path: `${out}/car-1-intro${suffix}.png` });
// 2. HUD, V8, prairie, cruising on the demo pedal
await page.click('#demoBtn');
await drive(page, 7.5);
await page.screenshot({ path: `${out}/car-2-v8-prairie-driving${suffix}.png` });
console.log('v8 snapshot', JSON.stringify(await page.evaluate(() => window.__coldstart.snapshot())));
await page.mouse.up();
await page.close();

// 3. Manual mode, Aurora, turbo
page = await openPage(car, 'aurora', 'turbo');
await page.click('#demoBtn');
await page.click('#settingsBtn');
await sleep(200);
await page.click('#settings [data-mode="manual"]');
await page.keyboard.press('Escape');
await sleep(200);
await drive(page, 6);
await page.screenshot({ path: `${out}/car-3-manual-aurora-turbo${suffix}.png` });
await page.mouse.up();
await page.close();

// 4. Slipstream + electric
page = await openPage(car, 'slipstream', 'maglev');
await page.click('#demoBtn');
await drive(page, 6);
await page.screenshot({ path: `${out}/car-4-slipstream-maglev${suffix}.png` });
await page.mouse.up();
// settings dialog
await page.click('#settingsBtn');
await sleep(300);
await page.screenshot({ path: `${out}/car-5-settings${suffix}.png` });
await page.close();

// smaller in-car browser window (short landscape)
page = await openPage({ width: 1100, height: 560, deviceScaleFactor: 1 }, 'prairie', 'i6');
await page.click('#demoBtn');
await drive(page, 5);
await page.screenshot({ path: `${out}/car-6-short-window${suffix}.png` });
await page.mouse.up();
await page.close();

// Full car landscape
page = await openPage({ width: 1920, height: 1200, deviceScaleFactor: 1 }, 'prairie', 'v8');
await page.click('#demoBtn');
await drive(page, 6);
await page.screenshot({ path: `${out}/car-7-1920x1200${suffix}.png` });
await page.mouse.up();
await page.close();

// Phone portrait
page = await openPage(phone, 'aurora', 'warp');
await sleep(500);
await page.screenshot({ path: `${out}/phone-1-intro${suffix}.png` });
await page.tap('#demoBtn');
await sleep(300);
const rev = await page.$('#rev');
const b = await rev.boundingBox();
await page.touchscreen.touchStart(b.x + b.width / 2, b.y + b.height / 2);
await sleep(6000);
await page.screenshot({ path: `${out}/phone-2-driving${suffix}.png` });
await page.screenshot({ path: `${out}/phone-3-full${suffix}.png`, fullPage: true });
await page.touchscreen.touchEnd();
await page.close();

await browser.close();
server.close();
console.log(errors.length ? 'ERRORS/WARNINGS:\n' + [...new Set(errors)].join('\n') : 'no console errors or warnings');
