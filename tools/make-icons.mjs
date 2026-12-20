// 앱 아이콘 PNG 만들기 (icons/ 폴더). 사용: npm run icons  — Playwright(Chromium)로 SVG를 그려서 저장합니다.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'icons');
mkdirSync(outDir, { recursive: true });

// rounded: 둥근 모서리(일반 아이콘) / 꽉 찬 사각형(maskable · iOS는 기기가 모서리를 깎음)
const svg = (rounded) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192" width="100%" height="100%">
  <rect width="192" height="192" rx="${rounded ? 42 : 0}" fill="#1B2A4A"/>
  <circle cx="96" cy="96" r="54" fill="none" stroke="#2563EB" stroke-width="14"/>
  <path d="M96 62v36l24 15" fill="none" stroke="#D97706" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const jobs = [
  { file: 'icon-192.png', size: 192, rounded: true },
  { file: 'icon-512.png', size: 512, rounded: true },
  { file: 'maskable-512.png', size: 512, rounded: false },
  { file: 'apple-touch-icon.png', size: 180, rounded: false }
];

const browser = await chromium.launch();
try {
  for (const j of jobs) {
    const page = await browser.newPage({ viewport: { width: j.size, height: j.size }, deviceScaleFactor: 1 });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg(j.rounded)}</body></html>`);
    await page.screenshot({ path: join(outDir, j.file), omitBackground: true, clip: { x: 0, y: 0, width: j.size, height: j.size } });
    await page.close();
    console.log('icons/' + j.file);
  }
} finally {
  await browser.close();
}
