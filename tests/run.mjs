// Life Rhythm 365 — 자동 테스트 (Chromium + Playwright)
//   처음 한 번: npm install && npx playwright install chromium
//   실행:       npm test          (자세한 값까지 보려면 VERBOSE=1 npm test)
//   일부만:     ONLY=R,S-F npm test   (시나리오 이름을 쉼표로)
// 이 폴더의 앱 파일을 작은 웹 서버(127.0.0.1)로 띄우고, 시나리오마다 새 브라우저 프로필에서 확인합니다.
// 날짜·시각은 시나리오마다 고정합니다 (예: 2026-12-14 월요일 07:40, 한국 시간).
// 결과는 tests/results.json 에도 남깁니다.
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tests', 'fixtures');
const VERBOSE = !!process.env.VERBOSE;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png'
};
const SERVED = /^\/(index\.html|sw\.js|manifest\.webmanifest|icons\/[\w-]+\.png)$/;

function startServer() {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path === '/__seed') {      // 앱을 열기 전에 localStorage를 채워 넣을 때 쓰는 빈 페이지
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>seed</title>');
      return;
    }
    const rel = path === '/' ? '/index.html' : path;
    const file = join(ROOT, rel);
    if (!SERVED.test(rel) || !existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(readFileSync(file));
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({
    base: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise(done => { for (const s of sockets) s.destroy(); server.close(() => done()); })
  })));
}

