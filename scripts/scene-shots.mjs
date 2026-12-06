// Screenshots of the three scenes on their own (UI hidden) to review the artwork.
import puppeteer from 'puppeteer-core';
import { serve } from './serve.mjs';
const out = process.argv.find((a, i, x) => i && x[i-1] === '--out') || (process.argv[2] && !String(process.argv[2]).startsWith('--') ? process.argv[2] : 'docs');
const suffix = (() => { const i = process.argv.indexOf('--suffix'); return i >= 0 ? process.argv[i + 1] : ''; })();
const { server, port } = await serve(0);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required'] });
for (const scene of ['prairie', 'aurora', 'slipstream']) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.evaluateOnNewDocument((sc) => localStorage.setItem('coldstart.v1', JSON.stringify({ scene: sc, volume: 0 })), scene);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle0' });
  await page.click('#demoBtn');
  const b = await (await page.$('#rev')).boundingBox();
  await page.mouse.move(b.x + 10, b.y + 10);
  await page.mouse.down();
  await new Promise((r) => setTimeout(r, 6500));
  await page.addStyleTag({ content: '.shell,.scrim,.intro{display:none!important}' });
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: `${out}/scene-${scene}${suffix}.png` });
  await page.close();
}
await browser.close(); server.close();
