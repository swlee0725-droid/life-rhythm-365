// 앱 아이콘 '달리는 S' 만들기. 사용: npm run icons
// 그림은 여기 한 곳에만 두고 → icons/*.png(웹) · mobile/…/res/drawable/ic_launcher_*.xml(안드로이드) · index.html 머리글을 다시 씁니다.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FROM = '#F0FF7A', TO = '#A6EC2E';                                       // 바탕: 왼쪽 위 → 오른쪽 아래
// 512×512 기준. 모두 가운데 반지름 230 원 안이라 동그랗게 깎여도 잘리지 않음. line이 있으면 선, 없으면 채움
const SHAPES = [
  { color: '#FFFFFF', line: 25, d: 'M103 210H168M82 264H133' },                // 바람
  { color: '#2E9E57', d: 'M223.6 303.4L215.6 309.3L208 313.2L199 316.2L190.1 317.9L178 318.8L166.2 318.4L155.2 317.2L135.2 314L129.8 314.5L124.5 316L119.6 318.6L115.4 322L111.9 326.2L109.2 331.1L107.6 336.3L107 341.8L107.5 347.2L109 352.5L111.6 357.4L115 361.6L119.2 365.1L124.1 367.8L129.3 369.4L138.2 371.2L156.4 373.7L176.3 374.8L195.2 373.7L213.1 370.4L229.8 364.8L242.6 358.5L254.8 350.3L265.6 340.5L275.2 329.4L245.9 316.8L234.1 310.4Z' },   // 뒷다리 (몸과 닿는 자리는 살짝 띄움)
  { color: '#14284B', line: 65, d: 'M410 231C385 195 348 175 306 175C247 175 218 212 235 250C252 289 325 285 343 327C358 367 323 400 262 421' },   // 몸 = S
  { color: '#FF5A3C', d: 'M306 97a44 44 0 1 0 88 0a44 44 0 1 0 -88 0Z' }        // 머리
];

// PNG는 색을 76단계(한 단계 = 색값 1)로 나눠 그림: 눈으로는 같고, 브라우저가 섞어 넣는 점무늬가 없어 파일이 훨씬 작음
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), N = 76, tone = i => `rgb(${rgb(FROM).map((v, k) => Math.round(v + (rgb(TO)[k] - v) * i / (N - 1)))})`;
const steps = Array.from({ length: N }, (_, i) => `<stop offset="${i / N}" stop-color="${tone(i)}"/><stop offset="${(i + 1) / N}" stop-color="${tone(i)}"/>`).join('');
// round: 모서리 반지름 · zoom: maskable은 기기가 더 깊이 깎을 수 있어 그림만 줄임
const inner = (id, round = 0, zoom = 1, stops = `<stop stop-color="${FROM}"/><stop offset="1" stop-color="${TO}"/>`) => `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="512" y2="512">${stops}</linearGradient></defs><rect width="512" height="512"${round ? ` rx="${round}"` : ''} fill="url(#${id})"/>${zoom === 1 ? '' : `<g transform="translate(256 256) scale(${zoom}) translate(-256 -256)">`}${SHAPES.map(s => s.line ? `<path d="${s.d}" fill="none" stroke="${s.color}" stroke-width="${s.line}" stroke-linecap="round"/>` : `<path d="${s.d}" fill="${s.color}"/>`).join('')}${zoom === 1 ? '' : '</g>'}`;

// 1) 앱 머리글
const page = join(root, 'index.html'), html = readFileSync(page, 'utf8'), slot = /(<!-- icon:logo -->)[\s\S]*?(<!-- \/icon:logo -->)/;
if (!slot.test(html)) throw new Error('index.html에 <!-- icon:logo --> 자리가 없습니다');
writeFileSync(page, html.replace(slot, (m, a, b) => `${a}<svg viewBox="0 0 512 512" aria-hidden="true" class="block w-full h-full">${inner('swLogo')}</svg>${b}`));
console.log('index.html 머리글');

// 2) 안드로이드: 앱 아이콘은 108dp 판에서 가운데 72dp가 보이는 자리, 알림 아이콘은 24dp에 꽉 차게(흰색 한 가지)
const res = join(root, 'mobile/android/app/src/main/res/drawable');
if (existsSync(res)) {
  const file = (note, body, extra = '', dp = 108) => `<?xml version="1.0" encoding="utf-8"?>\n<!-- ${note}. 직접 고치지 말고 tools/make-icons.mjs를 고친 뒤 npm run icons -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android"${extra}\n    android:width="${dp}dp"\n    android:height="${dp}dp"\n    android:viewportWidth="${dp}"\n    android:viewportHeight="${dp}">\n${body}\n</vector>\n`;
  const art = (one, k = 0.140625, x = 18, y = 18) => `    <group\n        android:scaleX="${k}"\n        android:scaleY="${k}"\n        android:translateX="${x}"\n        android:translateY="${y}">\n${SHAPES.map(s => `        <path\n            android:pathData="${s.d}"\n${s.line ? `            android:strokeWidth="${s.line}"\n            android:strokeLineCap="round"\n            android:strokeColor` : '            android:fillColor'}="${one || s.color}" />`).join('\n')}\n    </group>`;
  writeFileSync(join(res, 'ic_launcher_background.xml'), file('앱 아이콘 바탕', `    <path android:pathData="M0 0H108V108H0Z">\n        <aapt:attr name="android:fillColor">\n            <gradient\n                android:type="linear"\n                android:startX="18"\n                android:startY="18"\n                android:endX="90"\n                android:endY="90"\n                android:startColor="${FROM}"\n                android:endColor="${TO}" />\n        </aapt:attr>\n    </path>`, '\n    xmlns:aapt="http://schemas.android.com/aapt"'));
  writeFileSync(join(res, 'ic_launcher_foreground.xml'), file('앱 아이콘 그림', art()));
  writeFileSync(join(res, 'ic_launcher_mono.xml'), file('테마 아이콘(한 가지 색)', art('#FFFFFF')));
  writeFileSync(join(res, 'ic_stat_swing.xml'), file('알림 아이콘(상태 표시줄)', art('#FFFFFF', 0.055, -2.08, -1.93), '', 24));
  console.log('안드로이드 아이콘 4개');
}

// 3) 웹 아이콘 (iOS와 maskable은 기기가 모서리를 깎으므로 꽉 찬 사각형)
const { chromium } = createRequire(import.meta.url)('playwright');
mkdirSync(join(root, 'icons'), { recursive: true });
const browser = await chromium.launch();
try {
  for (const [file, size, round, zoom] of [['icon-192.png', 192, 112, 1], ['icon-512.png', 512, 112, 1], ['maskable-512.png', 512, 0, 0.86], ['apple-touch-icon.png', 180, 0, 1]]) {
    const p = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await p.setContent(`<html><body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" style="display:block">${inner('g', round, zoom, steps)}</svg></body></html>`);
    await p.screenshot({ path: join(root, 'icons', file), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    await p.close();
    console.log('icons/' + file);
  }
} finally {
  await browser.close();
}