/* ---------- 결과 기록 ---------- */
const results = [];
const check = (id, label, ok, detail) => {
  results.push({ id, label, ok: !!ok, detail });
  const d = detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${label}${(!ok || VERBOSE) ? d : ''}`);
};

/* ---------- 화면·저장소 읽기 도우미 ---------- */
const T = (p, s) => p.locator(s).first().innerText();
const cards = p => p.$$eval('#excelSixVerdictGrid button', bs => bs.map(b => b.innerText.replace(/\s*\n\s*/g, ':')));
const toast = p => p.evaluate(() => document.getElementById('toastMsg').textContent);
const clearToast = p => p.evaluate(() => { document.getElementById('toastMsg').textContent = ''; });
const waitToast = async (p, timeout = 5000) => {
  try { await p.waitForFunction(() => document.getElementById('toastMsg').textContent !== '', null, { timeout }); } catch (e) { /* 안내가 없으면 빈 문자열 */ }
  return toast(p);
};
const wait = (p, ms = 150) => p.waitForTimeout(ms);
const ready = p => p.waitForSelector('body[data-ready="1"]', { state: 'attached', timeout: 15000 });
const rawState = p => p.evaluate(async () => { await saveChain; const r = await kvGet('state'); return r ? r.json : null; });
const stored = async p => { const j = await rawState(p); return j ? JSON.parse(j) : null; };
const kv = (p, key) => p.evaluate(async k => { await saveChain; return (await kvGet(k)) || null; }, key);
const localState = p => p.evaluate(async () => { await saveChain; return JSON.parse(localStorage.getItem('lifeRhythm365_v4') || 'null'); });
const photoCount = p => p.evaluate(() => idbRetry(() => idbReq('photos', 'readonly', s => s.count())));
const photoKeys = p => p.evaluate(() => idbRetry(() => idbReq('photos', 'readonly', s => s.getAllKeys())));
const photoInfo = (p, ref) => p.evaluate(async r => {
  const rec = await photoGet(String(r).replace(/^idb:/, ''));
  if (!rec || !rec.blob) return null;
  const bmp = await createImageBitmap(rec.blob);
  return { type: rec.blob.type, size: rec.blob.size, w: bmp.width, h: bmp.height, date: rec.date, meal: rec.meal };
}, ref);
const thumbSrc = async p => {
  await p.waitForSelector('img[data-photo-id][src^="blob:"]', { state: 'attached', timeout: 4000 }).catch(() => {});
  return p.$eval('img[data-photo-id]', i => i.src.slice(0, 5)).catch(() => '');
};
async function importFile(p, name, text, { expectToast = true } = {}) {
  await clearToast(p);
  await p.setInputFiles('input[type=file][accept=".json"]', { name, mimeType: 'application/json', buffer: Buffer.from(text) });
  if (expectToast) await waitToast(p, 8000); else await wait(p, 600);
  await p.evaluate(() => saveChain);
}
async function uploadPhoto(p, meal, buffer, name = 'meal.png') {
  await clearToast(p);
  await p.setInputFiles(`input[type=file][onchange*="'${meal}'"]`, { name, mimeType: 'image/png', buffer });
  const t = await waitToast(p, 8000);
  await p.evaluate(() => saveChain);
  return t;
}

/* ---------- 브라우저 열기 ---------- */
let browser, BASE;
const CTX = { viewport: { width: 420, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul', acceptDownloads: true };
const stubFont = route => route.fulfill({ status: 200, contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: '/* font stub */' });

async function open(o = {}) {
  const base = o.base || BASE;
  const ctx = o.ctx || await browser.newContext({ ...(o.device || {}), ...CTX, ...(o.device ? { viewport: o.device.viewport } : {}), serviceWorkers: o.sw ? 'allow' : 'block' });
  if (!o.ctx) await ctx.route('https://cdn.jsdelivr.net/**', stubFont);   // 글꼴 CDN은 시험용 빈 CSS로
  if (o.init) await ctx.addInitScript(o.init);
  // Phase 3: 11/26 실주행 기록(기기당 한 번 넣는 시드)은 따로 시험 — 다른 시나리오에서는 이미 넣은 것으로 둠
  if (!o.ctx && !o.seedD001) await ctx.addInitScript(() => { try { localStorage.setItem('lifeRhythm365_seed_d001_v1', '1'); } catch (e) {} });
  // Phase 4: 접기 섹션은 기본으로 모두 펼친 상태에서 예전 시나리오를 확인 (접기 자체는 P4 시나리오에서)
  if (!o.ctx && !o.panelsDefault) await ctx.addInitScript(() => { try { if (!localStorage.getItem('lifeRhythm365_ui_panels_v1')) localStorage.setItem('lifeRhythm365_ui_panels_v1', '{"*":true}'); } catch (e) {} });
  const page = await ctx.newPage();
  const errors = [];
  o.dialogs = []; o.dialogMode = o.dialogMode || 'accept'; o.requests = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !(o.ignore && o.ignore.test(m.text()))) errors.push('console: ' + m.text()); });
  page.on('dialog', d => { o.dialogs.push(d.message()); (o.dialogMode === 'dismiss' ? d.dismiss() : d.accept()).catch(() => {}); });
  page.on('request', r => o.requests.push(r.url()));
  if (o.install) await page.clock.install({ time: new Date(o.now) });
  else if (o.now) await page.clock.setFixedTime(new Date(o.now));
  if (o.seed) {
    await page.goto(base + '/__seed');
    await page.evaluate(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, o.seed);
  }
  await page.goto(base + '/index.html');
  await ready(page);
  await wait(page, 100);
  // Phase 3: '시간표·판정 연동'(마라톤 처방)을 끄면 Phase 2와 같은 시간표 기준 — 예전 시나리오는 이 상태로 확인
  if (o.phase2) { await page.evaluate(async () => { state.settings.syncMarathonRestDays = false; saveState(); renderAll(); await saveChain; }); await wait(page, 80); }
  return { ctx, page, errors, o };
}

const allErrors = {};
const ONLY = (process.env.ONLY || '').split(',').map(x => x.trim()).filter(Boolean);
async function scenario(name, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  const opened = [];
  const openT = async (o = {}) => { const r = await open(o); opened.push(r); return r; };
  try {
    await fn(openT);
  } catch (e) {
    check(name + '!', `시나리오 ${name} 실행 중 멈춤`, false, String((e && e.stack) || e).slice(0, 800));
  } finally {
    allErrors[name] = opened.flatMap(r => r.errors);
    for (const r of opened) await r.ctx.close().catch(() => {});
  }
}

const MAY6 = '2026-05-18,2026-05-19,2026-05-20,2026-05-21,2026-05-22,2026-05-23';

async function main() {
  // ===== A. 새로 시작 · 실제 날짜 · 보기만 하면 저장 안 됨 · 월간 통계 =====
  await scenario('A', async open => {
    const { page } = await open({ now: '2026-12-14T07:40:00+09:00', phase2: true });
    check('A1', '실제 날짜 표시 (12/14 월) + 오늘 칩', (await T(page, '#currentDateLabel')) === '2026.12.14 (월)' && await page.locator('#todayIndicatorChip').isVisible(), await T(page, '#currentDateLabel'));
    check('A2', '첫 실행 안내 배너', (await page.locator('#appNotice').isVisible()) && (await T(page, '#appNoticeText')).includes('새로 시작'), await T(page, '#appNoticeText'));
    check('A3', '판정 기본값은 미기록 (0/6 · 미기록 6, 전부 —)', (await T(page, '#verdictScoreBadge')) === '0/6 달성 · 미기록 6' && (await cards(page)).every(c => c.endsWith(':—')), [await T(page, '#verdictScoreBadge'), await cards(page)]);
    check('A4', '기상 칸 비어 있음 + 목표 안내', (await page.inputValue('#wakeTimeInput')) === '' && (await T(page, '#wakeDeviationBadge')).includes('목표 05:00 · 기상 시각 미기록'), await T(page, '#wakeDeviationBadge'));
    let st = await stored(page);
    const lsLen = await page.evaluate(() => Object.keys(localStorage).filter(k => !['lifeRhythm365_seed_d001_v1', 'lifeRhythm365_gemini_key_v1', 'lifeRhythm365_ui_panels_v1'].includes(k)).length);   // 기기 전용 표시(시드 1회·API 키)는 빼고
    check('A5', '처음 저장 = 5월 엑셀 6일 + 이번 주 예시 계획, 월 자산 없음 (IndexedDB, localStorage는 안 씀)', Object.keys(st.days).join(',') === MAY6 && Object.keys(st.months).length === 0 && st.days['2026-05-18'].vo2 === undefined && st.days['2026-05-18'].run.km === 0 && st.version === 5 && Object.keys(st.weeks).join() === '2026-12-14' && lsLen === 0, { days: Object.keys(st.days), weeks: Object.keys(st.weeks), lsLen });
    check('A6', '실시간 배너: 실제 요일·시각 (월 07:40 → 아침 식사)', (await T(page, '#liveKstClock')) === '월 07:40' && (await T(page, '#liveCurrentSlotTitle')).startsWith('07:30~08:00'), [await T(page, '#liveKstClock'), await T(page, '#liveCurrentSlotTitle')]);
    check('A7', '평일 단식 바: 식사 윈도우', (await T(page, '#fastingWindowStatus')).includes('식사 윈도우'), await T(page, '#fastingWindowStatus'));
    check('A8', '술 버튼 미기록(–), 도미노 경고 숨김', (await T(page, '#chkSoberToggle')) === '–' && !(await page.locator('#alcoholDominoAlert').isVisible()), await T(page, '#chkSoberToggle'));
    for (let i = 0; i < 7; i++) await page.click('button[aria-label="다음 날짜"]');
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    await page.evaluate(() => { selectTimetableWeekday(2, selectedDate); setTimetableSubView('matrix'); setTimetableSubView('timeline'); }); await wait(page);
    await page.evaluate(() => switchTab('workout')); await wait(page);
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await page.evaluate(() => { shiftMonth(1); shiftMonth(-1); shiftMonth(-1); shiftMonth(-1); }); await wait(page);
    await page.evaluate(() => { shiftMonth(2); switchTab('today'); goToday(); }); await wait(page);
    st = await stored(page);
    check('A9', '날짜·주·월 넘겨보기, 시간표·운동 탭 보기만 해서는 저장 데이터 그대로', Object.keys(st.days).length === 6 && Object.keys(st.months).length === 0 && Object.keys(st.weeks).join() === '2026-12-14', { days: Object.keys(st.days).length, months: Object.keys(st.months), weeks: Object.keys(st.weeks) });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const dec = await page.evaluate(() => ['analyticsDaysLogged', 'statAvgWake', 'statFastingRate', 'statSobrietyRate'].map(i => document.getElementById(i).innerText));
    check('A10', '12월 통계: 기록 0일 → 0%가 아니라 —', dec[0] === '0일 기록' && dec[2].startsWith('—'), dec);
    await page.evaluate(() => { selectedMonth = '2026-05'; renderAll(); }); await wait(page);
    const may = await page.evaluate(() => ['analyticsDaysLogged', 'statAvgWake', 'statFastingRate', 'statReadingRate', 'statMeditationRate', 'statSobrietyRate', 'statMonthlyRunKm'].map(i => document.getElementById(i).innerText.replace(/\s+/g, ' ')));
    check('A11', '5월 통계 = 엑셀 6일 (단식 5/6, 금주 3/6, 평균기상 05:50, 명상은 계획된 토요일 1일 기준 0/1, 운동은 계획된 5일 중 4일)', may[0] === '6일 기록' && may[1].startsWith('05:50') && may[2] === '83% 5/6일' && may[5] === '50% 3/6일' && may[4] === '0% 0/1일' && may[6] === '80% 4/5일 · 0.0km', may);
    await page.evaluate(() => { selectedMonth = '2026-12'; renderAll(); }); await wait(page);
    const fin0 = await page.evaluate(() => [document.getElementById('finMonthHint').innerText, document.getElementById('nwTotalText').innerText, document.getElementById('svgNetWorthTrend').innerText]);
    check('A12', '입력 안 한 달: 미입력 표시, 0원 그래프 없음', fin0[0].includes('아직 입력 전') && fin0[1] === '미입력' && fin0[2].includes('입력한 달이 없어요'), fin0);
    await page.fill('#finIncome', '900'); await page.fill('#astSafe', '5000'); await wait(page);
    st = await stored(page);
    check('A13', '값을 입력하면 그 달만 저장', JSON.stringify(Object.keys(st.months)) === '["2026-12"]' && st.months['2026-12'].income === 900 && (await T(page, '#nwTotalText')) === '5,000만원' && !(await page.locator('#finMonthHint').isVisible()), { months: st.months, nw: await T(page, '#nwTotalText') });
    await page.evaluate(() => shiftMonth(1)); await wait(page);
    st = await stored(page);
    check('A14', '다음 달은 직전 값 미리 채움(저장 안 됨)', (await page.inputValue('#finIncome')) === '900' && (await T(page, '#finMonthHint')).includes('미리 채워') && Object.keys(st.months).length === 1, [await page.inputValue('#finIncome'), Object.keys(st.months)]);
  });

  // ===== B·C·G·M·N. 세 가지 상태, 판정 고정, 독서, 금주 연속, CSV =====
  await scenario('B', async open => {
    const { page } = await open({ now: '2026-12-14T07:40:00+09:00' });
    const fastCard = () => page.click('#excelSixVerdictGrid button:nth-child(2)');
    const soberCard = () => page.click('#excelSixVerdictGrid button:nth-child(6)');
    const seq = [];
    for (let i = 0; i < 3; i++) { await fastCard(); await wait(page, 80); seq.push([(await stored(page)).days['2026-12-14'].fastingSuccess, (await cards(page))[1]]); }
    check('B1', '단식 칸: — → O → X → —', JSON.stringify(seq) === JSON.stringify([[true, '단식:O'], [false, '단식:X'], [null, '단식:—']]), seq);
    await soberCard(); await wait(page, 80); await soberCard(); await wait(page, 80);
    check('B2', '술: 마심 기록 시에만 도미노 경고', (await page.locator('#alcoholDominoAlert').isVisible()) && (await cards(page))[5] === '술:마심', (await cards(page))[5]);
    await soberCard(); await wait(page, 80);
    await page.fill('#wakeTimeInput', '05:20'); await page.dispatchEvent('#wakeTimeInput', 'change'); await wait(page, 80);
    let d14 = (await stored(page)).days['2026-12-14'];
    check('B3', '기상 05:20 기록 + 그날 계획(목표 05:00 · 판정 항목 · 단식) 함께 저장', d14.wakeTime === '05:20' && d14.planTargetWakeMin === 300 && d14.planMode === 'optimized' && JSON.stringify(d14.planLinks) === '["meditation","reading","workout","bedStretch"]' && d14.planFasting === '14:10_0730' && (await T(page, '#wakeDeviationBadge')).includes('목표(05:00) 대비 +20분'), [d14.planMode, d14.planTargetWakeMin, d14.planLinks, await T(page, '#wakeDeviationBadge')]);
    await page.click('button[aria-label="이전 날짜"]');
    await page.fill('#wakeTimeInput', '05:30'); await page.dispatchEvent('#wakeTimeInput', 'change'); await wait(page, 80);
    await page.click('button[aria-label="다음 날짜"]');
    const wakeOf = () => page.evaluate(() => ['2026-12-13', '2026-12-14', '2026-05-18', '2026-05-19', '2026-05-20', '2026-05-21', '2026-05-22', '2026-05-23'].map(d => evaluateExcelVerdicts(d, state.days[d]).wake));
    const optBefore = await wakeOf();
    await page.evaluate(() => setScheduleMode('original')); await wait(page, 80);
    const orig = await wakeOf();
    const origToast = await toast(page);
    await page.evaluate(() => setScheduleMode('optimized')); await wait(page, 80);
    const optAfter = await wakeOf();
    check('C1', '어제(12/13) 판정은 모드를 바꿔도 O 유지', optBefore[0] === 'ok' && orig[0] === 'ok' && optAfter[0] === 'ok', { optBefore, orig, optAfter });
    check('C2', 'Phase 4: 원본 04:00 모드는 없앰 — 원본을 골라도 오늘(12/14)은 최적화 기준 O 유지', optBefore[1] === 'ok' && orig[1] === 'ok' && optAfter[1] === 'ok' && origToast === '추천 최적화안 적용 · 오늘부터 이 계획으로 판정해요 (지난 기록은 당시 계획 그대로)' && (await page.evaluate(() => state.settings.scheduleMode)) === 'optimized', origToast);
    check('C3', '5월 엑셀 기상 판정은 모드와 무관하게 1/6 (04:00 기준)', JSON.stringify(optBefore.slice(2)) === JSON.stringify(orig.slice(2)) && optBefore.slice(2).filter(x => x === 'ok').length === 1, optBefore.slice(2));
    await page.evaluate(() => addReadPages(10)); await wait(page, 80);
    const book = await page.evaluate(() => getActiveBook().currentPages);
    check('G1', '+10쪽 → 부족 (20쪽 미만), 책 220쪽', (await cards(page))[3] === '독서:부족' && book === 220, [(await cards(page))[3], book]);
    await page.click('#excelSixVerdictGrid button:nth-child(4)'); await wait(page, 80);
    d14 = (await stored(page)).days['2026-12-14'];
    const g2 = [(await cards(page))[3], d14.pagesReadToday, d14.readingManualDone];
    await page.click('#excelSixVerdictGrid button:nth-child(4)'); await wait(page, 80);
    d14 = (await stored(page)).days['2026-12-14'];
    check('G2', '독서 칸 눌러 충분 ↔ 해제해도 읽은 쪽수 10쪽 유지', g2[0] === '독서:충분(O)' && g2[1] === 10 && (await cards(page))[3] === '독서:부족' && d14.pagesReadToday === 10 && d14.readingManualDone === null, { g2, after: [d14.pagesReadToday, d14.readingManualDone] });
    await page.evaluate(() => addReadPages(10)); await wait(page, 80);
    await page.click('#excelSixVerdictGrid button:nth-child(4)'); await wait(page, 80);
    d14 = (await stored(page)).days['2026-12-14'];
    check('G3', '20쪽이면 충분(O), 눌러도 쪽수 안 지워짐 (안내만)', (await cards(page))[3] === '독서:충분(O)' && d14.pagesReadToday === 20 && (await toast(page)).includes('20쪽') && d14.slotChecks.o_2 === true, [await toast(page), d14.slotChecks]);
    for (const d of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']) await page.evaluate(x => { onPickDate(x); toggleSobriety(); }, d);
    await page.evaluate(() => { selectedDate = TODAY_STR; renderAll(); }); await wait(page, 80);
    const m1 = await T(page, '#headerSobrietyBadge');
    await soberCard(); await wait(page, 80);
    const m2 = await T(page, '#headerSobrietyBadge');
    await soberCard(); await wait(page, 80);
    const m3 = await T(page, '#headerSobrietyBadge');
    check('M1', '금주 연속: 오늘 미기록이면 어제까지(D+4), 오늘 안마심 D+5, 마심 D+0', m1 === 'D+4' && m2 === 'D+5' && m3 === 'D+0', [m1, m2, m3]);
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportExcelResultCSV())]);
    const csv = readFileSync(await dl.path(), 'utf8');
    const lines = csv.replace(/^﻿/, '').split('\r\n');
    const row13 = lines.find(l => l.startsWith('2026-12-13'));
    const row10 = lines.find(l => l.startsWith('2026-12-10'));
    check('N1', "CSV: Phase 2 열은 그대로(미기록 빈칸 · 목표기상), 뒤에 마라톤 열 15개 덧붙임 (12/10 목 = MP 11km 처방일이라 운동 칸은 미기록)", lines[0].includes(',목표기상(판정기준),훈련일차,훈련주차,훈련처방구분,목표거리(km),수행상태,거리달성률(%),트레드밀,RPE,AI코칭등급,러닝메모,본훈련,아침RHR,아침HRV,통증,훈련부하(RPE×분)') && lines[0].split(',').length === 34 && row10 === '2026-12-10,,,,,,0,,안마심,,,,0,,0,,,,05:00,D-015,W03,마라톤페이스(MP),11,,,,,,,,,,,' && row13.startsWith('2026-12-13,05:30,15,,,,0,,안마심') && row13.includes(',05:15,D-018,W03,장거리주(LSD/특화),20,'), { head: lines[0].slice(-60), cols: lines[0].split(',').length, row10, row13 });
  });

  // ===== D. 실시간 배너 · 단식 (실제 요일) =====
  await scenario('D', async open => {
    const cases = [
      ['D1', '토 09:10 빈 시간 → 다음 일정까지 20분', '2026-12-19T09:10:00+09:00', null, async p => [await T(p, '#liveKstClock'), await T(p, '#liveCurrentSlotTitle')], v => v[0] === '토 09:10' && v[1] === '09:00~09:30 · 빈 시간 (다음 일정까지 20분)'],
      ['D2', '토 10:00 → 24h 단식 대기, 시작까지 3시간', '2026-12-19T10:00:00+09:00', null, async p => [await T(p, '#fastingWindowStatus'), await T(p, '#fastingCountdownText')], v => v[0].includes('대기') && v[1] === '시작까지 3시간 0분'],
      ['D3', '토 14:00 → 단식 중, 종료까지 23시간', '2026-12-19T14:00:00+09:00', null, async p => [await T(p, '#fastingWindowStatus'), await T(p, '#fastingCountdownText')], v => v[0].includes('단식 중') && v[1] === '종료까지 23시간 0분'],
      ['D4', '일 17:52 → 이미 끝남, 다음 시작까지 5일 19시간', '2026-12-20T17:52:00+09:00', null, async p => [await T(p, '#fastingWindowStatus'), await T(p, '#fastingCountdownText')], v => v[0].includes('대기') && v[1] === '시작까지 5일 19시간'],
      ['D5', '23.5h 설정, 일 12:00 → 종료까지 5시간', '2026-12-20T12:00:00+09:00', async p => p.evaluate(() => changeFastingPreset('235h_1730')), async p => [await T(p, '#fastingWindowStatus'), await T(p, '#fastingCountdownText')], v => v[0].includes('23.5h 단식 중') && v[1] === '종료까지 5시간 0분'],
      ['D6', '일 18:00에 월요일 보기 → 배너는 실제 일요일 일정', '2026-12-20T18:00:00+09:00', async p => p.click('button[aria-label="다음 날짜"]'), async p => [await T(p, '#liveKstClock'), await T(p, '#liveCurrentSlotTitle'), await T(p, '#fastingCountdownText')], v => v[0] === '일 18:00' && v[1].startsWith('17:30~20:00 · 개인 역량') && v[2] === '예정된 날짜'],
      ['D7', '일 22:30 수면 → 다음 첫 일과는 월요일 05:00', '2026-12-20T22:30:00+09:00', null, async p => [await T(p, '#liveCurrentSlotTitle'), await T(p, '#liveNextSlotPreview')], v => v[0].startsWith('22:00~05:00') && v[1] === '첫 일과: 05:00 기상 스트레칭(5분) + 아침 명상(10분)']
    ];
    for (const [id, label, now, act, read, ok] of cases) {
      const { page, ctx } = await open({ now });
      if (act) { await act(page); await wait(page, 120); }
      const v = await read(page);
      check(id, label, ok(v), v);
      await ctx.close();
    }
  });

  // ===== E·F. 운동 탭 · 시간표 칸 연결 =====
  await scenario('E', async open => {
    const { page } = await open({ now: '2026-12-14T18:40:00+09:00', phase2: true });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const selPill = () => page.$eval('#sessionTypePills button.bg-navy', b => b.getAttribute('onclick'));
    check('E1', '월요일 기본 세션 = Easy', (await selPill()).includes("'Easy'"), await selPill());
    await page.fill('#runKmInput', '15'); await page.fill('#runMinInput', '70');
    await page.click('#sessionTypePills button[onclick*="Recovery"]'); await wait(page, 80);
    await page.click('#hrZonePills button:nth-child(1)'); await wait(page, 80);
    check('E2', '세션·심박 알약 눌러도 입력한 15km/70분 유지', (await page.inputValue('#runKmInput')) === '15' && (await page.inputValue('#runMinInput')) === '70' && (await selPill()).includes('Recovery'), [await page.inputValue('#runKmInput'), await page.inputValue('#runMinInput')]);
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 80);
    let st = await stored(page);
    const r = st.days['2026-12-14'];
    check('E3', '저장 → 운동 O, 그날 시간표 운동 칸(o_11) 체크, 수면 전 스트레칭은 그대로', r.run.logged && r.run.km === 15 && r.run.durationSec === 4200 && r.run.type === 'Recovery' && r.workoutDone === true && r.slotChecks.o_11 === true && r.strengthChecks.bedStretch === false && !('o_16' in r.slotChecks), { run: [r.run.type, r.run.km, r.run.durationSec, r.run.hrZone], slot: r.slotChecks });
    await page.click('button[aria-label="다음 날짜"]'); await wait(page, 80);
    check('E4', '날짜 바꾸면 그 날짜 값으로 폼 다시 채움 (빈 칸)', (await page.inputValue('#runKmInput')) === '', await page.inputValue('#runKmInput'));
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 80);
    st = await stored(page);
    check('E5', '빈 폼 저장 거부 → 운동 O 안 됨, 기록 생성 안 됨', (await toast(page)) === '거리나 시간을 입력해야 저장돼요.' && !st.days['2026-12-15'], await toast(page));
    await page.click('#strengthChecksList button[onclick*="bedStretch"]'); await wait(page, 80);
    let d15 = (await stored(page)).days['2026-12-15'];
    const w15 = await page.evaluate(() => evaluateExcelVerdicts('2026-12-15', state.days['2026-12-15']).workout);
    check('E6', '수면 전 스트레칭 → 운동 판정 무관, 수면 준비 칸(o_16)만 체크', d15.strengthChecks.bedStretch === true && d15.slotChecks.o_16 === true && d15.workoutDone === null && w15 === 'none', { slot: d15.slotChecks, workoutDone: d15.workoutDone, w15 });
    await page.click('#strengthChecksList button[onclick*="\'core\'"]'); await wait(page, 80);
    d15 = (await stored(page)).days['2026-12-15'];
    const e7a = [await page.evaluate(() => evaluateExcelVerdicts('2026-12-15', state.days['2026-12-15']).workout), d15.slotChecks.o_11];
    await page.click('#strengthChecksList button[onclick*="\'core\'"]'); await wait(page, 80);
    d15 = (await stored(page)).days['2026-12-15'];
    const e7b = [await page.evaluate(() => evaluateExcelVerdicts('2026-12-15', state.days['2026-12-15']).workout), d15.slotChecks.o_11];
    check('E7', '코어 보강 체크 → 운동 O(+운동 칸), 해제 → 다시 —', e7a[0] === 'ok' && e7a[1] === true && e7b[0] === 'none' && e7b[1] === false, { e7a, e7b });
    await page.evaluate(() => { onPickDate('2026-12-26'); switchTab('timetable'); }); await wait(page);
    await page.click('#dailyTimelineList > div:nth-child(11)'); await wait(page, 80);
    let d26 = (await stored(page)).days['2026-12-26'];
    check('F1', '토요일 수면 준비 칸 → 스트레칭만 (운동 판정 X)', d26.strengthChecks.bedStretch === true && d26.workoutDone === null, { bed: d26.strengthChecks.bedStretch, workoutDone: d26.workoutDone });
    await page.click('#dailyTimelineList > div:nth-child(4)'); await wait(page, 80);
    await page.click('#dailyTimelineList > div:nth-child(1)'); await wait(page, 80);
    d26 = (await stored(page)).days['2026-12-26'];
    check('F2', '토요일 LSD 칸 → 운동 O, 명상 칸 → 명상 O', d26.workoutDone === true && d26.meditationDone === true, { w: d26.workoutDone, m: d26.meditationDone });
    const badges = await page.$$eval('#dailyTimelineList > div', ds => ds.map(d => (d.innerText.match(/↔ [^\n]+/) || [''])[0]).filter(Boolean));
    check('F3', '연결된 칸에 연결 표시', JSON.stringify(badges) === JSON.stringify(['↔ 명상 판정', '↔ 독서 판정', '↔ 운동 판정', '↔ 수면 전 스트레칭']), badges);
    await page.evaluate(() => { stampPlan(ensureDayRecord('2026-12-19'), '2026-12-19', 'original'); saveState(); onPickDate('2026-12-19'); switchTab('timetable'); }); await wait(page);   // 원본안으로 저장돼 있던 기록
    const f4 = await page.evaluate(() => { const r = state.days['2026-12-19']; const v = evaluateExcelVerdicts('2026-12-19', r); return [r.planMode, v.targetMin === planTargetWakeMin('original', '2026-12-19'), (document.getElementById('dailyTimelineList').innerText.includes('05:'))]; });
    check('F4', 'Phase 4: 원본안으로 저장된 토요일 기록은 원본 목표 기상으로 판정, 시간표 화면은 최적화안만 표시', f4[0] === 'original' && f4[1] === true && f4[2] === true, f4);
  });

  // ===== H. 명상 타이머 =====
  await scenario('H', async open => {
    const { page } = await open({ now: '2026-12-14T05:00:00+09:00', install: true });
    await page.click('#btnMedTimerToggle');
    await page.click('button[aria-label="다음 날짜"]'); await wait(page, 50);
    const hint = await T(page, '#medAnchorSubText');
    await page.clock.runFor(5 * 60 * 1000);
    const mid = await T(page, '#medTimerLabel');
    await page.clock.setSystemTime(new Date('2026-12-14T05:11:00+09:00'));   // 백그라운드로 멈췄다가 돌아온 상황
    await page.clock.runFor(1500);
    const st = await stored(page);
    check('H1', '시작한 날짜(12/14)에 기록, 보고 있던 12/15는 그대로', st.days['2026-12-14']?.meditationDone === true && st.days['2026-12-14']?.slotChecks?.o_1 === true && !st.days['2026-12-15'], { d14: st.days['2026-12-14']?.meditationDone, d15: !!st.days['2026-12-15'] });
    check('H2', '진행 중 안내 + 실제 경과 시간 기준 (5분 후 05:00, 멈췄다 돌아와도 완료)', hint.includes('12/14 기록용') && mid === '05:00' && (await T(page, '#medTimerLabel')) === '10:00', { hint, mid, toast: await toast(page) });
  });

  // ===== I. 안전한 복원 + 되돌리기 (자동 백업은 IndexedDB) =====
  await scenario('I', async open => {
    const { page, o } = await open({ now: '2026-12-14T08:00:00+09:00' });
    await page.evaluate(() => onWakeTimeChange('05:10'));
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await importFile(page, 'broken.json', 'not json {');
    let st = await stored(page);
    check('I1', '깨진 파일 → 거부, 데이터 그대로', (await toast(page)).includes('JSON 형식이 아니에요') && st.days['2026-12-14']?.wakeTime === '05:10', await toast(page));
    await importFile(page, 'empty.json', '{"days":{}}');
    st = await stored(page);
    check('I2', '{days:{}} 파일 → 거부 (v2는 전부 삭제됨)', (await toast(page)).includes('백업 파일이 아니에요') && Object.keys(st.days).length === 7, [await toast(page), Object.keys(st.days).length]);
    const good = JSON.parse(JSON.stringify(st)); good.days = { '2026-12-01': { ...st.days['2026-12-14'], wakeTime: '05:00' } };
    o.dialogMode = 'dismiss';
    await importFile(page, 'good.json', JSON.stringify(good), { expectToast: false });
    st = await stored(page);
    check('I3', '확인 창에서 취소 → 데이터 그대로, 자동 백업 없음', Object.keys(st.days).length === 7 && !(await kv(page, 'beforeRestore')), o.dialogs[o.dialogs.length - 1]);
    o.dialogMode = 'accept';
    await importFile(page, 'good.json', JSON.stringify(good));
    st = await stored(page);
    const bk = await kv(page, 'beforeRestore');
    check('I4', '확인 → 현재 데이터를 IndexedDB에 자동 백업 후 교체, 되돌리기 버튼 켜짐', JSON.stringify(Object.keys(st.days)) === '["2026-12-01"]' && bk && Object.keys(JSON.parse(bk.json).days).length === 7 && !(await page.locator('#btnUndoRestore').isDisabled()), { dialog: o.dialogs[o.dialogs.length - 1] });
    await clearToast(page);
    await page.click('#btnUndoRestore'); await waitToast(page);
    st = await stored(page);
    check('I5', '직전 복원 되돌리기 → 원래 7일 복구, 자동 백업 지움, 버튼 꺼짐', Object.keys(st.days).length === 7 && st.days['2026-12-14'].wakeTime === '05:10' && (await page.locator('#btnUndoRestore').isDisabled()) && !(await kv(page, 'beforeRestore')), await toast(page));
    await importFile(page, 'LifeRhythm365_Backup_v2.json', readFileSync(join(FIX, 'legacy_v2_state.json'), 'utf8'));
    st = await stored(page);
    check('I6', 'v2 백업 파일 → 데모·빈 기록 빼고 가져옴', Object.keys(st.days).length === 8 && st.days['2026-12-15']?.sober === false && !st.days['2026-12-14'] && o.dialogs[o.dialogs.length - 1].includes('빈 기록 2일·데모 기록 12일'), { days: Object.keys(st.days), dialog: o.dialogs[o.dialogs.length - 1] });
  });

  // ===== J. 데모 보기 =====
  await scenario('J', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00' });
    const before = await rawState(page);
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await page.click('button[onclick="enterDemoMode()"]'); await wait(page, 200);
    const inDemo = [await page.locator('#demoBanner').isVisible(), await T(page, '#currentDateLabel'), await T(page, '#verdictScoreBadge')];
    await page.evaluate(() => { toggleFastingSuccess(); toggleSobriety(); exportJsonBackup(); });
    const blocked = await toast(page);
    const during = await rawState(page);
    await page.click('#demoBanner button'); await wait(page, 200);
    const after = await rawState(page);
    check('J1', '데모 보기: 배너 + 12/13 시범 데이터 6/6', inDemo[0] && inDemo[1] === '2026.12.13 (일)' && inDemo[2] === '6/6 달성', inDemo);
    check('J2', '데모에서 바꿔도 저장 안 됨, 백업 내보내기 막힘', before === during && blocked.includes('데모 보기 중에는 백업하지 않아요'), blocked);
    check('J3', '데모 종료 → 내 기록·오늘(12/14)로 복귀', before === after && !(await page.locator('#demoBanner').isVisible()) && (await T(page, '#currentDateLabel')) === '2026.12.14 (월)' && (await page.evaluate(() => Object.keys(state.days).length)) === 6, await T(page, '#currentDateLabel'));
  });

  // ===== K. v2 저장 데이터 자동 정리 → IndexedDB =====
  await scenario('K', async open => {
    const legacy = readFileSync(join(FIX, 'legacy_v2_state.json'), 'utf8');
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00', seed: { lifeRhythm365_timetable_v3: legacy } });
    const notice = await T(page, '#appNoticeText');
    const st = await stored(page);
    const d13 = st.days['2026-12-13'], d15 = st.days['2026-12-15'];
    check('K1', '안내: 가져온 2일 / 빈 기록 2일 / 데모 12일 / 월 11개월 제외', notice.includes('기록 2일을 가져왔어요') && notice.includes('빈 기록 2일') && notice.includes('데모 기록 12일') && notice.includes('11개월'), notice);
    check('K2', '남은 날짜 = 5월 엑셀 6일 + 직접 입력한 12/13·12/15', JSON.stringify(Object.keys(st.days).sort()) === JSON.stringify([...MAY6.split(','), '2026-12-13', '2026-12-15']), Object.keys(st.days));
    check('K3', '12/13: 직접 고친 기상·물 칸만 남고(물은 데모 2.0L+250ml) 데모 판정값은 미기록', d13.wakeTime === '05:40' && d13.waterMl === 2250 && d13.fastingSuccess === null && d13.meditationDone === null && d13.pagesReadToday === 0, { wake: d13.wakeTime, water: d13.waterMl, fast: d13.fastingSuccess });
    check('K4', '12/15: 기상·마심·저장한 러닝(10km, 러닝화 장부 포함) 그대로', d15.wakeTime === '05:05' && d15.sober === false && d15.run.logged === true && d15.run.km === 10 && d15.run.durationSec === 3000 && d15.run.appliedKm === 10 && d15.run.appliedShoeId === 'sh_nova5' && d15.workoutDone === true && st.shoes.find(x => x.id === 'sh_nova5').mileageKm === 224.5, { run: d15.run });
    const ls = await page.evaluate(() => ({ v3: !!localStorage.getItem('lifeRhythm365_timetable_v3'), flag: !!localStorage.getItem('lifeRhythm365_v5_moved_to_idb') }));
    check('K5', '월 자산: 직접 입력한 2027-02만 남김, 이전 키는 그대로 보존 + 옮김 표시', JSON.stringify(Object.keys(st.months)) === '["2027-02"]' && st.months['2027-02'].income === 900 && ls.v3 && ls.flag, { months: Object.keys(st.months), ls });
    check('K6', 'v2 주간 계획은 이번 주(12/14) 계획으로', Object.keys(st.weeks).join() === '2026-12-14' && st.weeks['2026-12-14'].top3Work.length === 3 && !('weeklyPlan' in st), Object.keys(st.weeks));
  });

  // ===== L. 자정 넘김 =====
  await scenario('L', async open => {
    const { page } = await open({ now: '2026-12-14T23:59:40+09:00', install: true });
    const before = await T(page, '#currentDateLabel');
    await page.clock.runFor(35000);
    await wait(page, 50);
    check('L1', '자정이 지나면 오늘 날짜 자동 갱신 (12/14 → 12/15)', before === '2026.12.14 (월)' && (await T(page, '#currentDateLabel')) === '2026.12.15 (화)' && await page.locator('#todayIndicatorChip').isVisible(), [before, await T(page, '#currentDateLabel')]);
  });

  // ===== O. 엑셀 출처 표시 · 주간 트래커 =====
  await scenario('O', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00' });
    await page.evaluate(() => { switchTab('timetable'); jumpToMayDiagnosticWeek(); }); await wait(page);
    const rows = await page.$$eval('#excelResultWeeklyTbody tr', trs => trs.map(tr => [...tr.children].map(td => td.innerText.trim()).join(' ')));
    check('O1', "5월 주간 트래커: 엑셀 6일 📥, 원본안에 없던 평일 명상은 '없음', 목요일 운동은 '쉼', 5/24(일) 미기록은 —", rows[0].startsWith('5/18(월) 📥 04:30 O O 부족 없음 안마심') && rows[3].split(' ')[4] === '쉼' && rows[6] === '5/24(일) — — — — — —', rows);
    await page.evaluate(() => switchTab('today')); await wait(page);
    check('O2', '오늘 탭에 엑셀 출처 표시', await page.locator('#excelSourceChip').isVisible(), await T(page, '#excelSourceChip'));
  });

  // ===== P. 기타: 지금 기상·기상 지우기·운동 칸·긴 안내 =====
  await scenario('P', async open => {
    const { page } = await open({ now: '2026-12-14T05:03:00+09:00', phase2: true });
    await page.click('button[aria-label="다음 날짜"]'); await wait(page, 80);
    await page.evaluate(() => stampWakeNow()); await wait(page, 80);
    let st = await stored(page);
    check('P1', "다른 날짜에서 ‘지금 기상’ → 안내만, 기록 안 함", !st.days['2026-12-15'] && (await toast(page)).includes('오늘 날짜에서만'), await toast(page));
    await page.evaluate(() => onWakeTimeChange('')); st = await stored(page);
    const p2a = !st.days['2026-12-15'];
    await page.click('button[aria-label="이전 날짜"]'); await wait(page, 80);
    await page.evaluate(() => stampWakeNow()); st = await stored(page);
    const p2b = st.days['2026-12-14'].wakeTime;
    await page.evaluate(() => onWakeTimeChange('')); st = await stored(page);
    check('P2', '오늘 ‘지금 기상’ 05:03 기록, 지우면 다시 미기록', p2a && p2b === '05:03' && st.days['2026-12-14'].wakeTime === '' && (await cards(page))[0] === '기상:—', { p2b, cleared: st.days['2026-12-14'].wakeTime });
    const wk = [];
    for (let i = 0; i < 3; i++) { await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 60); wk.push((await cards(page))[2] + '/' + (await stored(page)).days['2026-12-14'].slotChecks.o_11); }
    check('P3', '운동 칸: — → O → X → — (시간표 운동 칸도 같이)', JSON.stringify(wk) === JSON.stringify(['운동:O/true', '운동:X/false', '운동:—/false']), wk);
    await page.evaluate(() => { const d = ensureDayRecord(selectedDate); d.strengthChecks.core = true; saveState(); renderTodayTab(); });
    await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 60);
    const tb = await page.evaluate(() => { const r = document.querySelector('#toastContainer > div').getBoundingClientRect(); return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth }; });
    check('P4', '근력 기록이 있으면 운동 칸은 안내만 + 긴 안내도 화면 안에서 줄바꿈', (await cards(page))[2] === '운동:O' && (await toast(page)).includes('운동 탭에서') && tb.left >= 0 && tb.right <= tb.vw, tb);
  });

  // ===== Q. Phase 2: 시간표 계획 = 데이터 한 곳 + 편집 =====
  await scenario('Q', async open => {
    const { page } = await open({ now: '2026-12-14T07:40:00+09:00', phase2: true });
    const slot = i => page.locator('#peSlotList .pe-slot').nth(i);
    await page.evaluate(() => { onPickDate('2026-12-12'); onWakeTimeChange('06:10'); onPickDate('2026-12-19'); toggleFastingSuccess(); onPickDate(TODAY_STR); switchTab('timetable'); });
    await wait(page);
    const q1 = await T(page, '#planSummaryText');
    check('Q1', '시간표 요약: 월요일 · 추천 최적화안 · 목표 기상 05:00 · 단식 14:10', q1 === '월요일 · 추천 최적화안 · 목표 기상 05:00 · 단식 14:10 (07:30~17:30 식사)', q1);
    await page.evaluate(() => setTimetableSubView('matrix')); await wait(page, 80);
    const mx = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#weeklyMatrixTbody tr')];
      let span = 0;
      rows.forEach(tr => [...tr.children].slice(1).forEach(td => { span += Number(td.getAttribute('rowspan') || 1); }));
      return { rows: rows.length, span, first: rows[0].children[0].innerText, last: rows[rows.length - 1].children[0].innerText };
    });
    check('Q2', '전체 격자표도 같은 계획에서: 경계 시각마다 한 줄(27줄), 요일마다 빈틈·겹침 없이', mx.rows === 27 && mx.span === 27 * 7 && mx.first === '05:00' && mx.last === '21:30', mx);
    await page.click('#weeklyMatrixTbody td[title*="LSD 2시간"]'); await wait(page, 80);
    check('Q3', '격자표 칸을 누르면 그 요일 타임라인으로', (await page.locator('#dailyTimelineList').isVisible()) && (await T(page, '#planSummaryText')).startsWith('토요일') && (await page.evaluate(() => selectedDate)) === '2026-12-19', await T(page, '#planSummaryText'));
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    const pe = [await T(page, '#peTitle'), await page.inputValue('#peWake'), await page.inputValue('#peFasting'), await page.locator('#peSlotList .pe-slot').count(), await page.locator('#peApplyWeekdaysWrap').isVisible()];
    check('Q4', '편집 창: 토요일 · 기상 05:15 · 24h 단식 · 일정 11개 (토요일엔 월~금 적용 칸 없음)', pe[0] === '토요일 계획 편집' && pe[1] === '05:15' && pe[2] === '24h_1300' && pe[3] === 11 && pe[4] === false, pe);
    await slot(1).locator('.pe-start').fill('05:10');
    await page.click('button[onclick="savePlanEditor()"]');
    const e1 = await T(page, '#peError');
    await slot(1).locator('.pe-start').fill('05:15');
    await slot(1).locator('.pe-title').fill('');
    await page.click('button[onclick="savePlanEditor()"]');
    const e2 = await T(page, '#peError');
    await slot(1).locator('.pe-title').fill('토요 모닝 독서 (최소 20쪽)');
    await slot(1).locator('.pe-end').fill('05:15');
    await page.click('button[onclick="savePlanEditor()"]');
    const e3 = await T(page, '#peError');
    await slot(1).locator('.pe-end').fill('06:15');
    let st = await stored(page);
    check('Q5', '잘못된 계획은 저장 거부 + 이유 안내 (겹침 · 빈 할 일 · 끝≤시작)', e1.includes('겹치는 일정이 있어요') && e2.includes('할 일을 적어 주세요') && e3.includes('끝 시각이 시작 시각보다 늦어야') && Object.keys(st.plans.optimized.days).length === 0, { e1, e2, e3 });
    await page.fill('#peWake', '06:00');
    await page.click('button[onclick="peAddSlot()"]');
    const n = await page.locator('#peSlotList .pe-slot').count();
    await slot(n - 1).locator('.pe-start').fill('09:00');
    await slot(n - 1).locator('.pe-end').fill('09:30');
    await slot(n - 1).locator('.pe-title').fill('토요 업무 메일 정리');
    await slot(n - 1).locator('.pe-short').fill('메일');
    await clearToast(page);
    await page.click('button[onclick="savePlanEditor()"]'); await wait(page, 120);
    st = await stored(page);
    const sat = st.plans.optimized.days['6'] || [];
    check('Q6', '토요일 계획 저장: 기상 06:00 + 09:00 업무 칸 추가 (시간순 정렬)', (await page.locator('#planEditorModal').isHidden()) && sat.length === 12 && sat[4].title === '토요 업무 메일 정리' && sat[4].short === '메일' && st.plans.optimized.wake['6'] === '06:00' && (await toast(page)) === '토요일 계획을 저장했어요. 오늘부터 적용돼요.', { n: sat.length, s4: sat[4], wake: st.plans.optimized.wake, toast: await toast(page) });
    const sum = await T(page, '#planSummaryText');
    const tl = await page.$$eval('#dailyTimelineList > div', ds => ds.map(d => d.getAttribute('aria-label')));
    const satBtn = await page.$eval('#weekdaySelectorBar button:nth-child(6)', b => b.innerText.replace(/\s+/g, ''));
    check('Q7', '타임라인·요약·요일 버튼에 바로 반영 (편집됨 · •)', sum.startsWith('토요일 · 추천 최적화안 · 목표 기상 06:00 · 단식 주말 24h (토 13:00~일 13:00)') && sum.includes('편집됨') && tl.length === 12 && tl[4] === '09:00~09:30 토요 업무 메일 정리' && satBtn.startsWith('토•'), { sum, tl4: tl[4], satBtn });
    const rs = [st.days['2026-12-19'].planTargetWakeMin, st.days['2026-12-12'].planTargetWakeMin, await page.evaluate(() => evaluateExcelVerdicts('2026-12-12', state.days['2026-12-12']).wake), await page.evaluate(() => getDayRecord('2026-12-26').planTargetWakeMin)];
    check('Q8', '계획 변경은 오늘·앞으로만: 12/19·12/26 목표 06:00, 지난 12/12는 05:15 그대로(판정 유지)', rs[0] === 360 && rs[1] === 315 && rs[2] === 'bad' && rs[3] === 360, rs);
    await page.evaluate(() => setTimetableSubView('matrix')); await wait(page, 80);
    const q9 = await page.evaluate(() => [[...document.querySelectorAll('#weeklyMatrixThead th')].map(th => th.childNodes[0].textContent.trim()).join(','), document.querySelector('#weeklyMatrixTbody td[title^="09:00~09:30 토요 업무"]')?.innerText || '', document.getElementById('matrixNote').innerText]);
    check('Q9', '격자표에도 반영 (토• · 09:00 "메일" 칸 · 편집한 요일 안내)', q9[0] === '시각,월,화,수,목,금,토•,일' && q9[1] === '메일' && q9[2].includes('편집한 요일: 토'), q9);
    await page.evaluate(() => { setTimetableSubView('timeline'); selectTimetableWeekday(0, '2026-12-14'); });
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    await slot(4).locator('.pe-title').fill('아침 식사 (단백질 30g)');
    await page.fill('#peWake', '05:10');
    await page.check('#peApplyWeekdays');
    await clearToast(page);
    await page.click('button[onclick="savePlanEditor()"]'); await wait(page, 120);
    st = await stored(page);
    const P = st.plans.optimized;
    const titles = [1, 2, 3, 4, 5].map(d => (P.days[d] || []).find(s => s.id === 'o_5')?.title);
    const thu = (P.days[4] || []).find(s => s.id === 'o_11');
    const tue = (P.days[2] || []).find(s => s.id === 'o_11');
    check('Q10', '월~금 함께 적용: 바꾼 칸(아침 식사)·기상만 평일 전체로, 요일별 저녁 일정은 그대로', titles.every(t => t === '아침 식사 (단백질 30g)') && thu && !thu.link && thu.title.startsWith('주간 생각') && tue && tue.link === 'workout' && [1, 2, 3, 4, 5].every(d => P.wake[d] === '05:10') && P.wake[6] === '06:00' && !P.wake[0] && (await toast(page)) === '월~금 계획을 저장했어요. 오늘부터 적용돼요.', { titles, wake: P.wake, thu, tue: tue && tue.title });
    const lab = [await T(page, '#headerModeChip'), await T(page, '#btnModeOptimized')];
    await page.evaluate(() => switchTab('today')); await wait(page, 80);
    const lab2 = [await T(page, '#pillOptMode'), await T(page, '#wakeDeviationBadge'), await T(page, '#liveCurrentSlotTitle')];
    check('Q11', '평일 기상 05:10 → 헤더·배너·모드 버튼·목표 표시 모두 05:10, 실시간 배너도 새 제목', lab[0] === '05:10 최적화' && lab[1] === '추천 최적화안 (05:10 기상)' && lab2[0] === '최적화(05:10)' && lab2[1] === '목표 05:10 · 기상 시각 미기록' && lab2[2] === '07:30~08:00 · 아침 식사 (단백질 30g)', { lab, lab2 });
    await page.evaluate(() => { switchTab('timetable'); selectTimetableWeekday(0, '2026-12-14'); });
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    await slot(10).locator('.pe-link').selectOption('');
    await page.click('button[onclick="savePlanEditor()"]'); await wait(page, 120);
    await page.evaluate(() => switchTab('today')); await wait(page, 80);
    const c12 = await cards(page), b12 = await T(page, '#verdictScoreBadge');
    check('Q12', '월요일 계획에서 운동 연결을 빼면 오늘 운동 칸 = 쉬는 날 (0/5)', c12[2] === '운동:쉬는 날' && b12 === '0/5 달성 · 미기록 5', [c12[2], b12]);
    const os = await page.evaluate(() => [planTargetWakeMin('original', '2026-12-14'), planFastingFor('original', 1), state.plans && state.plans.original ? 'custom' : 'default']);
    check('Q13', '원본안 계획은 따로 (최적화안을 고쳐도 원본안은 기본 04:00 그대로 — 지난 원본 기록 판정용)', os[0] === 240 && os[1] === '14:10_0730', os);
    await page.reload(); await ready(page); await wait(page, 100);
    await page.evaluate(() => { switchTab('timetable'); selectTimetableWeekday(5, '2026-12-19'); }); await wait(page, 80);
    const rsum = await T(page, '#planSummaryText');
    check('Q14', '고친 계획은 다시 열어도 그대로 (IndexedDB에 저장)', rsum.startsWith('토요일 · 추천 최적화안 · 목표 기상 06:00') && rsum.includes('편집됨'), rsum);
    await page.evaluate(() => selectTimetableWeekday(0, '2026-12-14'));
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    await page.click('button[onclick="peLoadDefault()"]'); await wait(page, 80);
    const ld = [await page.inputValue('#peWake'), await slot(10).locator('.pe-link').inputValue(), await slot(4).locator('.pe-title').inputValue()];
    await page.keyboard.press('Escape'); await wait(page, 80);
    const hidden = await page.locator('#planEditorModal').isHidden();
    const keep = (await stored(page)).plans.optimized.wake['1'];
    check('Q15', "'기본값 불러오기'는 편집 칸에만 (저장 전), Esc로 닫으면 저장된 계획 그대로", ld[0] === '05:00' && ld[1] === 'workout' && ld[2].startsWith('아침 식사 (14:10') && hidden && keep === '05:10', { ld, hidden, keep });
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    await page.click('button[onclick="resetAllPlans()"]'); await wait(page, 120);
    st = await stored(page);
    const s16 = await T(page, '#planSummaryText');
    check('Q16', '모든 요일 기본값으로 (확인 후) → 편집 표시 사라지고 앞으로의 기록도 기본 계획으로', JSON.stringify(st.plans.optimized) === '{"days":{},"wake":{},"fasting":{}}' && !s16.includes('편집됨') && st.days['2026-12-19'].planTargetWakeMin === 315 && st.days['2026-12-12'].planTargetWakeMin === 315, { s16, d19: st.days['2026-12-19'].planTargetWakeMin });
    const np = await page.evaluate(() => normalizeState({ days: {}, settings: {}, plans: { optimized: { days: { 6: [
      { id: 'a', start: '09:00', end: '10:00', title: 'A', domain: 'work' },
      { id: 'b', start: '09:30', end: '11:00', title: 'B 겹침', domain: 'work' },
      { id: 'a', start: '12:00', end: '13:00', title: '같은 id', domain: 'work' },
      { id: 'c', start: '25:00', end: '26:00', title: '잘못된 시각', domain: 'work' },
      { id: 'd"><img>', start: '13:00', end: '14:00', title: '<b>제목</b>', domain: 'evil', link: 'hack' }
    ] }, wake: { 6: '6시' }, fasting: { 6: 'none' } } } }, { weekAnchor: '2026-12-14' }).plans.optimized);
    const d6 = np.days['6'] || [];
    check('Q17', '저장·복원 파일의 계획 검사: 겹침·같은 id·잘못된 시각·이상한 값은 버림', d6.length === 2 && d6[0].title === 'A' && d6[1].id === 'dimg' && d6[1].domain === 'work' && !('link' in d6[1]) && d6[1].title === '<b>제목</b>' && Object.keys(np.wake).length === 0 && Object.keys(np.fasting).length === 0, np);
  });

  // ===== W. Phase 2: 주간 계획은 주마다 · 지난주 가져오기 · 수↔목 교체도 주마다 =====
  await scenario('W', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00' });
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    let st = await stored(page);
    const w0 = st.weeks['2026-12-14'];
    check('W1', '처음 시작: 이번 주(12/14)에 예시 계획 · 앞선 계획이 없으니 가져오기 꺼짐', Object.keys(st.weeks).join() === '2026-12-14' && w0.familyBlocks.length > 0 && w0.top3Work.every(w => w.title && !w.done) && w0.shopping.length > 1 && (await T(page, '#plannerWeekLabel')) === '12/14(월) ~ 12/20(일) · 이번 주' && (await page.locator('#btnImportLastWeek').isDisabled()), { label: await T(page, '#plannerWeekLabel'), fam: w0.familyBlocks.length, shop: w0.shopping.length });
    await page.locator('#shopItemsList button[aria-pressed]').first().click();
    await page.click('#weeklyTop3List button[aria-label="Top 1 완료 표시"]');
    await page.evaluate(() => shiftDate(7)); await wait(page, 80);
    st = await stored(page);
    check('W2', '다음 주(12/21)로 넘기면 빈 계획 + "지난주 계획 가져오기" (보기만 해서는 저장 안 됨)', (await T(page, '#plannerWeekLabel')) === '12/21(월) ~ 12/27(일)' && (await page.locator('#plannerEmptyHint').isVisible()) && (await T(page, '#btnImportLastWeek')) === '지난주 계획 가져오기' && Object.keys(st.weeks).join() === '2026-12-14', { label: await T(page, '#plannerWeekLabel'), btn: await T(page, '#btnImportLastWeek'), weeks: Object.keys(st.weeks) });
    await clearToast(page);
    await page.click('#btnImportLastWeek'); await wait(page, 80);
    st = await stored(page);
    const src = st.weeks['2026-12-14'], nw = st.weeks['2026-12-21'];
    const expFam = src.familyBlocks.length, expShop = src.shopping.filter(s => !s.done).length;
    const t3 = await toast(page);
    check('W3', '가져오기: 가족 블록(완료 표시는 지움) · 미완료 업무만 · 미완료 장보기만', !!nw && nw.familyBlocks.length === expFam && nw.familyBlocks.every(f => !f.done) && nw.top3Work.map(w => w.title).join('|') === [src.top3Work[1].title, src.top3Work[2].title, ''].join('|') && nw.shopping.length === expShop && nw.shopping.every(s => !s.done) && !nw.shopping.some(s => s.text === src.shopping[0].text) && t3 === `12/14 주 계획에서 가족 ${expFam} · 미완료 업무 2 · 장보기 ${expShop}개를 가져왔어요.`, { t3, top: nw && nw.top3Work.map(w => w.title) });
    await clearToast(page);
    await page.click('#btnImportLastWeek'); await wait(page, 80);
    check('W4', '한 번 더 가져오면 중복 없이 안내만', (await toast(page)) === '가져올 새 항목이 없어요. 이미 모두 들어 있어요.' && JSON.stringify((await stored(page)).weeks['2026-12-21']) === JSON.stringify(nw), await toast(page));
    await page.fill('#shopInput', '러닝 양말'); await page.evaluate(() => addShopItem());
    await page.locator('#familyBlocksContainer button[aria-pressed]').first().click(); await wait(page, 80);
    st = await stored(page);
    check('W5', '주마다 따로 저장: 다음 주에서 추가·완료해도 이번 주는 그대로', st.weeks['2026-12-21'].shopping.some(s => s.text === '러닝 양말') && !st.weeks['2026-12-14'].shopping.some(s => s.text === '러닝 양말') && st.weeks['2026-12-21'].familyBlocks[0].done === true && st.weeks['2026-12-14'].familyBlocks[0].done === false, { next: st.weeks['2026-12-21'].shopping.map(s => s.text) });
    await page.evaluate(() => shiftDate(14)); await wait(page, 80);
    check('W6', '바로 앞 주가 비었으면 가장 가까운 지난 계획에서 (12/21 주)', (await T(page, '#btnImportLastWeek')) === '지난 계획 가져오기 (12/21 주)' && (await T(page, '#plannerWeekLabel')) === '1/4(월) ~ 1/10(일)', [await T(page, '#btnImportLastWeek'), await T(page, '#plannerWeekLabel')]);
    await page.evaluate(() => { for (const d of ['2026-12-10', '2026-12-16', '2026-12-17']) { onPickDate(d); onWakeTimeChange('05:00'); } onPickDate('2026-12-16'); switchTab('timetable'); });
    await clearToast(page);
    await page.click('#btnTimetableSwapToggle'); await wait(page, 80);
    st = await stored(page);
    const sw = { tw: st.weeks['2026-12-14'].wedThuSwapped, nw: st.weeks['2026-12-21'].wedThuSwapped, d16: st.days['2026-12-16'].planLinks, d17: st.days['2026-12-17'].planLinks, d10: st.days['2026-12-10'].planLinks };
    const swT = await toast(page);
    check('W7', '수↔목 교체는 그 주만: 이번 주 수·목 기록의 계획 항목도 바뀜 (지난주·다음 주는 그대로)', sw.tw === true && sw.nw === false && !sw.d16.includes('workout') && sw.d17.includes('workout') && !sw.d10.includes('workout') && swT === '12/14 주: 수요일 ↔ 목요일 계획을 맞바꿨어요 (운동은 목요일로).', { sw, swT });
    const wedSummary = await T(page, '#planSummaryText');
    await page.evaluate(() => setTimetableSubView('matrix')); await wait(page, 80);
    const heads = await page.$$eval('#weeklyMatrixThead th', ths => ths.map(t => t.innerText.replace(/\s+/g, ' ')));
    await page.evaluate(() => { setTimetableSubView('timeline'); shiftDate(7); }); await wait(page, 80);
    const nextSwap = await T(page, '#btnTimetableSwapToggle');
    check('W8', '교체 중인 주 표시: 수요일 요약 안내 · 격자표 수/목 "스왑" · 다음 주는 꺼짐', wedSummary.includes('이 주는 수↔목 스왑 중이라 목요일 일정을 보여줘요') && heads[3].includes('스왑') && heads[4].includes('스왑') && !heads[5].includes('스왑') && nextSwap === '스왑 OFF', { wedSummary, heads, nextSwap });
    await page.evaluate(() => { onPickDate('2026-12-16'); switchTab('today'); }); await wait(page, 80);
    await page.click('#excelSixVerdictGrid button:nth-child(6)'); await wait(page, 60);
    await page.click('#excelSixVerdictGrid button:nth-child(6)'); await wait(page, 60);
    const dom1 = [await page.locator('#alcoholDominoAlert').isVisible(), await T(page, '#btnQuickSwapWedThu')];
    await page.click('#btnQuickSwapWedThu'); await wait(page, 80);
    const dom2 = await T(page, '#btnQuickSwapWedThu');
    check('W9', '오늘 탭 음주 경고의 교체 버튼도 그 주 기준으로 켜고 끔', dom1[0] && dom1[1] === '이 주 수↔목 스왑 적용됨 ✓' && dom2 === '이 주 수↔목 운동 스왑 적용' && !(await stored(page)).weeks['2026-12-14'].wedThuSwapped, { dom1, dom2 });
  });

  // ===== V. Phase 2: 요일별 계획 기준 판정 (계획에 없는 항목은 '해당 없음') =====
  await scenario('V', async open => {
    const { page } = await open({ now: '2026-12-17T08:00:00+09:00', phase2: true });
    const c0 = await cards(page), b0 = await T(page, '#verdictScoreBadge');
    check('V1', '목요일(운동 계획 없음): 운동 칸 = 쉬는 날, 분모에서 빠짐 (0/5 · 미기록 5)', c0[2] === '운동:쉬는 날' && b0 === '0/5 달성 · 미기록 5', [c0[2], b0]);
    await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 80);
    const c1 = await cards(page), b1 = await T(page, '#verdictScoreBadge');
    const d1 = (await stored(page)).days['2026-12-17'];
    await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 80);
    const c2 = await cards(page);
    const d2 = (await stored(page)).days['2026-12-17'];
    check('V2', '쉬는 날에 운동하면 O로 인정 (분모 6), 다시 누르면 쉬는 날', c1[2] === '운동:O' && b1 === '1/6 달성 · 미기록 5' && d1.workoutDone === true && c2[2] === '운동:쉬는 날' && d2.workoutDone === null && JSON.stringify(d2.planLinks) === '["meditation","reading","bedStretch"]', { c1: c1[2], b1, c2: c2[2], links: d2.planLinks });
    await page.evaluate(() => { stampPlan(ensureDayRecord('2026-12-17'), '2026-12-17', 'original'); saveState(); renderAll(); }); await wait(page, 80);   // 원본안으로 저장돼 있던 기록
    const c3 = await cards(page), b3 = await T(page, '#verdictScoreBadge');
    check('V3', '원본안 목요일: 운동 쉬는 날 · 명상 계획 없음 → 0/4 · 미기록 4', c3[2] === '운동:쉬는 날' && c3[4] === '명상:계획 없음' && c3[3] === '독서:—' && b3 === '0/4 달성 · 미기록 4', [c3, b3]);
    await page.click('#excelSixVerdictGrid button:nth-child(5)'); await wait(page, 80);
    const c4 = await cards(page), b4 = await T(page, '#verdictScoreBadge');
    await page.click('#excelSixVerdictGrid button:nth-child(5)'); await wait(page, 80);
    const c5 = await cards(page);
    check('V4', '계획에 없던 명상도 하면 충분(O) (1/5), 다시 누르면 계획 없음', c4[4] === '명상:충분(O)' && b4 === '1/5 달성 · 미기록 4' && c5[4] === '명상:계획 없음', [c4[4], b4, c5[4]]);
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    const rows = await page.$$eval('#excelResultWeeklyTbody tr', trs => trs.map(tr => [...tr.children].map(td => td.innerText.trim())));
    check('V5', "주간 트래커: 원본안으로 저장된 목요일만 운동 '쉼' · 명상 '없음' (월요일은 최적화안 —)", rows[3][3] === '쉼' && rows[3][5] === '없음' && rows[0][5] === '—', rows[3]);
  });

  // ===== M. Phase 3: 장거리주(LSD)는 토요일 · 일요일은 단식 중 회복주 =====
  await scenario('M-A', async open => {
    const { page } = await open({ now: '2026-12-19T07:30:00+09:00' });
    const pl = await page.evaluate(() => ['2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20', '2027-09-04', '2027-09-05'].map(d => { const p = ms3PlanFor(d); return [d, p.dow, p.cat, p.km]; }));
    check('M1', '12/19(토) LSD 22km · 12/20(일) 회복주 ≤10km, 지난 W03(12/13 일 LSD)은 엑셀 그대로', pl[2][2] === '장거리주(LSD/특화)' && pl[2][3] === 22 && pl[3][2] === '이지/회복주' && pl[3][3] > 0 && pl[3][3] <= 10 && pl[1][2] === '장거리주(LSD/특화)' && pl[4][2] === '장거리주(LSD/특화)' && pl[5][3] <= 10, pl);
    const sweep = await page.evaluate(() => {
      const isRace = c => /대회|타임트라이얼/.test(c || '');
      const ds = ms3PlanDates();
      let total = 0, maxSun = 0; const bad = [];
      for (const d of ds) {
        const p = ms3PlanFor(d); total += Number(p.km) || 0;
        if (d < '2026-12-19') continue;
        const dow = parseYmd(d).getDay();
        if (dow === 0 && !isRace(p.cat)) { maxSun = Math.max(maxSun, p.km); if (/LSD/.test(p.cat)) bad.push('일 LSD ' + d); }
        if (dow === 6 && !isRace(ms3PlanFor(addDaysYmd(d, 1))?.cat) && p.km > 0 && !/LSD/.test(p.cat)) bad.push('토 LSD 아님 ' + d);
      }
      return { n: ds.length, total: Number(total.toFixed(1)), maxSun, bad };
    });
    check('M2', '12/19부터 대회 주말 빼고 매주 토요일 LSD · 일요일 회복주 최대 10km, 전체 309일 2,880.4km 그대로', sweep.n === 309 && sweep.total === 2880.4 && sweep.maxSun <= 10 && sweep.bad.length === 0, sweep);
    const live = await T(page, '#liveCurrentSlotTitle');
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    const tl = await page.$$eval('#dailyTimelineList > div', ds => ds.map(d => d.getAttribute('aria-label')));
    await page.evaluate(() => setTimetableSubView('matrix')); await wait(page, 80);
    const mx = await page.evaluate(() => [...document.querySelectorAll('#weeklyMatrixTbody td[title*="러닝 처방"]')].map(td => td.getAttribute('title')));
    check('M3', '시간표 운동 칸 = 그날 처방 (오늘 LIVE · 타임라인 · 격자표 같은 내용)', live === '07:00~09:00 · 러닝 처방 · LSD 22.0km' && tl.includes('07:00~09:00 러닝 처방 · LSD 22.0km') && mx.some(t => t.includes('LSD 22.0km')) && mx.some(t => /회복|이지/.test(t)), { live, tl: tl.filter(t => /처방|회복/.test(t)), mx });
    const mon = await page.evaluate(() => slotsForDate('2026-12-14').filter(s => /회복일|처방/.test(s.title)).map(s => [s.id, s.title, s.link || '']));
    check('M4', '정기 회복일(월)은 운동 칸 대신 회복 안내, 운동 판정은 쉬는 날', mon.length === 1 && mon[0][1].startsWith('정기 회복일') && mon[0][2] === '' && (await page.evaluate(() => isLinkPlanned(getDayRecord('2026-12-14'), '2026-12-14', 'workout'))) === false, mon);
    const fz = await page.evaluate(() => ['2026-12-19', '2026-12-20', '2027-02-20', '2027-02-21'].map(d => [d, '', evaluateExcelVerdicts(d, getDayRecord(d)).fasting]));
    check('M5', '대회 주말(2/20~21 Gate 1)은 주말 24h 단식 면제, 보통 주말은 그대로 미기록', fz[0][2] === 'none' && fz[1][2] === 'none' && fz[2][2] === 'na' && fz[3][2] === 'na', fz);
    await page.evaluate(() => { onPickDate('2027-02-21'); switchTab('today'); }); await wait(page);
    const raceCard = (await cards(page))[1], tip = await page.evaluate(() => slotsForDate('2027-02-20').filter(s => /대회 주말/.test(s.tip || '')).length);
    check('M6', '대회 주말: 단식 판정 카드 = 면제, 시간표 단식 안내에 [대회 주말 · 단식 면제]', raceCard === '단식:면제' && tip >= 1, { raceCard, tip });
    await page.evaluate(() => { const d = ensureDayRecord('2027-02-21'); d.fastingSuccess = true; });
    const okStill = await page.evaluate(() => evaluateExcelVerdicts('2027-02-21', state.days['2027-02-21']).fasting);
    check('M7', '대회 주말에도 단식을 했다고 기록하면 O로 인정', okStill === 'ok', okStill);
    await page.evaluate(() => { state.days['2027-02-21'].fastingSuccess = null; onPickDate('2026-12-23'); toggleWedThuSwap(); }); await wait(page);
    const sw = await page.evaluate(() => ['2026-12-23', '2026-12-24', '2026-12-25'].map(d => { const p = ms3PlanFor(d); return [d, p.cat, p.km, p.swappedFrom || '']; }));
    const base = await page.evaluate(() => { const ws = state.weeks[getMondayYmd('2026-12-23')]; return !!(ws && ws.wedThuSwapped); });
    check('M8', '수↔목 교체 주: 수요일은 쉬고 수요일 러닝은 금요일로 (주간 거리 그대로)', base && sw[0][2] === 0 && sw[2][2] > 0 && sw[2][3] === '2026-12-23', sw);
    await page.evaluate(() => toggleWedThuSwap());
    await page.evaluate(() => { onPickDate('2026-12-19'); switchTab('workout'); }); await wait(page);
    await page.click('#ms3ChkSyncRest', { timeout: 5000 });
    await wait(page, 120);
    const off = await page.evaluate(() => [state.settings.syncMarathonRestDays, slotsForDate('2026-12-19').some(s => /러닝 처방/.test(s.title)), isLinkPlanned(getDayRecord('2026-12-14'), '2026-12-14', 'workout')]);
    check('M9', "'시간표·판정 연동'을 끄면 Phase 2 시간표 기준으로 (처방 표시 없음 · 월요일 운동 계획됨)", off[0] === false && off[1] === false && off[2] === true, off);
  });

  // ===== M-B. 미수행으로 적은 뒤 같은 날 뛰고 저장 → 완료로 저장, 러닝화 거리도 맞게 =====
  await scenario('M-B', async open => {
    const { page } = await open({ now: '2026-12-19T12:00:00+09:00' });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const shoe = async () => (await stored(page))?.shoes?.find(s => s.id === document.getElementById('runShoeSelect')?.value) || null;
    const sid = await page.inputValue('#runShoeSelect');
    const km0 = await page.evaluate(id => state.shoes.find(s => s.id === id).mileageKm, sid);
    await page.selectOption('#ms3PlanStatusSel', '미수행');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100);
    let d = (await stored(page)).days['2026-12-19'];
    check('M10', '빈 폼에서 미수행 저장 → 미수행·운동 X로 기록', d.run.planStatus === '미수행' && d.run.logged === false && d.workoutDone === false, d.run);
    await page.fill('#runKmInput', '21'); await page.fill('#runMinInput', '105');
    const flipped = await page.inputValue('#ms3PlanStatusSel');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120);
    d = (await stored(page)).days['2026-12-19'];
    let st = await stored(page);
    const km1 = st.shoes.find(s => s.id === sid).mileageKm;
    check('M11', '같은 날 거리·시간을 넣으면 상태가 완료로 바뀌고 러닝 저장 (러닝화 +21km)', flipped === '완료' && d.run.logged === true && d.run.km === 21 && d.run.durationSec === 6300 && d.run.planStatus === '완료' && d.workoutDone === true && Math.abs(km1 - km0 - 21) < 0.05, { flipped, run: [d.run.logged, d.run.km, d.run.planStatus], km0, km1 });
    await page.evaluate(() => { document.getElementById('runKmInput').value = '21'; document.getElementById('runMinInput').value = '105'; document.getElementById('ms3PlanStatusSel').value = '미수행'; });
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120);
    d = (await stored(page)).days['2026-12-19']; st = await stored(page);
    check('M12', '미수행이 선택된 채 거리를 넣고 저장해도 버리지 않고 완료로 (러닝화 거리 두 번 더하지 않음)', d.run.logged === true && d.run.km === 21 && d.run.planStatus === '완료' && Math.abs(st.shoes.find(s => s.id === sid).mileageKm - km0 - 21) < 0.05, { run: [d.run.logged, d.run.planStatus], mileage: st.shoes.find(s => s.id === sid).mileageKm });
    await page.evaluate(() => ms3MarkSkipped()); await wait(page, 120);
    d = (await stored(page)).days['2026-12-19']; st = await stored(page);
    check('M13', "저장한 뒤 '미수행'으로 바꾸면 러닝화 거리도 되돌림 + 입력칸 비움", d.run.logged === false && d.run.km === 0 && d.run.planStatus === '미수행' && Math.abs(st.shoes.find(s => s.id === sid).mileageKm - km0) < 0.05 && (await page.inputValue('#runKmInput')) === '', { mileage: st.shoes.find(s => s.id === sid).mileageKm, km0 });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await page.evaluate(() => { onPickDate('2026-12-20'); });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    await page.fill('#runKmInput', '9'); await page.fill('#runMinInput', '50');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportExcelResultCSV())]);
    const lines = readFileSync(await dl.path(), 'utf8').replace(/^﻿/, '').split('\r\n');
    const h = lines[0].split(','), r19 = lines.find(l => l.startsWith('2026-12-19')).split(','), r20 = lines.find(l => l.startsWith('2026-12-20')).split(',');
    const col = (r, name) => r[h.indexOf(name)];
    check('M14', 'CSV 마라톤 열: 12/19 미수행(달성률 0) · 12/20 회복주 9km 완료(달성률 계산)', col(r19, '훈련처방구분') === '장거리주(LSD/특화)' && col(r19, '수행상태') === '미수행' && col(r19, '거리달성률(%)') === '0' && col(r20, '수행상태') === '완료' && Number(col(r20, '거리달성률(%)')) > 0 && h.indexOf('목표기상(판정기준)') === 18, { r19: [col(r19, '훈련처방구분'), col(r19, '수행상태'), col(r19, '거리달성률(%)')], r20: [col(r20, '훈련처방구분'), col(r20, '목표거리(km)'), col(r20, '수행상태'), col(r20, '거리달성률(%)')] });
  });

  // ===== M-C. Gemini API 키: 이 기기에만 · 백업에 없음 · 헤더로 전송 =====
  await scenario('M-C', async open => {
    const { page, o } = await open({ now: '2026-12-19T12:00:00+09:00' });
    await page.evaluate(() => ms3OpenApiModal()); await wait(page, 80);
    await page.fill('#ms3ApiKeyInp', 'TEST-KEY-123');
    await page.fill('#ms3ProfileInp', '40대 러너 · 풀코스 3:1x · 목표 Sub-3');
    await page.evaluate(() => ms3SaveApiSettings()); await wait(page, 80);
    const st = await stored(page);
    const devKey = await page.evaluate(() => localStorage.getItem('lifeRhythm365_gemini_key_v1'));
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportJsonBackup())]);
    const backup = readFileSync(await dl.path(), 'utf8');
    check('M15', 'API 키는 이 기기(localStorage)에만, 저장 데이터·JSON 백업에는 없음 · 프로필은 데이터에', devKey === 'TEST-KEY-123' && !JSON.stringify(st).includes('TEST-KEY-123') && !backup.includes('TEST-KEY-123') && JSON.parse(backup).settings.runnerProfile.includes('Sub-3'), { devKey, inState: JSON.stringify(st).includes('TEST-KEY'), inBackup: backup.includes('TEST-KEY') });
    let req = null;
    await page.route('https://generativelanguage.googleapis.com/**', async route => {
      const r = route.request();
      req = { url: r.url(), key: r.headers()['x-goog-api-key'], body: r.postData() };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ verdictBadge: '양호', summary: '좋아요', adjustments: [] }) }] } }] }) });
    });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    await clearToast(page);
    await page.evaluate(() => ms3RequestGeminiCoaching());
    const t = await waitToast(page, 5000);
    check('M16', 'Gemini 요청: 키는 x-goog-api-key 헤더로 (주소에 ?key= 없음), 프로필·토요 LSD 규칙 포함', !!req && !/[?&]key=/.test(req.url) && req.key === 'TEST-KEY-123' && req.body.includes('Sub-3') && req.body.includes('토요일') && t.includes('도착'), { url: req && req.url, key: req && req.key, t });
    await page.evaluate(async () => {
      await saveChain;
      const r = await kvGet('state'); const j = JSON.parse(r.json);
      j.settings.geminiApiKey = 'OLD-KEY-IN-DATA';
      await kvSet('state', { ...r, json: JSON.stringify(j) });
      localStorage.removeItem('lifeRhythm365_gemini_key_v1');
    });
    await page.reload(); await ready(page); await wait(page, 200);
    const mig = [await page.evaluate(() => localStorage.getItem('lifeRhythm365_gemini_key_v1')), (await rawState(page)).includes('OLD-KEY-IN-DATA')];
    check('M17', '예전 버전이 데이터에 넣어 둔 키 → 이 기기 저장소로 옮기고 데이터에서는 지움', mig[0] === 'OLD-KEY-IN-DATA' && mig[1] === false, mig);
    const bk = JSON.parse(backup); bk.settings.geminiApiKey = 'KEY-FROM-FILE';
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await importFile(page, 'old.json', JSON.stringify(bk));
    const after = [await page.evaluate(() => localStorage.getItem('lifeRhythm365_gemini_key_v1')), (await rawState(page)).includes('KEY-FROM-FILE')];
    check('M18', '키가 든 옛 백업을 복원해도 이 기기 키는 그대로, 데이터에는 남기지 않음', after[0] === 'OLD-KEY-IN-DATA' && after[1] === false, after);
  });

  // ===== M-D. 11/26 실주행 기록은 기기당 한 번만 =====
  await scenario('M-D', async open => {
    const { page } = await open({ now: '2026-12-19T12:00:00+09:00', seedD001: true });
    let st = await stored(page);
    const r = st.days['2026-11-26'];
    check('M19', '처음 열면 11/26 D-001 실주행 8km(4:58/km · 153bpm)을 한 번 넣음', !!r && r.run.logged && r.run.km === 8 && r.run.durationSec === 2384 && r.run.avgHr === 153 && (await page.evaluate(() => localStorage.getItem('lifeRhythm365_seed_d001_v1'))) === '1', r && r.run);
    const bk = JSON.parse(JSON.stringify(st)); delete bk.days['2026-11-26'];
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await importFile(page, 'no1126.json', JSON.stringify(bk));
    await page.reload(); await ready(page); await wait(page, 200);
    st = await stored(page);
    check('M20', '11/26이 없는 백업으로 복원 → 다시 열어도 다시 넣지 않음 (복원한 데이터 그대로)', !st.days['2026-11-26'], Object.keys(st.days));
    await page.evaluate(() => { const d = ensureDayRecord('2026-11-26'); d.run.memo = '내가 고침'; saveState(); });
    await page.evaluate(() => localStorage.removeItem('lifeRhythm365_seed_d001_v1'));
    await page.evaluate(async () => { const d = state.days['2026-11-26']; d.run = { ...d.run, logged: true, km: 7.5, durationSec: 2200, memo: '내가 고침' }; saveState(); await saveChain; });
    await page.reload(); await ready(page); await wait(page, 200);
    st = await stored(page);
    check('M21', '이미 기록이 있으면 표시가 지워져도 덮어쓰지 않음', st.days['2026-11-26'].run.km === 7.5 && st.days['2026-11-26'].run.memo === '내가 고침', st.days['2026-11-26'].run);
  });

  // ===== M-E. Phase 3.1: 페이스 판정 · 운동 O 기준(70%) · AI 변경안 검사 · 시간 제한 =====
  await scenario('M-E', async open => {
    const { page } = await open({ now: '2026-12-19T20:00:00+09:00', ignore: /잘렸어요|AbortError|signal is aborted/ });
    const logRun = async (date, km, min, extra) => {
      await page.evaluate(d => { onPickDate(d); switchTab('workout'); }, date); await wait(page);
      await page.fill('#runKmInput', String(km)); await page.fill('#runMinInput', String(min)); await page.fill('#runSecInput', '0');
      if (extra) await extra();
      await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120);
    };
    const card = () => T(page, '#ms3DailyPrescriptionCard');
    await logRun('2027-03-21', 42.2, 185);
    const g2 = await card();
    check('M22', 'Gate 2(3/21) 목표 페이스는 4:37~4:42/km로 읽음 — 괄호 속 완주 기록(3:15~3:19)은 페이스가 아님 → 4:23/km면 오버페이스 경고', g2.includes('목표보다 14초/km 빠름'), g2.match(/목표[^\n]*/g));
    await logRun('2026-12-22', 9, 45);
    const i1 = await card();
    await logRun('2026-12-22', 9, 45, async () => { await page.fill('#ms3MsReps', '8'); await page.fill('#ms3MsDist', '400'); await page.fill('#ms3MsPace', '3:58'); await page.selectOption('#ms3MsRecovery', '조깅'); });
    const i2 = await card();
    const ms = (await stored(page)).days['2026-12-22'].run.mainSet;
    check('M23', '트랙 인터벌 날: 전체 평균(5:00/km)으로는 판정 안 함 → 본훈련 구간(8×400m @3:58) 입력하면 목표 3:55~4:05와 비교', i1.includes('본훈련 구간 페이스를 입력하면') && !i1.includes('여유') && i2.includes('본훈련 목표 페이스 구간 정확 부합') && i2.includes('8×400m 3:58/km') && JSON.stringify(ms) === '{"reps":8,"repM":400,"paceSec":238,"recovery":"조깅"}', { i1: i1.match(/본훈련[^\n]*/g), i2: i2.match(/본훈련[^\n]*/g), ms });
    await clearToast(page);
    await logRun('2026-12-22', 10, 50, async () => { await page.fill('#ms3MsPace', '3시58분'); });
    const badPaceToast = await toast(page);
    const kept22 = (await stored(page)).days['2026-12-22'].run.km;
    const v26a = [null, kept22 !== 9];
    await logRun('2026-12-26', 7, 40);
    const v26b = await page.evaluate(() => { const v = evaluateExcelVerdicts('2026-12-26', state.days['2026-12-26']); return [v.workout, !!v.workoutPartial]; });
    await logRun('2026-12-26', 12, 64);
    const v26c = await page.evaluate(() => evaluateExcelVerdicts('2026-12-26', state.days['2026-12-26']).workout);
    await page.evaluate(() => { onPickDate('2026-12-24'); switchTab('workout'); }); await wait(page);
    await page.click('#strengthChecksList button[onclick*="\'core\'"]'); await wait(page, 80);
    const v24 = await page.evaluate(() => { const v = evaluateExcelVerdicts('2026-12-24', state.days['2026-12-24']); return [v.workout, !!v.workoutPartial]; });
    await page.evaluate(() => { onPickDate('2026-12-26'); switchTab('today'); }); await wait(page);
    const c26 = (await cards(page))[2];
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    const tr = await page.$$eval('#excelResultWeeklyTbody tr', trs => trs.map(tr => [...tr.children].map(td => td.innerText.trim())[3]));
    check('M24', '러닝 처방일 운동 O = 계획 거리 70% 이상: LSD 16km에 7km → 부족, 12km(75%) → O · 근력만 한 MP날 → 부족 (카드·주간표 모두) · 잘못 적은 구간 페이스는 저장 거부', badPaceToast.includes('분:초') && v26a[1] === false && v26b[0] === 'bad' && v26b[1] && v26c === 'ok' && v24[0] === 'bad' && v24[1] && c26 === '운동:O' && tr[3] === '부족', { badPaceToast, v26a, v26b, v26c, v24, c26, tr });

    // AI 변경안 검사
    let body = null, mode = 'ok';
    const mk = obj => JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(obj) }] } }] });
    await page.evaluate(() => localStorage.setItem('lifeRhythm365_gemini_key_v1', 'K'));
    await page.route('https://generativelanguage.googleapis.com/**', async route => {
      body = JSON.parse(route.request().postData());
      if (mode === 'slow') { await new Promise(r => setTimeout(r, 1500)); return route.fulfill({ status: 200, body: '{}' }).catch(() => {}); }
      if (mode === 'cut') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"score":7' }] } }] }) });
      const adj = mode === 'gate'
        ? [{ date: '2027-02-21', newCategory: '이지/회복주', newKm: 8, reason: 'x' }, { date: '2027-02-17', newCategory: '이지/회복주', newKm: 6, reason: '피로' }]
        : [
          { date: '2026-12-20', newCategory: '이지/회복주', newKm: 8, newPace: '5:40/km', newProgram: '가볍게', reason: '피로' },
          { date: '2026-12-14', newCategory: '이지/회복주', newKm: 5, reason: '지난 날짜' },
          { date: '2026-12-22', newCategory: '수영', newKm: 5, reason: '크로스' },
          { date: '2026-12-23', newCategory: '장거리주(LSD/특화)', newKm: 60, reason: '과함' },
          { date: '2027-01-10', newCategory: '이지/회복주', newKm: 5, reason: '먼 날짜' },
          { date: '2026-12-20', newCategory: '휴식/회복', newKm: 0, reason: '중복' },
          { date: '2026-12-24', newCategory: '휴식/회복', newKm: 0, reason: '종아리' }
        ];
      return route.fulfill({ status: 200, contentType: 'application/json', body: mk({ score: 80, verdictBadge: '양호', tone: 'ok', summary: 's', loadAnalysis: 'l', recoveryProtocol: 'r', adjustments: adj }) });
    });
    await page.evaluate(() => { onPickDate('2026-12-19'); switchTab('workout'); }); await wait(page);
    await clearToast(page);
    await page.evaluate(() => ms3RequestGeminiCoaching()); await waitToast(page);
    const ai = (await stored(page)).days['2026-12-19'].aiCoaching;
    const sch = body.generationConfig.responseSchema;
    const rej = await T(page, '#ms3AiRejected');
    check('M25', 'AI 변경안 검사: 7건 중 2건만 승인 후보 (지난 날짜·목록에 없는 종류·거리 상한 초과·7일 밖·중복은 이유와 함께 제외) + 응답 스키마로 날짜·종류 제한', ai.adjustments.map(a => a.date).join() === '2026-12-20,2026-12-24' && ai.rejected.length === 5 && rej.includes('5건') && rej.includes('상한') && rej.includes('목록에 없음') && sch.properties.adjustments.items.properties.date.enum.join() === '2026-12-20,2026-12-21,2026-12-22,2026-12-23,2026-12-24,2026-12-25,2026-12-26' && sch.properties.adjustments.items.properties.newCategory.enum.length === 7 && body.generationConfig.maxOutputTokens > 0, { adj: ai.adjustments.map(a => a.date), rejected: ai.rejected, enum: sch.properties.adjustments.items.properties.date.enum });
    await page.evaluate(() => ms3ApplyCheckedAdjustments()); await wait(page, 80);
    const ov = (await stored(page)).marathonOverrides;
    check('M26', '승인한 변경만 계획에 반영 (12/20 이지 8km · 12/24 휴식)', ov['2026-12-20']?.km === 8 && ov['2026-12-24']?.cat === '휴식/회복' && Object.keys(ov).length === 2, ov);
    mode = 'gate';
    await page.evaluate(() => { onPickDate('2027-02-15'); }); await wait(page);
    await clearToast(page);
    await page.evaluate(() => ms3RequestGeminiCoaching()); await waitToast(page);
    const aiG = (await stored(page)).days['2027-02-15'].aiCoaching;
    check('M27', 'Gate 1(2/21)은 AI가 바꿀 수 없음 (스키마 날짜 목록에서도 빠짐)', aiG.adjustments.map(a => a.date).join() === '2027-02-17' && aiG.rejected[0].reason.includes('Gate') && !body.generationConfig.responseSchema.properties.adjustments.items.properties.date.enum.includes('2027-02-21'), { adj: aiG.adjustments, rej: aiG.rejected });
    mode = 'cut';
    await clearToast(page);
    await page.evaluate(() => ms3RequestGeminiCoaching());
    const tCut = await waitToast(page);
    mode = 'slow';
    await page.evaluate(() => { window.MS3_AI_TIMEOUT_MS = 300; });
    await clearToast(page);
    await page.evaluate(() => ms3RequestGeminiCoaching());
    const tSlow = await waitToast(page, 4000);
    const btn = await page.evaluate(() => [document.getElementById('ms3BtnRunAiCoach').disabled, document.getElementById('ms3BtnRunAiCoach').textContent.trim()]);
    check('M28', '잘린 응답(MAX_TOKENS)·시간 초과는 이유를 알려 주고 버튼은 다시 눌 수 있게', tCut.includes('잘렸어요') && tSlow.includes('초 안에 오지 않았어요') && btn[0] === false && btn[1].startsWith('오늘 훈련 평가'), { tCut, tSlow, btn });
  });

  // ===== M-F. Phase 3.1: 엑셀·CSV 가져오기 (다른 열 순서 · EUC-KR · 따옴표 · 데이터 설명자 xlsx) · 되돌리기 =====
  await scenario('M-F', async open => {
    const { page, o } = await open({ now: '2026-12-19T12:00:00+09:00', ignore: /엑셀\(\.xlsx\) 파일이 아니거나/ });
    const before22 = await page.evaluate(() => ms3PlanFor('2026-12-22'));
    await page.evaluate(() => ms3OpenApiModal()); await wait(page, 80);
    const setPlan = async (name, mime) => {
      await clearToast(page);
      await page.setInputFiles('#ms3ApiModal input[type=file]', { name, mimeType: mime, buffer: readFileSync(join(FIX, name)) });
      await waitToast(page, 8000); await page.evaluate(() => saveChain);
    };
    await setPlan('plan_euckr.csv', 'text/csv');
    const t1 = await toast(page);
    const dlg1 = o.dialogs[o.dialogs.length - 1] || '';
    const p = await page.evaluate(() => ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-26', '2026-12-27'].map(d => { const x = ms3PlanFor(d); return [x.code, x.cat, x.km, x.prog]; }));
    check('M29', 'CSV(EUC-KR · 열 순서 다름 · 따옴표 속 쉼표·"") 읽기: 5일 반영, 모르는 종류(수영)·같은 날짜 두 번째 줄은 건너뜀 · 적용 전 확인', dlg1.includes('5일') && dlg1.includes('읽지 못한 줄 2개') && dlg1.includes('훈련 구분 불명 1 · 같은 날짜 중복 1') && p[0][1] === '이지/회복주' && p[0][3] === '이지런 7km, 케이던스 180' && p[1][1] === '역치/템포주' && JSON.stringify(p[2]) === '["D-029","이지/회복주",6,"중복 날짜 줄"]' && p[3][0] === 'D-031' && p[3][1] === '장거리주(LSD/특화)' && p[3][2] === 18 && p[4][3] === '단식 중 회복주 "가볍게"' && t1.includes('5일'), { dlg1, p, t1 });
    await page.evaluate(() => ms3OpenApiModal()); await wait(page, 80);
    await setPlan('plan_stream.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const x = await page.evaluate(() => ['2026-12-22', '2026-12-23', '2026-12-25'].map(d => { const q = ms3PlanFor(d); return [q.cat, q.km, q.prog]; }));
    const prev = (await stored(page)).customMasterPlanPrev;
    check('M30', "xlsx(데이터 설명자 방식 · 공유/인라인 문자열 · 날짜 일련번호·'2026.12.25' 표기 · '일일' 시트 찾기) 읽기 + 바로 전 계획 보관", JSON.stringify(x) === JSON.stringify([['이지/회복주', 7.5, '엑셀 이지런 7.5km'], ['트랙 인터벌', 11, '엑셀 600m × 6'], ['휴식/회복', 0, '엑셀 휴식']]) && !!prev && Object.keys(prev.plan).length === 5, { x, prev: prev && Object.keys(prev.plan || {}) });
    await page.evaluate(() => ms3OpenApiModal()); await wait(page, 80);
    const btn1 = await T(page, '#ms3BtnRevertImport');
    await page.click('#ms3BtnRevertImport'); await wait(page, 120);
    const r1 = await page.evaluate(() => ms3PlanFor('2026-12-22').prog);
    const btn2 = await T(page, '#ms3BtnRevertImport');
    await page.click('#ms3BtnRevertImport'); await wait(page, 120);
    const r2 = await page.evaluate(() => ms3PlanFor('2026-12-22'));
    const st = await stored(page);
    check('M31', "'불러온 계획 되돌리기': 바로 전 CSV 계획 → 다시 누르면 내장 45주 플랜", btn1.includes('바로 전') && r1 === '이지런 7km, 케이던스 180' && btn2.includes('내장') && r2.prog === before22.prog && st.customMasterPlan === null, { btn1, r1, btn2, r2: r2.prog });
    await clearToast(page);
    await page.setInputFiles('#ms3ApiModal input[type=file]', { name: 'bad.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('not a zip file at all') });
    const tBad = await waitToast(page, 5000);
    check('M32', '엑셀이 아닌 파일은 이유를 알려 주고 계획은 그대로', tBad.includes('가져오기 실패') && (await stored(page)).customMasterPlan === null, tBad);
  });

  // ===== M-G. Phase 3.1: 아침 컨디션 · 통증 · 훈련 부하 · Gate 결과 =====
  await scenario('M-G', async open => {
    const { page } = await open({ now: '2026-12-19T07:30:00+09:00' });
    await page.evaluate(async () => {
      for (let i = 1; i <= 7; i++) { const d = ensureDayRecord(addDaysYmd('2026-12-19', -i)); d.condition = { rhr: 48, hrv: 70, painArea: '', painScore: i === 1 ? 4 : null }; }
      // 지난 3주: 주 4회 50분 RPE 5 (=250) · 최근 7일: 4회 60분 RPE 8 (=480)
      for (let i = 7; i < 28; i++) { if (i % 7 > 3) continue; const r = ensureDayRecord(addDaysYmd('2026-12-19', -i)).run; Object.assign(r, { logged: true, km: 10, durationSec: 3000, rpe: 5 }); }
      for (let i = 0; i < 7; i++) { if (i % 2) continue; const r = ensureDayRecord(addDaysYmd('2026-12-19', -i)).run; Object.assign(r, { logged: true, km: 12, durationSec: 3600, rpe: 8 }); }
      saveState(); renderAll(); await saveChain;
    });
    await page.evaluate(() => switchTab('today')); await wait(page);
    await page.fill('#ms3CondRhr', '55'); await page.locator('#ms3CondRhr').dispatchEvent('change'); await wait(page, 80);
    await page.fill('#ms3CondHrv', '60'); await page.locator('#ms3CondHrv').dispatchEvent('change'); await wait(page, 80);
    await page.selectOption('#ms3CondPain', '3'); await wait(page, 80);
    await page.fill('#ms3CondArea', '왼 아킬레스'); await page.locator('#ms3CondArea').dispatchEvent('change'); await wait(page, 80);
    const c = (await stored(page)).days['2026-12-19'].condition;
    const al = await page.$$eval('#ms3CondAlerts .ms3-alert', ds => ds.map(d => [d.dataset.alert, d.innerText]));
    const get = id => (al.find(a => a[0] === id) || ['', ''])[1];
    check('M33', '아침 심박 55(평균 48 +7) · HRV 60(평균 70 -14%) → LSD 날이라 이지런 권고, 통증 3점 이틀째 → 고강도·LSD 변경 권고', JSON.stringify(c) === '{"rhr":55,"hrv":60,"painArea":"왼 아킬레스","painScore":3}' && get('cond').includes('+7') && get('cond').includes('-14%') && get('cond').includes('이지런') && get('pain').includes('이틀째') && get('pain').includes('왼 아킬레스'), { c, al });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const load = [await T(page, '#ms3LoadAcute'), await T(page, '#ms3LoadWeekly'), await T(page, '#ms3LoadRatio'), await page.$$eval('#ms3LoadAlerts .ms3-alert', ds => ds.map(d => d.dataset.alert))];
    check('M34', '훈련 부하: 최근 7일 1920 · 4주 주평균 1230 → 1.56배 경고', load[0] === '1920' && load[1] === '1230' && load[2] === '1.56배' && load[3].includes('load'), load);
    await page.evaluate(() => { onPickDate('2026-12-30'); window.ms3SetCondition('painScore', ''); window.ms3SetCondition('rhr', ''); });
    await clearToast(page);
    await page.evaluate(() => window.ms3SetCondition('rhr', '250'));
    const noRec = await page.evaluate(() => !state.days['2026-12-30']);
    check('M35', '값을 바꾸지 않으면 기록을 만들지 않음 · 범위 밖 심박(250)은 거부', noRec && (await toast(page)).includes('30~120'), await toast(page));
    await page.evaluate(() => ms3OpenRoadmapModal()); await wait(page, 80);
    await page.fill('#ms3GateInp0', '1:37:10');
    await page.click('[data-gate="Gate 1"] button[onclick*="ms3SaveGateResult"]'); await wait(page, 120);
    const gTxt = await T(page, '[data-gate="Gate 1"]');
    await page.evaluate(() => { ms3CloseRoadmapModal(); onPickDate('2027-02-25'); switchTab('today'); }); await wait(page);
    const gAl = await page.$$eval('#ms3CondAlerts .ms3-alert', ds => ds.map(d => d.innerText));
    await page.evaluate(() => { onPickDate('2027-03-21'); switchTab('workout'); }); await wait(page);
    await page.fill('#runKmInput', '42.2'); await page.fill('#runMinInput', '198'); await page.fill('#runSecInput', '30');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120);
    const g2 = await page.$$eval('#ms3LoadCard .ms3-badge', bs => bs.map(b => b.innerText));
    check('M36', 'Gate 1 기록 1:37:10 → 기준 미달 + 춘계 3:25 하향 제안 (다음 Gate 전까지 알림) · Gate 2는 그날 러닝 기록(3:18:30)으로 자동 판정', gTxt.includes('1:37:10') && gTxt.includes('3:25') && gAl.some(t => t.includes('Gate 1') && t.includes('기준 미달')) && g2.includes('Gate 1 1:37:10') && g2.includes('Gate 2 3:18:30'), { gTxt: gTxt.slice(-80), gAl, g2 });
    let body = null;
    await page.evaluate(() => localStorage.setItem('lifeRhythm365_gemini_key_v1', 'K'));
    await page.route('https://generativelanguage.googleapis.com/**', route => { body = JSON.parse(route.request().postData()); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"score":70,"verdictBadge":"b","tone":"amber","summary":"s","loadAnalysis":"l","recoveryProtocol":"r","adjustments":[]}' }] } }] }) }); });
    await page.evaluate(() => { onPickDate('2026-12-19'); ms3RequestGeminiCoaching(); }); await waitToast(page);
    const u = JSON.parse(body.contents[0].parts[0].text);
    check('M37', 'AI 코칭에 아침 컨디션·4주 평균·훈련 부하·앱 경고·Gate 결과를 함께 보냄', u.morningCondition.rhr === 55 && u.morningCondition.rhr4wAvg === 48 && u.trainingLoad.ratio === 1.56 && u.appAlerts.length >= 3 && u.gateResults[0].result === '1:37:10' && u.gateResults[0].level === 'fail', { mc: u.morningCondition, tl: u.trainingLoad, alerts: u.appAlerts.length, g: u.gateResults[0] });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportExcelResultCSV())]);
    const lines = readFileSync(await dl.path(), 'utf8').replace(/^\uFEFF/, '').split('\r\n');
    const h = lines[0].split(','), r19 = lines.find(l => l.startsWith('2026-12-19')).split(',');
    const col = n => r19[h.indexOf(n)];
    const rt = await page.evaluate(() => { const s = normalizeState(JSON.parse(JSON.stringify(state)), { weekAnchor: '2026-12-14' }); return [s.days['2026-12-19'].condition.painArea, s.gateResults['Gate 1'].time]; });
    check('M38', 'CSV에 아침RHR·HRV·통증·훈련부하 열 · 백업/복원(정규화)해도 컨디션·Gate 기록 유지', col('아침RHR') === '55' && col('아침HRV') === '60' && col('통증') === '3 왼 아킬레스' && col('훈련부하(RPE×분)') === '480' && rt[0] === '왼 아킬레스' && rt[1] === '1:37:10', { rhr: col('아침RHR'), pain: col('통증'), load: col('훈련부하(RPE×분)'), rt });
  });

  // ===== S. Phase 2: 저장소 = IndexedDB (사진은 따로) =====
  await scenario('S-A', async open => {
    const v4obj = JSON.parse(readFileSync(join(FIX, 'phase1_v4_state.json'), 'utf8'));
    const v4str = JSON.stringify(v4obj);
    const rbState = JSON.parse(v4str); rbState.days = { '2026-12-07': v4obj.days['2026-12-07'] };
    const rbStr = JSON.stringify({ savedAt: '2026-12-11T01:00:00.000Z', state: rbState });
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00', seed: { lifeRhythm365_v4: v4str, lifeRhythm365_v4_before_restore: rbStr } });
    const notice = await T(page, '#appNoticeText');
    const st = await stored(page);
    check('S1', 'Phase 1 저장본 → IndexedDB로 옮기고 안내 (하루 기록 9일 · 사진 1장)', notice === '저장 방식을 IndexedDB로 바꿨어요 (하루 기록 9일 · 사진 1장). 이전 저장본(localStorage)은 지우지 않고 그대로 두었어요.', notice);
    const ref = st.days['2026-12-12'].meals.breakfast.photo;
    const info = await photoInfo(page, ref);
    check('S2', '기록 안의 사진(data:)은 사진 저장소로 옮기고 idb: 참조로', st.version === 5 && Object.keys(st.days).length === 9 && /^idb:p_/.test(ref) && !!info && info.type === 'image/jpeg' && info.w === 48 && info.h === 32 && st.days['2026-12-12'].meals.breakfast.text === '오트밀 + 계란' && !(await rawState(page)).includes('data:image'), { ref, info });
    const wk = st.weeks['2026-12-14'];
    check('S3', '하나뿐이던 주간 계획 · 수↔목 교체 → 이번 주(12/14) 계획으로', !!wk && wk.shopping.some(s => s.text === '닭가슴살 2kg') && wk.top3Work[0].done === true && wk.wedThuSwapped === true && !('weeklyPlan' in st) && !('wedThuSwapped' in st.settings) && Object.keys(st.weeks).join() === '2026-12-14', { weeks: Object.keys(st.weeks), swap: wk && wk.wedThuSwapped });
    const d10 = st.days['2026-12-10'];
    const v10 = await page.evaluate(() => evaluateExcelVerdicts('2026-12-10', state.days['2026-12-10']));
    check('S4', '지난 기록에 계획 정보 채움: 12/10(목) 목표 05:00 그대로, 운동 O 그대로', d10.planTargetWakeMin === 300 && d10.wakeTime === '05:20' && Array.isArray(d10.planLinks) && d10.planFasting === '14:10_0730' && v10.workout === 'ok' && v10.wake === 'ok', { planLinks: d10.planLinks, v10: [v10.wake, v10.workout] });
    const ls = await page.evaluate(() => ({ v4: localStorage.getItem('lifeRhythm365_v4'), rb: localStorage.getItem('lifeRhythm365_v4_before_restore'), flag: localStorage.getItem('lifeRhythm365_v5_moved_to_idb') }));
    const br = await kv(page, 'beforeRestore');
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    check('S5', '이전 저장본은 그대로 두고 옮김 표시만 · 복원 전 백업도 옮겨 와 되돌리기 가능', ls.v4 === v4str && ls.rb === rbStr && !!ls.flag && !!br && !!JSON.parse(br.json).days['2026-12-07'] && !(await page.locator('#btnUndoRestore').isDisabled()), { flag: ls.flag, br: !!br });
    await page.evaluate(() => { switchTab('today'); onPickDate('2026-12-12'); });
    const thumb = await thumbSrc(page);
    check('S6', '옮긴 사진이 오늘 탭에 보임', thumb === 'blob:', thumb);
    await page.reload(); await ready(page); await wait(page, 300);
    const st2 = await stored(page);
    check('S7', '다시 열면 IndexedDB에서 바로 읽음 (다시 옮기지 않음 · 안내 없음)', !(await page.locator('#appNotice').isVisible()) && JSON.stringify(st2.days) === JSON.stringify(st.days) && (await photoCount(page)) === 1, { notice: await page.locator('#appNotice').isVisible() });
    await page.evaluate(() => new Promise(r => { try { idb.close(); } catch (e) {} idb = null; const q = indexedDB.deleteDatabase('LifeRhythm365'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
    await page.reload(); await ready(page); await wait(page, 300);
    const n2 = await T(page, '#appNoticeText');
    const st3 = await stored(page);
    check('S7b', '브라우저가 IndexedDB를 비웠으면 남겨 둔 이전 저장본으로 다시 열고 알려 줌', n2.includes('옮기기 전에 남겨 둔 예전 저장본으로 다시 열었어요') && Object.keys(st3.days).length === 9 && (await photoCount(page)) === 1, n2);
  });

  let exportedText = '';
  await scenario('S-B', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00' });
    await page.evaluate(() => switchTab('monthly')); await wait(page, 300);
    const status = await T(page, '#storageStatusText');
    check('S8', '월간 탭에 저장 위치 표시 (IndexedDB)', status.startsWith('저장 위치: 이 기기 브라우저(IndexedDB) · 사진은 따로 저장'), status);
    await page.evaluate(() => switchTab('today')); await wait(page);
    const shot = await page.screenshot({ type: 'png' });   // 420×900 PNG = 큰 사진 대신
    const t1 = await uploadPhoto(page, 'breakfast', shot);
    let st = await stored(page);
    const refA = st.days['2026-12-14']?.meals.breakfast.photo || '';
    const infoA = await photoInfo(page, refA);
    const thumbA = await thumbSrc(page);
    check('S9', '사진 올리기: 긴 변 640px JPEG로 줄여 사진 저장소에, 기록에는 idb: 참조만', t1 === '식단 사진이 저장되었습니다.' && /^idb:p_/.test(refA) && !!infoA && infoA.type === 'image/jpeg' && Math.max(infoA.w, infoA.h) === 640 && infoA.date === '2026-12-14' && infoA.meal === 'breakfast' && thumbA === 'blob:' && !(await rawState(page)).includes('data:image'), { t1, refA, infoA, thumbA });
    await clearToast(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportJsonBackup())]);
    exportedText = readFileSync(await dl.path(), 'utf8');
    const exported = JSON.parse(exportedText);
    const idA = refA.slice(4);
    await waitToast(page);
    check('S10', 'JSON 백업에 사진도 함께 (photos 묶음 · version 5)', exported.version === 5 && typeof exported.photos?.[idA] === 'string' && exported.photos[idA].startsWith('data:image/jpeg;base64,') && exported.days['2026-12-14'].meals.breakfast.photo === refA && (await toast(page)).includes('사진 1장 포함'), { keys: Object.keys(exported.photos || {}), toast: await toast(page) });
    const tB = await uploadPhoto(page, 'lunch', readFileSync(join(ROOT, 'icons', 'icon-512.png')));
    const c2 = await photoCount(page);
    await page.click(`button[onclick="openMealPhotoModal('lunch')"]`); await wait(page, 80);
    await page.click('#btnDeleteMealPhoto'); await wait(page, 100);
    st = await stored(page);
    const c3 = await photoCount(page);
    check('S11', '사진 지우기: 기록에서 바로 빠지고, 사진 파일은 다음 실행 때 정리', tB === '식단 사진이 저장되었습니다.' && c2 === 2 && st.days['2026-12-14'].meals.lunch.photo === '' && c3 === 2, { c2, c3 });
    const noPhoto = JSON.parse(exportedText);
    noPhoto.photos = {};
    noPhoto.days = { '2026-12-01': { ...exported.days['2026-12-14'], meals: { breakfast: { text: '', photo: '' }, lunch: { text: '', photo: '' }, dinner: { text: '', photo: '' } } } };
    await page.evaluate(() => switchTab('monthly'));
    await importFile(page, 'nophoto.json', JSON.stringify(noPhoto));
    st = await stored(page);
    const br = await kv(page, 'beforeRestore');
    check('S12', '복원 전 자동 백업(IndexedDB)에 사진 참조도 그대로', Object.keys(st.days).join() === '2026-12-01' && !!br && JSON.parse(br.json).days['2026-12-14'].meals.breakfast.photo === refA, { days: Object.keys(st.days) });
    await page.clock.setFixedTime(new Date('2026-12-15T09:00:00+09:00'));
    await page.reload(); await ready(page);
    let cnt = -1;
    for (let i = 0; i < 40; i++) { cnt = await photoCount(page); if (cnt === 1) break; await wait(page, 100); }
    const left = await photoKeys(page);
    check('S13', '다음 실행 때 정리: 어디에도 안 쓰는 사진만 지움 (복원 전 백업이 쓰는 사진은 남김)', cnt === 1 && left[0] === idA, { cnt, left });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await clearToast(page);
    await page.click('#btnUndoRestore'); await waitToast(page);
    st = await stored(page);
    await page.evaluate(() => { switchTab('today'); onPickDate('2026-12-14'); });
    const thumb2 = await thumbSrc(page);
    check('S14', '복원 되돌리기 → 사진도 다시 보임', st.days['2026-12-14']?.meals.breakfast.photo === refA && thumb2 === 'blob:' && !(await kv(page, 'beforeRestore')), { thumb2 });
    await page.clock.setFixedTime(new Date('2026-12-16T09:00:00+09:00'));
    await page.reload(); await ready(page); await wait(page, 600);
    check('S15', '쓰는 사진은 다시 실행해도 그대로', (await photoCount(page)) === 1, await photoCount(page));
  });

  await scenario('S-C', async open => {
    const { page, o } = await open({ now: '2026-12-20T08:00:00+09:00' });
    await page.evaluate(() => switchTab('monthly'));
    await importFile(page, 'backup.json', exportedText);
    const st = await stored(page);
    const ref = st.days['2026-12-14']?.meals.breakfast.photo || '';
    await page.evaluate(() => { switchTab('today'); onPickDate('2026-12-14'); });
    const thumb = await thumbSrc(page);
    check('S16', '다른 기기(새 브라우저 프로필)로 복원: 사진까지 그대로', (o.dialogs[o.dialogs.length - 1] || '').includes('사진 1장') && /^idb:p_/.test(ref) && (await photoCount(page)) === 1 && thumb === 'blob:', { dialog: o.dialogs[o.dialogs.length - 1], thumb });
  });

  await scenario('S-D', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00', init: () => { try { Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true }); } catch (e) { /* 무시 */ } } });
    await page.evaluate(() => switchTab('monthly')); await wait(page, 300);
    const status = await T(page, '#storageStatusText');
    await page.evaluate(() => { switchTab('today'); onWakeTimeChange('05:10'); });
    const ls = await localState(page);
    check('S17', 'IndexedDB를 못 쓰는 환경: localStorage로 자동 전환 (Phase 1 방식)', status.includes('localStorage') && !!ls && ls.days['2026-12-14'].wakeTime === '05:10' && ls.version === 5, status);
    const t = await uploadPhoto(page, 'breakfast', readFileSync(join(ROOT, 'icons', 'icon-512.png')));
    const ph = (await localState(page)).days['2026-12-14'].meals.breakfast.photo;
    const dim = await page.evaluate(src => new Promise(r => { const i = new Image(); i.onload = () => r([i.width, i.height]); i.onerror = () => r([0, 0]); i.src = src; }), ph);
    check('S18', '이 환경에선 사진을 기록 안에 작은 썸네일(160px)로', t === '식단 사진 썸네일이 저장되었습니다.' && ph.startsWith('data:image/jpeg;base64,') && Math.max(...dim) === 160, { t, dim });
    const cur = await localState(page);
    const file = JSON.parse(JSON.stringify(cur)); file.days = { '2026-12-01': cur.days['2026-12-14'] };
    await page.evaluate(() => switchTab('monthly'));
    await importFile(page, 'x.json', JSON.stringify(file));
    const rb = await page.evaluate(() => JSON.parse(localStorage.getItem(RESTORE_BACKUP_KEY) || 'null'));
    const after = await localState(page);
    await clearToast(page);
    await page.click('#btnUndoRestore'); await waitToast(page);
    const undone = await localState(page);
    check('S19', 'localStorage 환경에서도 복원 전 자동 백업 · 되돌리기', Object.keys(after.days).join() === '2026-12-01' && !!rb && !!rb.state.days['2026-12-14'] && undone.days['2026-12-14'].wakeTime === '05:10' && !(await page.evaluate(() => localStorage.getItem(RESTORE_BACKUP_KEY))), { after: Object.keys(after.days) });
  });

  await scenario('S-E', async open => {
    const a = await open({ now: '2026-12-14T08:00:00+09:00' });
    const b = await open({ ctx: a.ctx, now: '2026-12-14T08:00:00+09:00' });
    await a.page.evaluate(() => onWakeTimeChange('05:25'));
    let v = '';
    for (let i = 0; i < 40; i++) { v = await b.page.inputValue('#wakeTimeInput'); if (v === '05:25') break; await wait(b.page, 100); }
    await b.page.evaluate(() => toggleFastingSuccess());
    let f = null;
    for (let i = 0; i < 40; i++) { f = await a.page.evaluate(() => state.days[TODAY_STR]?.fastingSuccess); if (f === true) break; await wait(a.page, 100); }
    const st = await stored(a.page);
    check('S20', '같은 기기에서 두 창(설치 앱 + 브라우저): 한 창에서 기록하면 다른 창도 바로 갱신, 서로 덮어쓰지 않음', v === '05:25' && f === true && st.days['2026-12-14'].wakeTime === '05:25' && st.days['2026-12-14'].fastingSuccess === true, { v, f });
  });

  // ===== S-F. Phase 1 앱에서 내보낸 JSON 백업을 Phase 2(다른 주소·새 기기)에서 복원 =====
  await scenario('S-F', async open => {
    const { page, o } = await open({ now: '2026-12-14T08:00:00+09:00' });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    await importFile(page, 'LifeRhythm365_Backup_2026-12-12.json', readFileSync(join(FIX, 'phase1_v4_state.json'), 'utf8'));   // Phase 1의 백업 = 저장본 그대로
    const st = await stored(page);
    const ref = st.days['2026-12-12']?.meals?.breakfast?.photo || '';
    const info = /^idb:/.test(ref) ? await photoInfo(page, ref) : null;
    const wk = st.weeks && st.weeks['2026-12-14'];
    const d10 = st.days['2026-12-10'] || {};
    check('S21', 'Phase 1 JSON 백업 복원: 하루 기록 9일 · 사진은 사진 저장소로(idb:) · 주간 계획은 이번 주(12/14)로 · 지난 기록 그대로',
      st.version === 5 && Object.keys(st.days).length === 9 && !!info && !!wk && wk.shopping.some(x => x.text === '닭가슴살 2kg') && wk.wedThuSwapped === true && d10.wakeTime === '05:20' && d10.workoutDone === true && d10.planTargetWakeMin === 300,
      { days: Object.keys(st.days).length, ref, info, wk, d10: { wake: d10.wakeTime, workout: d10.workoutDone, target: d10.planTargetWakeMin }, toast: await toast(page) });
    await page.evaluate(() => { switchTab('today'); onPickDate('2026-12-12'); }); await wait(page);
    const thumb = await thumbSrc(page);
    check('S22', '복원한 Phase 1 사진이 오늘 탭에 보임 (복원 확인 창에도 사진 1장 표시)', thumb === 'blob:' && /사진 1장/.test(o.dialogs[o.dialogs.length - 1] || ''), { thumb, dialog: o.dialogs[o.dialogs.length - 1] });

    // Phase 1의 '복원 전 백업'(사진이 기록 안에 있음)을 옮겨 온 뒤 '직전 복원 되돌리기' → 사진도 사진 저장소로
    const v4 = JSON.parse(readFileSync(join(FIX, 'phase1_v4_state.json'), 'utf8'));
    const cur = JSON.parse(JSON.stringify(v4)); delete cur.days['2026-12-12'];   // 지금 저장본엔 사진 있는 날(12/12)이 없음
    const b = await open({ now: '2026-12-14T08:00:00+09:00', seed: { lifeRhythm365_v4: JSON.stringify(cur), lifeRhythm365_v4_before_restore: JSON.stringify({ savedAt: '2026-12-11T01:00:00.000Z', state: v4 }) } });
    const n0 = await photoCount(b.page);
    await b.page.evaluate(() => switchTab('monthly')); await wait(b.page);
    await clearToast(b.page);
    await b.page.click('#btnUndoRestore'); await waitToast(b.page);
    const st2 = await stored(b.page);
    const ref2 = st2.days['2026-12-12']?.meals?.breakfast?.photo || '';
    const n1 = await photoCount(b.page);
    await b.page.evaluate(() => { switchTab('today'); onPickDate('2026-12-12'); }); await wait(b.page);
    const thumb2 = await thumbSrc(b.page);
    check('S23', "Phase 1에서 옮겨 온 '복원 전 백업'으로 되돌리기: 사진도 사진 저장소(idb:)로 옮기고 화면에 보임", n0 === 0 && /^idb:p_/.test(ref2) && n1 === 1 && thumb2 === 'blob:', { n0, n1, ref2: ref2.slice(0, 24), thumb2, toast: await toast(b.page) });
  });

  // ===== X. Phase 2: 오프라인 실행 · 설치 =====
  await scenario('X', async open => {
    const { page, o } = await open({ now: '2026-12-14T08:00:00+09:00' });
    const man = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      const res = await fetch(link.href);
      const json = await res.json();
      const icons = [];
      for (const ic of json.icons) {
        const r = await fetch(new URL(ic.src, link.href));
        const dv = new DataView(await r.arrayBuffer());
        icons.push({ src: ic.src, sizes: ic.sizes, purpose: ic.purpose, ok: r.ok, type: r.headers.get('content-type'), w: dv.getUint32(16), h: dv.getUint32(20) });
      }
      return { json, icons };
    });
    const iconsOk = man.icons.length === 3 && man.icons.every(i => i.ok && i.type === 'image/png' && i.sizes === `${i.w}x${i.h}`) && man.icons.some(i => i.purpose === 'maskable');
    check('X1', '설치 정보(매니페스트) + 아이콘 3종(192·512·maskable) 실제 파일', man.json.short_name === 'LifeRhythm365' && man.json.start_url === './index.html' && man.json.display === 'standalone' && man.json.lang === 'ko' && iconsOk, man.icons);
    const head = await page.evaluate(async () => {
      const apple = document.querySelector('link[rel="apple-touch-icon"]');
      const r = apple ? await fetch(apple.href) : null;
      const l = document.querySelector('link[rel="stylesheet"][href*="pretendard"]');
      return { apple: r ? r.ok && r.headers.get('content-type') : null, theme: document.querySelector('meta[name="theme-color"]')?.content, pret: l ? { media: l.media, co: l.crossOrigin } : null };
    });
    check('X2', 'iOS 홈 화면 아이콘 · 테마 색 · 글꼴은 화면을 막지 않고 뒤늦게 적용', head.apple === 'image/png' && head.theme === '#1B2A4A' && !!head.pret && head.pret.media === 'all' && head.pret.co === 'anonymous', head);
    const hosts = [...new Set(o.requests.map(u => new URL(u).host))];
    const css = await page.evaluate(() => {
      const navy = document.querySelector('.bg-navy');
      const sh = document.querySelector('.shadow-xs');
      const tw = document.getElementById('tailwind-css');
      return { navy: navy && getComputedStyle(navy).backgroundColor, shadow: sh && getComputedStyle(sh).boxShadow, twLen: tw ? tw.textContent.length : 0 };
    });
    check('X3', 'Tailwind CDN 없이 미리 빌드한 CSS (밖으로 나가는 요청은 글꼴뿐)', hosts.every(h => h === new URL(BASE).host || h === 'cdn.jsdelivr.net') && !o.requests.some(u => u.includes('tailwindcss')) && css.navy === 'rgb(27, 42, 74)' && !!css.shadow && css.shadow !== 'none' && css.twLen > 20000, { hosts, css });
  });

  await scenario('X-SW', async open => {
    const srv2 = await startServer();
    try {
      const { page, o } = await open({ base: srv2.base, sw: true, now: '2026-12-14T08:00:00+09:00' });
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.reload(); await ready(page); await wait(page, 300);
      const ctl = await page.evaluate(() => !!navigator.serviceWorker.controller);
      const cached = await page.evaluate(async () => {
        const out = {};
        for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname).sort();
        return out;
      });
      check('X4', '서비스 워커 설치 → 앱 파일(화면·아이콘·매니페스트)을 기기에 보관', ctl && JSON.stringify(cached['lr365-app-4.0.0']) === JSON.stringify(['/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/index.html', '/manifest.webmanifest']), { ctl, cached });
      await page.evaluate(() => onWakeTimeChange('05:12'));
      await page.evaluate(() => saveChain);
      await srv2.stop();
      o.ignore = /Failed to load resource|ERR_CONNECTION_REFUSED|ERR_FAILED|ServiceWorker|sw\.js|fetching the script/i;   // 서버를 끈 뒤 생기는 네트워크 오류는 정상
      await page.reload(); await ready(page); await wait(page, 300);
      const off = [await page.inputValue('#wakeTimeInput'), await page.evaluate(() => !!navigator.serviceWorker.controller), await page.evaluate(() => getComputedStyle(document.querySelector('.bg-navy')).backgroundColor)];
      const iconOff = await page.evaluate(async () => { try { return (await fetch('./icons/icon-192.png')).ok; } catch (e) { return false; } });
      check('X5', '서버(인터넷)가 끊겨도 앱이 열리고 기록·화면 그대로', off[0] === '05:12' && off[1] && off[2] === 'rgb(27, 42, 74)' && iconOff, { off, iconOff });
    } finally {
      await srv2.stop().catch(() => {});
    }
  });

  // ===== Y. Phase 2: 접근성 · 문구 · 다크 모드 차트 =====
  await scenario('Y', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00' });
    const vp = await page.$eval('meta[name="viewport"]', m => m.content);
    check('Y1', '화면 확대 허용 (user-scalable=no 없음)', !/user-scalable|maximum-scale/.test(vp), vp);
    const src = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const tinyCls = (src.match(/text-\[(\d+(?:\.\d+)?)px\]/g) || []).filter(c => parseFloat(c.match(/[\d.]+/)[0]) < 11);
    const small = [], unnamed = [], unlabeled = [];
    const audit = scope => page.evaluate(sc => {
      const root = document.querySelector(sc) || document.body;
      const vis = el => el.getClientRects().length > 0;
      const tiny = [...root.querySelectorAll('*')].filter(el => !el.closest('svg') && vis(el) && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 11).map(el => el.tagName + ':' + el.textContent.trim().slice(0, 20));
      const noName = [...root.querySelectorAll('button, [role="checkbox"], a[href]')].filter(b => vis(b) && !((b.getAttribute('aria-label') || b.innerText || b.title || (b.querySelector('img[alt]') || {}).alt || '').trim())).map(b => b.outerHTML.slice(0, 90));
      const noLabel = [...root.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(el => (vis(el) || el.type === 'file') && !(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.placeholder || el.title || el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)))).map(el => el.outerHTML.slice(0, 90));
      return { tiny, noName, noLabel };
    }, scope);
    for (const t of ['today', 'timetable', 'workout', 'monthly']) {
      await page.evaluate(x => switchTab(x), t); await wait(page, 100);
      const r = await audit('body');
      small.push(...r.tiny.map(x => t + ' ' + x)); unnamed.push(...r.noName.map(x => t + ' ' + x)); unlabeled.push(...r.noLabel.map(x => t + ' ' + x));
    }
    await page.evaluate(() => { switchTab('timetable'); openPlanEditor(); }); await wait(page, 100);
    const pr = await audit('#planEditorModal');
    small.push(...pr.tiny); unnamed.push(...pr.noName); unlabeled.push(...pr.noLabel);
    await page.keyboard.press('Escape');
    check('Y2', '11px보다 작은 글자 없음 (9~10px 정리)', tinyCls.length === 0 && small.length === 0, { tinyCls, small: small.slice(0, 8) });
    check('Y3', '보이는 버튼·입력칸 모두 이름이 있음 (화면 읽기 프로그램용)', unnamed.length === 0 && unlabeled.length === 0, { unnamed: unnamed.slice(0, 8), unlabeled: unlabeled.slice(0, 8) });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const wt = await page.evaluate(() => document.getElementById('tab-workout').innerText);
    check('Y4', "운동 탭 '금주'(이번 주) → '이번 주'로", wt.includes('이번 주 누적 주행거리') && wt.includes('이번 주 평균 페이스') && !/금주 (누적|평균)/.test(wt), wt.match(/(이번 주|금주)[^\n]{0,12}/g));
    await page.evaluate(() => { switchTab('timetable'); if (!state.settings.coachOpen) toggleCoachAccordion(); }); await wait(page, 80);
    const coach = await T(page, '#coachAccordionBody');
    check('Y5', '코칭 문구: 5월 기록 사실대로 (04:00은 하루만 · 명상 효과는 기록 후 확인)', coach.includes('04:00 목표는 하루(04:30') && coach.includes('2주쯤 기록한 뒤') && !coach.includes('해결했습니다'), coach.slice(0, 160));
    await page.evaluate(() => { if (!state.settings.darkMode) toggleTheme(); switchTab('workout'); }); await wait(page, 80);
    await page.fill('#runKmInput', '10'); await page.fill('#runMinInput', '55');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100);
    const runFills = await page.$$eval('#tab-workout svg rect', rs => rs.map(r => r.getAttribute('fill')));
    await page.evaluate(() => { switchTab('monthly'); shiftMonth(-1); }); await wait(page, 80);
    await page.fill('#astSafe', '4000'); await wait(page, 80);
    await page.evaluate(() => shiftMonth(1)); await wait(page, 80);
    await page.fill('#astSafe', '5000'); await wait(page, 80);
    const nwFills = await page.$$eval('#svgNetWorthTrend text', ts => ts.map(t => t.getAttribute('fill')));
    const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    check('Y6', '다크 모드 차트 색 (선택한 날 막대 #38BDF8 · 자산 값 #CBD5E1)', dark && runFills.includes('#38BDF8') && nwFills.includes('#CBD5E1'), { dark, runFills: [...new Set(runFills)], nwFills: [...new Set(nwFills)] });
    await page.evaluate(() => { toggleTheme(); switchTab('timetable'); goToday(); }); await wait(page, 80);
    await page.locator('#dailyTimelineList [role="checkbox"]').nth(2).focus();
    await page.keyboard.press('Enter'); await wait(page, 80);
    const ac = await page.locator('#dailyTimelineList [role="checkbox"]').nth(2).getAttribute('aria-checked');
    check('Y7', '시간표 칸: 키보드(Enter)로도 체크', ac === 'true', ac);
    await page.locator('#excelResultWeeklyTbody tr').nth(1).focus();
    await page.keyboard.press('Enter'); await wait(page, 80);
    check('Y8', '주간 트래커 줄: 키보드(Enter)로 그날 기록 열기', (await page.evaluate(() => selectedDate)) === '2026-12-15', await page.evaluate(() => selectedDate));
    const tag = `"O'Reilly" 책 읽기`;
    await page.evaluate(() => { goToday(); switchTab('today'); openCustomTagModal(); });
    await page.fill('#customTagInp', tag);
    await page.evaluate(() => confirmCustomTag()); await wait(page, 80);
    await page.locator('button[onclick^="selectCompetencyTag("]').first().click(); await wait(page, 60);
    await page.locator('button[onclick^="selectCompetencyTag("]', { hasText: "O'Reilly" }).click(); await wait(page, 60);
    check('Y9', "따옴표가 든 역량 태그도 눌러서 선택 (태그 번호로 처리)", (await stored(page)).days['2026-12-14'].competencyTag === tag, (await stored(page)).days['2026-12-14'].competencyTag);
  });

  await scenario('Y-iOS', async open => {
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00', device: devices['iPhone 13'] });
    const vp = await page.$eval('meta[name="viewport"]', m => m.content);
    check('Y10', 'iPhone에서만 입력칸 자동 확대 방지(maximum-scale=1, iOS는 손가락 확대는 그대로 허용)', vp.includes('maximum-scale=1.0') && !vp.includes('user-scalable'), vp);
  });

  // ===== R. 좁은 화면(320·360px): 화면 밖으로 넘치는 요소 없음 · 주간 격자는 옆으로 밀어서 봄 =====
  await scenario('R', async open => {
    const overflowAudit = p => p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const inScroller = el => { for (let q = el.parentElement; q; q = q.parentElement) if (/(auto|scroll)/.test(getComputedStyle(q).overflowX)) return true; return false; };
      const out = [];
      document.querySelectorAll('#appRoot *, #planEditorModal *').forEach(el => {
        if (!el.getClientRects().length || getComputedStyle(el).position === 'absolute' && el.offsetWidth <= 1) return;   // sr-only
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > vw + 0.5 || r.left < -0.5) && !inScroller(el)) out.push(`${el.tagName}#${el.id} "${(el.innerText || el.placeholder || '').trim().slice(0, 16)}" ${Math.round(r.left)}~${Math.round(r.right)}`);
      });
      return { doc: document.documentElement.scrollWidth > vw, out };
    });
    const h = (p, sel) => p.evaluate(s => { const el = document.querySelector(s); return el && el.getClientRects().length ? Math.round(el.getBoundingClientRect().height) : 0; }, sel);
    const over = [], lines = {};
    let matrix = null;
    for (const width of [320, 360]) {
      const { page } = await open({ now: '2026-12-17T07:40:00+09:00', device: { viewport: { width, height: 800 } } });
      await page.evaluate(() => { onWakeTimeChange('05:05'); addReadPages(20); toggleFastingSuccess(); });   // 배지가 "3/5 달성 · 미기록 1"처럼 길어지게
      await wait(page, 100);
      const add = (where, a) => { if (a.doc) over.push(`${width} ${where}: 문서 전체가 가로로 넘침`); over.push(...a.out.map(x => `${width} ${where}: ${x}`)); };
      for (const t of ['today', 'timetable', 'workout', 'monthly']) {
        await page.evaluate(x => switchTab(x), t); await wait(page, 100);
        add(t, await overflowAudit(page));
      }
      await page.evaluate(() => { switchTab('timetable'); openPlanEditor(); }); await wait(page, 100);
      add('계획 편집', await overflowAudit(page));
      await page.keyboard.press('Escape'); await wait(page, 80);
      await page.evaluate(() => switchTab('today')); await wait(page, 80);
      lines[width] = { badge: await h(page, '#verdictScoreBadge'), title: await h(page, '#appHeader h1'), chip: await h(page, '#headerModeChip'), sobriety: await h(page, '#headerSobrietyBadge'), badgeText: await T(page, '#verdictScoreBadge') };
      if (width === 360) {
        await page.evaluate(() => switchTab('timetable'));
        await page.click('#btnViewMatrix'); await wait(page, 150);
        const m = { hintStart: await page.locator('#matrixScrollHint').isVisible() };
        await page.evaluate(() => { document.getElementById('weeklyMatrixScroll').scrollLeft = 80; }); await wait(page, 150);
        Object.assign(m, await page.evaluate(() => {
          const sc = document.getElementById('weeklyMatrixScroll');
          const td = document.querySelector('#weeklyMatrixTbody td');
          return { scrolled: sc.scrollLeft, timeColShift: Math.round(td.getBoundingClientRect().left - sc.getBoundingClientRect().left) };
        }));
        await page.evaluate(() => { const sc = document.getElementById('weeklyMatrixScroll'); sc.scrollLeft = sc.scrollWidth; }); await wait(page, 150);
        m.hintEnd = await page.locator('#matrixScrollHint').isVisible();
        matrix = m;
      }
    }
    const { page: wide } = await open({ now: '2026-12-17T07:40:00+09:00', device: { viewport: { width: 480, height: 800 } } });
    await wide.evaluate(() => switchTab('timetable'));
    await wide.click('#btnViewMatrix'); await wait(wide, 150);
    matrix.wide = await wide.evaluate(() => { const sc = document.getElementById('weeklyMatrixScroll'); return { fits: sc.scrollWidth <= sc.clientWidth + 1, hint: !document.getElementById('matrixScrollHint').classList.contains('hidden') }; });
    check('R1', '320·360px 화면: 모든 탭과 계획 편집 창에서 화면 밖으로 넘치는 요소 없음', over.length === 0, over.slice(0, 10));
    const one = l => l.badge > 0 && l.badge <= 30 && l.title <= 20 && l.sobriety <= 20;
    check('R2', '좁은 화면에서도 판정 배지·헤더 제목·금주 배지가 한 줄 (320px에선 모드 칩 숨김)', one(lines[320]) && one(lines[360]) && lines[360].chip > 0 && lines[360].chip <= 24 && lines[320].chip === 0 && /미기록/.test(lines[360].badgeText), lines);
    check('R3', "주간 격자: 좁으면 '옆으로 밀면 주말까지' 안내 + 시각 열 고정, 끝까지 밀면 안내 숨김 · 480px에선 한 화면에 다 보임",
      matrix.hintStart && matrix.scrolled > 0 && Math.abs(matrix.timeColShift) <= 1 && !matrix.hintEnd && matrix.wide.fits && !matrix.wide.hint, matrix);
  });


  /* ================= Phase 4: 단순 UI · 서재 · 인사이트 · 생활 패턴 ================= */
  await scenario('P4-A', async open => {
    const { page } = await open({ now: '2026-12-20T08:00:00+09:00', panelsDefault: true });
    const a1 = await page.evaluate(() => ({
      pillsHidden: document.getElementById('pillOptMode').parentElement.classList.contains('hidden'),
      badge: document.getElementById('v6ModeBadge')?.textContent,
      acc: ['run', 'diet', 'mind', 'library'].map(k => !!document.getElementById(`v6Acc-${k}`) && document.getElementById(`v6Body-${k}`).classList.contains('is-closed')),
      sums: ['run', 'diet', 'mind', 'library'].map(k => document.getElementById(`v6Sum-${k}`).textContent.trim()),
      verdictVisible: !!document.getElementById('excelSixVerdictGrid').offsetParent,
      height: document.documentElement.scrollHeight
    }));
    check('P4-A1', '오늘 탭: 원본(04:00) 버튼 숨김 · 6대 판정은 그대로 · 나머지 4개는 접힌 섹션 + 요약 칩', a1.pillsHidden && a1.badge === '05:00 최적화 루틴' && a1.acc.every(Boolean) && a1.sums.every(s => s.length > 0) && a1.verdictVisible, a1);
    const before = await rawState(page);
    await page.click('#v6Acc-diet > .v6-acc-btn'); await wait(page, 80);
    const a2 = await page.evaluate(() => [document.getElementById('v6Body-diet').classList.contains('is-closed'), JSON.parse(localStorage.getItem('lifeRhythm365_ui_panels_v1')).diet, !!document.getElementById('fastingPresetSelect').offsetParent]);
    const after = await rawState(page);
    await page.reload(); await ready(page); await wait(page, 100);
    const a2b = await page.evaluate(() => !document.getElementById('v6Body-diet').classList.contains('is-closed'));
    check('P4-A2', '섹션 열기 → 이 기기 화면 설정에만 저장 (기록 데이터는 안 바뀜) · 새로고침해도 유지', a2[0] === false && a2[1] === true && a2[2] && before === after && !JSON.parse(after).todayPanels && a2b, { a2, same: before === after, a2b });
    await page.evaluate(() => switchTab('timetable')); await wait(page);
    const a3 = await page.evaluate(() => ({ closed: document.getElementById('v6Body-weekplan').classList.contains('is-closed'), sum: document.getElementById('v6Sum-weekplan').textContent, tableVisible: !!document.getElementById('excelResultWeeklyTbody').offsetParent, timeline: !!document.getElementById('dailyTimelineList').offsetParent, modeBtnsHidden: document.getElementById('btnModeOriginal').parentElement.classList.contains('hidden') }));
    check('P4-A3', '시간표 탭: 가족·Top3·장보기는 한 섹션으로 접힘(요약 칩) · 타임라인과 주간 기록표는 바로 보임 · 원본안 버튼 숨김', a3.closed && /가족 .* · Top3 \d\/\d/.test(a3.sum) && a3.tableVisible && a3.timeline && a3.modeBtnsHidden, a3);
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const a4 = await page.evaluate(() => Object.fromEntries(['wksum', 'log', 'load', 'coach', 'strength'].map(k => [k, document.getElementById(`v6Body-${k}`) ? !document.getElementById(`v6Body-${k}`).classList.contains('is-closed') : 'missing']).concat([['presc', !!document.getElementById('ms3DailyPrescriptionCard').offsetParent], ['week7', !!document.getElementById('ms3Weekly7Grid').offsetParent], ['chart', !!document.getElementById('svgWeeklyRunChart').offsetParent], ['logSum', document.getElementById('v6Sum-log').textContent]])));
    check('P4-A4', '운동 탭: 처방·주간 7일·추이 차트는 바로 보임 · 기록 입력만 펼침 · 부하/코칭/근력/주간누적은 접힘', a4.log === true && a4.wksum === false && a4.load === false && a4.coach === false && a4.strength === false && a4.presc && a4.week7 && a4.chart && a4.logSum === '미기록', a4);
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const a5 = await page.evaluate(() => Object.fromEntries(['pattern', 'daily', 'cash', 'nw', 'backup'].map(k => [k, document.getElementById(`v6Body-${k}`) ? !document.getElementById(`v6Body-${k}`).classList.contains('is-closed') : 'missing']).concat([['analytics', !!document.getElementById('analyticsDaysLogged').offsetParent]])));
    check('P4-A5', '월간 탭: 습관 통계·생활 패턴은 펼침 · 일별 기록표/현금흐름/순자산/백업은 접힘', a5.pattern === true && a5.daily === false && a5.cash === false && a5.nw === false && a5.backup === false && a5.analytics, a5);
    await page.evaluate(() => window.p4ToggleAll()); await wait(page, 80);
    const allOpen = await page.evaluate(() => [...document.querySelectorAll('.v6-acc-body')].every(b => !b.classList.contains('is-closed')));
    await page.evaluate(() => window.p4ToggleAll()); await wait(page, 80);
    const backDef = await page.evaluate(() => document.getElementById('v6Body-daily').classList.contains('is-closed') && !document.getElementById('v6Body-pattern').classList.contains('is-closed'));
    check('P4-A6', "'모든 섹션 펼치기/접기' → 전부 펼침, 다시 누르면 기본 보기", allOpen && backDef, { allOpen, backDef });
    const over = [];
    for (const w of [360, 320]) {
      await page.setViewportSize({ width: w, height: 800 });
      for (const t of ['today', 'timetable', 'workout', 'monthly']) {
        await page.evaluate(x => switchTab(x), t); await wait(page, 80);
        const sw = await page.evaluate(() => document.documentElement.scrollWidth);
        if (sw > w) over.push(`${w} ${t} ${sw}`);
      }
    }
    check('P4-A7', '기본(접힌) 보기 320·360px: 가로 넘침 없음', over.length === 0, over);
  });

  await scenario('P4-B', async open => {
    const { page, o } = await open({ now: '2026-12-20T08:00:00+09:00' });
    const b1 = await page.evaluate(() => ({ n: state.readBooks.length, first: state.readBooks[0].title, seeds: state.readBooks.filter(b => b.seedId).length, chip: document.getElementById('v6Sum-library').textContent }));
    check('P4-B1', '처음 열면 완독 41권 시드 (최근 완독순) + 요약 칩', b1.n === 41 && b1.seeds === 41 && b1.first === '동물농장' && b1.chip.includes('41권'), b1);
    await page.click('button[onclick="window.v6ToggleAddBookForm()"]');
    await page.fill('#v6NewBookDate', '2026-12-19');
    await page.fill('#v6NewBookTitle', '테스트 책');
    await page.fill('#v6NewBookAuthor', '홍길동');
    await page.selectOption('#v6NewBookCat', '과학·기술');
    await page.fill('#v6NewBookReview', '한 줄 통찰');
    await page.click('button[onclick="window.v6SaveNewReadBook()"]'); await wait(page, 100);
    const s2 = await stored(page);
    check('P4-B2', '읽은 책 추가 → 맨 위(최근) · 저장됨', s2.readBooks.length === 42 && s2.readBooks[0].title === '테스트 책' && s2.readBooks[0].category === '과학·기술' && s2.readBooks[0].review === '한 줄 통찰', s2.readBooks[0]);
    await page.click('button[onclick="window.v6ToggleAddBookForm()"]');
    await page.fill('#v6NewBookTitle', '사 피 엔 스');
    o.dialogMode = 'dismiss';
    await page.click('button[onclick="window.v6SaveNewReadBook()"]'); await wait(page, 100);
    o.dialogMode = 'accept';
    const n3 = (await stored(page)).readBooks.length;
    check('P4-B3', '이미 있는 책(띄어쓰기 무시)이면 한 번 더 확인 · 취소하면 추가 안 함', n3 === 42 && o.dialogs.some(m => m.includes('이미 서재에')), { n3, dialogs: o.dialogs });
    await page.click('button[onclick="window.v6ToggleAddBookForm()"]');
    await page.click('button[onclick="window.v6DeleteReadBook(\'rb_41\')"]'); await wait(page, 100);
    await page.reload(); await ready(page); await wait(page, 100);
    const s4 = await stored(page);
    check('P4-B4', '시드 책을 지우면 새로고침해도 다시 안 생김', !s4.readBooks.some(b => b.seedId === 'rb_41') && s4.deletedSeedBookIds.includes('rb_41') && s4.readBooks.length === 41, { n: s4.readBooks.length, del: s4.deletedSeedBookIds });
    await page.click('button[onclick="window.v6EditBookReview(\'rb_40\')"]'); await wait(page, 60);
    await page.fill('#v6RevInp-rb_40', '행복은 활동이다');
    await page.click('button[onclick="window.v6SaveBookReview(\'rb_40\')"]'); await wait(page, 100);
    const r5 = (await stored(page)).readBooks.find(b => b.id === 'rb_40').review;
    check('P4-B5', '독후감 쓰기 → 저장', r5 === '행복은 활동이다', r5);
    const act = await page.evaluate(() => { const b = getActiveBook(); return { id: b.id, title: b.title }; });
    await page.click('#v6BtnFinishBook'); await wait(page, 100);
    const pre = await page.evaluate(() => [document.getElementById('v6NewBookTitle').value, !document.getElementById('v6AddBookBox').classList.contains('hidden')]);
    await page.fill('#v6NewBookAuthor', '제임스 클리어');
    await page.selectOption('#v6NewBookCat', '전략·역량');
    await page.click('button[onclick="window.v6SaveNewReadBook()"]'); await wait(page, 100);
    const s6 = await stored(page);
    const ab = s6.books.find(b => b.id === act.id);
    check('P4-B6', "'완독 → 서재': 현재 책 이름으로 추가 칸을 채워 열고, 저장하면 진행률 100%", pre[0] === act.title && pre[1] && s6.readBooks.some(b => b.title === act.title && b.author === '제임스 클리어' && b.date === '2026-12-20') && ab.currentPages === ab.totalPages, { pre, ab });
    const b7 = await page.evaluate(() => normalizeState({ ...JSON.parse(JSON.stringify(state)), readBooks: [{ id: "x');alert(1);//", title: 'T1', date: 'bad', category: '???' }, { id: 'dup', title: 'T2' }, { id: 'dup', title: 'T3' }] }).readBooks.filter(b => /^T\d$/.test(b.title)).map(b => [b.id, b.date, b.category]));
    check('P4-B7', '백업 파일의 이상한 책 id·날짜·분야는 안전한 값으로 (id 중복도 정리)', b7.length === 3 && b7.every(x => /^[\w-]+$/.test(x[0])) && new Set(b7.map(x => x[0])).size === 3 && b7.every(x => /^\d{4}-\d{2}-\d{2}$/.test(x[1])), b7);
    await page.evaluate(() => { state.readBooks.unshift({ id: 'rbf', seedId: '', date: '2026-12-20', title: '=HYPERLINK("x")', author: '', category: '철학·사상', review: '쉼표, "따옴표"' }); saveState(); });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.p4ExportLibraryCsv())]);
    const csv = readFileSync(await dl.path(), 'utf8');
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    check('P4-B8', '읽은 책 CSV: BOM · 머리줄 · 권수만큼 줄 · 수식처럼 보이는 제목은 막음 · 쉼표·따옴표 처리', csv.startsWith('\uFEFF') && lines[0] === '"완독일","제목","작가","분야","독후감"' && lines.length === 1 + 43 && csv.includes('"\'=HYPERLINK(""x"")"') && csv.includes('"쉼표, ""따옴표"""'), { n: lines.length, l0: lines[0], name: dl.suggestedFilename() });
  });

  await scenario('P4-C', async open => {
    const { page } = await open({ now: '2026-12-20T08:00:00+09:00' });
    // 지난(12/12) 원본안 23.5h 기록과 앞으로(12/26) 원본안 기록을 넣고 다시 열기
    await page.evaluate(async () => {
      const p = ensureDayRecord('2026-12-12'); stampPlan(p, '2026-12-12', 'original'); p.fastingSuccess = true;
      const f = ensureDayRecord('2026-12-26'); stampPlan(f, '2026-12-26', 'original');
      saveState(); await saveChain;
    });
    const pastBefore = await page.evaluate(() => { const r = state.days['2026-12-12']; return [r.planMode, r.planFasting, r.fastingPreset, r.planTargetWakeMin]; });
    await page.reload(); await ready(page); await wait(page, 150);
    const s = await stored(page);
    const p0 = s.days['2026-12-12'], f0 = s.days['2026-12-26'];
    check('P4-C1', '지난 기록(12/12 원본 23.5h)은 그대로 · 앞으로의 원본안 기록(12/26)만 최적화안으로 다시 고정', pastBefore[1] === '235h_1730' && p0.planMode === 'original' && p0.planFasting === '235h_1730' && p0.fastingPreset === '235h_1730' && f0.planMode === 'optimized' && f0.planFasting !== '235h_1730' && f0.fastingPreset !== '235h_1730', { pastBefore, past: [p0.planMode, p0.planFasting, p0.fastingPreset], fut: [f0.planMode, f0.planFasting, f0.fastingPreset] });
    await page.evaluate(() => onPickDate('2026-12-12')); await wait(page, 80);
    const optTxt = await page.evaluate(() => { const s = document.getElementById('fastingPresetSelect'); return [s.value, s.selectedOptions[0]?.textContent || '', [...s.options].filter(o => !o.hidden).map(o => o.value).includes('235h_1730')]; });
    await page.evaluate(() => onPickDate('2026-12-20')); await wait(page, 80);
    check('P4-C2', '지난 23.5h 기록을 열면 값이 그대로 보이고, 새로 고르는 목록에는 23.5h가 없음', optTxt[0] === '235h_1730' && optTxt[1].includes('23.5h') && optTxt[2] === false, optTxt);
  });

  await scenario('P4-D', async open => {
    const { page, o } = await open({ now: '2026-12-20T08:00:00+09:00', ignore: /daily-insight/ });
    // 12/6~12/19 14일: 짝수 날은 기상 O·단식 O·명상 O, 홀수 날은 늦잠·단식 X·명상 X, 12/15 음주 → 12/16 흔들림, 매일 10쪽
    await page.evaluate(async () => {
      for (let i = 0; i < 14; i++) {
        const d = addDaysYmd('2026-12-19', -i), good = i % 2 === 0;
        const r = ensureDayRecord(d);
        r.wakeTime = good ? '05:00' : '06:50'; r.fastingSuccess = good; r.meditationDone = good;
        r.sober = d !== '2026-12-15'; r.pagesReadToday = 10;
      }
      const b = getActiveBook(); b.currentPages = 100; b.totalPages = 300;
      saveState(); await saveChain; renderAll();
    });
    const st = await page.evaluate(() => window.p4PatternStats('2026-12-20', 56));
    check('P4-D1', '생활 패턴: 요일별 단식 달성률 = 매 요일 50% · 기상 O인 날이 다른 습관 달성률 더 높음 · 음주 다음 날 흔들림 1/1', st.recordedDays >= 14 && st.weekdayPct.fasting.every(p => p === 50) && st.keystone.wakeOk.pct > st.keystone.wakeBad.pct && st.drink.drinkDays === 1 && st.drink.nextDayShaken === 1, { days: st.recordedDays, fast: st.weekdayPct.fasting, ks: st.keystone, drink: st.drink });
    const pace = await page.evaluate(() => window.p4ReadingPace('2026-12-20'));
    check('P4-D2', '독서 속도: 최근 14일 하루 10쪽 · 남은 200쪽 → 완독 예상 1/9', pace.pagesPerDay14 === 10 && pace.left === 200 && pace.etaText === '1/9' && pace.readDays14 === 14, pace);
    const hub = await T(page, '#v6AiHubBody');
    check('P4-D3', '오늘의 인사이트(키 없음): 기록 통계로 제안 · 책 완독 예상 포함 · 빈 『』 없음', hub.includes('1/9') && !hub.includes('『』') && (await T(page, '#v6AiSourceChip')) === '기록 통계', hub.slice(0, 160));
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const m = await page.evaluate(() => ({ pat: document.getElementById('p4PatternBody').innerText, rows: document.querySelectorAll('#p4DailyTbody tr').length, sum: document.getElementById('v6Sum-daily').textContent, decDays: Object.keys(state.days).filter(d => d.startsWith('2026-12')).length }));
    check('P4-D4', '월간 탭: 요일별 표 · 핵심 습관 · 음주 다음 날 · 독서 속도가 보이고, 일별 기록표는 이달 기록 날 수만큼', m.pat.includes('핵심 습관') && m.pat.includes('음주 다음 날') && m.pat.includes('독서 속도') && m.rows === 14 && m.sum === '14일', m);
    await page.click('#v6Body-daily tbody tr:first-child'); await wait(page, 100);
    const jumped = await page.evaluate(() => [activeTab, selectedDate]);
    check('P4-D5', '일별 기록표 행을 누르면 그날 오늘 탭으로', jumped[0] === 'today' && jumped[1] === '2026-12-06', jumped);
    await page.evaluate(() => onPickDate('2026-12-20')); await wait(page, 60);
    // AI: 키를 넣어도 자동 분석은 기본 꺼짐
    let body = null, calls = 0, reply = { habitGood: '강점', habitIssue: '보완', habitTodayTip: 'AI 제안 한 줄', bookAnalysis: '서재 분석', bookTodayTip: '책 제안' }, finish = 'STOP';
    await page.route('https://generativelanguage.googleapis.com/**', route => { calls++; body = { json: JSON.parse(route.request().postData()), key: route.request().headers()['x-goog-api-key'] }; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: finish, content: { parts: [{ text: JSON.stringify(reply) }] } }] }) }); });
    await page.evaluate(() => { localStorage.setItem('lifeRhythm365_gemini_key_v1', 'K-TEST'); renderAll(); }); await wait(page, 300);
    check('P4-D6', 'API 키가 있어도 자동 AI 분석은 기본 꺼짐 (요청 0건)', calls === 0, { calls });
    await page.evaluate(() => window.p4SetOpen('insight', true)); await wait(page, 60);
    await page.check('#v6AiAutoChk'); await wait(page, 500);
    const txt = body && body.json.contents[0].parts[0].text;
    const sent = txt ? JSON.parse(txt) : {};
    check('P4-D7', "자동 분석을 켜면 오늘 1번 호출 · 키는 헤더로만 · 요일 패턴·독서 속도 함께 보냄 · 결과 표시('AI 분석')", calls === 1 && body.key === 'K-TEST' && !txt.includes('K-TEST') && sent.patterns && sent.patterns.weekdayPct && sent.readingPace && sent.readingPace.etaText === '1/9' && body.json.generationConfig.maxOutputTokens === 8192 && (await T(page, '#v6AiSourceChip')) === 'AI 분석' && (await T(page, '#v6AiHubBody')).includes('AI 제안 한 줄'), { calls, keys: Object.keys(sent) });
    await page.evaluate(() => renderAll()); await wait(page, 200);
    check('P4-D8', '같은 날 다시 그려도 추가 호출 없음', calls === 1, { calls });
    finish = 'MAX_TOKENS'; await clearToast(page);
    await page.click('#v6BtnRefreshAi');
    const t9 = await waitToast(page);
    const keep9 = await T(page, '#v6AiHubBody');
    finish = 'STOP'; reply = { habitGood: '강점' }; await clearToast(page);
    await page.click('#v6BtnRefreshAi');
    const t10 = await waitToast(page);
    check('P4-D9', '응답이 잘리거나(MAX_TOKENS) 항목이 빠지면 안내만 하고 이전 분석은 유지', t9.includes('잘렸어요') && t10.includes('빠진 항목') && keep9.includes('AI 제안 한 줄') && (await T(page, '#v6AiHubBody')).includes('AI 제안 한 줄'), { t9, t10 });
    await page.evaluate(async () => { for (let i = 0; i < 40; i++) state.dailyBriefings[addDaysYmd('2026-10-01', i)] = { habitGood: 'a', habitIssue: 'b', habitTodayTip: 'c', bookAnalysis: 'd', bookTodayTip: 'e' }; saveState(); await saveChain; });
    await page.reload(); await ready(page); await wait(page, 150);
    const nb = await page.evaluate(() => Object.keys(state.dailyBriefings).length);   // 불러올 때 정리 (다음 저장 때 반영)
    check('P4-D10', 'AI 브리핑 보관은 최근 30일만', nb === 30, nb);
  });

  const errs = Object.entries(allErrors).filter(([, v]) => v.length);
  check('Z', '모든 시나리오에서 페이지 오류·콘솔 오류 0건', errs.length === 0, errs);
}

const srv = await startServer();
BASE = srv.base;
browser = await chromium.launch();
const t0 = Date.now();
try {
  await main();
} finally {
  await browser.close().catch(() => {});
  await srv.stop().catch(() => {});
}
const failed = results.filter(r => !r.ok);
console.log(`\nTOTAL ${results.length}  PASS ${results.length - failed.length}  FAIL ${failed.length}  (${Math.round((Date.now() - t0) / 1000)}s)`);
writeFileSync(join(ROOT, 'tests', 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), total: results.length, failed: failed.length, results }, null, 2));
process.exitCode = failed.length ? 1 : 0;
