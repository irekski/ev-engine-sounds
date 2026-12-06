import puppeteer from 'puppeteer-core';
import { readFile, writeFile } from 'node:fs/promises';
const svg = await readFile('public/icons/icon.svg', 'utf8');
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
for (const [size, name] of [[192, 'icon-192.png'], [512, 'icon-512.png'], [180, 'apple-touch-icon.png']]) {
  await page.setViewport({ width: size, height: size });
  await page.setContent(`<body style="margin:0;background:#0a120f">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
  await writeFile(`public/icons/${name}`, await page.screenshot({ type: 'png' }));
}
await browser.close();
