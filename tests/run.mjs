// SWing — 자동 테스트 (Chromium + Playwright)
//   처음 한 번: npm install && npx playwright install chromium
//   실행:       npm test          (자세한 값까지 보려면 VERBOSE=1 npm test)
//   일부만:     ONLY=R,S-F npm test   (시나리오 이름을 쉼표로)
// 이 폴더의 앱 파일을 작은 웹 서버(127.0.0.1)로 띄우고, 시나리오마다 새 브라우저 프로필에서 확인합니다.
// 날짜·시각은 시나리오마다 고정합니다 (예: 2026-12-14 월요일 07:40, 한국 시간).
// 결과는 tests/results.json 에도 남깁니다.
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packHtml } from '../mobile/pack-html.mjs';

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
    if (path === '/app.html') {      // 안드로이드 앱에 담기는 화면 (글꼴은 시험용 빈 CSS로)
      res.writeHead(200, { 'content-type': TYPES['.html'] });
      res.end(packHtml(readFileSync(join(ROOT, 'index.html'), 'utf8')));
      return;
    }
    if (path === '/fonts/pretendard.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end('/* font stub */'); return; }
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
  await p.setInputFiles('input[type=file][onchange*="importJsonBackup"]', { name, mimeType: 'application/json', buffer: Buffer.from(text) });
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
  const page = await ctx.newPage(); page.setDefaultTimeout(12000);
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
  await page.goto(base + (o.path || '/index.html'));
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

// 엑셀 결과 시트에서 가져온 기록(원본 04:00 계획) — 시험용 가상 값. [날짜, 기상, 단식, 운동, 금주]
const EXCEL6 = [['2026-10-05', '04:10', true, true, true], ['2026-10-06', '04:40', false, false, true], ['2026-10-07', '04:20', true, true, true], ['2026-10-08', '05:10', true, false, false], ['2026-10-09', '04:50', true, true, true], ['2026-10-10', '06:00', false, true, true]];
const EX6 = EXCEL6.map(r => r[0]).join(',');
const addExcel = page => page.evaluate(async rows => {
  rows.forEach(([d, wakeTime, fastingSuccess, workoutDone, sober]) => { const w = parseYmd(d).getDay(); state.days[d] = { ...makeDefaultDay(d), wakeTime, fastingSuccess, workoutDone, sober, meditationDone: false, readingManualDone: false, planMode: 'original', planTargetWakeMin: timeToMin(WAKE_DEFAULT.original[w]), planLinks: linksOf(defaultPlanSlots('original', w)), planFasting: FASTING_DEFAULT.original[w], source: 'excel' }; });
  saveState(); await saveChain; renderAll();
}, EXCEL6);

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
    check('A5', '처음 저장 = 하루 기록 0일 + 이번 주 예시 계획, 월 자산 없음 (IndexedDB, localStorage는 안 씀)', Object.keys(st.days).length === 0 && Object.keys(st.months).length === 0 && st.version === 5 && Object.keys(st.weeks).join() === '2026-12-14' && lsLen === 0, { days: Object.keys(st.days), weeks: Object.keys(st.weeks), lsLen });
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
    check('A9', '날짜·주·월 넘겨보기, 시간표·운동 탭 보기만 해서는 저장 데이터 그대로', Object.keys(st.days).length === 0 && Object.keys(st.months).length === 0 && Object.keys(st.weeks).join() === '2026-12-14', { days: Object.keys(st.days).length, months: Object.keys(st.months), weeks: Object.keys(st.weeks) });
    await page.evaluate(() => switchTab('monthly')); await wait(page);
    const dec = await page.evaluate(() => ['analyticsDaysLogged', 'statAvgWake', 'statFastingRate', 'statSobrietyRate'].map(i => document.getElementById(i).innerText));
    check('A10', '12월 통계: 기록 0일 → 0%가 아니라 —', dec[0] === '0일 기록' && dec[2].startsWith('—'), dec);
    await addExcel(page); await page.evaluate(() => { selectedMonth = '2026-10'; renderAll(); }); await wait(page);
    const may = await page.evaluate(() => ['analyticsDaysLogged', 'statAvgWake', 'statFastingRate', 'statReadingRate', 'statMeditationRate', 'statSobrietyRate', 'statMonthlyRunKm'].map(i => document.getElementById(i).innerText.replace(/\s+/g, ' ')));
    check('A11', '엑셀에서 가져온 6일의 월간 통계 (단식 4/6, 금주 5/6, 평균기상 04:52, 명상은 계획된 토요일 1일 기준 0/1, 운동은 계획된 5일 중 4일)', may[0] === '6일 기록' && may[1].startsWith('04:52') && may[2] === '67% 4/6일' && may[5] === '83% 5/6일' && may[4] === '0% 0/1일' && may[6] === '80% 4/5일 · 0.0km', may);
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
    await addExcel(page); const wakeOf = () => page.evaluate(() => ['2026-12-13', '2026-12-14', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10'].map(d => evaluateExcelVerdicts(d, state.days[d]).wake));
    const optBefore = await wakeOf();
    await page.evaluate(() => setScheduleMode('original')); await wait(page, 80);
    const orig = await wakeOf();
    const origToast = await toast(page);
    await page.evaluate(() => setScheduleMode('optimized')); await wait(page, 80);
    const optAfter = await wakeOf();
    check('C1', '어제(12/13) 판정은 모드를 바꿔도 O 유지', optBefore[0] === 'ok' && orig[0] === 'ok' && optAfter[0] === 'ok', { optBefore, orig, optAfter });
    check('C2', 'Phase 4: 원본 04:00 모드는 없앰 — 원본을 골라도 오늘(12/14)은 최적화 기준 O 유지', optBefore[1] === 'ok' && orig[1] === 'ok' && optAfter[1] === 'ok' && origToast === '추천 최적화안 적용 · 오늘부터 이 계획으로 판정해요 (지난 기록은 당시 계획 그대로)' && (await page.evaluate(() => state.settings.scheduleMode)) === 'optimized', origToast);
    check('C3', '엑셀에서 가져온 기록의 기상 판정은 모드와 무관하게 2/6 (04:00 기준)', JSON.stringify(optBefore.slice(2)) === JSON.stringify(orig.slice(2)) && optBefore.slice(2).filter(x => x === 'ok').length === 2, optBefore.slice(2));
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
    check('N1', "CSV: Phase 2 열은 그대로(미기록 빈칸 · 목표기상), 뒤에 마라톤 열 15개 + 처음 계획 비교 열 4개 + 하루 평가 열 4개 + 수면 열 7개 + 5.6의 열 3개 덧붙임 (12/10 목 = MP 11km 처방일이라 운동 칸은 미기록)", lines[0].includes(',목표기상(판정기준),훈련일차,훈련주차,훈련처방구분,목표거리(km),수행상태,거리달성률(%),트레드밀,RPE,AI코칭등급,러닝메모,본훈련,아침RHR,아침HRV,통증,훈련부하(RPE×분),처음계획구분,처음계획거리(km),처음계획대비(%),계획조정,하루실천율(%),내평가(1~5),잘한것,바꿀것,취침시각,총수면(분),깊은수면(분),REM수면(분),수면점수,수면HRV평균(ms),HRV상태,쉬는 날,반복별 기록(심박),책별 읽은 쪽') && lines[0].split(',').length === 52 && row10 === '2026-12-10,,,,,,0,,안마심,,,,0,,0,,,,05:00,D-015,W03,마라톤페이스(MP),11,,,,,,,,,,,,마라톤페이스(MP),11,,,,,,,,,,,,,,,,' && row13.startsWith('2026-12-13,05:30,15,,,,0,,안마심') && row13.includes(',05:15,D-018,W03,장거리주(LSD/특화),20,'), { head: lines[0].slice(-60), cols: lines[0].split(',').length, row10, row13 });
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
    await page.fill('#runKmInput', '15'); await page.fill('#runTimeInput', '70');
    await page.click('#sessionTypePills button[onclick*="Recovery"]'); await wait(page, 80);
    await page.click('#p44More > summary'); await page.click('#hrZonePills button:nth-child(1)'); await wait(page, 80);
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
    check('I2', '{days:{}} 파일 → 거부 (v2는 전부 삭제됨)', (await toast(page)).includes('백업 파일이 아니에요') && Object.keys(st.days).length === 1, [await toast(page), Object.keys(st.days).length]);
    const good = JSON.parse(JSON.stringify(st)); good.days = { '2026-12-01': { ...st.days['2026-12-14'], wakeTime: '05:00' } };
    o.dialogMode = 'dismiss';
    await importFile(page, 'good.json', JSON.stringify(good), { expectToast: false });
    st = await stored(page);
    check('I3', '확인 창에서 취소 → 데이터 그대로, 자동 백업 없음', Object.keys(st.days).length === 1 && !(await kv(page, 'beforeRestore')), o.dialogs[o.dialogs.length - 1]);
    o.dialogMode = 'accept';
    await importFile(page, 'good.json', JSON.stringify(good));
    st = await stored(page);
    const bk = await kv(page, 'beforeRestore');
    check('I4', '확인 → 현재 데이터를 IndexedDB에 자동 백업 후 교체, 되돌리기 버튼 켜짐', JSON.stringify(Object.keys(st.days)) === '["2026-12-01"]' && bk && Object.keys(JSON.parse(bk.json).days).length === 1 && !(await page.locator('#btnUndoRestore').isDisabled()), { dialog: o.dialogs[o.dialogs.length - 1] });
    await clearToast(page);
    await page.click('#btnUndoRestore'); await waitToast(page);
    st = await stored(page);
    check('I5', '직전 복원 되돌리기 → 원래 1일 복구, 자동 백업 지움, 버튼 꺼짐', Object.keys(st.days).length === 1 && st.days['2026-12-14'].wakeTime === '05:10' && (await page.locator('#btnUndoRestore').isDisabled()) && !(await kv(page, 'beforeRestore')), await toast(page));
    await importFile(page, 'LifeRhythm365_Backup_v2.json', readFileSync(join(FIX, 'legacy_v2_state.json'), 'utf8'));
    st = await stored(page);
    check('I6', 'v2 백업 파일 → 데모·빈 기록 빼고 가져옴', Object.keys(st.days).length === 8 && st.days['2026-12-15']?.sober === false && !st.days['2026-12-14'] && o.dialogs[o.dialogs.length - 1].includes('빈 기록 2일·데모 기록 6일'), { days: Object.keys(st.days), dialog: o.dialogs[o.dialogs.length - 1] });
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
    check('J3', '데모 종료 → 내 기록·오늘(12/14)로 복귀', before === after && !(await page.locator('#demoBanner').isVisible()) && (await T(page, '#currentDateLabel')) === '2026.12.14 (월)' && (await page.evaluate(() => Object.keys(state.days).length)) === 0, await T(page, '#currentDateLabel'));
  });

  // ===== K. v2 저장 데이터 자동 정리 → IndexedDB =====
  await scenario('K', async open => {
    const legacy = readFileSync(join(FIX, 'legacy_v2_state.json'), 'utf8');
    const { page } = await open({ now: '2026-12-14T08:00:00+09:00', seed: { lifeRhythm365_timetable_v3: legacy } });
    const notice = await T(page, '#appNoticeText');
    const st = await stored(page);
    const d13 = st.days['2026-12-13'], d15 = st.days['2026-12-15'];
    check('K1', '안내: 가져온 8일 / 빈 기록 2일 / 데모 6일 / 월 11개월 제외', notice.includes('기록 8일을 가져왔어요') && notice.includes('빈 기록 2일') && notice.includes('데모 기록 6일') && notice.includes('11개월'), notice);
    check('K2', '남은 날짜 = 저장돼 있던 엑셀 6일(값 그대로, 채워 넣은 러닝 숫자는 뺌) + 직접 입력한 12/13·12/15', JSON.stringify(Object.keys(st.days).sort()) === JSON.stringify([...EX6.split(','), '2026-12-13', '2026-12-15']) && EXCEL6.every(([d, w, f, o, b]) => { const r = st.days[d]; return r.wakeTime === w && r.fastingSuccess === f && r.workoutDone === o && r.sober === b && r.source === 'excel' && r.planMode === 'original' && r.planTargetWakeMin === 240 && r.run.km === 0 && !r.run.logged; }), Object.keys(st.days));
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
    await addExcel(page); await page.evaluate(() => { switchTab('timetable'); onPickDate('2026-10-10'); }); await wait(page);
    const rows = await page.$$eval('#excelResultWeeklyTbody tr', trs => trs.map(tr => [...tr.children].map(td => td.innerText.trim()).join(' ')));
    check('O1', "주간 기록표: 엑셀에서 가져온 6일 📥, 원본안에 없던 평일 명상은 '없음', 목요일 운동은 '쉼', 10/11(일) 미기록은 —", rows[0].startsWith('10/5(월) 📥 04:10 O O 부족 없음 안마심') && rows[3].split(' ')[4] === '쉼' && rows[6] === '10/11(일) — — — — — —', rows);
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
    check('Q1', '시간표 요약: 월요일 · 추천 최적화안 · 목표 기상 05:00 · 단식 14:10', q1 === '월요일 · 추천 최적화안 · 목표 기상 05:00 · 단식 14:10 (07:30~17:30 식사)\n쉬는 날로 바꾸기', q1);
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
    const lab = [await T(page, '#headerModeChip')];
    await page.evaluate(() => switchTab('today')); await wait(page, 80);
    const lab2 = [await T(page, '#pillOptMode'), await T(page, '#wakeDeviationBadge'), await T(page, '#liveCurrentSlotTitle')];
    check('Q11', '평일 기상 05:10 → 헤더·배너·목표 표시 모두 05:10, 실시간 배너도 새 제목', lab[0] === '05:10 최적화' && lab2[0] === '최적화(05:10)' && lab2[1] === '목표 05:10 · 기상 시각 미기록' && lab2[2] === '07:30~08:00 · 아침 식사 (단백질 30g)', { lab, lab2 });
    await page.evaluate(() => { switchTab('timetable'); selectTimetableWeekday(0, '2026-12-14'); });
    await page.click('button[onclick="openPlanEditor()"]'); await wait(page, 80);
    await slot(10).locator('.pe-link').selectOption('');
    await page.click('button[onclick="savePlanEditor()"]'); await wait(page, 120);
    await page.evaluate(() => switchTab('today')); await wait(page, 80);
    const c12 = await cards(page), b12 = await T(page, '#verdictScoreBadge');
    check('Q12', '월요일 계획에서 운동 연결을 빼면 오늘 운동 칸 = 회복일 (0/5)', c12[2] === '운동:회복일' && b12 === '0/5 달성 · 미기록 5', [c12[2], b12]);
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
    check('V1', '목요일(운동 계획 없음): 운동 칸 = 회복일, 분모에서 빠짐 (0/5 · 미기록 5)', c0[2] === '운동:회복일' && b0 === '0/5 달성 · 미기록 5', [c0[2], b0]);
    await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 80);
    const c1 = await cards(page), b1 = await T(page, '#verdictScoreBadge');
    const d1 = (await stored(page)).days['2026-12-17'];
    await page.click('#excelSixVerdictGrid button:nth-child(3)'); await wait(page, 80);
    const c2 = await cards(page);
    const d2 = (await stored(page)).days['2026-12-17'];
    check('V2', '회복일에 운동하면 O로 인정 (분모 6), 다시 누르면 회복일', c1[2] === '운동:O' && b1 === '1/6 달성 · 미기록 5' && d1.workoutDone === true && c2[2] === '운동:회복일' && d2.workoutDone === null && JSON.stringify(d2.planLinks) === '["meditation","reading","bedStretch"]', { c1: c1[2], b1, c2: c2[2], links: d2.planLinks });
    await page.evaluate(() => { stampPlan(ensureDayRecord('2026-12-17'), '2026-12-17', 'original'); saveState(); renderAll(); }); await wait(page, 80);   // 원본안으로 저장돼 있던 기록
    const c3 = await cards(page), b3 = await T(page, '#verdictScoreBadge');
    check('V3', '원본안 목요일: 운동 회복일 · 명상 계획 없음 → 0/4 · 미기록 4', c3[2] === '운동:회복일' && c3[4] === '명상:계획 없음' && c3[3] === '독서:—' && b3 === '0/4 달성 · 미기록 4', [c3, b3]);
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
    check('M4', '정기 회복일(월)은 운동 칸 대신 회복 안내, 운동 판정은 해당 없음', mon.length === 1 && mon[0][1].startsWith('정기 회복일') && mon[0][2] === '' && (await page.evaluate(() => isLinkPlanned(getDayRecord('2026-12-14'), '2026-12-14', 'workout'))) === false, mon);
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
    await page.click('#p44More > summary'); await page.selectOption('#ms3PlanStatusSel', '미수행');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100);
    let d = (await stored(page)).days['2026-12-19'];
    check('M10', '빈 폼에서 미수행 저장 → 미수행·운동 X로 기록', d.run.planStatus === '미수행' && d.run.logged === false && d.workoutDone === false, d.run);
    await page.fill('#runKmInput', '21'); await page.fill('#runTimeInput', '105');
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
    await page.fill('#runKmInput', '9'); await page.fill('#runTimeInput', '50');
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
      await page.fill('#runKmInput', String(km)); await page.fill('#runTimeInput', String(min));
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
    await page.fill('#runKmInput', '42.2'); await page.fill('#runTimeInput', '198:30');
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
    check('X1', '설치 정보(매니페스트) + 아이콘 3종(192·512·maskable) 실제 파일', man.json.short_name === 'SWing' && man.json.start_url === './index.html' && man.json.display === 'standalone' && man.json.lang === 'ko' && iconsOk, man.icons);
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
      check('X4', '서비스 워커 설치 → 앱 파일(화면·아이콘·매니페스트)을 기기에 보관', ctl && JSON.stringify(cached[`lr365-app-${JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version}`]) === JSON.stringify(['/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/index.html', '/manifest.webmanifest']), { ctl, cached });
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
      await page.evaluate(x => { switchTab(x); document.querySelectorAll('details').forEach(d => { d.open = true; }); }, t); await wait(page, 100);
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
    check('Y4', "운동 탭 '금주'(이번 주) → '이번 주'로", wt.includes('이번 주 거리') && wt.includes('이번 주 평균 페이스') && !/금주 (누적|평균)/.test(wt), wt.match(/(이번 주|금주)[^\n]{0,12}/g));
    await page.evaluate(() => { if (!state.settings.darkMode) toggleTheme(); switchTab('workout'); }); await wait(page, 80);
    await page.fill('#runKmInput', '10'); await page.fill('#runTimeInput', '55');
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100);
    const zoneFills = await page.evaluate(() => { state.settings.hrZones = { max: 188 }; renderAll(); return [...document.querySelectorAll('.p44-zones .p44-z')].map(e => getComputedStyle(e).backgroundColor); });
    await page.evaluate(() => { switchTab('monthly'); shiftMonth(-1); }); await wait(page, 80);
    await page.fill('#astSafe', '4000'); await wait(page, 80);
    await page.evaluate(() => shiftMonth(1)); await wait(page, 80);
    await page.fill('#astSafe', '5000'); await wait(page, 80);
    const nwFills = await page.$$eval('#svgNetWorthTrend text', ts => ts.map(t => t.getAttribute('fill')));
    const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    check('Y6', '다크 모드 색 (심박 존 5색이 모두 다르고 어두운 배경용 · 자산 값 #CBD5E1)', dark && new Set(zoneFills).size === 5 && zoneFills[4] === 'rgb(219, 234, 254)' && nwFills.includes('#CBD5E1'), { dark, zoneFills, nwFills: [...new Set(nwFills)] });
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
    const one = l => l.badge > 0 && l.badge <= 30 && l.title <= 24 && l.sobriety <= 20;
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
    const a3 = await page.evaluate(() => ({ closed: document.getElementById('v6Body-weekplan').classList.contains('is-closed'), sum: document.getElementById('v6Sum-weekplan').textContent, tableVisible: !!document.getElementById('excelResultWeeklyTbody').offsetParent, timeline: !!document.getElementById('dailyTimelineList').offsetParent, modeBtnsHidden: !document.getElementById('btnModeOriginal'), _x: document.body.classList.contains('hidden') }));
    check('P4-A3', '시간표 탭: 가족·Top3·장보기는 한 섹션으로 접힘(요약 칩) · 타임라인과 주간 기록표는 바로 보임 · 원본안 버튼 숨김', a3.closed && /가족 .* · Top3 \d\/\d/.test(a3.sum) && a3.tableVisible && a3.timeline && a3.modeBtnsHidden, a3);
    await page.evaluate(() => { switchTab('workout'); }); await wait(page);
    const a4 = await page.evaluate(() => Object.fromEntries(['log', 'load', 'coach', 'strength'].map(k => [k, document.getElementById(`v6Body-${k}`) ? !document.getElementById(`v6Body-${k}`).classList.contains('is-closed') : 'missing']).concat([['presc', !!document.getElementById('ms3DailyPrescriptionCard').offsetParent], ['week7', !!document.getElementById('ms3Weekly7Grid').offsetParent], ['chart', !!document.getElementById('svgWeeklyRunChart').offsetParent], ['zone', !!document.getElementById('p44ZoneCard').offsetParent], ['nav', [...document.querySelectorAll('#p44Nav [aria-pressed="true"]')].map(e => e.textContent).join()], ['logSum', document.getElementById('v6Sum-log').textContent]])));
    check('P4-A4', '운동 탭: 오늘 훈련 화면으로 열림 · 처방·주간 7일·심박 존은 바로 보임 · 기록 입력만 펼침 · 부하/코칭/근력은 접힘 · 현황 표는 다른 화면', a4.log === true && a4.nav === '오늘 훈련' && a4.zone && a4.load === false && a4.coach === false && a4.strength === false && a4.presc && a4.week7 && !a4.chart && a4.logSum === '미기록', a4);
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
    await page.click(`#lrBooks [data-book="${act.id}"] [data-a="edit"]`); await page.click(`#lrBooks [data-book="${act.id}"] [data-a="shelf"]`); await wait(page, 100);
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
      const b = getActiveBook(); b.currentPages = 100; b.totalPages = 300; state.books = [b];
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
    check('P4-D7', "자동 분석을 켜면 오늘 1번 호출 · 키는 헤더로만 · 요일 패턴·독서 속도 함께 보냄 · 결과 표시('AI 분석')", calls === 1 && body.key === 'K-TEST' && !txt.includes('K-TEST') && sent.patterns && sent.patterns.weekdayPct && sent.readingPace && sent.readingPace.etaText === '1/9' && body.json.generationConfig.maxOutputTokens === 32768 && (await T(page, '#v6AiSourceChip')) === 'AI 분석' && (await T(page, '#v6AiHubBody')).includes('AI 제안 한 줄'), { calls, keys: Object.keys(sent) });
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




  // ===== P5. Phase 4.1: 처음 계획 대비 진척 · 추세 · 확률 · 강도 판단 =====
  // 계획대로 뛴 기록 채우기 (skip: 미수행 날짜)
  const fillRuns = (page, from, to, o = {}) => page.evaluate(([from, to, o]) => {
    for (let d = from, k = 0; d <= to; d = addDaysYmd(d, 1), k++) {
      const q = ms3PlanFor(d); if (!q || q.km <= 0) continue;
      const r = ensureDayRecord(d);
      if ((o.skip || []).includes(d)) { r.workoutDone = false; r.run.planStatus = '미수행'; continue; }
      const c = q.cat, type = /인터벌/.test(c) ? 'Interval' : /역치/.test(c) ? 'Tempo' : /MP/.test(c) ? 'MP' : /언덕/.test(c) ? 'Hill' : /LSD/.test(c) ? 'LSD' : 'Easy';
      const easy = type === 'Easy' || type === 'LSD';
      Object.assign(r.run, { logged: true, type, km: q.km, durationSec: Math.round(q.km * (easy ? 335 - k : 290)), avgHr: easy ? 150 - Math.round(k / 5) : 172, rpe: easy ? 4 : 7, planStatus: '완료' });
      if (type === 'Tempo') r.run.mainSet = { reps: 3, repM: 2000, paceSec: 262, recovery: '조깅' };
      if (type === 'Interval') r.run.mainSet = { reps: 6, repM: 1000, paceSec: 236, recovery: '조깅' };
      r.workoutDone = true;
    }
    saveState(); renderAll();
  }, [from, to, o]);
  // Gemini 가짜 응답: reply(본문) → 응답 객체, 요청 기록은 calls에
  const mockAi = async (page, calls, reply) => page.route('https://generativelanguage.googleapis.com/**', r => {
    const body = r.request().postDataJSON(), kind = body.generationConfig.responseSchema.properties.springPct ? 'prob' : body.generationConfig.responseSchema.properties.stance ? 'judge' : 'other';
    calls.push({ kind, url: r.request().url(), key: r.request().headers()['x-goog-api-key'], payload: body.contents[0].parts[0].text });
    const x = reply(kind);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: x.finish || 'STOP', content: { parts: [{ text: JSON.stringify(x.json) }] } }] }) });
  });
  const PROB_OK = { springPct: 61, springTime: '3:12~3:20', autumnPct: 27, autumnTime: '2:59~3:12', confidence: 'medium', summary: '총평 <b>x</b>', reasons: ['근거1'], levers: ['행동1'] };
  const KEY = { init: () => { try { localStorage.setItem('lifeRhythm365_gemini_key_v1', 'SECRET-KEY'); } catch (e) {} } };

  await scenario('P5-A', async open => {
    const { page } = await open({ now: '2026-12-22T06:00:00+09:00' });
    const e = await page.evaluate(() => { const x = p41Debug(); return { pct: x.progress.all.pct, prob: x.prob.ok, today: (switchTab('workout'), p44View('stats'), document.getElementById('p41WorkoutDash').innerText), first: document.getElementById('p44View-stats').firstElementChild.id }; });
    check('P5-A1', '기록이 없으면 확률을 지어내지 않고 "기록 부족" · 진척 카드는 운동 정밀 현황 분석 맨 위', e.pct === 0 && !e.prob && (e.today.match(/확률 — 기록 부족/g) || []).length === 2 && !/확률 \d/.test(e.today) && e.first === 'p41WorkoutDash', e);
    await fillRuns(page, '2026-11-26', '2026-12-21');
    const a = await page.evaluate(() => { const p = p41Debug().progress; let hand = 0, spring = 0; for (let d = '2026-11-26'; d <= '2027-03-21'; d = addDaysYmd(d, 1)) { const k = ms3PlanFor(d)?.km || 0; spring += k; if (d <= '2026-12-21') hand += k; } return { cut: p.cut, pct: p.all.pct, act: p.all.act, hand: Math.round(hand * 10) / 10, springInit: p.races[0].a.init, spring: Math.round(spring * 10) / 10, week: p.week.pct, gap: p.gap, month: p.month.pct, autumn: p.races[1].a.init, total: p.all.init }; });
    check('P5-A2', '계획을 100% 지킨 다음 날 아침: 전체 100%·차이 0km (오늘 아직 안 뛴 거리는 밀린 걸로 세지 않음) · 거리 합계가 계획표와 같음', a.cut === '2026-12-21' && a.pct === 100 && a.month === 100 && a.gap === 0 && a.week === null && a.act === a.hand && a.springInit === a.spring && a.total === 2880.4, a);
    const b = await page.evaluate(() => { const q = () => { const p = p41Debug().progress; return [p.cut, p.all.pct, p.gap]; }; onPickDate('2027-01-20'); const f = q(); onPickDate(TODAY_STR); const r = ensureDayRecord(TODAY_STR); r.workoutDone = false; r.run.planStatus = '미수행'; saveState(); renderAll(); return { f, miss: q(), wk: p41Debug().progress.week }; });
    check('P5-A3', '다른 날짜를 골라도 진척률은 오늘 기준 그대로 · 오늘을 미수행으로 적으면 그때부터 반영', JSON.stringify(b.f) === JSON.stringify(['2026-12-21', 100, 0]) && b.miss[0] === '2026-12-22' && b.miss[1] < 100 && b.miss[2] < 0 && b.wk.pct === 0, b);
    await page.evaluate(() => { switchTab('workout'); p41Ui('rows', 'month'); }); await wait(page);
    const c = await page.evaluate(() => ({ rows: [...document.querySelectorAll('#p41TrajBody > table tbody tr')].map(r => r.innerText.replace(/\s+/g, ' ')), top: [...document.getElementById('p44View-stats').children].slice(0, 3).map(e => e.id).join() }));
    check('P5-A4', '월별 표: 11월~9월 11줄, 지난 달 100%, 앞으로는 예정 · 현황 분석의 첫 카드 묶음(진척·머리·한눈에) 순서', c.rows.length === 11 && /^11월 .*100%$/.test(c.rows[0]) && /예정$/.test(c.rows[2]) && c.top === 'p41WorkoutDash,p44Hero,p44Tiles', c);
    const v = await page.evaluate(() => { const x = p41Debug(); return [50, 48, 54].map(k => x.marathonSec(k)); });
    check('P5-A5', 'VDOT→풀코스 환산이 Daniels 표와 1분 안쪽 (50=3:10:49, 48=3:17:29, 54=2:58:47)', Math.abs(v[0] - 11449) < 60 && Math.abs(v[1] - 11849) < 60 && Math.abs(v[2] - 10727) < 60, v);
  });

  await scenario('P5-B', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00' });
    await fillRuns(page, '2026-11-26', '2026-12-24');
    const a = await page.evaluate(async () => {
      const init = () => [p41Debug().initialPlan('2026-12-26').km, p41Debug().progress.all.init, p41Debug().progress.all.now];
      const s0 = init(); state.marathonOverrides['2026-12-26'] = { cat: '이지/회복주', km: 5, pace: '', prog: '', reason: 't' }; saveState(); renderAll();
      const s1 = init();
      const c = {}; ms3PlanDates().forEach(d => { const p = LR_MS3.planSourceFor(d); c[d] = { ...p, km: p.km > 0 ? p.km + 1 : 0 }; }); state.customMasterPlan = c; saveState(); renderAll(); await saveChain;
      return { s0, s1, s2: init(), size: JSON.stringify(state.initialMasterBaseline).length };
    });
    check('P5-B1', '하루 조정·엑셀 교체를 해도 처음 계획은 그대로, 지금 계획만 바뀜 (저장 크기 40KB 이하)', a.s0[0] === a.s1[0] && a.s1[0] === a.s2[0] && a.s0[1] === a.s2[1] && a.s1[2] < a.s0[2] && a.s2[2] > a.s0[2] && a.size < 40000, a);
    await page.reload(); await ready(page); await wait(page);
    const b = await page.evaluate(() => { switchTab('workout'); return { km: p41Debug().initialPlan('2026-12-26').km, notice: /처음 계획과 \d+일 달라요/.test(document.getElementById('p41TrajBody').textContent) }; });
    check('P5-B2', '새로고침해도 처음 계획 유지 · 계획표가 달라졌다고 안내', b.km === a.s0[0] && b.notice, b);
    const c = await page.evaluate(() => { p41Rebase(); const x = p41Debug().initialPlan('2026-12-26').km; p41UndoRebase(); return [x, p41Debug().initialPlan('2026-12-26').km]; });
    check('P5-B3', "'지금 계획표를 처음 계획으로' → 새 기준(조정은 제외) · 이전 기준으로 되돌리기", c[0] === a.s0[0] + 1 && c[1] === a.s0[0], c);
    const backup = await rawState(page);
    await page.evaluate(() => { const v7 = {}; for (let d = '2026-11-26'; d < '2027-01-10'; d = addDaysYmd(d, 1)) v7[d] = { cat: '이지/회복주<img src=x onerror=window.__x=1>', km: 7, pace: 'p', prog: '긴 글' }; state.initialMasterBaseline = v7; state.goalProb = 'x'; state.rxJudge = { a: 1 }; saveState(); });
    await page.reload(); await ready(page); await wait(page);
    const d = await page.evaluate(() => { switchTab('workout'); return { k: Object.keys(state.initialMasterBaseline).sort(), day: state.initialMasterBaseline.days['2026-12-01'], x: window.__x, j: state.rxJudge }; });
    check('P5-B4', 'Gemini V7이 저장한 기준선 형식도 읽어서 정리 · 이상한 값·HTML은 실행되지 않음', d.k.join() === 'days,frozenAt,source' && d.day.km === 7 && !('prog' in d.day) && !d.x && d.j === null, d);
    await importFile(page, 'b.json', backup); await wait(page, 200);
    const f = await page.evaluate(() => p41Debug().initialPlan('2026-12-26').km);
    check('P5-B5', 'JSON 백업을 복원하면 처음 계획도 함께 돌아옴', f === a.s0[0], f);
  });

  await scenario('P5-C', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00' });
    await fillRuns(page, '2026-11-26', '2026-12-24');
    await page.evaluate(() => { ensureDayRecord('2026-12-20').condition = { rhr: 48, hrv: 0, painArea: '', painScore: null }; saveState(); switchTab('workout'); }); await wait(page);
    const a = await page.evaluate(() => { const t = p41Debug().trends; const x = id => [...document.querySelectorAll(`#${id} circle`)].map(c => +c.getAttribute('cx')); const same = t.hr.map(p => p.d).join() === t.eff.map(p => p.d).join(); return { n: t.hr.length, hard: t.hr.some(p => p.y >= 170), hrX: x('p41HrSvg'), effX: x('p41EffSvg'), same, fHr: t.fHr, fEff: t.fEff, txt: document.getElementById('p41TrendBody').innerText }; });
    check('P5-C1', '심박·환산 페이스는 이지/LSD만 사용(고강도 제외), 같은 날짜는 같은 가로 위치, 개선 추세를 읽음', a.n > 8 && !a.hard && a.same && JSON.stringify(a.hrX) === JSON.stringify(a.effX) && a.fHr.sig && a.fHr.per4w < 0 && a.fEff.per4w < 0 && /좋아지는 중/.test(a.txt), { ...a, txt: a.txt.slice(0, 200) });
    const p = await page.evaluate(() => { const L = p41Debug().prob; return { ok: L.ok, s: L.spring, a: L.autumn, vdot: L.vdot }; });
    check('P5-C2', '기록이 쌓이면 앱 추정 확률: 춘계 > 추계, 3~97% 사이', p.ok && p.s.pct > p.a.pct && p.s.pct <= 97 && p.a.pct >= 3 && p.vdot > 44 && p.vdot < 54, p);
    const w = await page.evaluate(() => { const r0 = p41Debug().prob.autumn.pct; for (let d = '2026-12-01'; d <= '2026-12-24'; d = addDaysYmd(d, 2)) { const r = state.days[d]; if (r?.run?.logged && r.run.type !== 'Tempo' && r.run.type !== 'Interval') { r.run.logged = false; } } saveState(); renderAll(); return [r0, p41Debug().prob.autumn?.pct]; });
    check('P5-C3', '달성률이 떨어지면 확률도 내려감', w[1] < w[0], w);
    await page.locator('#p41AchSvg').scrollIntoViewIfNeeded(); await page.focus('#p41AchSvg'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
    const h = await page.evaluate(() => [document.getElementById('p41AchSvg-read').textContent, document.querySelector('#p41AchSvg .p41-x').getAttribute('visibility')]);
    check('P5-C4', '차트 값 읽기: 키보드(←→)로 날짜별 값 표시', /주간 \d+%/.test(h[0]) && h[1] === 'visible', h);
  });

  await scenario('P5-D', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00', ...KEY, ignore: /goal-prob/ });
    const calls = []; let out = { json: { summary: '확률 없음' } }; await mockAi(page, calls, () => out);
    await fillRuns(page, '2026-11-26', '2026-12-24');
    await page.evaluate(() => { const r = ensureDayRecord('2026-12-23'); r.gratitude = 'PRIVATE-DIARY'; r.run.memo = 'PRIVATE-MEMO'; saveState(); switchTab('workout'); });
    await wait(page); check('P5-D0', '자동 실행은 기본 꺼짐 → 누르기 전에는 전송 0건', calls.length === 0 && await page.evaluate(() => state.settings.autoGoalAi === false && !document.getElementById('p41AutoChk').checked), calls.length);
    await clearToast(page); await page.evaluate(() => p41RunProbability()); const t1 = await toast(page);
    const s1 = await page.evaluate(() => state.goalProb);
    out = { json: { ...PROB_OK, autumnPct: 140 } }; await page.evaluate(() => p41RunProbability()); const t2 = await toast(page);
    out = { json: PROB_OK, finish: 'MAX_TOKENS' }; await page.evaluate(() => p41RunProbability()); const t3 = await toast(page);
    check('P5-D1', '확률이 빠지거나 범위를 벗어나거나 잘린 응답 → 숫자를 채우지 않고 실패 안내, 저장 안 함', s1 === null && /값이 없거나/.test(t1) && /값이 없거나/.test(t2) && /잘렸/.test(t3) && await page.evaluate(() => state.goalProb === null), { s1, t1, t2, t3 });
    out = { json: PROB_OK }; await page.evaluate(() => p41RunProbability()); await wait(page);
    const s = await page.evaluate(() => ({ dash: document.getElementById('p41WorkoutDash').innerText, box: document.getElementById('p41ProbBox').innerText, html: document.getElementById('p41ProbBox').innerHTML.includes('총평 <b>') }));
    const last = calls[calls.length - 1];
    check('P5-D2', 'AI 확률 표시(대시보드·카드) + 앱 추정도 나란히 · 키는 헤더로만 · 일기/메모는 안 보냄', /확률 61% AI/.test(s.dash) && /확률 27% AI/.test(s.dash) && /앱 추정 \d+%/.test(s.box) && !s.html && last.key === 'SECRET-KEY' && !last.url.includes('SECRET') && !/PRIVATE|SECRET/.test(last.payload), { s, url: last.url });
    await page.evaluate(() => { const q = ms3PlanFor('2026-12-25'), r = ensureDayRecord('2026-12-25'); Object.assign(r.run, { logged: true, type: 'Easy', km: 5, durationSec: 1650, avgHr: 140 }); saveState(); renderAll(); });
    const st = await page.evaluate(() => [document.getElementById('p41ProbBox').innerText, document.getElementById('p41WorkoutDash').innerText]);
    check('P5-D3', '새 러닝을 기록하면 예전 AI 확률은 "새 기록 미반영"으로 표시, 대시보드는 앱 추정으로 바꿔 보여 줌', /새 기록이 반영되지 않았어요/.test(st[0]) && /앱 추정/.test(st[1]) && !/ AI/.test(st[1]), st);
  });

  await scenario('P5-E', async open => {
    const { page } = await open({ now: '2026-12-22T06:00:00+09:00', ...KEY, ignore: /rx-judge/ });
    const calls = []; let out = null; await mockAi(page, calls, () => out);
    await fillRuns(page, '2026-11-26', '2026-12-21'); await page.evaluate(() => switchTab('workout'));
    const P = (date, newCategory, newKm, o = {}) => ({ date, newCategory, newKm, newPace: '5:20/km | Z2', newProgram: '프로그램', reason: '이유', ...o });
    out = { json: { stance: 'AGGRESSIVE', headline: '좋아요', reasons: ['근거'], proposals: [P('2026-12-23', '트랙 인터벌', 34), P('2026-12-27', '장거리주(LSD/특화)', 12), P('2027-02-21', '휴식/회복', 0), P('2026-12-20', '이지/회복주', 5), P('2026-12-24', '이지/회복주', 6), P('2026-12-26', '장거리주(LSD/특화)', 17)] } };
    await page.evaluate(() => p41RunJudge()); await wait(page);
    const a = await page.evaluate(() => ({ g: p41Debug().guard, j: state.rxJudge, ov: Object.keys(state.marathonOverrides).length }));
    check('P5-E1', '위험한 제안(34km 인터벌·단식 일요일 LSD·Gate·지난 날짜)은 빼고, 안전한 것만 컨펌 대기 · 누르기 전에는 계획 변화 없음', a.j.proposals.map(p => p.date).join() === '2026-12-24,2026-12-26' && a.j.rejected.length === 4 && a.ov === 0 && a.g.allowPush, a);
    const plan0 = await page.evaluate(() => [ms3PlanFor('2026-12-24').km, ms3PlanFor('2026-12-24').cat]);
    await page.click('[data-prop="0"] button:has-text("컨펌")'); await wait(page);
    const b = await page.evaluate(() => ({ now: ms3PlanFor('2026-12-24').km, init: p41Debug().initialPlan('2026-12-24').km, other: ms3PlanFor('2026-12-26').isOverridden, ov: state.marathonOverrides['2026-12-24'] }));
    check('P5-E2', '컨펌한 날만 계획이 바뀌고 처음 계획은 그대로 (컨펌 날짜 기록)', b.now === 6 && b.init === plan0[0] && !b.other && b.ov.confirmedAt === '2026-12-22', b);
    await page.evaluate(() => p41Undo(0)); await wait(page);
    const c = await page.evaluate(() => [ms3PlanFor('2026-12-24').km, ms3PlanFor('2026-12-24').cat, state.rxJudge.proposals[0].status]);
    check('P5-E3', '되돌리기 → 원래 계획으로, 다시 컨펌 대기', c[0] === plan0[0] && c[1] === plan0[1] && c[2] === 'pending', c);
    // 통증 경고가 있으면 강화 금지
    await page.evaluate(() => { ensureDayRecord('2026-12-21').condition = { rhr: 0, hrv: 0, painArea: '무릎', painScore: 4 }; ensureDayRecord(TODAY_STR).condition = { rhr: 0, hrv: 0, painArea: '무릎', painScore: 5 }; saveState(); renderAll(); });
    await page.evaluate(() => p41RunJudge()); await wait(page);
    const d = await page.evaluate(() => ({ g: p41Debug().guard.stance, st: state.rxJudge.stance, low: state.rxJudge.lowered, dates: state.rxJudge.proposals.map(p => p.date + p.dir).join(), log: state.rxJudgeLog.length, note: /낮췄어요/.test(document.getElementById('p41JudgeBody').innerText) }));
    check('P5-E4', "통증 이틀째: 앱 규칙은 완화 · AI의 '더 세게'는 계획대로로 낮추고 거리 늘리는 제안은 버림 · 하루 한 줄만 기록", d.g === 'EASE' && d.st === 'MAINTAIN' && d.low && d.dates === '2026-12-24down' && d.log === 1 && d.note, d);
    await page.evaluate(() => { p41AppEase(); }); await wait(page);
    const e = await page.evaluate(() => state.rxJudge.proposals.map(p => [p.date, p.newCategory, p.newKm, p.dir, p.status]));
    check('P5-E5', 'AI 없이도 앱 규칙 완화안(앞으로 3일, 고강도→이지·거리 80%)을 제안, 역시 컨펌 대기', e.length >= 2 && e.every(x => x[3] === 'down' && x[4] === 'pending' && x[1] !== '트랙 인터벌'), e);
    await page.evaluate(async () => { saveState(); await saveChain; });
    await page.clock.setFixedTime(new Date('2026-12-30T06:00:00+09:00')); await page.reload(); await ready(page); await wait(page);
    const f = await page.evaluate(() => { switchTab('workout'); p41ConfirmAll(); return { today: TODAY_STR, ov: Object.keys(state.marathonOverrides), btns: [...document.querySelectorAll('#p41JudgeBody button')].filter(b => /컨펌/.test(b.textContent)).length }; });
    check('P5-E6', '며칠 뒤 예전 제안은 컨펌해도 반영되지 않음 (지난 날짜는 버튼도 없음)', f.today === '2026-12-30' && f.ov.length === 0 && f.btns === 0, f);
  });

  await scenario('P5-F', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00', init: () => { window.P41_AUTO_DELAY_MS = 60; try { localStorage.setItem('lifeRhythm365_gemini_key_v1', 'K'); } catch (e) {} } });
    const calls = []; await mockAi(page, calls, k => ({ json: k === 'prob' ? PROB_OK : { stance: 'MAINTAIN', headline: 'h', reasons: ['r'], proposals: [{ date: '2026-12-26', newCategory: '이지/회복주', newKm: 5, reason: 'x' }] } }));
    await fillRuns(page, '2026-11-26', '2026-12-24'); await wait(page, 400);
    const n0 = calls.length;
    await page.evaluate(() => p41SetAuto(true)); await wait(page, 700);
    const k1 = calls.map(c => c.kind).join();
    await page.evaluate(() => { state.days['2026-12-24'].gratitude = 'x'; saveState(); }); await wait(page, 400);
    const n1 = calls.length;
    await page.evaluate(() => { const r = ensureDayRecord(TODAY_STR); Object.assign(r.run, { logged: true, type: 'Easy', km: 5, durationSec: 1650, avgHr: 141 }); saveState(); }); await wait(page, 500);
    const k2 = calls.slice(n1).map(c => c.kind).join();
    const ov = await page.evaluate(() => Object.keys(state.marathonOverrides).length);
    check('P5-F1', '자동을 켜면 강도 판단 하루 1번 + 확률 1번, 다른 기록 저장에는 안 부르고 러닝을 저장하면 확률만 갱신 · 계획은 자동으로 안 바뀜', n0 === 0 && k1 === 'judge,prob' && n1 === 2 && k2 === 'prob' && ov === 0, { n0, k1, n1, k2, ov });
    await page.evaluate(async () => { await saveChain; }); await page.reload(); await ready(page); await wait(page, 500);
    check('P5-F2', '같은 날 앱을 다시 열어도 다시 부르지 않음', calls.length === 3, calls.length);
    await page.clock.setFixedTime(new Date('2026-12-26T07:40:00+09:00')); await page.reload(); await ready(page); await wait(page, 500);
    check('P5-F3', '다음 날 처음 열면 강도 판단만 새로', calls.slice(3).map(c => c.kind).join() === 'judge', calls.slice(3).map(c => c.kind));
  });

  await scenario('P5-G', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00' });
    await fillRuns(page, '2026-11-26', '2026-12-24', { skip: ['2026-12-02', '2026-12-17'] });
    const over = [], tiny = [];
    for (const w of [360, 320]) {
      await page.setViewportSize({ width: w, height: 800 }); await wait(page, 250);
      for (const t of ['today', 'workout']) {
        await page.evaluate(x => switchTab(x), t); await wait(page, 100);
        const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, svg: [...document.querySelectorAll('svg[data-p41]')].filter(s => s.getClientRects().length).map(s => s.getBoundingClientRect().width / s.viewBox.baseVal.width) }));
        if (r.sw > w) over.push(`${w} ${t} ${r.sw}`); if (r.svg.some(k => k < 0.98)) tiny.push(`${w} ${t} ${r.svg.map(k => k.toFixed(2))}`);
      }
    }
    check('P5-G1', '320·360px에서 새 카드가 넘치지 않고, 차트 글자가 11px 아래로 줄지 않음', over.length === 0 && tiny.length === 0, { over, tiny });
  });
  await scenario('P5-H', async open => {
    const { page } = await open({ now: '2026-12-25T07:40:00+09:00', panelsDefault: true });
    await page.evaluate(() => switchTab('workout')); await wait(page);
    const a = await page.evaluate(() => Object.fromEntries(['rx', 'traj', 'trend'].map(k => [k, [!document.getElementById(`v6Body-${k}`).classList.contains('is-closed'), document.getElementById(`v6Sum-${k}`).textContent]])));
    await page.evaluate(() => p41Goto('trend')); await wait(page);
    const b = await page.evaluate(() => { const s = document.getElementById('p41AchSvg'); return [!document.getElementById('v6Body-trend').classList.contains('is-closed'), s ? s.getBoundingClientRect().width / s.viewBox.baseVal.width : 1]; });
    check('P5-H1', '기본 보기: 강도 판단·내 위치는 펼침, 추세·확률은 접힘(칩에 요약) · 대시보드에서 바로 열기', a.rx[0] && a.traj[0] && !a.trend[0] && a.trend[1] === '기록 부족' && a.rx[1] && b[0] && b[1] > 0.98, { a, b });
    await page.evaluate(() => { switchTab('monthly'); }); await wait(page);
    await page.evaluate(() => { enterDemoMode(); }).catch(() => {}); await wait(page, 200);
    const d = await page.evaluate(async () => { switchTab('workout'); const n = document.getElementById('p41WorkoutDash').innerText.length; await p41RunProbability(); return [demoMode, n > 20, document.getElementById('toastMsg').textContent]; });
    check('P5-H2', '데모 보기에서도 화면은 정상, AI는 부르지 않음', d[1] && (!d[0] || /데모/.test(d[2])), d);
  });
  /* P5-END */

  // ===== P6. Phase 4.2: 워치 기록 가져오기 (시험용 파일은 모두 여기서 직접 만듦) =====
  // 작은 FIT 만들기: { at:'2026-12-22T06:10:00+09:00', off:분(null=시간대 없음), sport, sub, sec, m, hr, laps:[{m,sec,hr,int}], big, dev, cut }
  const mkFit = a => {
    const out = [], big = !!a.big, t0 = Math.round(Date.parse(a.at) / 1000) - 631065600, dev = !!a.dev;
    const put = (n, v) => { for (let i = 0; i < n; i++) out.push(Math.floor(v / 2 ** (8 * (big ? n - 1 - i : i))) & 255); };
    const T = { 0: 1, 2: 1, 132: 2, 134: 4 }, defs = {};
    const def = (l, g, f, d) => { defs[l] = f; out.push(0x40 | (d ? 0x20 : 0) | l, 0, big ? 1 : 0); put(2, g); out.push(f.length); f.forEach(([id, t]) => out.push(id, T[t], t)); if (d) out.push(1, 0, 3, 0); defs[l].dev = d; };
    const msg = (l, vals) => { out.push(l); defs[l].forEach(([, t], i) => put(T[t], vals[i] ?? (2 ** (8 * T[t]) - 1))); if (defs[l].dev) out.push(9, 9, 9); };
    const sec = a.sec ?? a.laps.reduce((s, l) => s + l.sec, 0), m = a.m ?? a.laps.reduce((s, l) => s + l.m, 0), end = t0 + Math.round(a.elapsed || sec);
    def(0, 20, [[253, 134], [3, 2], [4, 2], [5, 134]], dev);
    const n = Math.min(400, Math.floor(sec / 10)); for (let i = 0; i <= n; i++) msg(0, [t0 + i * 10, a.hr || undefined, 90, Math.round(m * 100 * i / n)]);
    if (!a.cut) {
      def(1, 19, [[253, 134], [2, 134], [7, 134], [8, 134], [9, 134], [15, 2], [23, 0]]); let t = t0;
      (a.laps || []).forEach(l => { msg(1, [t + l.sec, t, l.sec * 1000, l.sec * 1000, Math.round(l.m * 100), l.hr, l.int]); t += l.sec; });
      if (a.vo2) { def(2, 140, [[7, 134]]); msg(2, [Math.round(a.vo2 / 3.5 * 65536)]); }
      def(3, 18, [[253, 134], [2, 134], [5, 0], [6, 0], [7, 134], [8, 134], [9, 134], [16, 2], [17, 2], [18, 2], [22, 132], [193, 2]]);
      msg(3, [end, t0, a.sport ?? 1, a.sub ?? 0, (a.elapsed || sec) * 1000, sec * 1000, Math.round(m * 100), a.hr || undefined, a.maxHr, 90, a.asc, a.rpe ? a.rpe * 10 : undefined]);
      def(4, 34, [[253, 134], [5, 134]]); msg(4, [end, a.off === null ? undefined : end + (a.off ?? 540) * 60]);
    } else { def(3, 12, [[0, 0], [1, 0]]); msg(3, [1, 0]); }
    const h = Buffer.alloc(14); h[0] = 14; h[1] = 0x20; h.writeUInt16LE(2100, 2); h.writeUInt32LE(a.cut ? out.length + 5000 : out.length, 4); h.write('.FIT', 8, 'latin1');
    return Buffer.concat([h, Buffer.from(out), Buffer.alloc(a.cut ? 0 : 2)]);
  };
  const zlib = require('node:zlib');
  const mkZip = files => {
    const parts = [], dir = []; let at = 0;
    files.forEach(([name, buf, store]) => {
      const n = Buffer.from(name), c = store ? buf : zlib.deflateRawSync(buf), h = Buffer.alloc(30), d = Buffer.alloc(46);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(store ? 0 : 8, 8); h.writeUInt32LE(c.length, 18); h.writeUInt32LE(buf.length, 22); h.writeUInt16LE(n.length, 26);
      d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(store ? 0 : 8, 10); d.writeUInt32LE(c.length, 20); d.writeUInt32LE(buf.length, 24); d.writeUInt16LE(n.length, 28); d.writeUInt32LE(at, 42);
      parts.push(h, n, c); dir.push(d, n); at += 30 + n.length + c.length;
    });
    const e = Buffer.alloc(22), dl = dir.reduce((s, b) => s + b.length, 0); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(dl, 12); e.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, ...dir, e]);
  };
  const mkTcx = (iso, laps, sport = 'Running') => Buffer.from(`<?xml version="1.0"?><TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="${sport}"><Id>${iso}</Id>${laps.map(l => `<Lap StartTime="${iso}"><TotalTimeSeconds>${l.sec}</TotalTimeSeconds><DistanceMeters>${l.m}</DistanceMeters><AverageHeartRateBpm><Value>${l.hr}</Value></AverageHeartRateBpm><MaximumHeartRateBpm><Value>${l.hr + 9}</Value></MaximumHeartRateBpm><Intensity>${l.int ? 'Resting' : 'Active'}</Intensity></Lap>`).join('')}</Activity></Activities></TrainingCenterDatabase>`);
  // 정북으로 일정하게 달린 GPX: 위도 1도 = 111.195km
  const mkGpx = (iso, km, spk, hr) => { const n = 60, t = Date.parse(iso); return Buffer.from(`<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:g="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"><trk><name>x</name><type>running</type><trkseg>${Array.from({ length: n + 1 }, (_, i) => `<trkpt lat="${37 + km / 111.19493 * i / n}" lon="127"><time>${new Date(t + km * spk * 1000 * i / n).toISOString()}</time><extensions><g:TrackPointExtension><g:hr>${hr}</g:hr><g:cad>88</g:cad></g:TrackPointExtension></extensions></trkpt>`).join('')}</trkseg></trk></gpx>`); };
  const F = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer });
  const toLog = async page => { await page.evaluate(() => { switchTab('workout'); p4ToggleAll(true); }); await wait(page); };
  const pick = async (page, files) => { await page.setInputFiles('#p42File', files); await page.waitForSelector('#p42Modal.is-open', { timeout: 15000 }); await wait(page, 60); };
  const list = page => page.evaluate(() => [...document.querySelectorAll('#p42List [data-day]')].map(r => ({ d: r.dataset.day, on: r.querySelector('input').checked, dis: r.querySelector('input').disabled, tag: r.querySelector('.ms3-badge').innerText, t: r.querySelector('label').innerText.replace(/\s+/g, ' ') })));
  const run = (page, d) => page.evaluate(d => { const r = state.days[d]; return r ? { ...r.run, done: r.workoutDone, slots: Object.values(r.slotChecks).filter(Boolean).length } : null; }, d);
  const shoeKm = page => page.evaluate(() => state.shoes.map(s => s.mileageKm));
  const save = async page => { await page.click('#p42BtnSave'); await wait(page, 120); };
  const KM = (n, spk, hr, int) => Array.from({ length: n }, () => ({ m: 1000, sec: spk, hr, int }));
  const INTV = [{ m: 2000, sec: 660, hr: 135, int: 2 }, ...Array.from({ length: 5 }, () => [{ m: 1000, sec: 238, hr: 172, int: 5 }, { m: 400, sec: 170, hr: 150, int: 4 }]).flat(), { m: 1000, sec: 345, hr: 140, int: 3 }];
  const FIT_INT = { at: '2026-12-22T06:10:00+09:00', laps: INTV, hr: 158, maxHr: 181, vo2: 57, asc: 24, elapsed: 3100 };
  const NOW6 = { now: '2026-12-25T09:00:00+09:00' };

  await scenario('P6-A', async open => {
    const { page, o } = await open(NOW6);
    await page.evaluate(() => { const r = ensureDayRecord('2026-12-20'); r.run.logged = true; r.run.type = 'Easy'; r.run.km = 5; r.run.shoeId = r.run.appliedShoeId = state.shoes[0].id; r.run.appliedKm = 5; saveState(); });
    await toLog(page); const s0 = await shoeKm(page), n0 = o.requests.length;
    await pick(page, F('123456.zip', mkZip([['123456_ACTIVITY.fit', mkFit(FIT_INT)]])));
    const l = await list(page);
    check('P6-A1', '가민 원본 zip(FIT) → 날짜·거리·시간·심박·본훈련 5×1000m을 읽어 미리보기 (저장 전에는 기록 그대로)', l.length === 1 && l[0].d === '2026-12-22' && l[0].on && l[0].tag === '새 기록' && /트랙 인터벌/.test(l[0].t) && /10\.00km · 50:45 · 5:05\/km/.test(l[0].t) && /심박 158/.test(l[0].t) && /케이던스 180/.test(l[0].t) && /본훈련 5×1000m @3:58/.test(l[0].t) && /VO₂max 57/.test(l[0].t) && !(await run(page, '2026-12-22'))?.logged, l);
    await save(page);
    const r = await run(page, '2026-12-22'), s1 = await shoeKm(page), db = await stored(page);
    check('P6-A2', '저장: 거리·움직인 시간·심박·케이던스·본훈련·완료 표시, 시간표 운동 칸과 저장소까지 반영', r.logged && r.km === 10 && r.durationSec === 3045 && r.avgHr === 158 && r.cadence === 180 && r.vo2 === 57 && r.type === 'Interval' && r.planStatus === '완료' && r.done === true && JSON.stringify(r.mainSet) === JSON.stringify({ reps: 5, repM: 1000, paceSec: 238, recovery: '조깅' }) && db.days['2026-12-22'].run.km === 10 && r.watch.maxHr === 181 && r.watch.asc === 24, r);
    check('P6-A3', '러닝화: 최근에 신은 신발에 10km를 한 번만 더함', Math.round((s1[0] - s0[0]) * 10) === 100 && r.appliedKm === 10 && r.appliedShoeId === r.shoeId, { s0, s1 });
    const ev = await page.evaluate(() => JSON.stringify(p41Debug()));
    check('P6-A4', '가져온 본훈련·VO₂max가 달성 확률 근거로 쓰임 · 파일 내용은 밖으로 보내지 않음(요청 0건) · 좌표 저장 안 함', /인터벌 5×1000m/.test(ev) && /워치 VO₂max 57/.test(ev) && o.requests.length === n0 && !/"lat"|"lon"/.test(JSON.stringify(db)), o.requests.slice(n0));
  });

  await scenario('P6-B', async open => {
    const { page } = await open(NOW6); await toLog(page);
    const lsd = [...KM(22, 322, 146, 0)], iso = '2026-12-18T21:00:00Z';
    await pick(page, [
      F('a.tcx', mkTcx(iso, lsd)), F('a.fit', mkFit({ at: iso, laps: lsd, hr: 146, big: true, dev: true })), F('b.gpx', mkGpx('2026-12-19T22:00:00Z', 9, 345, 138)),
      F('all.zip', mkZip([['x/ride.fit', mkFit({ at: '2026-12-21T07:00:00+09:00', sport: 2, sec: 3600, m: 30000, laps: [] })], ['x/tread.fit.gz', zlib.gzipSync(mkFit({ at: '2026-12-23T06:00:00+09:00', sub: 1, laps: KM(7, 340, 135, 0), hr: 135, rpe: 3 })), true], ['x/memo.txt', Buffer.from('hello')], ['x/bad.fit', Buffer.from('not a fit file at all')]]))
    ]);
    const l = await list(page), t = await T(page, '#p42List');
    check('P6-B1', 'FIT·TCX·GPX·zip·gz를 한 번에: 같은 활동은 하나로, 자전거는 빼고, 깨진 파일은 이름과 이유를 알림', l.map(x => x.d).join() === '2026-12-23,2026-12-20,2026-12-19' && /러닝이 아닌 활동 1개/.test(t) && /읽지 못한 파일 1개: bad\.fit/.test(t) && !/memo/.test(t), { l, t: t.slice(0, 300) });
    check('P6-B2', 'GPX 거리 계산(하버사인)이 1% 안쪽 · 이지런 1km 자동 랩은 인터벌로 오해하지 않음 · 트레드밀 표시', /9\.00km · 51:45 · 5:45\/km · 심박 138 · 케이던스 176/.test(l[1].t) && /22\.00km · 1:58:04 · 5:22\/km/.test(l[2].t) && !/본훈련/.test(l[2].t) && /트레드밀/.test(l[0].t), l);
    await save(page);
    const a = await run(page, '2026-12-19'), b = await run(page, '2026-12-23');
    check('P6-B3', '빅엔디언·추가 칸이 있는 FIT도 정확 · 워치에 적은 RPE와 트레드밀 여부 저장 · 처방 종류(LSD) 따름', a.km === 22 && a.type === 'LSD' && a.watch.src === 'FIT' && a.watch.parts.length === 1 && b.isTreadmill === true && b.rpe === 3 && b.type === 'Easy' && a.rpe === 5, { a, b });
  });

  await scenario('P6-C', async open => {
    const { page } = await open(NOW6); await toLog(page);
    const en = '\uFEFFActivity Type,Date,Favorite,Title,Distance,Calories,Time,Avg HR,Max HR,Avg Run Cadence,Avg Pace,Total Ascent\n'
      + 'Running,2026-12-20 07:12:33,false,"서울, 러닝","9.02","610","00:51:45","138","152","176","5:44","1,012"\nTrack Running,2026-12-22 06:10:00,false,"Track","10,000","700","00:50:45","158","181","180","5:05","--"\n'
      + 'Cycling,2026-12-21 08:00:00,false,"Ride","30.00","500","01:00:00","120","140","--","--","--"\nRunning,2026-05-10 07:00:00,false,"옛날","10.00","600","00:55:00","--","--","--","5:30","--"\n';
    await pick(page, F('Activities.csv', Buffer.from(en)));
    const l = await list(page), t = await T(page, '#p42List');
    check('P6-C1', '활동 목록 CSV(영어): 트랙의 10,000m는 10km로, 자전거는 제외, 빈 심박(--)은 없음으로', l.length === 3 && /9\.02km · 51:45/.test(l[1].t) && /10\.00km · 50:45/.test(l[0].t) && /심박 없음/.test(l[2].t) && /러닝이 아닌 활동 1개/.test(t), l);
    check('P6-C2', '마라톤 계획 시작 전 기록은 꺼 두고 알림 (원하면 켤 수 있음)', l[2].d === '2026-05-10' && !l[2].on && !l[2].dis && /전 1일은 꺼 두었어요/.test(t) && /2일 저장/.test(await T(page, '#p42BtnSave')), t.slice(0, 200));
    await page.evaluate(() => p42Close());
    const heads = await page.evaluate(async () => {
      const go = async s => { const r = await p42Parse('x.csv', new TextEncoder().encode(s)); return r.out.map(o => [o.start, o.run, Math.round(o.m), o.sec, o.hr, o.cad]); };
      return [await go('활동 종류,날짜,즐겨찾기,제목,거리,칼로리,시간,평균 심박,최대 심박,평균 달리기 케이던스\n러닝,2026-12-20 07:12,false,a,9.02,610,00:51:45,138,152,176\n'),
        await go('활동 유형;일자;거리(km);시간;평균 심박수 (bpm)\n트레일 러닝;2026. 12. 20. 오후 7:12;9,02;51:45;138\n'), await go('Date\tDistance\tTime\n2026/12/20 7:12 PM\t9.02\t51:45\n')];
    });
    check('P6-C3', '한국어 머리글·세미콜론·탭·오전/오후·쉼표 소수점도 읽음', JSON.stringify(heads) === JSON.stringify([[['2026-12-20T07:12', true, 9020, 3105, 138, 176]], [['2026-12-20T19:12', true, 9020, 3105, 138, 0]], [['2026-12-20T19:12', true, 9020, 3105, 0, 0]]]), heads);
    await pick(page, F('etc.csv', Buffer.from('이름,값\n가,1\n')));
    check('P6-C4', '활동 목록이 아닌 CSV는 첫 줄을 보여 주고 저장 버튼을 막음', /날짜·거리 열을 찾지 못했어요 \(첫 줄: 이름, 값\)/.test(await T(page, '#p42List')) && await page.isDisabled('#p42BtnSave'));
  });

  await scenario('P6-D', async open => {
    const { page } = await open(NOW6);
    await page.evaluate(() => {
      const put = (d, o) => { const r = ensureDayRecord(d); Object.assign(r.run, { logged: true, type: 'Easy', shoeId: state.shoes[0].id, appliedShoeId: state.shoes[0].id, appliedKm: o.km, rpe: 7, memo: '직접 쓴 메모' }, o); r.workoutDone = true; };
      put('2026-12-22', { type: 'Interval', km: 9.8 }); put('2026-12-20', { km: 5 }); const s = ensureDayRecord('2026-12-23'); s.workoutDone = false; s.run.planStatus = '미수행'; s.run.memo = '미수행'; saveState(); renderAll();
    });
    await toLog(page); const s0 = await shoeKm(page);
    await pick(page, [F('i.fit', mkFit(FIT_INT)), F('e.fit', mkFit({ at: '2026-12-20T07:00:00+09:00', laps: KM(9, 345, 138, 0), hr: 138 })), F('r.fit', mkFit({ at: '2026-12-23T07:00:00+09:00', laps: KM(4, 345, 138, 0), hr: 138 }))]);
    const l = await list(page), near = await page.evaluate(() => document.querySelector('[data-day="2026-12-22"]').innerText.includes('달라요'));
    check('P6-D1', '이미 적은 날은 "빈칸 채우기"가 기본 · 거리가 많이 다르면(5km↔9km) 꺼 두고 알림', l[1].tag === '빈칸 채우기' && l[1].on && l[2].tag === '빈칸 채우기' && !l[2].on && /적어 둔 5km와 달라요/.test(l[2].t) && !near && l[0].tag === '새 기록' && l[0].on, l);
    await page.evaluate(() => document.querySelectorAll('#p42List details').forEach(d => { d.open = true; }));
    await page.selectOption('[aria-label="12/20 기존 기록 처리"]', 'replace'); await wait(page, 60); await save(page);
    const a = await run(page, '2026-12-22'), b = await run(page, '2026-12-20'), c = await run(page, '2026-12-23'), s1 = await shoeKm(page);
    check('P6-D2', '빈칸 채우기: 적어 둔 거리·RPE·메모는 그대로, 시간·심박·본훈련만 채움', a.km === 9.8 && a.rpe === 7 && a.memo === '직접 쓴 메모' && a.durationSec === 3045 && a.avgHr === 158 && a.mainSet.reps === 5 && a.appliedKm === 9.8, a);
    check('P6-D3', '워치 값으로 교체: 거리·심박은 워치 값, 메모는 유지 · 미수행 날은 부분완료로 바뀌고 "미수행" 메모 삭제', b.km === 9 && b.avgHr === 138 && b.memo === '직접 쓴 메모' && c.km === 4 && c.planStatus === '부분완료' && c.done === true && c.memo === '', { b, c });
    check('P6-D4', '러닝화 거리: 5→9km 차이(+4)와 새 기록(+4)만 더해짐', Math.round((s1[0] - s0[0]) * 10) === 80, { s0, s1 });
  });

  await scenario('P6-E', async open => {
    const { page } = await open(NOW6); await toLog(page);
    await page.evaluate(() => { const r = ensureDayRecord('2026-12-16'); Object.assign(r.run, { logged: true, type: 'Easy', km: 8, shoeId: state.shoes[1].id, appliedShoeId: state.shoes[1].id, appliedKm: 8 }); saveState(); });
    const am = mkFit({ at: '2026-12-20T06:00:00+09:00', laps: KM(6, 340, 140, 0), hr: 140 }), pm = mkFit({ at: '2026-12-20T18:00:00+09:00', laps: KM(3, 360, 130, 0), hr: 130 });
    await pick(page, F('am.fit', am)); await save(page);
    await pick(page, F('am.fit', am)); const l1 = await list(page);
    check('P6-E1', '같은 파일을 다시 고르면 "이미 가져옴" — 거리가 두 번 더해지지 않음', l1[0].tag === '이미 가져옴' && l1[0].dis && await page.isDisabled('#p42BtnSave'), l1);
    await page.evaluate(() => p42Close());
    await pick(page, [F('am.fit', am), F('pm.fit', pm)]); const l2 = await list(page); await save(page);
    const r = await run(page, '2026-12-20'), s = await shoeKm(page);
    check('P6-E2', '같은 날 저녁 러닝만 더함: 6+3=9km, 심박은 시간 비중 평균(137)', l2[0].tag === '거리 더하기' && l2[0].t.includes('👟') && /3\.00km/.test(l2[0].t) && r.km === 9 && r.durationSec === 3120 && r.avgHr === 137 && r.appliedKm === 9 && r.watch.parts.length === 2 && r.planStatus === '완료', { l2, r, s });
    await pick(page, F('Activities.csv', Buffer.from('Activity Type,Date,Distance,Time\nRunning,2026-12-22 06:10:20,10.00,00:50:45\n'))); await save(page);
    await pick(page, F('i.fit', mkFit(FIT_INT))); const l3 = await list(page); await save(page); const q = await run(page, '2026-12-22');
    check('P6-E3', 'CSV로 먼저 넣은 날에 원본 FIT을 넣으면 빠진 심박·본훈련만 채움 (거리·신발은 그대로)', l3[0].tag === '빈칸 채우기' && q.km === 10 && q.avgHr === 158 && q.mainSet?.reps === 5 && q.appliedKm === (q.shoeId ? 10 : 0) && q.watch.parts.length === 1, { l3, q });
    const both = await (async () => { await page.evaluate(() => { state.days['2026-12-23'] && delete state.days['2026-12-23']; }); await pick(page, [F('1.fit', mkFit({ at: '2026-12-23T06:00:00+09:00', laps: KM(4, 345, 138, 0), hr: 138 })), F('2.fit', mkFit({ at: '2026-12-23T19:00:00+09:00', laps: KM(3, 345, 138, 0), hr: 138 }))]); return list(page); })();
    check('P6-E4', '하루 두 번 뛴 파일을 함께 고르면 한 줄로 합침', both.length === 1 && /7\.00km/.test(both[0].t) && /활동 2개 합침/.test(both[0].t), both);
  });

  await scenario('P6-F', async open => {
    const { page, ctx, o } = await open(NOW6);
    await page.evaluate(() => { const r = ensureDayRecord('2026-12-20'); Object.assign(r.run, { logged: true, type: 'Easy', km: 5, shoeId: state.shoes[0].id, appliedShoeId: state.shoes[0].id, appliedKm: 5, memo: '원래' }); r.workoutDone = true; saveState(); renderAll(); });
    await toLog(page); const s0 = await shoeKm(page), d0 = await page.evaluate(() => JSON.stringify(state.days['2026-12-20'].run)), had22 = await page.evaluate(() => !!state.days['2026-12-22']);
    await pick(page, [F('i.fit', mkFit(FIT_INT)), F('e.fit', mkFit({ at: '2026-12-20T07:00:00+09:00', laps: KM(9, 345, 138, 0), hr: 138 })), F('r.fit', mkFit({ at: '2026-12-23T07:00:00+09:00', laps: KM(7, 345, 138, 0), hr: 138 }))]);
    await page.evaluate(() => { document.querySelectorAll('#p42List details').forEach(d => { d.open = true; }); }); await page.selectOption('[aria-label="12/20 기존 기록 처리"]', 'replace'); await wait(page, 60); await save(page); await page.evaluate(() => saveChain);
    await page.reload(); await ready(page); await wait(page); await toLog(page);
    await page.evaluate(() => { state.days['2026-12-23'].run.memo = '가져온 뒤 고침'; saveState(); });
    o.dialogs.length = 0; await page.click('text=가져오기 되돌리기'); await wait(page, 150);
    const s1 = await shoeKm(page), x = await page.evaluate(() => ({ a: state.days['2026-12-20'].run, has22: !!state.days['2026-12-22'], l22: !!state.days['2026-12-22']?.run.logged, c: state.days['2026-12-23'].run.km, last: state.watchImportLast, btn: document.getElementById('p42Box').innerText.includes('되돌리기') })), t = await toast(page);
    const same = ['logged', 'type', 'km', 'durationSec', 'avgHr', 'memo', 'appliedKm', 'appliedShoeId', 'rpe'].every(k => JSON.parse(d0)[k] === x.a[k]) && !x.a.watch;
    check('P6-F1', '새로고침 뒤에도 되돌리기: 이전 기록·러닝화 거리 복원, 없던 날은 삭제, 그 뒤 고친 날은 유지', same && !x.l22 && x.has22 === had22 && x.c === 7 && Math.round((s1[0] - s0[0]) * 10) === 70 && !x.last && !x.btn && /2일을 가져오기 전으로/.test(t) && /고친 1일은 그대로/.test(t) && o.dialogs.length === 1, { x, s0, s1, t });
  });

  await scenario('P6-G', async open => {
    const { page } = await open(NOW6);
    const r = await page.evaluate(() => {
      const L = (m, sec, int) => ({ m, sec, hr: 150, int }), rep = (n, f) => Array.from({ length: n }, f).flat(), D = p42DetectMain;
      return {
        autoEasy: D(rep(10, (_, i) => L(1000, 330 + (i % 3) * 14, 0)), 'Easy'), autoLsd: D([...rep(18, () => L(1000, 325, 0)), ...rep(4, () => L(1000, 285, 0))], 'LSD'),
        plain: D([L(2000, 660, 0), ...rep(10, () => [L(400, 96, 0), L(200, 90, 0)]), L(1500, 520, 0)], 'Interval'),
        stand: D([L(2000, 660, 0), ...rep(6, () => [L(1000, 236, 0), L(5, 60, 0)]), L(1500, 520, 0)], 'Interval'),
        tempoAuto: D([L(1000, 330, 0), L(1000, 325, 0), ...rep(8, (_, i) => L(1000, 262 + i % 3, 0)), L(1000, 335, 0), L(1000, 340, 0)], 'Tempo'),
        cruise: D([L(2000, 660, 2), ...rep(3, () => [L(2000, 526, 0), L(400, 170, 4)]), L(1000, 345, 3)], 'Tempo'),
        tempoFlag: D([L(2000, 660, 2), L(8000, 2112, 0), L(1000, 345, 3)], 'Tempo'), mp: D([L(1000, 330, 0), L(1000, 326, 0), ...rep(8, () => L(1000, 281, 0)), L(1000, 335, 0)], 'MP'),
        even: D(rep(10, (_, i) => L(1000, 300 + i % 2 * 3, 0)), 'Tempo'), none: D([], 'Interval')
      };
    });
    const f = x => x && `${x.reps}x${x.repM}@${x.paceSec}${x.recovery}`;
    check('P6-G1', '이지런·LSD의 1km 자동 랩은 본훈련으로 보지 않음 · 페이스가 고른 달리기도 억지로 만들지 않음', !r.autoEasy && !r.autoLsd && !r.even && !r.none, r);
    check('P6-G2', '표시 없는 랩도 빠른/느린 구간으로 반복 횟수·거리·페이스를 찾음 (10×400m, 제자리 휴식 6×1000m)', f(r.plain) === '10x400@240조깅' && f(r.stand) === '6x1000@236정지', [f(r.plain), f(r.stand)]);
    check('P6-G3', '템포·MP: 이어 달린 구간은 1×8km로, 크루즈는 3×2km로', f(r.tempoAuto) === '1x8000@263' && f(r.cruise) === '3x2000@263조깅' && f(r.tempoFlag) === '1x8000@264' && f(r.mp) === '1x8000@281', [f(r.tempoAuto), f(r.cruise), f(r.tempoFlag), f(r.mp)]);
  });

  await scenario('P6-H', async open => {
    const { page } = await open(NOW6); await toLog(page);
    const bin = b => b.toString('base64'), parse = (n, b) => page.evaluate(async ([n, s]) => { try { return await p42Parse(n, Uint8Array.from(atob(s), c => c.charCodeAt(0))); } catch (e) { return { err: e.message }; } }, [n, bin(b)]);
    const fit = mkFit({ at: '2026-12-23T06:00:00+09:00', laps: KM(7, 340, 135, 0), hr: 135 }), cut = await parse('c.fit', mkFit({ at: '2026-12-23T06:00:00+09:00', laps: KM(7, 340, 135, 0), hr: 135, cut: true }));
    check('P6-H1', '배터리가 나가 요약 없이 끊긴 FIT은 초 단위 기록으로 거리·시간·심박을 되살림', cut.out?.length === 1 && cut.out[0].run && Math.abs(cut.out[0].m - 7000) < 1 && cut.out[0].sec === 2380 && cut.out[0].hr === 135, cut);
    let crash = 0, hang = 0; for (let i = 0; i < 60; i++) { const b = Buffer.from(fit); for (let k = 0; k < 12; k++) b[14 + (i * 7919 + k * 104729) % (b.length - 14)] = (i * 31 + k * 17) & 255; const t = Date.now(), r = await parse('f.fit', i % 2 ? b : b.subarray(0, 40 + i * 37)); if (r.err && !/[가-힣]/.test(r.err)) crash++; if (Date.now() - t > 2000) hang++; }
    check('P6-H2', '깨진 FIT 60가지를 넣어도 멈추거나 알 수 없는 오류가 나지 않음', !crash && !hang, { crash, hang });
    const away = await parse('n.fit', mkFit({ at: '2026-12-22T22:30:00-05:00', off: -300, laps: KM(5, 340, 135, 0), hr: 135 })), notz = await parse('z.fit', mkFit({ at: '2026-12-23T00:20:00+09:00', off: null, laps: KM(5, 340, 135, 0), hr: 135 }));
    check('P6-H3', '해외에서 뛴 기록은 현지 날짜로 · 시간대가 없는 파일은 이 기기 시간대로', away.out[0].start === '2026-12-22T22:30' && notz.out[0].start === '2026-12-23T00:20', [away.out[0].start, notz.out[0].start]);
    await pick(page, [F('<img src=x onerror=window.__x=1>.fit', Buffer.from('zzzzzzzzzzzzzzzz')), F('plan.xlsx', mkZip([['xl/workbook.xml', Buffer.from('<x/>')]])), F('future.fit', mkFit({ at: '2026-12-27T06:00:00+09:00', laps: KM(5, 340, 135, 0), hr: 135 })), F('t.zip', mkZip([['a.fit', fit]]).subarray(0, 200))]);
    const l = await list(page), t = await T(page, '#p42List');
    check('P6-H4', '이상한 이름·엑셀 계획표·끊긴 zip은 이유를 알림(태그 실행 없음) · 미래 날짜는 저장 못 함', !(await page.evaluate(() => window.__x)) && /엑셀 파일이에요/.test(t) && /끝까지 받아지지/.test(t) && l.length === 1 && l[0].dis && /미래 날짜/.test(l[0].t), t.slice(0, 400));
    await page.evaluate(() => p42Close());
    await page.evaluate(() => { demoMode = true; }); await page.setInputFiles('#p42File', F('a.fit', fit)); await wait(page, 200);
    check('P6-H5', '데모 보기 중에는 가져오지 않음', /데모 보기 중/.test(await toast(page)) && !(await page.evaluate(() => document.getElementById('p42Modal')?.classList.contains('is-open'))));
    await page.evaluate(() => { demoMode = false; });
  });

  await scenario('P6-I', async open => {
    const { page } = await open({ ...NOW6, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } });
    await page.setViewportSize({ width: 320, height: 640 }); await toLog(page);
    await page.evaluate(() => { state.shoes[0].name = '아주 긴 이름의 러닝화 프로 맥스 울트라 에디션 2026 네이비'; renderAll(); });
    await pick(page, [F('i.fit', mkFit(FIT_INT)), F('l.fit', mkFit({ at: '2026-12-19T06:00:00+09:00', laps: KM(22, 322, 146, 0), hr: 146 })), ...Array.from({ length: 6 }, (_, i) => F(`d${i}.fit`, mkFit({ at: `2026-12-0${i + 2}T06:00:00+09:00`, laps: KM(8, 335, 140, 0), hr: 140 })))]);
    await page.evaluate(() => document.querySelectorAll('#p42List details').forEach(d => { d.open = true; })); await wait(page, 80);
    const u = await page.evaluate(() => { const m = document.getElementById('p42Modal'), sheet = m.firstElementChild, li = document.getElementById('p42List'), box = document.getElementById('p42Box'); const vis = e => e.getClientRects().length; const all = [...m.querySelectorAll('*'), ...box.querySelectorAll('*')].filter(vis);
      return { page: document.documentElement.scrollWidth, list: li.scrollWidth - li.clientWidth, scroll: li.scrollHeight > li.clientHeight, foot: document.getElementById('p42BtnSave').getBoundingClientRect().bottom <= innerHeight, sheet: sheet.getBoundingClientRect().width, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, noname: [...m.querySelectorAll('input,select,button')].filter(e => !e.getAttribute('aria-label') && !e.innerText?.trim()).length }; });
    check('P6-I1', '320px 화면: 옆으로 넘치지 않고 목록만 스크롤, 저장 버튼은 항상 보임 · 11px 미만 글자·이름 없는 칸 없음', u.page <= 320 && u.list <= 0 && u.scroll && u.foot && !u.small && !u.noname, u);
    const f = await page.evaluate(() => { const s = document.querySelector('[aria-label="12/22 체감 강도 RPE"]'); s.focus(); s.value = '9'; s.dispatchEvent(new Event('change')); return document.activeElement.getAttribute('aria-label'); });
    await page.selectOption('[aria-label="12/19 훈련 종류"]', 'MP'); await wait(page, 50);
    const c0 = await T(page, '#p42BtnSave'); await page.click('text=모두 해제'); const c1 = await T(page, '#p42BtnSave'); await page.click('text=모두 선택'); await page.uncheck('[aria-label="12/2 기록 저장"]'); const c2 = await T(page, '#p42BtnSave');
    await save(page); const a = await run(page, '2026-12-22'), b = await run(page, '2026-12-19'), no = await run(page, '2026-12-02');
    check('P6-I2', '고른 RPE·훈련 종류가 저장되고, 끈 날은 저장하지 않음 · 바꾼 칸의 포커스 유지', f === '12/22 체감 강도 RPE' && c0 === '8일 저장' && c1 === '저장할 기록 없음' && c2 === '7일 저장' && a.rpe === 9 && b.type === 'MP' && b.rpe === 6 && !no?.logged, { c0, c1, c2, f });
    await pick(page, F('i.fit', mkFit(FIT_INT))); await page.keyboard.press('Escape'); const closed = await page.evaluate(() => !document.getElementById('p42Modal').classList.contains('is-open'));
    await page.evaluate(() => { onPickDate('2026-12-22'); switchTab('workout'); }); await wait(page, 100);
    const shown = await page.evaluate(() => document.getElementById('p42Box').innerText.replace(/\s+/g, ' ')); await page.evaluate(() => saveWorkoutSession()); await wait(page, 120); const again = await run(page, '2026-12-22');
    check('P6-I3', 'Esc로 닫힘 · 가져온 날에 출처 표시 · 입력칸에서 다시 저장해도 거리·본훈련·출처가 유지', closed && /워치 기록이에요 \(FIT\) · 최대 심박 181 · 상승 24m/.test(shown) && again.km === 10 && again.durationSec === 3045 && again.mainSet?.reps === 5 && again.watch?.parts?.length === 1 && again.appliedKm === (again.shoeId ? 10 : 0), { shown: shown.slice(0, 160), again });
  });
  /* P6-END */

  // ===== P7. Phase 4.3: 주간 리뷰 =====
  const SUN7 = { now: '2026-12-27T20:00:00+09:00' };
  // 12/14~12/27 두 주의 습관을 정해진 값으로 채움 (월~일 7글자: o=O, x=X, -=안 적음)
  const fillHabits = (page, mon, o) => page.evaluate(([mon, o]) => {
    for (let i = 0; i < 7; i++) {
      const d = addDaysYmd(mon, i), r = ensureDayRecord(d), t = (k, on, off) => { const c = (o[k] || '-------')[i]; return c === 'o' ? on : c === 'x' ? off : null; };
      const w = t('wake', '05:00', '06:30'); if (w) r.wakeTime = w; r.fastingSuccess = t('fasting', true, false); r.sober = t('sober', true, false); r.meditationDone = t('meditation', true, false);
      const p = t('reading', 20, 5); r.pagesReadToday = p === null ? 0 : p;
    }
    saveState(); renderAll();
  }, [mon, o]);
  const goReview = async (page, mon) => { await page.evaluate(m => p43Goto(m), mon); await wait(page, 120); };
  const rv = (page, mon) => page.evaluate(m => { const x = p43Debug(m); return { pct: x.stats.pct, ok: x.stats.ok, tot: x.stats.tot, none: x.stats.none, h: Object.fromEntries(Object.entries(x.stats.h).map(([k, c]) => [k, `${c.ok}/${c.ok + c.bad}`])), run: x.stats.run, pages: x.stats.pages, high: x.high.map(y => y[1]), props: x.run.props.map(p => [p.date.slice(5), p.newCategory, p.newKm]), after: x.run.after, note: x.run.note, reasons: x.run.reasons, stance: x.run.stance, can: x.canPlan, review: x.review }; }, mon);
  const H1 = { wake: 'oooxooo', fasting: 'ooooooo', sober: 'ooooooo', reading: 'oooxooo', meditation: 'oxoxoxo' }, H0 = { wake: 'xxooooo', fasting: 'oxoxoxo', sober: 'ooooxoo', reading: 'ooooooo', meditation: 'ooooooo' };

  await scenario('P7-A', async open => {
    const { page } = await open(SUN7);
    await fillRuns(page, '2026-11-26', '2026-12-27'); await fillHabits(page, '2026-12-21', H1); await fillHabits(page, '2026-12-14', H0);
    const today = await page.evaluate(() => document.getElementById('p43Prompt')?.innerText || ''); await page.click('#p43Prompt'); await wait(page, 150);
    const v = await rv(page, '2026-12-21'), t = await T(page, '#p43Body'), where = await page.evaluate(() => ({ tab: activeTab, open: !document.getElementById('v6Body-review').classList.contains('is-closed'), next: document.getElementById('v6Acc-review').nextElementSibling.id }));
    check('P7-A1', '일요일 오늘 탭 안내 → 누르면 시간표·주간 탭의 주간 리뷰(주간 계획 바로 위)가 열림', /이번 주 돌아보고/.test(today) && where.tab === 'timetable' && where.open && where.next === 'v6Acc-weekplan', { today, where });
    const hand = await page.evaluate(() => { let ok = 0, tot = 0, km = 0, plan = 0; for (let i = 0; i < 7; i++) { const d = addDaysYmd('2026-12-21', i), e = evaluateExcelVerdicts(d, state.days[d]); ['wake', 'fasting', 'workout', 'reading', 'meditation', 'sober'].forEach(k => { if (e[k] === 'ok') ok++; if (e[k] === 'ok' || e[k] === 'bad') tot++; }); km += state.days[d].run.logged ? state.days[d].run.km : 0; plan += ms3PlanFor(d).km; } return { ok, tot, km, plan }; });
    check('P7-A2', '습관 달성·러닝 합계가 6대 판정·계획표를 직접 더한 값과 같음 · 지난주와 비교', v.ok === hand.ok && v.tot === hand.tot && v.run.act === hand.km && v.run.init === hand.plan && v.h.meditation === '4/7' && v.h.wake === '6/7' && /지난주보다 [▲▼]\d+%p/.test(t) && t.includes(`${v.pct}%`) && /핵심 3\/3회/.test(t), { v, hand });
    check('P7-A3', '눈에 띄는 점: 모두 지킨 습관 · 가장 약한 습관과 놓친 요일', v.high.some(x => /단식 · 운동 · 금주/.test(x)) && v.high.some(x => x === '명상이 가장 약했어요 (4/7). 놓친 날: 화 · 목 · 토'), v.high);
    check('P7-A4', '잘 지킨 주에는 러닝 완화안 없이 "계획대로" · 늘리는 제안도 하지 않음 · 집중 습관은 명상 6일 추천', v.stance !== 'EASE' && v.props.length === 0 && /● 계획대로/.test(t) && /명상 \(추천\)/.test(t) && await page.inputValue('[aria-label="목표 일수"]') === '6', { st: v.stance, r: v.reasons });
    const marks = await page.evaluate(() => { document.querySelectorAll('#p43Body details').forEach(d => { d.open = true; }); return [...document.querySelectorAll('#p43Body tbody tr')].map(r => r.innerText.replace(/\s+/g, ' ').trim()); });
    check('P7-A5', '습관별 표: 요일별 O/X와 이번 주·지난주 횟수', marks.length === 6 && marks[4] === '명상 O X O X O X O 4/7 7/7' && marks[1] === '단식 O O O O O O O 7/7 4/7', marks);
  });

  await scenario('P7-B', async open => {
    const { page, ctx } = await open(SUN7);
    await fillRuns(page, '2026-11-26', '2026-12-27'); await fillHabits(page, '2026-12-21', H1);
    await page.evaluate(() => {
      const w = ensureWeekPlan('2026-12-21'); w.top3Work = [{ id: 'a1', title: '보고서', done: true }, { id: 'a2', title: '교육 자료', done: false }, { id: 'a3', title: '점검표', done: false }];
      w.familyBlocks = [{ id: 'f1', slot: '수 19:00', title: '저녁 식사', done: true }]; w.shopping = [{ id: 's1', text: '우유', done: true }, { id: 's2', text: '에너지젤', done: false }];
      const n = ensureWeekPlan('2026-12-28'); n.top3Work[0].title = '교육 자료'; n.top3Work[1].title = '이미 적은 일'; saveState(); renderAll();
    });
    await goReview(page, '2026-12-21'); const ov0 = await page.evaluate(() => JSON.stringify([state.marathonOverrides, state.weeks['2026-12-28']]));
    const t = await T(page, '#p43Body');
    check('P7-B1', '못 끝낸 업무·가족 시간·남은 장보기를 제안 (끝낸 일과 다음 주에 이미 있는 일은 뺌) · 누르기 전에는 다음 주 그대로', /못 끝낸 업무 1개 넘기기 점검표/.test(t.replace(/\s+/g, ' ')) && /남은 장보기 1개 넘기기 에너지젤/.test(t.replace(/\s+/g, ' ')) && ov0 === await page.evaluate(() => JSON.stringify([state.marathonOverrides, state.weeks['2026-12-28']])), t.slice(-600));
    await page.uncheck('#p43Body label:has-text("남은 장보기") input'); await page.selectOption('#p43FocusSel', 'reading'); await wait(page, 60); await page.selectOption('[aria-label="목표 일수"]', '4');
    const still = await page.isChecked('#p43Body label:has-text("남은 장보기") input'); await page.click('#p43BtnDone'); await wait(page, 150);
    const n = await page.evaluate(() => ({ top: state.weeks['2026-12-28'].top3Work.map(x => x.title), fam: state.weeks['2026-12-28'].familyBlocks.map(x => [x.slot, x.title, x.done]), shop: state.weeks['2026-12-28'].shopping.length, src: state.weeks['2026-12-21'].top3Work[2], r: state.weekReviews['2026-12-21'] }));
    check('P7-B2', '컨펌하면 고른 것만 다음 주에 들어감 (끈 장보기는 제외, 지난주 기록은 그대로) · 집중 습관 독서 4일', !still && n.top.join() === '교육 자료,이미 적은 일,점검표' && JSON.stringify(n.fam) === '[["수 19:00","저녁 식사",false]]' && n.shop === 0 && n.src.done === false && n.src.title === '점검표' && n.r.focus.habit === 'reading' && n.r.focus.target === 4 && n.r.doneAt === '2026-12-27' && /업무 1개 · 가족 1개 · 집중 독서 4일/.test(await toast(page)), n);
    await page.evaluate(() => switchTab('today')); const gone = await page.evaluate(() => !document.getElementById('p43Prompt')); await page.evaluate(() => saveChain);
    await page.clock.setFixedTime(new Date('2026-12-30T21:00:00+09:00')); await page.reload(); await ready(page); await wait(page);
    await page.evaluate(() => { ['2026-12-28', '2026-12-30'].forEach(d => { ensureDayRecord(d).pagesReadToday = 25; }); saveState(); renderAll(); });
    const line = await page.evaluate(() => document.getElementById('p43FocusLine')?.innerText || '');
    check('P7-B3', '리뷰를 마치면 안내가 사라지고, 다음 주 오늘 탭에 집중 습관 진행(독서 2/4일)이 보임', gone && /독서/.test(line) && /2\/4일/.test(line) && !(await page.evaluate(() => document.getElementById('p43Prompt'))), line);
    await page.evaluate(() => { state.weeks['2026-12-28'].familyBlocks[0].done = true; saveState(); }); await goReview(page, '2026-12-21'); await page.click('#p43Body >> text=되돌리기'); await wait(page, 120);
    const u = await page.evaluate(() => ({ top: state.weeks['2026-12-28'].top3Work.map(x => x.title), fam: state.weeks['2026-12-28'].familyBlocks.length, r: state.weekReviews['2026-12-21'] || null })), ut = await toast(page);
    check('P7-B4', '되돌리기: 넘긴 업무만 빠지고, 이미 한 가족 시간과 원래 있던 일은 그대로', u.top.join() === '교육 자료,이미 적은 일,' && u.fam === 1 && u.r === null && /바꾼 1건은 그대로/.test(ut), { u, ut });
  });

  await scenario('P7-C', async open => {
    const { page } = await open(SUN7);
    const miss = []; for (let i = 15; i <= 27; i++) if (![19, 26].includes(i)) miss.push(`2026-12-${i}`);
    await fillRuns(page, '2026-11-26', '2026-12-27', { skip: miss }); await fillHabits(page, '2026-12-21', H1); await goReview(page, '2026-12-21');
    const v = await rv(page, '2026-12-21'), sum = v.props.reduce((s, x) => s + x[2], 0), avg = await page.evaluate(() => { let s = 0; for (let d = '2026-11-30'; d <= '2026-12-27'; d = addDaysYmd(d, 1)) s += state.days[d]?.run.logged ? state.days[d].run.km : 0; return s / 4; });
    check('P7-C1', '2주를 많이 못 뛰었으면 다음 주 거리를 최근 4주 평균의 1.3배 안으로 줄이는 안 (훈련 종류는 그대로)', v.stance === 'EASE' && v.props.length === 5 && sum <= avg * 1.3 + 0.6 && sum >= avg * 1.3 - 2.6 && sum === v.after && v.props.find(p => p[0] === '01-02')[1] === '장거리주(LSD/특화)' && v.reasons.some(x => /1\.3배/.test(x)), { props: v.props, sum, avg, reasons: v.reasons });
    await page.uncheck('#p43Body label:has-text("LSD") input'); await page.click('#p43BtnDone'); await wait(page, 150);
    const a = await page.evaluate(() => ({ tue: ms3PlanFor('2026-12-29'), sat: ms3PlanFor('2027-01-02'), init: p41Debug().initialPlan('2026-12-29').km, n: Object.keys(state.marathonOverrides).length }));
    check('P7-C2', '고른 4일만 계획에 반영하고 끈 토요일 LSD는 그대로 · 처음 계획은 보존', a.n === 4 && a.tue.isOverridden && a.tue.km === v.props[0][2] && a.sat.km === 24 && !a.sat.isOverridden && a.init === 11, a);
    await page.evaluate(() => { state.marathonOverrides['2026-12-30'] = { cat: '이지/회복주', km: 5, reason: '직접' }; saveState(); renderAll(); }); await page.click('#p43Body >> text=되돌리기'); await wait(page, 120);
    const b = await page.evaluate(() => ({ keys: Object.keys(state.marathonOverrides), wed: ms3PlanFor('2026-12-30').km, tue: ms3PlanFor('2026-12-29').km }));
    check('P7-C3', '되돌리기: 그 뒤 직접 바꾼 날(수 5km)은 유지하고 나머지는 원래 계획으로', b.keys.join() === '2026-12-30' && b.wed === 5 && b.tue === 11, b);
    const w = await rv(page, '2026-12-21'); check('P7-C4', '이미 조정한 날은 완화안에서 빼고 알림', w.props.length === 4 && !w.props.some(p => p[0] === '12-30') && /이미 조정한 1일/.test(w.note), w.note);
    // 통증 경고: 고강도는 이지로
    const { page: q } = await open(SUN7); await fillRuns(q, '2026-11-26', '2026-12-27'); await fillHabits(q, '2026-12-21', H1);
    await q.evaluate(() => { ['2026-12-26', '2026-12-27'].forEach(d => { ensureDayRecord(d).condition = { rhr: 50, hrv: 60, painArea: '무릎', painScore: 4 }; }); saveState(); renderAll(); });
    const s = await rv(q, '2026-12-21'); check('P7-C5', '통증 이틀째면 인터벌·역치는 이지로, LSD·이지는 거리만 20% 줄임', s.stance === 'EASE' && s.props.length === 5 && s.props[0][1] === '이지/회복주' && s.props[2][1] === '이지/회복주' && s.props[3][1] === '장거리주(LSD/특화)' && s.props[3][2] === 19 && s.reasons.some(x => /통증/.test(x)), { p: s.props, r: s.reasons });
  });

  await scenario('P7-D', async open => {
    const { page, o } = await open(SUN7); await fillRuns(page, '2026-12-21', '2026-12-27'); await fillHabits(page, '2026-12-21', { ...H1, sober: 'ooo----' }); await goReview(page, '2026-12-21');
    const net = o.requests.length, v = await rv(page, '2026-12-21');
    check('P7-D1', '적지 않은 칸은 달성률에서 빼고 개수를 알림 (오늘 칸은 세지 않음)', v.h.sober === '3/3' && v.none === 3 && /적지 않은 칸 3개/.test(await T(page, '#p43Body')), v);
    await page.type('#p43Body textarea >> nth=0', '<b>굵게</b> 아침 루틴'); await wait(page, 700);
    const caret = await page.evaluate(() => document.activeElement.tagName); await page.evaluate(() => saveChain); const db = await stored(page);
    await page.reload(); await ready(page); await goReview(page, '2026-12-21'); const back = await page.inputValue('#p43Body textarea >> nth=0');
    check('P7-D2', '메모는 쓰는 대로 저장(커서 유지)되고 새로고침 뒤에도 남음 · 리뷰를 마치지 않은 상태로 유지', caret === 'TEXTAREA' && db.weekReviews['2026-12-21'].good === '<b>굵게</b> 아침 루틴' && back === '<b>굵게</b> 아침 루틴' && !db.weekReviews['2026-12-21'].doneAt, back);
    await page.click('#p43BtnDone'); await wait(page, 100); await goReview(page, '2026-12-14'); await page.click('#p43Body summary:has-text("다른 주 리뷰")'); await wait(page, 100);
    const h = await page.evaluate(() => ({ txt: document.getElementById('p43Body').innerText, b: document.querySelectorAll('#p43Body button b').length, plan: !!document.getElementById('p43BtnDone') }));
    check('P7-D3', '지난 리뷰 목록에 결과와 메모(글자 그대로) · 오래된 주는 메모만 쓰고 다음 주는 바꾸지 않음', /12\/21~12\/27 · 습관 \d+% · 50km/.test(h.txt) && h.txt.includes('<b>굵게</b>') && h.b === 0 && !h.plan, h.txt.slice(-300));
    await page.click('#p43Body details button'); await wait(page, 100); const at = await page.evaluate(() => getMondayYmd(selectedDate)); await page.evaluate(() => shiftDate(7)); await wait(page, 80);
    check('P7-D4', '목록에서 그 주로 이동 · 다가올 주는 "아직 시작하지 않은 주" · 밖으로 보내는 요청 없음', at === '2026-12-21' && /아직 시작하지 않은 주/.test(await T(page, '#p43Body')) && !o.requests.slice(net).some(u => !u.startsWith(BASE) && !/jsdelivr/.test(u) && /^http/.test(u)), at);
    await page.evaluate(() => { state.weekReviews = { '2026-12-21': { good: 5, focus: { habit: 'x', target: 99 }, doneAt: 'zz', applied: { runs: [{ d: 'bad' }, null], top: 'x' } }, 'evil': {}, '2026-12-22': { good: '월요일 아님' }, '2026-12-14': 'str', '2026-12-07': { focus: { habit: 'wake', target: 99 }, bad: '유지' } }; saveState(); }); await page.evaluate(() => saveChain); await page.reload(); await ready(page); await goReview(page, '2026-12-21');
    const c = await page.evaluate(() => state.weekReviews);
    check('P7-D5', '망가진 리뷰 데이터가 든 백업도 정리해서 읽음', Object.keys(c).sort().join() === '2026-12-07,2026-12-21' && c['2026-12-21'].focus === null && c['2026-12-21'].doneAt === '' && c['2026-12-21'].applied.runs.length === 0 && c['2026-12-07'].focus.target === 7 && c['2026-12-07'].bad === '유지', c);
  });

  await scenario('P7-E', async open => {
    const at = async now => { const { page } = await open({ now }); await fillHabits(page, '2026-12-21', H1); await page.evaluate(() => { switchTab('today'); }); const p = await page.evaluate(() => document.getElementById('p43Prompt')?.innerText || ''); await goReview(page, '2026-12-21'); return { page, p, t: await T(page, '#p43Body') }; };
    const [thu, sat, mon, nthu] = await Promise.all(['2026-12-24T09:00:00+09:00', '2026-12-26T09:00:00+09:00', '2026-12-28T07:00:00+09:00', '2026-12-31T07:00:00+09:00'].map(at));
    check('P7-E1', '안내는 일요일과 월~수에만 · 다음 주 정하기는 토요일부터 다음 주 금요일까지', !thu.p && /토요일\(12\/26\)부터/.test(thu.t) && !sat.p && /③ 다음 주 정하기/.test(sat.t) && /지난주 돌아보고/.test(mon.p) && /③ 다음 주 정하기/.test(mon.t) && !nthu.p && /③ 다음 주 정하기/.test(nthu.t), [thu.p, sat.p, mon.p, nthu.p]);
    const g = await open({ now: '2027-02-14T20:00:00+09:00' }); await fillRuns(g.page, '2026-11-26', '2027-02-14'); await g.page.evaluate(() => { ['2027-02-13', '2027-02-14'].forEach(d => { ensureDayRecord(d).condition = { rhr: 50, hrv: 60, painArea: '', painScore: 5 }; }); saveState(); renderAll(); });
    const w = await rv(g.page, '2027-02-08'); await goReview(g.page, '2027-02-08');
    check('P7-E2', '다음 주에 Gate가 있으면 알려 주고, Gate 날은 완화안에서 제외 · 해를 넘겨도 정상', !w.props.some(p => p[0] === '02-21') && w.props.length > 0 && /🏁 2\/21 Gate 1/.test(await T(g.page, '#p43Body')), w.props);
    const top = await g.page.evaluate(() => { const x = ensureWeekPlan('2027-02-08'); x.top3Work[0].title = '가'; x.top3Work[1].title = '나'; x.top3Work[2].title = ''; renderAll(); toggleWorkTop3(0); return document.getElementById('v6Sum-weekplan').textContent; });
    check('P7-E3', '접힌 주간 계획 줄의 Top 3 완료 수가 누르는 즉시 맞음 (전에는 항상 0/3)', /Top3 1\/2/.test(top), top);
    const d = await open(SUN7); await d.page.evaluate(() => enterDemoMode()); await wait(d.page, 300); await goReview(d.page, '2026-12-21'); const before = await d.page.evaluate(() => JSON.stringify(state.weekReviews || {})); await d.page.evaluate(() => { p43Note('2026-12-21', 'good', 'x'); p43Confirm(); }); 
    check('P7-E4', '데모 보기 중에는 리뷰를 저장하지 않음', before === await d.page.evaluate(() => JSON.stringify(state.weekReviews || {})) && /데모 보기 중/.test(await toast(d.page)));
  });

  await scenario('P7-F', async open => {
    const { page } = await open({ ...SUN7, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } }); await page.setViewportSize({ width: 320, height: 640 });
    const miss = Array.from({ length: 13 }, (_, i) => `2026-12-${15 + i}`); await fillRuns(page, '2026-11-26', '2026-12-27', { skip: miss }); await fillHabits(page, '2026-12-21', H1);
    await page.evaluate(() => { const w = ensureWeekPlan('2026-12-21'); w.top3Work[0].title = '아주 길고 띄어쓰기없는업무제목이들어가도화면밖으로넘치지않아야합니다확인용'; w.familyBlocks = [{ id: 'f', slot: '토 09:30', title: '가족과 함께 멀리 나들이 다녀오기 그리고 저녁 식사', done: false }]; state.days['2026-12-23'].eveningReflection = '긴 저녁 기록 '.repeat(20); state.weekReviews = { '2026-12-14': { good: '좋음', bad: '나쁨', doneAt: '2026-12-20', focus: { habit: 'meditation', target: 5 } } }; saveState(); renderAll(); });
    await goReview(page, '2026-12-21'); await page.evaluate(() => { p43Ui('hist', true); document.querySelectorAll('#p43Body details').forEach(d => { d.open = true; }); }); await wait(page, 80);
    const u = await page.evaluate(() => { const b = document.getElementById('p43Body'), all = [...b.querySelectorAll('*')].filter(e => e.getClientRects().length); return { page: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, noname: [...b.querySelectorAll('input,select,textarea,button')].filter(e => !e.getAttribute('aria-label') && !e.innerText?.trim() && !e.closest('label')?.innerText.trim()).length, fr: b.innerText.match(/🎯 집중 습관.*/)?.[0] }; });
    check('P7-F1', '320px 화면: 넘침 없음 · 11px 미만 글자 없음 · 모든 칸에 이름 · 지난 리뷰의 집중 습관 결과(명상 4/5) 표시', u.page <= 320 && !u.out && !u.small && !u.noname && /명상: 목표 5일 · 4일 했어요 \(1일 모자람\)/.test(u.fr), u);
  });
  /* P7-END */

  // ===== P8. Phase 4.4: 구간 처방 · 매일 바뀌는 심박 존 · 러닝화 · 입력과 화면 정리 =====
  const TUE = { now: '2026-12-22T18:10:00+09:00' };
  const goWork = async (page, d) => { await page.evaluate(d => { onPickDate(d); switchTab('workout'); }, d); await wait(page, 100); };
  const seg = page => page.evaluate(() => (document.querySelector('[id^="p44Seg-"]')?.innerText || '').replace(/\s+/g, ' '));
  const setRhr = (page, m) => page.evaluate(m => { for (const [d, v] of Object.entries(m)) { const r = ensureDayRecord(d); r.condition = { ...(r.condition || {}), rhr: v }; } saveState(); renderAll(); }, m);
  const zrows = page => page.$$eval('.p44-zones tbody tr', rs => rs.map(r => [r.children[0].innerText.trim(), r.children[2].innerText.trim(), r.classList.contains('is-on')]));
  const shoe = (page, re) => page.evaluate(s => state.shoes.find(x => new RegExp(s).test(x.name)) || null, re);
  const view8 = async (page, k) => { await page.click(`#p44Nav button:nth-child(${{ now: 1, stats: 2, gear: 3 }[k]})`); await wait(page, 80); };

  await scenario('P8-A', async open => {
    const { page } = await open(TUE);
    const all = await page.evaluate(() => {
      const out = { days: 0, sum: [], hole: [], text: [], order: [] };
      for (let d = '2026-11-26'; d <= '2027-09-30'; d = addDaysYmd(d, 1)) {
        const p = ms3PlanFor(d); if (!p || !(p.km > 0)) continue; out.days++; const g = p44Debug.segments(d); if (!g) { out.hole.push(d + ' 없음'); continue; }
        if (Math.abs(g.steps.reduce((s, x) => s + x.km, 0) - p.km) > 0.051) out.sum.push(d);
        g.steps.forEach((s, i) => { if (Math.abs(s.from - (i ? g.steps[i - 1].to : 0)) > 0.051) out.order.push(d); if (s.k === 'main' && !s.p && !/언덕|오르막/.test(s.t + s.how)) out.hole.push(`${d} 속도 없음`); if (s.n > 1 && !(s.rest && s.rest.sec > 0 && s.rest.how)) out.hole.push(`${d} 쉬기 없음`); if (s.d && !(s.repSec[0] > 0)) out.hole.push(`${d} 한 번 시간 없음`); });
        const h = p44SegHtml(d) + p44Line(d); if (/NaN|undefined|null|Infinity/.test(h)) out.text.push(d);
      }
      return out;
    });
    check('P8-A1', '45주 모든 러닝 날(214일): 구간 합계 = 처방 거리 · 이어지는 km · 본훈련마다 속도, 반복마다 쉬는 방법과 시간', all.days === 214 && !all.sum.length && !all.hole.length && !all.text.length && !all.order.length, all);
    await goWork(page, '2026-12-22'); const t = await seg(page);
    // 손계산: 600m를 3:55~4:05/km로 → 235×0.6=141초(2:21), 245×0.6=147초(2:27)
    check('P8-A2', '트랙 날: 거리·반복·속도·한 번 시간·쉬는 거리와 방법·쿨다운·멈추는 기준이 모두 보임', /1\. 웜업 2\.5km 0→2\.5km 5:30~5:50\/km/.test(t) && /본훈련 600m × 5번 2\.5→7\.1km 3:55~4:05\/km · 한 번 2:21~2:27/.test(t) && /사이마다 400m 천천히 조깅 \(약 2분 30초\)/.test(t) && /3\. 쿨다운 1\.9km 7\.1→9km/.test(t) && /두 번 연속/.test(t), t.slice(0, 500));
    await page.click('[id^="p44Seg-"] summary:has-text("한 번씩")'); const rows = await page.$$eval('[id^="p44Seg-"] details table tbody tr', rs => rs.map(r => r.innerText.replace(/\s+/g, ' ').trim()));
    check('P8-A3', '한 번씩 따라가는 표: 5줄, 시작→끝 거리와 목표 시간, 마지막 뒤에는 쉬기 없음', rows.length === 5 && rows[0] === '1 2.5→3.1km 2:21~2:27 400m 2분 30초' && rows[1].startsWith('2 3.5→4.1km') && /-$/.test(rows[4]), rows);
    const other = {}; for (const [k, d] of [['fart', '2026-12-15'], ['mp', '2026-12-24'], ['lsd', '2027-02-06']]) { await goWork(page, d); other[k] = await seg(page); }
    check('P8-A4', '변속주 2분 빠르게/2분 조깅 ×7 · MP 구간 페이스 · 24km 넘는 LSD는 젤 먹는 지점', /2분 × 7번 .*4:05\/km .*2분 천천히 조깅/.test(other.fart) && /마라톤 페이스 6km 2→8km 4:38~4:45\/km/.test(other.mp) && (/에너지젤/.test(other.lsd) || await page.evaluate(() => ms3PlanFor('2027-02-06').km < 24)), other);
    const gel = await page.evaluate(() => { for (let d = '2026-12-01'; d < '2027-03-21'; d = addDaysYmd(d, 1)) { const p = ms3PlanFor(d); if (/LSD/.test(p?.cat) && p.km >= 26) return [d, p.km, p44SegHtml(d).includes('에너지젤: 출발 30분 전 · 7 · 14')]; } return null; });
    check('P8-A5', '26km 이상 LSD: 7km마다 젤 안내', gel && gel[2], gel);
  });

  await scenario('P8-B', async open => {
    const { page } = await open({ ...TUE, ...KEY }); await goWork(page, '2026-12-22');
    await page.click('button:has-text("처방 수정")'); await page.fill('#ms3EditKm', '9.6'); await page.fill('#ms3EditProg', '웜업 2km → 1000m × 4 (3:58/km), 회복조깅 400m → 쿨다운 2.4km'); await page.click('button[onclick="window.ms3SaveSinglePlan()"]'); await wait(page, 100);
    const t = await seg(page), line = await page.evaluate(() => { switchTab('today'); return document.getElementById('tab-today').innerText.replace(/\s+/g, ' '); });
    check('P8-B1', '처방을 직접 적으면 그대로 구간표가 됨 (1000m × 4, 3:58, 400m 조깅) · 오늘 탭 카드에도 같은 구간', /1000m × 4번/.test(t) && /3:58\/km · 한 번 3:58/.test(t) && /400m .*조깅/.test(t) && /1000m×4 \(3:58\/km/.test(line), { t: t.slice(0, 260), line: line.match(/.{40}1000m.{60}/)?.[0] });
    const tip = await page.evaluate(() => { switchTab('timetable'); return document.getElementById('tab-timetable').innerText.replace(/\s+/g, ' '); });
    let sent = ''; await page.route('https://generativelanguage.googleapis.com/**', r => { sent = r.request().postData(); return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ score: 70, summary: 's', praise: 'p', improvement: 'i', stance: 'MAINTAIN', adjustments: [] }) }] } }] }) }); });
    await page.evaluate(() => { switchTab('workout'); ms3RequestGeminiCoaching(); }); await wait(page, 500);
    check('P8-B2', '시간표 운동 칸과 AI 코칭에도 구체적인 구간이 전달되고, AI 답도 같은 형식으로 요구', /1000m×4 \(3:58/.test(tip) && /1000m×4 \(3:58/.test(sent) && /구간 거리·반복 수·페이스·회복 거리를 모두/.test(sent), { tip: tip.match(/.{30}1000m.{40}/)?.[0], sent: [sent.match(/.{60}1000m.{90}/)?.[0], sent.match(/newProgram은.{120}/)?.[0]] });
    await page.evaluate(() => { ms3RevertSinglePlan('2026-12-22'); switchTab('workout'); }); await wait(page, 100);
    await page.click('button:has-text("처방값을 기록칸에")'); await wait(page, 80);
    const f = await page.evaluate(() => ['runKmInput', 'runTimeInput', 'ms3MsReps', 'ms3MsDist', 'ms3MsPace', 'ms3MsRecovery'].map(i => document.getElementById(i).value)), g = await page.evaluate(() => Math.round(p44Debug.segments('2026-12-22').secs / 60)), ph = await page.getAttribute('#ms3MsPace', 'placeholder');
    check('P8-B3', '처방값 채우기: 9km · 웜업과 회복까지 더한 예상 시간 · 5회 600m · 조깅. 구간 페이스는 실제로 뛴 값을 적도록 비워 두고 목표 4:00은 흐린 글씨로', f[0] === '9' && Math.abs(Number(f[1].split(':')[0]) - g) <= 1 && f[2] === '5' && f[3] === '600' && f[4] === '' && f[5] === '조깅' && ph === '4:00', { f, g, ph });
    await page.evaluate(() => { onPickDate('2026-12-22'); const o = state.marathonOverrides; o['2026-12-22'] = { cat: '트랙 인터벌', km: 6, pace: '3:55~4:05/km | Z4~Z5', prog: MARATHON_PROG_TEST(), reason: 't' }; function MARATHON_PROG_TEST() { return ms3PlanFor('2026-12-22').prog; } saveState(); renderAll(); }); await wait(page, 100);
    const e = await page.evaluate(() => { const s = p44Debug.segments('2026-12-22'); return { km: Math.round(s.steps.reduce((a, x) => a + x.km, 0) * 10) / 10, n: s.main[0].n }; });
    check('P8-B4', '거리를 9→6km로 줄이면 반복 수도 함께 줄어듦', e.km === 6 && e.n < 5 && e.n >= 1, e);
    const soft = await page.evaluate(() => {
      const q = (cat, km, pace, prog) => { state.marathonOverrides['2026-12-22'] = { cat, km, pace, prog, reason: '완화' }; const s = p44Debug.segments('2026-12-22'); return s ? { sum: Math.round(s.steps.reduce((a, x) => a + x.km, 0) * 10) / 10, main: s.main.map(x => [x.d, x.n, x.p]), line: p44Line('2026-12-22'), note: p44SegHtml('2026-12-22').match(/글에는[^<]*/)?.[0] || '' } : null; };
      const r = { ease: q('이지/회복주', 6, '대화 가능한 페이스 | Z2', '이지 페이스로 6km, 불편하면 걷기로 전환'), cut: q('트랙 인터벌', 7, '3:55~4:05/km | Z4~Z5', '원래 9km에서 줄인 거리예요. 본훈련이 있으면 세트도 그만큼 줄이세요.'), over: q('트랙 인터벌', 9, '3:58/km', '웜업 2km → 1000m × 8 (3:58/km), 회복조깅 400m → 쿨다운 2km'), rest: q('휴식/회복', 0, '완전 휴식', '쉬기') }; delete state.marathonOverrides['2026-12-22']; return r;
    });
    check('P8-B5', '완화한 날: 이지로 바꾸면 이지 구간만, 줄인 트랙 날은 줄어든 반복 · 휴식일은 구간표 없음 · 적은 반복이 거리에 안 맞으면 줄였다고 알림', soft.ease.sum === 6 && !soft.ease.line.includes('×') && !/3:5\d/.test(soft.ease.line) && soft.cut.sum === 7 && soft.cut.main[0][1] >= 2 && soft.rest === null && soft.over.main[0][1] === 4 && /글에는 8번이지만 처방 거리 9km에 맞춰 4번.*14\.6km로/.test(soft.over.note) && !soft.cut.note, soft);
  });

  await scenario('P8-C', async open => {
    const { page } = await open(TUE); await setRhr(page, { '2026-12-15': 48, '2026-12-16': 50, '2026-12-17': 49, '2026-12-18': 49, '2026-12-19': 48, '2026-12-20': 50, '2026-12-21': 49 }); await goWork(page, '2026-12-22');
    const ask = await page.evaluate(() => ({ table: !!document.querySelector('.p44-zones'), t: document.getElementById('p44ZoneCard').innerText }));
    await page.fill('#p44Age', '40'); const mx = await page.inputValue('#p44Max'); await page.click('#p44ZoneCard button:has-text("저장")'); await wait(page, 100);
    check('P8-C1', '최대심박을 모르면 표를 지어내지 않고 한 번 묻기 · 나이 40 → 208−28=180', !ask.table && /최대심박을 한 번만/.test(ask.t) && mx === '180' && (await zrows(page)).length === 5, { mx, ask: ask.t.slice(0, 80) });
    const est = await T(page, '#p44ZoneCard'), z0 = await zrows(page);
    // 최근 7번 평균 49, 여유 131: 50%=114.5→115, 60%=127.6→128, 70%=140.7→141, 80%=153.8→154, 90%=166.9→167
    check('P8-C2', '오늘 아침 심박이 없으면 최근 평균(49)으로 계산하고 그렇게 적음', /안정시 49 \(최근 7번 평균\)/.test(est) && z0.map(r => r[1]).join() === '115~127,128~140,141~153,154~166,167~180', z0);
    await page.fill('#p44Rhr', '56'); await page.press('#p44Rhr', 'Tab'); await wait(page, 120); const z1 = await zrows(page), w1 = await T(page, '#p44ZoneCard');
    // 56, 여유 124: 118, 130.4→130, 142.8→143, 155.2→155, 167.6→168
    check('P8-C3', '오늘 아침 심박 56을 적으면 바로 새 존 · 평소보다 7 높다는 안내 · 오늘 훈련에 쓰는 존 표시', z1.map(r => r[1]).join() === '118~129,130~142,143~154,155~167,168~180' && /평소\(49\)보다 7 높아요/.test(w1) && z1.filter(r => r[2]).map(r => r[0]).join() === 'Z4,Z5', { z1, w1: w1.slice(-300) });
    const hr = await seg(page); check('P8-C4', '처방 구간표의 심박도 오늘 존 숫자로 표시 (Z4~Z5 155~180)', /Z4~Z5 155~180/.test(hr), hr.slice(0, 400));
    await goWork(page, '2026-12-19'); const zp = await zrows(page), title = await T(page, '#p44ZoneCard h3'); await goWork(page, '2026-12-22');
    const last = []; for (const k of ['now', 'stats', 'gear']) { await view8(page, k); last.push(await page.evaluate(() => { const t = document.getElementById('tab-workout'); return t.lastElementChild.id + (t.lastElementChild.offsetParent ? '' : ' 숨김'); })); }
    check('P8-C5', '날짜마다 그날 존 (12/19: 안정시 48) · 세 화면 모두 탭 맨 아래', zp[0][1].startsWith('114~') && /12\/19/.test(title) && last.every(x => x === 'p44ZoneCard'), { zp: zp[0], title, last });
    await page.click('#p44ZoneCard button:has-text("설정")'); await page.fill('#p44P1', '45'); await page.click('#p44ZoneCard button:has-text("저장")'); const bad = await waitToast(page);
    await page.fill('#p44P1', '60'); await page.selectOption('#p44Method', 'max'); await clearToast(page); await page.click('#p44ZoneCard button:has-text("저장")'); await wait(page, 100); await page.evaluate(() => saveChain); await page.reload(); await ready(page); await goWork(page, '2026-12-22');
    const zm = await zrows(page); check('P8-C6', '순서가 뒤바뀐 비율은 저장 안 함 · 최대심박 비율 방식으로 바꾸면 90~180 · 새로고침해도 유지', /점점 커지게/.test(bad) && zm.map(r => r[1]).join() === '90~107,108~125,126~143,144~161,162~180', { bad, zm });
    const w = await page.evaluate(() => { state.settings.hrZones = null; const r = ensureDayRecord('2026-12-20'); r.run.watch = { src: 'FIT', parts: [], maxHr: 184 }; renderAll(); const z = p44Debug.zonesFor('2026-12-22'); return [z.max.v, z.max.src, z.method]; });
    check('P8-C7', '직접 적지 않았으면 가져온 워치 기록의 최고 심박을 사용', w[0] === 184 && /워치/.test(w[1]) && w[2] === 'hrr', w);
  });

  await scenario('P8-D', async open => {
    const o = { ...TUE, dialogMode: 'accept' }, { page } = await open(o); await goWork(page, '2026-12-22'); await view8(page, 'gear');
    await page.click('#p44ShoeCard button:has-text("러닝화 추가")'); await page.selectOption('#p44Brand', 'Nike'); const models = await page.$$eval('#p44Model option', x => x.map(y => y.textContent)), brands = await page.$$eval('#p44Brand option', x => x.length);
    await page.click('#shoeModal button:has-text("추가")'); const need = await waitToast(page); await page.selectOption('#p44Model', '알파플라이 3'); const life = await page.inputValue('#modalShoeMax'); await page.fill('#modalShoeKm', '35.5'); await page.fill('#modalShoeTag', '대회용'); await page.click('#shoeModal button:has-text("추가"):not(:has-text("러닝화"))'); await wait(page, 100);
    const a = await shoe(page, '알파플라이');
    check('P8-D1', '브랜드 → 모델을 목록에서 골라 등록 (10개 넘는 브랜드, 직접 입력 포함) · 레이싱화 교체 기준 400km 자동 · 구분 이름', brands >= 11 && models.includes('페가수스 42') && models.includes('목록에 없음 · 직접 입력') && /모델을 골라/.test(need) && life === '400' && a.name === 'Nike 알파플라이 3 (대회용)' && a.mileageKm === 35.5 && a.maxKm === 400, { a, need, brands });
    await page.click('#p44ShoeCard button:has-text("러닝화 추가")'); await page.selectOption('#p44Brand', '*'); await page.fill('#modalShoeName', '프로스펙스 <b>마라톤</b>'); await page.fill('#modalShoeKm', '12a'); await clearToast(page); await page.click('#shoeModal .grid button:has-text("추가")'); const no = await waitToast(page); await page.fill('#modalShoeKm', '1,120.5'); await page.click('#shoeModal .grid button:has-text("추가")'); await wait(page, 100);
    const b = await shoe(page, '프로스펙스'); check('P8-D2', '목록에 없는 신발은 이름을 직접 적어 등록 · 숫자가 아닌 거리는 막음 · 태그 글자는 그대로 글자로', /숫자/.test(no) && b.mileageKm === 1120.5 && (await T(page, '#shoesListContainer')).includes('프로스펙스 <b>마라톤</b>'), { b, no });
    const nova = await shoe(page, '노바블라스트'), card = `[data-shoe="${nova.id}"]`;
    await page.click(`${card} button:has-text("고치기")`); await page.fill('#p44EKm', '5'); await page.fill('#p44EMax', '700'); await page.click(`${card} button:has-text("저장")`); await wait(page, 80);
    await view8(page, 'now'); await page.fill('#runKmInput', '9'); await page.fill('#runTimeInput', '48:00'); await page.selectOption('#runShoeSelect', nova.id); await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100); const m1 = (await shoe(page, '노바')).mileageKm;
    await page.evaluate(id => { state.shoes.find(s => s.id === id).mileageKm = 3; renderAll(); }, nova.id); await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 80); const m2 = (await shoe(page, '노바')).mileageKm;
    await page.fill('#runKmInput', '10'); await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 80); const m3 = (await shoe(page, '노바')).mileageKm;
    check('P8-D3', '누적 거리를 손으로 5km로 고침 → 9km 뛰면 14 · 3으로 낮춘 뒤 같은 기록을 다시 저장해도 3 그대로 · 10km로 고치면 +1', m1 === 14 && m2 === 3 && m3 === 4 && (await shoe(page, '노바')).maxKm === 700, [m1, m2, m3]);
    await view8(page, 'gear'); await page.click(`${card} button:has-text("고치기")`); await page.click(`${card} button:has-text("목록에서 빼기")`); await wait(page, 100);
    const r1 = await page.evaluate(id => ({ list: !!document.querySelector(`[data-shoe="${id}"]`), old: document.getElementById('shoesListContainer').innerText, day: [...document.querySelectorAll('#runShoeSelect option')].find(o => o.value === id)?.textContent, run: state.days['2026-12-22'].run.shoeId }), nova.id); await goWork(page, '2026-12-23'); const next = await page.evaluate(id => [...document.querySelectorAll('#runShoeSelect option')].some(o => o.value === id), nova.id);
    check('P8-D4', '빼면 목록과 새 기록 선택칸에서 사라지고, 이미 신은 날의 기록에는 그대로 남음', !r1.list && /뺀 러닝화 1켤레/.test(r1.old) && /· 뺌/.test(r1.day) && r1.run === nova.id && !next, { r1, next });
    await page.click('#shoesListContainer summary'); await page.click('#shoesListContainer button:has-text("다시 넣기")'); await wait(page, 80); const back = await page.evaluate(id => !!document.querySelector(`[data-shoe="${id}"]`), nova.id);
    for (let i = 0; i < 5; i++) { const id = await page.evaluate(() => state.shoes.find(s => !s.retired)?.id); if (!id) break; await page.evaluate(id => p44ShoeRetire(id, true), id); }
    for (let i = 0; i < 5; i++) { if (!await page.locator('#shoesListContainer button:has-text("지우기")').count()) break; await page.locator('#shoesListContainer button:has-text("지우기")').first().click(); await wait(page, 50); }
    await page.evaluate(() => saveChain); await page.reload(); await ready(page); await goWork(page, '2026-12-22'); const e = await page.evaluate(() => ({ n: state.shoes.length, run: state.days['2026-12-22'].run.km, sel: document.getElementById('runShoeSelect').selectedOptions[0].textContent }));
    check('P8-D5', '다시 넣기 · 모두 지우고 새로고침해도 기본 신발이 되살아나지 않음 · 러닝 기록은 남음', back && o.dialogs.length >= 3 && e.n === 0 && e.run === 10 && /지운 러닝화/.test(e.sel), { e, dialogs: o.dialogs.length });
  });

  await scenario('P8-E', async open => {
    const { page } = await open(TUE); await fillRuns(page, '2026-12-01', '2026-12-13'); await page.evaluate(() => { const s = state.shoes; Object.keys(state.days).forEach(d => { const r = state.days[d].run; if (r?.logged) r.shoeId = r.type === 'Interval' ? s[1].id : s[2].id; }); saveState(); }); await setRhr(page, { '2026-12-22': 50 }); await page.evaluate(() => { state.settings.hrZones = { max: 190 }; saveState(); }); await goWork(page, '2026-12-22');
    const parse = await page.evaluate(() => ['52:30', '1:32:10', '52：30', "52'30\"", '52.30', '52분30초', '52분 30초', '1시간 32분 10초', '52', '5230', '13210', '', '52:70', 'abc', '1시간'].map(x => p44Debug.readTime(x)));
    check('P8-E1', "시간 읽기: 52:30 · 1:32:10 · 전각 ： · 52'30\" · 52분30초 · 숫자만 · 잘못된 값은 거절", JSON.stringify(parse) === JSON.stringify([3150, 5530, 3150, 3150, 3150, 3150, 3150, 5530, 3120, 3150, 5530, 0, null, null, 3600]), parse);
    const kb = await page.evaluate(() => { ms3OpenRoadmapModal?.(); return ['runTimeInput', 'ms3MsPace', 'runMemoInput', 'ms3GateInp0', 'ms3EditPace'].map(i => { const e = document.getElementById(i); return e ? `${e.type}/${e.inputMode || 'text'}` : '없음'; }); });
    check('P8-E2', "시간·구간 페이스·메모·Gate 기록칸은 ':'를 칠 수 있는 일반 자판", kb.every(x => x === 'text/text'), kb); await page.evaluate(() => document.querySelectorAll('.is-open').forEach(e => { if (/modal/i.test(e.id)) e.classList.remove('is-open'); }));
    await page.click('#runTimeInput'); await page.keyboard.type('52:'); const mid = await T(page, '#paceBenchmarkText'); await page.keyboard.type('30'); await page.fill('#runKmInput', '9'); await page.click('#runAvgHr'); const pace = await T(page, '#autoPaceDisplay'), v = await page.inputValue('#runTimeInput'), bench = await T(page, '#paceBenchmarkText');
    check('P8-E3', "키보드로 '52:30'을 치면 페이스 5:50 바로 계산 · 치는 도중에는 오류를 띄우지 않음", !/적어 주세요/.test(mid) && v === '52:30' && /5[':]50/.test(pace) && /거리 100%/.test(bench), { mid, v, pace, bench });
    await page.fill('#runTimeInput', '52:70'); await clearToast(page); await page.click('button[onclick="saveWorkoutSession()"]'); const bad = await waitToast(page), un = await page.evaluate(() => !state.days['2026-12-22'].run.logged);
    check('P8-E4', '못 읽는 시간이면 저장하지 않고 알려 줌', /52:30이나/.test(bad) && un, bad);
    await page.fill('#runTimeInput', '46:10'); await page.fill('#ms3MsReps', '5'); await page.fill('#ms3MsDist', '600'); await page.fill('#ms3MsPace', '358'); await page.fill('#runAvgHr', '162'); await page.click('#p44Rpe button:nth-child(8)'); await page.fill('#runMemoInput', "600m×5 3:58/km · '좋음' #1 (회복 2:30)"); const sel = await page.evaluate(() => document.getElementById('runShoeSelect').value === state.shoes[1].id);
    await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 120); const r = await page.evaluate(() => state.days['2026-12-22'].run);
    check('P8-E5', "구간 페이스 '358' → 3:58 · 강도 8 버튼 · 메모의 : # ' × 그대로 저장 · 러닝화는 트랙 날에 신던 것으로 미리 선택", r.durationSec === 2770 && r.mainSet.paceSec === 238 && r.rpe === 8 && r.memo === "600m×5 3:58/km · '좋음' #1 (회복 2:30)" && sel, { r, sel });
    await goWork(page, '2026-12-23'); await page.fill('#runKmInput', '7'); await page.fill('#runTimeInput', '39'); await page.fill('#runAvgHr', '140'); await wait(page, 60); const note = await T(page, '#p44HrNote'), z = await page.evaluate(() => tempHrZone);
    await page.click('#p44More > summary'); await page.fill('#runCadence', '181'); await page.click('button[onclick="saveWorkoutSession()"]'); await wait(page, 100); await goWork(page, '2026-12-22'); await goWork(page, '2026-12-23');
    const keep = await page.evaluate(() => ['runKmInput', 'runTimeInput', 'runAvgHr', 'runCadence'].map(i => document.getElementById(i).value).concat(document.getElementById('p44MoreSum').textContent, state.days['2026-12-23'].run.hrZone));
    // 안정시 50(최근 평균), 최대 190: Z2 = 134~147
    check('P8-E6', '이지런: 평균 심박 140 → 그날 존 Z2 자동 · 다른 날 갔다 와도 적은 값 그대로 · 접힌 칸은 요약으로', /Z2/.test(note) && /Z2/.test(z) && keep.join() === '7,39:00,140,181,케이던스 181,Z2 유산소', { note, z, keep });
  });

  await scenario('P8-F', async open => {
    const { page } = await open({ ...TUE, panelsDefault: true }); await fillRuns(page, '2026-11-26', '2026-12-21', { skip: ['2026-12-10', '2026-12-17'] }); await goWork(page, '2026-12-22');
    const vis = () => page.evaluate(() => ['ms3DailyPrescriptionCard', 'v6Acc-log', 'p44Tiles', 'p44RecentCard', 'p44ShoeCard', 'p44ZoneCard'].map(i => (document.getElementById(i).offsetParent ? 1 : 0)).join('')), v = [await vis()], h = [await page.evaluate(() => document.getElementById('tab-workout').offsetHeight)];
    for (const k of ['stats', 'gear', 'now']) { await view8(page, k); v.push(await vis()); h.push(await page.evaluate(() => document.getElementById('tab-workout').offsetHeight)); }
    check('P8-F1', '세 화면으로 나뉨: 오늘 훈련(처방·입력) | 현황 분석 | 신발·보강, 심박 존은 항상', v.join() === '110001,001101,000011,110001', { v, h });
    await view8(page, 'stats'); const tiles = await T(page, '#p44Tiles'), hand = await page.evaluate(() => { let p = 0, a = 0, k = 0, kd = 0; for (let d = '2026-11-26'; d <= '2026-12-21'; d = addDaysYmd(d, 1)) { if (d < '2026-11-24') continue; const q = ms3PlanFor(d); p += q?.km || 0; a += state.days[d]?.run.logged ? state.days[d].run.km : 0; if (q && /LSD|MP|역치|인터벌|언덕|템포/.test(q.cat)) { k++; if (state.days[d]?.run.logged) kd++; } } return { pct: Math.round(a / p * 100), a: Math.round(a * 10) / 10, p: Math.round(p * 10) / 10 }; });
    check('P8-F2', '한눈에 보기: 거리 달성률이 계획표와 기록을 직접 더한 값과 같음', tiles.includes(`${hand.pct}%`) && tiles.replace(/\s+/g, ' ').includes(`${hand.a} / ${hand.p}km`), { hand, tiles: tiles.replace(/\s+/g, ' ').slice(0, 200) });
    const rec = await page.$$eval('.p44-recent tbody tr', rs => rs.map(r => r.innerText.replace(/\s+/g, ' ').trim())); await page.click('.p44-recent tbody tr:nth-child(2) button'); await wait(page, 120); const j = await page.evaluate(() => [activeTab, selectedDate, !!document.getElementById('v6Acc-log').offsetParent]);
    check('P8-F3', '최근 러닝 표 7줄(처방 대비 %) · 누르면 그날 입력 화면으로', rec.length === 7 && /100%/.test(rec[0]) && j[0] === 'workout' && j[1] < '2026-12-21' && j[2], { rec: rec.slice(0, 2), j });
    await page.evaluate(() => { onPickDate(TODAY_STR); switchTab('today'); p44Go('stats'); }); await wait(page, 100); const s1 = await vis(); await page.evaluate(() => { switchTab('today'); p41Goto('rx'); }); await wait(page, 100); const s2 = await vis();
    check('P8-F4', '다른 탭의 바로가기도 맞는 화면을 열어 줌', s1 === '001101' && s2 === '110001', [s1, s2]);
    await page.evaluate(() => { for (let i = 0; i < 7; i++) { const d = addDaysYmd(TODAY_STR, -i), r = ensureDayRecord(d); r.condition = { rhr: i < 1 ? 60 : 48, painArea: i < 1 ? '무릎' : '', painScore: i < 1 ? 5 : 0 }; } saveState(); renderAll(); }); await view8(page, 'stats');
    const al = await page.evaluate(() => ({ n: document.querySelectorAll('#ms3LoadAlerts .ms3-alert').length, sum: document.getElementById('v6Sum-load').textContent })); check('P8-F5', '부하·컨디션 경고가 있으면 접힌 제목에 개수가 보임 (전에는 안 보이던 버그)', al.n > 0 && al.sum.includes(String(al.n)), al);
  });

  await scenario('P8-G', async open => {
    const { page } = await open({ ...TUE, panelsDefault: true, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } }); await page.setViewportSize({ width: 320, height: 640 }); await fillRuns(page, '2026-11-26', '2026-12-21'); await setRhr(page, { '2026-12-20': 48, '2026-12-22': 51 }); await page.evaluate(() => { state.settings.hrZones = { max: 188 }; state.shoes[0].name = '띄어쓰기없는아주긴러닝화이름이들어가도화면밖으로넘치지않아야합니다확인용이름'; saveState(); }); const bad = [];
    for (const d of ['2026-12-22', '2026-12-15', '2026-12-26']) { await goWork(page, d); for (const k of ['now', 'stats', 'gear']) { await view8(page, k); await page.evaluate(() => { document.querySelectorAll('#tab-workout details').forEach(x => { x.open = true; }); if (document.querySelector('#p44View-gear')?.offsetParent) p44ShoeEdit(state.shoes[0].id); }); await wait(page, 60);
      const u = await page.evaluate(() => { const W = document.documentElement.clientWidth, all = [...document.querySelectorAll('#tab-workout *')].filter(e => e.getClientRects().length && !e.closest('svg')); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > W + 1 && !e.closest('.overflow-x-auto')).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: all.filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && e.type !== 'hidden' && !(e.labels?.length || e.getAttribute('aria-label') || e.placeholder)).map(e => e.id) }; });
      if (u.w > 320 || u.out || u.small || u.no.length) bad.push([d, k, u]); if (k === 'gear') await page.evaluate(() => p44ShoeEdit(state.shoes[0].id)); } }
    await page.evaluate(() => { openAddShoeModal(); document.getElementById('p44Model').value = '*'; p44Model(); }); const m = await page.evaluate(() => { const b = document.querySelector('#shoeModal > div').getBoundingClientRect(); return [b.left >= 0, b.right <= 320, b.bottom <= 640]; }); await page.keyboard.press('Escape'); const closed = await page.evaluate(() => document.getElementById('shoeModal').classList.contains('hidden'));
    check('P8-G1', '320px: 세 화면 × 3가지 훈련 날 모두 넘침 없음 · 11px 미만 글자 없음 · 모든 칸에 이름 · 러닝화 창 Esc로 닫힘', !bad.length && m.every(Boolean) && closed, { bad, m, closed });
  });
  /* P8-END */

  // ===== P9. Phase 4.4.1: Gemini 모델 목록 · 직접 입력 · 연결 확인 · 요청 형식 =====
  // 구글 서버 흉내: 모델 목록(GET)과 generateContent(POST). act(모델, 본문) → { status, message, details, text, parts }
  const GLIST = ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-image', 'gemini-embedding-2'];
  const fakeGoogle = async (page, act = () => ({}), list = () => ({})) => {
    const calls = [];
    await page.route('https://generativelanguage.googleapis.com/**', r => {
      const q = r.request(), url = q.url(), key = q.headers()['x-goog-api-key'], get = q.method() === 'GET', body = get ? null : q.postDataJSON(), model = get ? '' : decodeURIComponent(url.match(/models\/([^:]+):/)[1]), x = get ? list(key) : act(model, body);
      calls.push({ get, url, key, model, body, text: get ? '' : q.postData() }); if (x.abort) return r.abort(); if (x.hang) return undefined;
      if (x.status) return r.fulfill({ status: x.status, contentType: 'application/json', body: JSON.stringify({ error: { code: x.status, message: x.message || '', details: x.details || [] } }) });
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(get ? { models: GLIST.map(n => ({ name: 'models/' + n, supportedGenerationMethods: [/embedding/.test(n) ? 'embedContent' : 'generateContent'] })) } : { candidates: [{ finishReason: 'STOP', content: { parts: x.parts || [{ text: x.text || '{"ok":true}' }] } }] }) });
    }); return calls;
  };
  const NOW9 = { now: '2026-12-25T19:00:00+09:00', ignore: /Failed to load resource|\[goal-prob\]|\[rx-judge\]|\[judge\]|Error:/ };
  const openAi = async page => { await page.evaluate(() => { switchTab('workout'); ms3OpenApiModal(); }); await wait(page, 80); };
  const say = async page => { await page.waitForFunction(() => { const t = document.getElementById('ms3AiTest').textContent; return t && t !== '확인하는 중…'; }, null, { timeout: 8000 }); return T(page, '#ms3AiTest'); };
  const chip9 = page => page.evaluate(() => document.getElementById('v6Sum-coach').textContent);

  await scenario('P9-A', async open => {
    const { page } = await open(NOW9); await page.evaluate(() => { state.settings.runnerProfile = '비밀프로필'; saveState(); }); let bad9 = false; const calls = await fakeGoogle(page, undefined, () => (bad9 ? { status: 400, message: 'API key not valid.' } : {})); await openAi(page);
    const opts = await page.$$eval('#ms3ModelSel option', o => o.map(x => x.value)), cur = await page.inputValue('#ms3ModelSel');
    check('P9-A1', '새 모델 목록 5개와 직접 입력 · 기본은 gemini-helium · 종료된 이름 없음', opts.join() === 'gemini-helium,gemini-3.5-flash-lite,gemini-4-argon,gemini-4-neon,gemini-4-carbon,*' && cur === 'gemini-helium', { opts, cur });
    await page.click('#ms3BtnTestAi'); const none = await say(page); await page.fill('#ms3ApiKeyInp', 'KEY-ABC'); await page.click('#ms3BtnTestAi'); const ok = await say(page);
    const g = calls.find(c => c.get), q = calls.find(c => !c.get), saved = await page.evaluate(() => localStorage.getItem('lifeRhythm365_gemini_key_v1'));
    check('P9-A2', "연결 확인: 키가 없으면 요청 0건 · 키는 헤더로만 · 기록과 프로필은 보내지 않음 · 저장 전이라고 알려 줌", /먼저 API 키/.test(none) && calls.length === 2 && g.key === 'KEY-ABC' && q.key === 'KEY-ABC' && !calls.some(c => c.url.includes('KEY-ABC')) && !q.text.includes('비밀프로필') && q.text.length < 900 && q.body.contents[0].parts[0].text === '{"ping":true}' && /✓ gemini-helium 연결됐어요/.test(ok) && /설정 저장/.test(ok) && !saved, { none, ok, len: q?.text.length, saved });
    const more = await page.$$eval('#ms3ModelSel optgroup option', o => o.map(x => x.value));
    check('P9-A3', '확인하면 그 키로 쓸 수 있는 다른 글 모델이 목록에 더해짐 (음성·그림·임베딩 제외)', more.join() === 'gemini-4-hydrogen,gemini-3.8-flash', more);
    const c0 = await chip9(page); await page.click('#ms3ApiModal button:has-text("설정 저장")'); await wait(page, 120); const c1 = await chip9(page); await openAi(page); await page.fill('#ms3ApiKeyInp', 'KEY-NEW'); await page.click('#ms3ApiModal button:has-text("설정 저장")'); await wait(page, 120); const c2 = await chip9(page);
    check('P9-A4', '상태 표시: 키 없음 → 확인하고 저장하면 연결됨 → 확인 안 한 새 키는 연결 확인 전', c0 === 'API 키 필요' && c1 === '연결됨' && /연결 확인 전/.test(c2), [c0, c1, c2]);
    await openAi(page); await page.click('#ms3BtnTestAi'); const ok2 = await say(page); await page.fill('#ms3ApiKeyInp', 'KEY-BAD'); bad9 = true; await page.click('#ms3BtnTestAi'); await wait(page, 200); const badSay = await T(page, '#ms3AiTest'), kept = await chip9(page); bad9 = false; check('P9-A6', '다른 키를 시험하다 틀려도 저장된 키의 연결됨 표시는 그대로', /맞지 않아요/.test(badSay) && kept === '연결됨', [badSay, kept]);
    check('P9-A5', '이미 저장한 키로 확인하면 바로 연결됨', /연결됐어요/.test(ok2) && !/설정 저장/.test(ok2) && kept === '연결됨', ok2);
  });

  await scenario('P9-B', async open => {
    const { page } = await open(NOW9); let a = {}, l = {}; await fakeGoogle(page, () => a, () => l); await openAi(page); await page.fill('#ms3ApiKeyInp', 'KEY-ABC'); const got = {};
    const run = async (k, A, L) => { a = A; l = L || {}; await page.evaluate(() => { document.getElementById('ms3AiTest').textContent = ''; }); await page.click('#ms3BtnTestAi'); got[k] = await say(page); };
    await run('key', {}, { status: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] }); await run('perm', {}, { status: 403, message: 'Requests from referer are blocked.' });
    await run('none', { status: 404, message: 'models/x is not found' }); await run('free', { status: 429, message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-4-carbon' }); await run('quota', { status: 429, message: 'Quota exceeded, limit: 20' });
    await run('busy', { status: 503, message: 'The model is overloaded.' }); await run('net', {}, { abort: true }); await run('form', { text: '안녕하세요' }); await page.evaluate(() => { window.MS3_AI_TIMEOUT_MS = 250; }); await run('slow', { hang: true });
    const want = { key: /키가 맞지 않아요/, perm: /사용 제한/, none: /찾을 수 없어요/, free: /무료 등급 키로 쓸 수 없어요/, quota: /한도를 넘었어요/, busy: /바빠요/, net: /인터넷 연결/, form: /읽을 수 있는 형식이 아니에요/, slow: /답이 오지 않았어요/ };
    check('P9-B1', '연결이 안 될 때 이유와 할 일을 한글로 안내 (키·권한·모델 이름·무료 등급·한도·서버·인터넷·형식·시간 초과)', Object.entries(want).every(([k, re]) => got[k].startsWith('✕') && re.test(got[k])), got);
    check('P9-B2', '실패한 뒤에도 버튼을 다시 누를 수 있고, 아무것도 저장되지 않음', await page.isEnabled('#ms3BtnTestAi') && await page.evaluate(() => !localStorage.getItem('lifeRhythm365_gemini_key_v1')));
  });

  await scenario('P9-C', async open => {
    const { page } = await open({ ...NOW9, ...KEY }); const J = { stance: 'MAINTAIN', headline: '그대로 가요', reasons: ['근거'], proposals: [], habitGood: '강점', habitIssue: '보완', habitTodayTip: '팁', bookAnalysis: '책', bookTodayTip: '책 팁' }; let strict = false;
    const calls = await fakeGoogle(page, (m, b) => (strict && (b.generationConfig.thinkingConfig || b.generationConfig.responseSchema) ? { status: 400, message: 'Thinking level is not supported for this model.' } : { parts: [{ text: '속으로 생각한 글 {"stance":"EASE"}', thought: true }, { text: JSON.stringify(J) }] }));
    await openAi(page); await page.selectOption('#ms3ModelSel', '*'); await page.fill('#ms3ModelCustom', '한글 모델'); await page.click('#ms3ApiModal button:has-text("설정 저장")'); const bad = await T(page, '#ms3AiTest'), still = await page.evaluate(() => state.settings.geminiModel);
    await page.fill('#ms3ModelCustom', ' models/gemini-4-hydrogen '); await page.click('#ms3ApiModal button:has-text("설정 저장")'); await wait(page, 100); await page.evaluate(() => p41RunJudge()); await wait(page, 300);
    const c = calls.at(-1), gc = c.body.generationConfig, judge = await page.evaluate(() => state.rxJudge);
    check('P9-C1', "모델 이름 직접 입력: 잘못된 이름은 막고, 'models/'와 빈칸은 떼고 저장 → 그 모델로 요청", /모델 이름을 확인/.test(bad) && still === 'gemini-helium' && c.model === 'gemini-4-hydrogen' && await page.evaluate(() => state.settings.geminiModel) === 'gemini-4-hydrogen', { bad, still, model: c.model });
    check('P9-C2', "요청 형식: 최대 출력 32,768 · 생각 수준 보통 · 더 이상 안 쓰는 온도 값 없음 · 모델의 '생각' 글은 결과에서 뺌", gc.maxOutputTokens === 32768 && gc.thinkingConfig.thinkingLevel === 'MEDIUM' && !('temperature' in gc) && gc.responseSchema && judge?.headline === '그대로 가요' && (await chip9(page)) === '연결됨', { gc: { ...gc, responseSchema: !!gc.responseSchema }, judge });
    strict = true; const n0 = calls.length; await page.evaluate(() => { state.rxJudge = null; return p41RunJudge(); }); await wait(page, 300); const two = calls.slice(n0), j2 = await page.evaluate(() => state.rxJudge);
    check('P9-C3', '생각 수준이나 응답 형식을 모르는 모델이면 그 둘을 빼고 한 번만 다시 요청해 성공', two.length === 2 && !two[1].body.generationConfig.thinkingConfig && !two[1].body.generationConfig.responseSchema && /아래 형식의 JSON/.test(two[1].body.systemInstruction.parts[0].text) && j2?.headline === '그대로 가요', { n: two.length, j2 });
    await page.evaluate(() => saveChain); await page.reload(); await ready(page); await openAi(page); const back = [await page.inputValue('#ms3ModelSel'), await page.inputValue('#ms3ModelCustom'), await page.isVisible('#ms3ModelCustom')];
    check('P9-C4', '새로고침해도 직접 적은 모델 이름이 그대로 보임', back.join() === '*,gemini-4-hydrogen,true', back);
    const mig = await page.evaluate(() => { const f = (m, rev) => { const s = JSON.parse(JSON.stringify(state)); s.settings.geminiModel = m; if (rev) s.settings.geminiModelRev = rev; else delete s.settings.geminiModelRev; return normalizeState(s).settings.geminiModel; }; return [f('gemini-2.5-flash'), f('gemini-2.5-pro'), f('gemini-2.0-flash'), f(''), f('<b>'), f('gemini-2.5-flash', 2), f('gemini-4-neon', 2)]; });
    check('P9-C5', '예전에 저장된 2.0·2.5 모델은 gemini-helium으로 한 번 옮기고, 새로 직접 적은 이름은 바꾸지 않음', mig.join() === 'gemini-helium,gemini-helium,gemini-helium,gemini-helium,gemini-helium,gemini-2.5-flash,gemini-4-neon', mig);
    strict = false; const n1 = calls.length; await page.evaluate(async () => { ms3CloseApiModal(); await ms3RequestGeminiCoaching(); await v6RunDailyBriefing(true); }); await wait(page, 300); const all = calls.slice(n1);
    check('P9-C6', '상세 코칭과 오늘의 인사이트도 같은 요청 형식을 씀', all.length === 2 && all.every(x => x.body.generationConfig.maxOutputTokens === 32768 && x.body.generationConfig.thinkingConfig && x.model === 'gemini-4-hydrogen' && !x.url.includes('SECRET')), all.map(x => [x.model, x.body.generationConfig.maxOutputTokens]));
  });

  await scenario('P9-D', async open => {
    const { page } = await open({ ...NOW9, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } }); await page.setViewportSize({ width: 320, height: 640 }); await fakeGoogle(page, () => ({ status: 403, message: 'averyveryverylongmessagewithoutspaces'.repeat(6) })); await openAi(page); await page.selectOption('#ms3ModelSel', '*'); await page.fill('#ms3ApiKeyInp', 'K'); await page.fill('#ms3ModelCustom', 'gemini-' + 'a'.repeat(70)); await page.click('#ms3BtnTestAi'); await say(page);
    const u = await page.evaluate(() => { const m = document.querySelector('#ms3ApiModal .ms3-modal-sheet'), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).map(e => e.id || e.tagName), small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: all.filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !(e.labels?.length || e.getAttribute('aria-label'))).map(e => e.id), t: m.innerText }; });
    check('P9-D1', '320px 설정 창: 넘침 없음 · 11px 미만 없음 · 모든 칸에 이름 · 필수/선택과 무료 등급 안내가 보임', u.w <= 320 && !u.out.length && !u.small && !u.no.length && /API 키 \(필수\)/.test(u.t) && /러너 프로필 \(선택/.test(u.t) && /무료 등급 키로 보낸 내용/.test(u.t), { ...u, t: u.t.slice(0, 80) });
  });
  /* P9-END */

  // ===== P10. Phase 4.5: 하루 평가 · 계획 대비 실천율 · Gemini 계획 편집 제안(컨펌) =====
  const N45 = { now: '2026-12-24T20:10:00+09:00', ignore: /Failed to load resource/ };
  // 월요일(회복일) 하루: 일반 일정 14개 중 k개 체크 + 습관
  const day45 = (page, d, k, h = {}) => page.evaluate(([d, k, h]) => { const r = ensureDayRecord(d), g = slotsForDate(d).filter(s => !['meditation', 'reading', 'workout'].includes(s.link)); g.forEach((s, i) => { r.slotChecks[s.id] = i < k; }); Object.assign(r, h); saveState(); renderAll(); return g.length; }, [d, k, h]);
  const H45 = { wakeTime: '05:10', fastingSuccess: true, sober: false, meditationDone: true, readingManualDone: false };
  const ev45 = (page, d) => page.evaluate(d => { const e = p45Debug.evalDay(d); return [e.ok, e.bad, e.none, e.later, e.pct]; }, d);

  await scenario('P10-A', async open => {
    const { page } = await open({ ...N45, panelsDefault: true });
    const a = await page.evaluate(() => { switchTab('today'); const t = document.getElementById('tab-today'), o = { ask: t.firstElementChild.id }; document.querySelector('#lrOffAsk [data-a="usual"]')?.click(); Object.assign(o, { first: t.firstElementChild.id, txt: t.innerText }); switchTab('timetable'); const s = document.getElementById('tab-timetable'); o.first2 = s.firstElementChild.id; o.txt2 = s.innerText; switchTab('workout'); o.line = document.getElementById('p41GoalLine').innerText; o.dashHidden = !document.getElementById('p41WorkoutDash').offsetParent; return o; });
    check('P10-A1', "오늘 탭: 맨 위는 '하루 평가' (쉬는 날인지 묻는 동안에만 그 위에 카드 하나) · 마라톤 목표 진척은 없음", a.ask === 'lrOffAsk' && a.first === 'p45DayCard' && /오늘 하루 평가/.test(a.txt) && !/마라톤 목표 진척/.test(a.txt), { first: a.first });
    check('P10-A2', "시간표·주간 탭: 첫 카드가 '계획 대비 실천율' · 생활시간표 안내와 5대 진단은 없음", a.first2 === 'p45SumCard' && /^\s*계획 대비 실천율/.test(a.txt2) && !/5대 진단|모닝 앵커\)/.test(a.txt2), { first: a.first2, t: a.txt2.slice(0, 60) });
    await page.click('#p41GoalLine'); await wait(page); const b = await page.evaluate(() => [document.getElementById('p44View-stats').firstElementChild.id, !!document.getElementById('p41WorkoutDash').offsetParent, document.getElementById('p41WorkoutDash').innerText.includes('마라톤 목표 진척')]);
    check('P10-A3', "운동 정밀: '오늘 훈련'에는 한 줄 요약, 누르면 '현황 분석' 맨 위에 마라톤 목표 진척", /마라톤 목표/.test(a.line) && a.dashHidden && b.join() === 'p41WorkoutDash,true,true', { line: a.line, b });
  });

  await scenario('P10-B', async open => {
    const { page } = await open(N45); const D = '2026-12-21';
    const n = await day45(page, D, 0, H45), e0 = await ev45(page, D); await day45(page, D, 10, H45); const e1 = await ev45(page, D);
    const e3 = await page.evaluate(() => { const r = ensureDayRecord('2026-12-15'); r.sober = true; r.fastingSuccess = true; saveState(); const e = p45Debug.evalDay('2026-12-15'); return [e.ok, e.pct]; });
    check('P10-B0', '적은 항목이 2개뿐인 날은 100%라고 하지 않고 점수를 비워 둠', e3.join() === '2,', e3);
    check('P10-B1', '하루 평가 셈: 일반 일정 14개를 하나도 안 적은 날은 습관 5개로만(3/5=60%), 10개 체크하면 13/19=68%', n === 14 && e0.join() === '3,2,14,0,60' && e1.join() === '13,6,0,0,68', { n, e0, e1 });
    await page.evaluate(d => { onPickDate(d); switchTab('today'); }, D); await wait(page); const t = await T(page, '#p45DayCard'), tiles = await page.$$eval('#p45DayCard .p45-tile', x => x.map(e => e.innerText.replace(/\s+/g, ' ')));
    const sum = tiles.map(x => (x.match(/(\d+)\/(\d+)/) || [0, 0, 0]).slice(1).map(Number)).reduce((s, x) => [s[0] + x[0], s[1] + x[1]], [0, 0]);
    check('P10-B2', '화면: 68% · 지킴 13 · 놓침 6 · 분야 6칸을 더하면 13/19와 같음', /68%/.test(t) && /지킴 13 · 놓침 6/.test(t.replace(/\n/g, ' ')) && tiles.length === 6 && sum.join() === '13,19', { tiles, sum });
    const run = await page.evaluate(() => { const d = '2026-12-22', r = ensureDayRecord(d), p = ms3PlanFor(d), f = km => { Object.assign(r.run, { logged: true, type: 'Interval', km, durationSec: km * 300 }); return p45Debug.evalDay(d).items.find(x => x.title === '운동').st; }; return [p.km, f(p.km), f(p.km * 0.5)]; });
    check('P10-B3', '운동 일정은 러닝 기록의 판정을 따름 (처방대로면 지킴, 절반이면 놓침)', run[1] === 'ok' && run[2] === 'bad', run);
    await page.evaluate(() => { onPickDate(TODAY_STR); switchTab('today'); }); await wait(page); const today0 = await ev45(page, '2026-12-24');
    await page.click('#p45List summary'); await page.click('#p45List input >> nth=2'); await wait(page); const today1 = await ev45(page, '2026-12-24'), st = await page.evaluate(() => [document.getElementById('p45List').open, document.activeElement?.dataset?.id, state.days[TODAY_STR].slotChecks[document.activeElement?.dataset?.id]]);
    check('P10-B4', '오늘: 아직 안 끝난 일정은 놓침으로 세지 않음 · 카드에서 바로 체크하면 시간표에도 저장되고 목록은 열린 채 유지', today0[0] === 0 && today0[1] === 0 && today0[3] > 0 && today1[0] === 1 && today1[3] === today0[3] && st[0] && st[1] && st[2] === true, { today0, today1, st });
    await page.evaluate(() => onPickDate('2026-12-25')); check('P10-B5', '내일 날짜를 고르면 평가를 받지 않음', /아직 오지 않은 날/.test(await T(page, '#p45DayCard')) && !(await page.$('#p46OpenBtn')));
  });

  await scenario('P10-C', async open => {
    const { page } = await open(N45); await page.evaluate(() => switchTab('today')); await page.click('#p46OpenBtn');
    await page.click('#p46Rate button:nth-child(4)'); await page.fill('#p46-good', '아침 <b>독서</b>'); await page.fill('#p46-fix', '휴대폰 치우기'); await wait(page, 650);
    const s1 = (await stored(page)).days['2026-12-24'].dayReview; await page.reload(); await ready(page); await wait(page); await page.click('#p46OpenBtn'); const back = await page.evaluate(() => [document.querySelector('#p46Rate [aria-pressed="true"]').textContent, ...[...document.querySelectorAll('#p46Sheet textarea')].map(e => e.value), document.querySelector('.p45-col.is-on').innerText.replace(/\s+/g, ' ')]);
    check('P10-C1', '내 평가: 마감 화면에서 적으면 누르는 즉시 저장되고, 새로고침 뒤에도 그대로 · 최근 7일에 ★4', s1.rate === 4 && back[0] === '좋음' && back[1] === '아침 <b>독서</b>' && back[2] === '휴대폰 치우기' && /★4/.test(back[3]), { s1, back });
    const w = await page.evaluate(() => { state.days[TODAY_STR].meditationDone = true; saveState(); switchTab('timetable'); p4SetOpen('review', true); return [document.getElementById('p43Body').textContent.includes('👍 아침 <b>독서</b>'), CSV_EXTRA_COLUMNS.slice(-14, -10).map(c => [c.header, c.value(TODAY_STR)])]; });
    check('P10-C2', '주간 리뷰의 저녁 기록에 함께 보이고, CSV의 하루 평가 4열로 나감', w[0] && JSON.stringify(w[1].slice(1)) === JSON.stringify([['내평가(1~5)', 4], ['잘한것', '아침 <b>독서</b>'], ['바꿀것', '휴대폰 치우기']]), w);
    await page.evaluate(() => { switchTab('today'); p46Note('good', ''); p46Note('fix', ''); p46Rate(4); }); check('P10-C3', '모두 지우면 기록에서도 사라짐', await page.evaluate(() => !state.days[TODAY_STR].dayReview));
  });

  await scenario('P10-D', async open => {
    const { page } = await open(N45); const D = '2026-12-21'; await day45(page, D, 10, H45); await day45(page, '2026-12-14', 14, H45); const b = [await ev45(page, D), await page.evaluate(d => slotsForDate(d).map(s => s.title).join('|'), D)];
    const edit = title => page.evaluate(async t => { switchTab('timetable'); selectTimetableWeekday(0, '2026-12-28'); openPlanEditor(); peDeleteSlot(5); peAddSlot(); const e = [...document.querySelectorAll('#peSlotList .pe-slot')].at(-1); e.querySelector('.pe-start').value = '22:30'; e.querySelector('.pe-end').value = '22:40'; e.querySelector('.pe-title').value = t; savePlanEditor(); }, title);
    await edit('새 일정'); await wait(page); const a = [await ev45(page, D), await page.evaluate(d => slotsForDate(d).map(s => s.title).join('|'), D)], nx = await page.evaluate(() => slotsForDate('2026-12-28').map(s => s.title).join('|'));
    check('P10-D1', '계획을 고쳐도 지난 월요일의 일정과 실천율은 그대로, 다음 월요일부터 새 계획', JSON.stringify(a) === JSON.stringify(b) && nx.includes('새 일정') && !a[1].includes('새 일정'), { b: b[0], a: a[0] });
    await edit('두 번째'); await page.evaluate(() => saveChain); await page.reload(); await ready(page); await wait(page); const c = [await ev45(page, D), await page.evaluate(d => slotsForDate(d).map(s => s.title).join('|'), D)], h = await page.evaluate(() => [state.planHistory.length, state.planHistory[0].to]);
    await page.evaluate(d => { switchTab('timetable'); onPickDate(d); }, D); const say = await T(page, '#planSummaryText');
    check('P10-D2', '같은 날 두 번 고치고 새로고침해도 지난 날은 처음 계획 그대로 · 화면에 안내', JSON.stringify(c) === JSON.stringify(b) && h.join() === '1,2026-12-24' && /고치기 전 이 날의 일정/.test(say), { h, say });
  });

  await scenario('P10-E', async open => {
    const { page } = await open(N45); await page.evaluate(() => switchTab('timetable')); const empty = await T(page, '#p45SumCard');
    check('P10-E1', '기록이 없으면 숫자를 지어내지 않음', /—/.test(empty) && /아직 기록이 없어요/.test(empty) && !/\d+%/.test(empty.split('계획 편집 제안')[0]), empty.slice(0, 120));
    for (const [d, k] of [['2026-12-14', 14], ['2026-12-18', 14], ['2026-12-07', 14], ['2026-12-11', 0], ['2026-12-21', 7]]) await day45(page, d, k, H45);
    const r = await page.evaluate(() => { const f = (a, b) => { const p = p45Debug.period(a, b); let ok = 0, tot = 0; for (let d = a; d <= b; d = addDaysYmd(d, 1)) if (state.days[d]) { const e = p45Debug.evalDay(d); ok += e.ok; tot += e.tot; } return [p.ok, p.tot, p.pct, p.rec, p.used, ok, tot]; }; return { w: f('2026-12-21', '2026-12-27'), m: f('2026-11-27', '2026-12-24') }; });
    check('P10-E2', '주간·4주 실천율은 날마다의 지킴/전체를 더한 값과 같고, 일정을 체크하지 않은 날을 따로 셈', r.w.slice(0, 5).join() === '10,19,53,1,1' && r.m[0] === r.m[5] && r.m[1] === r.m[6] && r.m[2] === Math.round(r.m[0] / r.m[1] * 100) && r.m[3] - r.m[4] >= 1, r);
    await page.evaluate(() => p45Span('month')); const m = await T(page, '#p45SumCard'); await page.evaluate(() => { p45Span('week'); onPickDate('2026-12-17'); }); const w = await T(page, '#p45SumCard'); await page.click('#p45SumCard .p45-col >> nth=0'); const sel = await page.evaluate(() => selectedDate);
    check('P10-E3', '이번 주 | 4주 전환 · 요일 막대를 누르면 그날로 이동 · 적은 날이 있으면 습관만으로 계산했다고 안내', new RegExp(`${r.m[2]}%`).test(m) && /습관 기록만으로 계산/.test(m) && /12\/14 주/.test(w) && sel === '2026-12-14', { m: m.slice(0, 80), sel });
  });

  const PLAN_AI = { summary: '요약 <img src=x onerror=alert(1)>', changes: [
    { title: '아침 독서 늦추기', days: ['월', '화', '수', '목', '금'], wake: '', reason: '8/19', edits: [{ op: 'UPDATE', id: 'o_2', start: '05:30', end: '06:00', title: '' }] },
    { title: '산책 넣기', days: ['화'], wake: '', reason: '쉬는 시간', edits: [{ op: 'UPDATE', id: 'o_15', start: '20:45', end: '21:30' }, { op: 'ADD', start: '20:30', end: '20:45', title: '산책 <b>15분</b>', area: 'family' }] },
    { title: '독서 빼기', days: ['월'], reason: '', edits: [{ op: 'REMOVE', id: 'o_2' }] }, { title: '겹치게', days: ['월'], reason: '', edits: [{ op: 'UPDATE', id: 'o_2', start: '05:10', end: '06:30' }] }, { title: '없는 일정', days: ['월'], reason: '', edits: [{ op: 'UPDATE', id: 'zz9', start: '10:00', end: '11:00' }] } ] };
  const seed45 = async page => { for (const [d, k] of [['2026-12-14', 14], ['2026-12-18', 9], ['2026-12-21', 7]]) await day45(page, d, k, { ...H45, dayReview: { rate: 3, good: '', fix: '메모내용' } }); };
  const plans = page => page.evaluate(() => JSON.stringify(state.plans));

  await scenario('P10-F', async open => {
    const { page } = await open({ ...N45, ...KEY }); let act = () => ({ text: JSON.stringify(PLAN_AI) }); const calls = await fakeGoogle(page, (m, b) => act(m, b)); await page.evaluate(() => switchTab('timetable'));
    await page.click('#p45BtnAsk'); const few = await T(page, '#p45Note'); await seed45(page); const p0 = await plans(page); await page.click('#p45BtnAsk'); await page.waitForSelector('#p45Ai [data-change]');
    const b = calls[0].body, sent = JSON.parse(b.contents[0].parts[0].text), t = await T(page, '#p45Ai');
    check('P10-F1', '기록이 3일보다 적으면 요청하지 않고 이유를 안내 · 3일부터 요청 1건 · 키는 헤더로만', /3일 이상/.test(few) && calls.length === 1 && calls[0].key === 'SECRET-KEY' && !calls[0].url.includes('SECRET') && !calls[0].text.includes('SECRET'), few);
    check('P10-F2', '요청에 요일별 시간표·일정별 실천(지킨 날/계산한 날)·메모가 들어감', Object.keys(sent.plan).length === 7 && sent.plan['월'].slots.find(x => x.id === 'o_2').done === '0/2' && sent.plan['월'].slots.find(x => x.id === 'o_1').done === '2/2' && sent.recordedDays === 3 && sent.myNotes.some(x => x.change === '메모내용') && b.generationConfig.maxOutputTokens === 32768, { o2: sent.plan['월'].slots.find(x => x.id === 'o_2'), n: sent.recordedDays });
    check('P10-F3', '제안을 받아도 계획은 한 글자도 안 바뀜 · 안전 기준 밖 3건(판정 일정 빼기·겹침·없는 일정)은 이유와 함께 뺌', (await plans(page)) === p0 && (await page.$$('#p45Ai [data-change]')).length === 2 && /독서 빼기 — .*뺄 수 없어요/.test(t) && /겹치게 — 겹치는 일정/.test(t) && /없는 일정 — 월요일에 없는/.test(t), t.slice(0, 700));
    check('P10-F4', '바뀌는 내용을 요일과 시각으로 보여 줌 · 받은 글은 글자로만 표시', /월~금\s*아침 집중 독서 05:15~06:00 → 05:30~06:00/.test(t) && /화\s*추가: 20:30~20:45|추가: 20:30~20:45 산책/.test(t) && t.includes('산책 <b>15분</b>') && !(await page.$('#p45Ai img')), t.slice(0, 400));
    await page.evaluate(() => saveChain); await page.reload(); await ready(page); await page.evaluate(() => switchTab('timetable')); await wait(page);
    await page.click('#p45Ai [data-change="0"] button:has-text("컨펌")'); await wait(page); const p1 = JSON.parse(await plans(page)).optimized.days, o2 = d => p1[d]?.find(s => s.id === 'o_2')?.start;
    const past = await page.evaluate(() => [slotsForDate('2026-12-21').find(s => s.id === 'o_2').start, slotsForDate('2026-12-24').find(s => s.id === 'o_2').start, slotsForDate('2026-12-28').find(s => s.id === 'o_2').start]);
    check('P10-F5', '새로고침 뒤에도 제안이 남고, 컨펌한 1건만 월~금에 반영 (주말·산책은 그대로) · 지난 월요일은 그때 계획', [1, 2, 3, 4, 5].every(d => o2(d) === '05:30') && !p1[0] && !p1[6] && !JSON.stringify(p1).includes('산책 <b>') && past.join() === '05:15,05:30,05:30' && (await page.$$('#p45Ai [data-change]')).length === 1, { days: Object.keys(p1), past });
    await page.click('#p45Ai [data-change="0"] button:has-text("컨펌")'); await wait(page); await page.evaluate(() => p45Undo(0)); const no = await T(page, '#p45Note'), mid = await plans(page);
    await page.evaluate(() => p45Undo(1)); await wait(page); await page.evaluate(() => p45Undo(0)); await wait(page); const end = await page.evaluate(() => [JSON.stringify(state.plans), state.planAiDone.length]);
    check('P10-F6', '되돌리기: 같은 요일을 나중에 또 바꿨으면 막고 안내, 나중 것부터 되돌리면 처음 계획과 완전히 같음', /나중에 한 변경부터/.test(no) && mid.includes('산책 <b>') && end[0] === p0 && end[1] === 0, { no, same: end[0] === p0 });
    await page.click('#p45BtnAsk'); await page.waitForSelector('#p45Ai [data-change="1"]'); await page.click('#p45Ai [data-change="1"] button:has-text("거절")'); const rej = await plans(page);
    await page.evaluate(() => { state.plans.optimized.days[1] = planDaySlots('optimized', 1).filter(s => s.id !== 'o_2'); [2, 3, 4, 5].forEach(d => { state.plans.optimized.days[d] = planDaySlots('optimized', d).filter(s => s.id !== 'o_2'); }); renderAll(); }); const stale = await T(page, '#p45Ai');
    check('P10-F7', '거절하면 계획은 그대로 · 그 사이 계획을 직접 고쳐 안 맞게 된 제안은 컨펌 버튼 없이 이유 표시', rej === p0 && /지금 계획과 맞지 않아요/.test(stale) && !(await page.$('#p45Ai [data-change] button:has-text("컨펌")')), stale.slice(0, 200));
    await page.click('#p45BtnAsk'); await wait(page, 300); check('P10-F8', '거절한 제안 이름을 다음 요청에 함께 보내 되풀이를 막음', JSON.parse(calls.at(-1).body.contents[0].parts[0].text).declined.join() === '산책 넣기', JSON.parse(calls.at(-1).body.contents[0].parts[0].text).declined);
    const before = await page.evaluate(() => JSON.stringify(state.planAi)); act = () => ({ status: 429, message: 'Quota exceeded, limit: 20' }); await page.click('#p45BtnAsk'); await wait(page, 300); const err = await T(page, '#p45Note');
    check('P10-F9', '요청이 실패하면 이유만 알리고 이전 제안과 버튼은 그대로', /한도를 넘었어요/.test(err) && before === await page.evaluate(() => JSON.stringify(state.planAi)) && await page.isEnabled('#p45BtnAsk'), err);
  });

  await scenario('P10-G', async open => {
    const { page } = await open(N45); await page.evaluate(() => switchTab('timetable')); await page.click('#p45BtnAsk'); await wait(page); const modal = await page.isVisible('#ms3ApiModal'); await page.evaluate(() => ms3CloseApiModal());
    const r = await page.evaluate(() => { const f = c => { const x = p45Debug.tryChange('optimized', { days: [1, 2, 3, 4, 5], ...c }); return x.ok ? 'ok' : x.why; }; const U = (id, start, end) => ({ op: 'UPDATE', id, start, end }); return [f({ wake: '04:00', edits: [] }), f({ wake: '03:00', edits: [] }), f({ wake: '05:30', edits: [] }), f({ wake: '05:30', edits: [U('o_1', '05:30', '05:40'), U('o_2', '05:40', '06:00')] }), f({ edits: [{ op: 'ADD', id: 'n1', start: '22:00', end: '23:30', title: '야근' }] }), f({ edits: [U('o_2', '05:15', '06:00')] }), (x => x.ok && x.skip)(p45Debug.tryChange('optimized', { days: [1, 6], edits: [U('o_13', '19:00', '19:30')] }))]; });
    check('P10-G1', '안전 기준: 밤잠이 7시간보다 짧아지는 기상·야간 일정, 03:00 기상, 기상보다 이른 일정이 남는 변경, 바뀌는 게 없는 제안은 받지 않음', /7시간보다 짧아져요/.test(r[0]) && /04:00~08:00/.test(r[1]) && /이른 일정이 남아요/.test(r[2]) && r[3] === 'ok' && /7시간보다 짧아져요/.test(r[4]) && /지금 계획과 같아요/.test(r[5]), r);
    const dm = await page.evaluate(async () => { localStorage.setItem('lifeRhythm365_gemini_key_v1', 'K'); enterDemoMode(); switchTab('timetable'); await p45Ask(); const t = document.getElementById('toastMsg').textContent; exitDemoMode(); return t; });
    check('P10-G2', '키가 없으면 설정 창이 열리고, 데모 보기에서는 Gemini를 부르지 않음', modal && /데모/.test(dm), { modal, dm });
    const inj = await page.evaluate(() => { const s = JSON.parse(JSON.stringify(state)); s.planAi = { at: '<img src=x>', changes: [{ title: '<img src=x>', days: [1, 9, 'x'], edits: [{ op: 'UPDATE', id: '"><img>', start: '25:00' }] }, 5], skipped: ['<img src=x>'] }; s.planHistory = [{ to: 'x' }, { to: '2026-12-24', mode: 'optimized', dow: 1, slots: 'bad' }]; s.planAiDone = [{ mode: 'optimized', title: '<img src=x>', days: [{ dow: 1, after: 'x' }], groups: [{ days: '<img src=x>', lines: ['<img src=x>'] }] }]; state = normalizeState(s); switchTab('timetable'); renderAll(); return [document.querySelectorAll('#p45SumCard img').length, slotsForDate('2026-12-21').length]; });
    check('P10-G3', '백업 파일에 이상한 값이 있어도 글자로만 보이고 멈추지 않음', inj[0] === 0, inj);
  });

  await scenario('P10-H', async open => {
    const { page } = await open({ ...N45, ...KEY, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } }); await page.setViewportSize({ width: 320, height: 640 }); await fakeGoogle(page, () => ({ text: JSON.stringify(PLAN_AI) })); await seed45(page); const out = [];
    for (const tab of ['today', 'timetable', 'workout']) { await page.evaluate(t => { switchTab(t); if (t === 'today') { onPickDate('2026-12-21'); document.getElementById('p45List').open = true; } }, tab); if (tab === 'timetable') { await page.click('#p45BtnAsk'); await page.waitForSelector('#p45Ai [data-change]'); await page.click('#p45Ai [data-change="0"] button'); } await wait(page);
      out.push(await page.evaluate(t => { const m = document.getElementById({ today: 'p45DayCard', timetable: 'p45SumCard', workout: 'p41GoalLine' }[t]), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { t, w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: all.filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !(e.labels?.length || e.getAttribute('aria-label'))).length + all.filter(e => e.tagName === 'BUTTON' && !(e.innerText.trim() || e.getAttribute('aria-label'))).length }; }, tab)); }
    check('P10-H1', '320px: 새 카드 세 곳 모두 넘침 없음 · 11px 미만 없음 · 모든 칸과 버튼에 이름', out.every(o => o.w <= 320 && !o.out && !o.small && !o.no), out);
  });
  /* P10-END */

  // ===== P11. Phase 4.6: 백업 알림 · 하루 마감 화면 =====
  const at = (page, t) => page.clock.setFixedTime(new Date(t)), roll = page => page.evaluate(() => { checkDateRollover(); switchTab('today'); });
  const days46 = (page, a, b) => page.evaluate(([a, b]) => { for (let d = a; d <= b; d = addDaysYmd(d, 1)) ensureDayRecord(d).wakeTime = '05:05'; saveState(); renderAll(); }, [a, b]);
  const saveBtn = page => page.click('#p46Backup button:has-text("기기에 저장")'), hasBk = page => page.evaluate(() => { switchTab('today'); return document.getElementById('p46Backup')?.innerText.replace(/\s+/g, ' ') || ''; });

  await scenario('P11-A', async open => {
    const { page } = await open({ ...N45, ...KEY }); await addExcel(page); await days46(page, '2026-12-23', '2026-12-24'); const two = await hasBk(page); await days46(page, '2026-12-22', '2026-12-24'); const three = await hasBk(page);
    check('P11-A1', '백업한 적이 없으면 내 기록이 3일 쌓였을 때부터 안내 (엑셀에서 가져온 기록은 세지 않음)', !two && /백업한 기록이 없어요/.test(three) && /기록 3일/.test(three), { two, three });
    await page.evaluate(() => onPickDate('2026-12-20')); const [dl] = await Promise.all([page.waitForEvent('download'), saveBtn(page)]); await wait(page); const f = JSON.parse(readFileSync(await dl.path(), 'utf8')), s = await stored(page), gone = !(await page.$('#p46Backup'));
    check('P11-A2', "'기기에 저장' → 오늘 날짜 이름의 파일, 백업한 때 저장, 안내 사라짐 · 파일에 API 키 없음", dl.suggestedFilename() === 'SWing_Backup_2026-12-24.json' && f.backup.at === s.backup.at && s.backup.at.startsWith('2026-12-24T11:10') && gone && !JSON.stringify(f).includes('SECRET-KEY') && Object.keys(f.days).length === Object.keys(s.days).length, { n: dl.suggestedFilename(), b: s.backup });
    const go = async t => { await at(page, t); await roll(page); return hasBk(page); };
    const idle = await go('2027-01-02T08:00:00+09:00'); await days46(page, '2026-12-25', '2026-12-30'); const d6 = await go('2026-12-30T23:00:00+09:00'), d7 = await go('2026-12-31T06:00:00+09:00');
    check('P11-A3', '7일째부터 안내 (6일째는 없음) · 백업 뒤 새 기록이 없으면 오래돼도 안내 안 함', !idle && !d6 && /마지막 백업 7일 전/.test(d7) && /그 뒤 기록 6일/.test(d7), { idle, d6, d7 });
    await page.click('#p46Backup button:has-text("나중에")'); const l0 = await hasBk(page), l2 = await go('2027-01-02T08:00:00+09:00'), l3 = await go('2027-01-03T08:00:00+09:00'); await page.evaluate(() => saveChain); await page.reload(); await ready(page); await wait(page); const re = await hasBk(page);
    check('P11-A4', "'나중에'는 3일 동안만 숨김 · 새로고침해도 유지", !l0 && !l2 && /10일 전/.test(l3) && re === l3, { l0, l2, l3 });
    const m = await page.evaluate(async () => { switchTab('monthly'); p4SetOpen('backup', true); await new Promise(r => setTimeout(r, 200)); const o = [document.getElementById('p46BackupLine').innerText.replace(/\s+/g, ' '), document.getElementById('v6Acc-backup').innerText.includes('백업 10일 전')]; enterDemoMode(); o.push(!document.getElementById('p46Backup')); exitDemoMode(); return o; });
    check('P11-A5', '월간 탭 백업 칸에 날짜와 시각이 늘 보임 · 데모 보기에서는 안내 안 함', /마지막 백업 12\/24 20:10 · 10일 전/.test(m[0]) && m[1] && m[2], m);
    const { page: p2 } = await open(N45); p2.on('dialog', d => d.accept().catch(() => {})); const old = { ...f }; delete old.backup; await importFile(p2, 'b.json.txt', JSON.stringify(old)); const r = await p2.evaluate(() => [LR_P46.info().on, LR_P46.info().ago, !!document.getElementById('p46Backup')]);
    check('P11-A6', '4.5 이전 백업 파일로 복원하면 그 파일을 만든 날이 마지막 백업 · .txt 이름으로 받은 파일도 복원됨', r[0] === '2026-12-24' && r[1] === 0 && !r[2] && Object.keys((await stored(p2)).days).length === Object.keys(f.days).length, r);
  });

  await scenario('P11-B', async open => {
    const share = { init: () => { window.__sent = []; window.__fail = ''; navigator.canShare = o => o.files[0].name.endsWith('.txt'); navigator.share = async o => { if (window.__fail) { const n = window.__fail; window.__fail = ''; throw new DOMException('x', n); } window.__sent.push([o.files[0].name, await o.files[0].text()]); }; } };
    const { page } = await open({ ...N45, ...share }); await days46(page, '2026-12-20', '2026-12-24'); const btn = '#p46Backup button:has-text("드라이브·메일로")', at0 = () => page.evaluate(() => state.backup?.at || '');
    await page.evaluate(() => { window.__fail = 'AbortError'; }); await page.click(btn); await wait(page); const ab = await at0(); await page.evaluate(() => { window.__fail = 'NotAllowedError'; }); await page.click(btn); await wait(page); const na = [await at0(), await toast(page)]; await page.click(btn); await wait(page); const sent = await page.evaluate(() => window.__sent);
    check('P11-B1', '보내기: 공유 창을 그냥 닫으면 백업으로 치지 않음 · 막히면 한 번 더 누르라고 안내 · 보내면 백업한 날로 기록', ab === '' && na[0] === '' && /한 번 더/.test(na[1]) && sent.length === 1 && sent[0][0] === 'SWing_Backup_2026-12-24.json.txt' && JSON.parse(sent[0][1]).days['2026-12-22'].wakeTime === '05:05' && !!(await at0()), { ab, na, n: sent[0]?.[0] });
    const { page: p3 } = await open({ ...N45, init: () => { navigator.canShare = () => true; navigator.share = async o => { window.__n = o.files[0].name; }; } }); await days46(p3, '2026-12-20', '2026-12-24'); await p3.click(btn); await wait(p3); const nm = await p3.evaluate(() => window.__n);
    check('P11-B3', 'JSON 공유를 받아 주는 브라우저(iPhone 등)에서는 .json 그대로 보냄', nm === 'SWing_Backup_2026-12-24.json', nm);
    const { page: p2 } = await open(N45); await p2.evaluate(() => { try { Object.defineProperty(navigator, 'canShare', { value: undefined }); } catch (e) {} }); await days46(p2, '2026-12-20', '2026-12-24');
    check('P11-B2', '공유를 지원하지 않는 브라우저에서는 보내기 버튼이 없고 저장만', await p2.evaluate(() => !!navigator.canShare) || (!(await p2.$(btn)) && !!(await p2.$('#p46Backup'))));
  });

  const NIGHT = { now: '2026-12-21T21:10:00+09:00', ignore: /Failed to load resource/ }, D46 = '2026-12-21';
  const sh = page => page.evaluate(() => ({ open: document.getElementById('p46Sheet')?.classList.contains('is-open'), score: document.getElementById('p46Score')?.innerText.replace(/\s+/g, ' '), hint: document.getElementById('p46Hint')?.textContent, late: document.getElementById('p46Late')?.innerText || '', slots: document.getElementById('p46Slots')?.innerText || '' }));
  await scenario('P11-C', async open => {
    const { page } = await open(NIGHT); await page.evaluate(() => switchTab('today')); const inCard = await page.evaluate(() => document.querySelectorAll('#p45DayCard textarea, #p45Rate').length);
    await page.click('#p46OpenBtn'); const a = await sh(page), foc = await page.evaluate(() => document.activeElement.id);
    check('P11-C1', "하루 평가 카드에는 '마감하기' 버튼만, 누르면 습관 · 일정 · 내 평가가 한 화면에", inCard === 0 && a.open && foc === 'p46Title' && (await page.$$('#p46Wake, #p46Rate, #p46-good, #p46-fix, #p46Done')).length === 5 && (await page.$$('#p46Hab [data-hab]')).length >= 8 && (await page.$$('#p46Slots input')).length >= 10, { a, foc });
    await page.fill('#p46Wake', '05:10'); await page.dispatchEvent('#p46Wake', 'change'); for (const k of ['fasting1', 'sober0', 'meditation1', 'reading0']) await page.click(`[data-hab="${k}"]`); const v = await page.evaluate(d => { const r = state.days[d], q = evaluateExcelVerdicts(d, r); return [q.wake, q.fasting, q.sober, q.meditation, q.reading, slotsForDate(d).filter(s => s.link === 'meditation').every(s => r.slotChecks[s.id] === true)]; }, D46);
    await page.click('[data-hab="sober0"]'); const cl = await page.evaluate(d => [state.days[d].sober, document.activeElement.dataset.hab], D46); await page.click('[data-hab="sober0"]');
    check('P11-C2', '습관 O/X가 6대 판정과 같은 값으로 저장됨 · 켜진 것을 다시 누르면 미기록 · 초점 유지', v.join() === 'ok,ok,bad,ok,bad,true' && cl.join() === ',sober0', { v, cl });
    const e0 = await sh(page); await page.click('#p46Slots input >> nth=1'); const n1 = await page.$$eval('#p46Slots input:checked', x => x.length); await page.click('#p46All'); const n2 = await page.$$eval('#p46Slots input', x => [x.length, x.filter(q => q.checked).length]); await page.click('#p46All'); const n3 = await page.$$eval('#p46Slots input:checked', x => x.length); await page.click('#p46All'); await page.click('#p46Slots input >> nth=2'); const n4 = await page.$$eval('#p46Slots input:checked', x => x.length), b = await sh(page);
    check('P11-C3', "'모두 지킴' → 놓친 것만 빼기 · 바로 '되돌리기'하면 전에 체크한 것만 남음 · 아직 시작 안 한 일정은 체크하지 않음", n1 === 1 && n2[0] === n2[1] && n3 === 1 && n4 === n2[0] - 1 && /21:30 수면 준비/.test(b.slots) && /다음 날 마감할 때/.test(b.slots) && await page.evaluate(d => !slotsForDate(d).some(s => s.start > '21:10' && state.days[d].slotChecks[s.id]), D46), { n1, n2, n3, n4 });
    const calc = await page.evaluate(d => { const e = p45Debug.evalDay(d); return [e.pct, e.ok, e.bad]; }, D46);
    check('P11-C4', '위쪽 점수가 하루 평가 계산과 같음 · 비워 둬서 놓침이 되는 개수를 미리 알려 줌', b.score === `${calc[0]}% 지킴 ${calc[1]} · 놓침 ${calc[2]}` && /비워 둔 1개는/.test(b.hint) && /습관으로만/.test(e0.hint), { b, calc });
    await page.click('[data-rate="4"]'); await page.fill('#p46-good', '아침 <b>명상</b>'); await page.click('#p46Done'); await wait(page); const done = [await toast(page), (await sh(page)).open, await T(page, '#p45DayCard')]; await page.reload(); await ready(page); await wait(page); const s = (await stored(page)).days[D46], card = await T(page, '#p45DayCard');
    check('P11-C5', '마감 완료 → 점수 안내, 화면 닫힘, 카드에 평가와 마감 시각 · 새로고침 뒤에도 그대로', done[0].includes(`12/21 마감 완료 · ${calc[0]}%`) && !done[1] && s.closing.at === '21:10' && s.closing.on === D46 && s.dayReview.rate === 4 && /내 평가 · 좋음/.test(card) && card.includes('👍 아침 <b>명상</b>') && /21:10 마감함 · 고치기/.test(card), { t: done[0], c: s.closing });
  });

  await scenario('P11-D', async open => {
    const { page } = await open(NIGHT); const close = async () => { await page.click('#p46OpenBtn'); await page.click('#p46All'); await page.click('#p46Done'); await wait(page); }, st = d => page.evaluate(d => p45Debug.evalDay(d).items.filter(x => x.start >= '20:30').map(x => x.st).join(), d);
    await page.evaluate(() => switchTab('today')); await close(); const same = await st(D46); await at(page, '2026-12-22T21:15:00+09:00'); await roll(page); const next = await st(D46); await page.click('#p46OpenBtn'); const q = await sh(page);
    check('P11-D1', '마감 뒤에 끝나는 일정(취침 준비)은 다음 날에도 놓침이 아니라 미기록 · 다음 날 마감에서 물어봄', same === 'ok,later' && next === 'ok,none' && /어제 마감 뒤 일정/.test(q.late) && /수면 준비/.test(q.late), { same, next, late: q.late });
    await page.click('#p46Late input >> nth=-1'); await page.click('#p46All'); await page.click('#p46Done'); await wait(page); const yes = await st(D46); await at(page, '2026-12-23T21:15:00+09:00'); await roll(page); await page.click('#p46OpenBtn'); await page.click('#p46Done'); await wait(page); const no = await st('2026-12-22'); await page.click('#p46OpenBtn'); const again = await sh(page); await page.click('#p46Sheet [aria-label="닫기"]');
    check('P11-D2', '체크하면 지킴, 비워 두고 마감하면 그때 놓침 · 한 번 답한 뒤에는 다시 묻지 않음', yes === 'ok,ok' && no === 'ok,bad' && again.late === '', { yes, no, late: again.late });
  });

  await scenario('P11-E', async open => {
    const { page } = await open(NIGHT); await page.evaluate(() => switchTab('today')); const first = !!(await page.$('#p46Yday')); await page.click('#p46OpenBtn'); await page.click('#p46Done'); await wait(page); await at(page, '2026-12-23T07:00:00+09:00'); await roll(page); const line = await T(page, '#p46Yday'), soft = await page.evaluate(() => document.getElementById('p46OpenBtn').className.includes('bg-royal'));
    check('P11-E1', '마감을 써 본 뒤부터, 어제 마감이 비면 한 줄 안내 · 낮에는 마감 버튼이 강조되지 않음', !first && /어제 12\/22\(화\) 마감이 비어/.test(line) && !soft, { first, line, soft });
    await page.click('#p46Yday'); const t = await T(page, '#p46Title'); await page.click('#p46All'); await page.click('#p46Done'); await wait(page); const y = await page.evaluate(() => [state.days['2026-12-22'].closing.on, p45Debug.evalDay('2026-12-22').none, !!state.days['2026-12-23'], !!document.getElementById('p46Yday'), selectedDate]);
    check('P11-E2', '어제 것을 오늘 마감하면 어제 기록에만 저장 · 오늘 날짜 화면은 그대로 · 안내 사라짐', /12\/22/.test(t) && y[0] === '2026-12-23' && !y[2] && !y[3] && y[4] === '2026-12-23', { t, y });
    await page.click('#p46OpenBtn'); await page.keyboard.press('Shift+Tab'); const trap = await page.evaluate(() => document.getElementById('p46Sheet').contains(document.activeElement)); await page.keyboard.press('Escape'); const esc = await page.evaluate(() => [document.getElementById('p46Sheet').classList.contains('is-open'), document.activeElement.id]); await page.evaluate(() => { p46Open('2026-12-24'); p46Open('x'); onPickDate('2026-12-24'); }); const fut = [(await sh(page)).open, !!(await page.$('#p46OpenBtn'))];
    check('P11-E3', '키보드: 초점이 화면 안에 머물고 Esc로 닫으면 버튼으로 돌아옴 · 내일은 마감할 수 없음', trap && !esc[0] && esc[1] === 'p46OpenBtn' && !fut[0] && !fut[1], { trap, esc, fut });
    await page.evaluate(() => onPickDate(TODAY_STR)); await at(page, '2026-12-23T23:58:00+09:00'); await roll(page); await page.click('#p46OpenBtn'); await page.click('#p46Slots input >> nth=0'); await page.fill('#p46-fix', '일찍 자기'); await at(page, '2026-12-24T00:04:00+09:00'); await page.evaluate(() => checkDateRollover()); const mid = await T(page, '#p46Title'), txt = await page.inputValue('#p46-fix'); await page.click('#p46Done'); await wait(page); const m = await page.evaluate(() => [TODAY_STR, state.days['2026-12-23'].closing.on, state.days['2026-12-23'].dayReview.fix, !!state.days['2026-12-24']]);
    check('P11-E4', '마감 중에 자정이 지나도 어제(12/23) 것으로 끝까지 저장', /12\/23/.test(mid) && txt === '일찍 자기' && m.join() === '2026-12-24,2026-12-24,일찍 자기,false', { mid, m });
  });

  await scenario('P11-F', async open => {
    const { page } = await open(NIGHT); const r = await page.evaluate(async d => { const x = ensureDayRecord(d), p = ms3PlanFor('2026-12-22'); x.pagesReadToday = 25; const t = ensureDayRecord('2026-12-22'); Object.assign(t.run, { logged: true, type: 'Interval', km: p.km, durationSec: p.km * 300 }); saveState(); switchTab('today'); p46Open(d); const a = document.getElementById('p46Hab').innerText.replace(/\s+/g, ' '); TODAY_STR = '2026-12-22'; p46Open('2026-12-22'); const b = document.getElementById('p46Hab').innerText.replace(/\s+/g, ' '); p46Close(); TODAY_STR = d; return [a, b, p.km]; }, D46);
    check('P11-F1', '읽은 쪽수와 러닝 기록이 있으면 버튼 대신 기록값을 보여 줌 (따로 누를 필요 없음)', /독서 25쪽 O/.test(r[0]) && r[1].includes(`운동 ${r[2]}km O`), r);
    const bad = await page.evaluate(d => { const s = JSON.parse(JSON.stringify(state)); s.backup = '<img src=x>'; s.exportedAt = '2999-01-01'; s.days[d].closing = { at: '<img src=x>', on: 5 }; s.days['2026-12-20'] = { ...s.days[d], closing: 'x', dayReview: { rate: 99, good: '<img src=x onerror=alert(1)>' } }; s.days['2026-12-19'] = s.days[d]; state = normalizeState(s); switchTab('today'); renderAll(); const o = [LR_P46.info().on, document.querySelectorAll('#p45DayCard img, #p46Backup img').length]; onPickDate('2026-12-20'); o.push(document.querySelectorAll('#p45DayCard img').length, document.getElementById('p46OpenBtn').textContent); p46Open('2026-12-20'); o.push(document.querySelectorAll('#p46Sheet img').length); p46Later(); o.push(state.backup.snooze); return o; }, D46);
    check('P11-F2', '백업 파일에 이상한 값이 있어도 글자로만 보이고 멈추지 않음', bad[0] === '' && !bad[1] && !bad[2] && /마감하기/.test(bad[3]) && !bad[4] && bad[5] === '2026-12-24', bad);
  });

  await scenario('P11-G', async open => {
    const { page } = await open({ ...NIGHT, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } }); await page.setViewportSize({ width: 320, height: 640 }); await days46(page, '2026-12-10', '2026-12-21'); const out = [];
    for (const id of ['p46Backup', 'p45DayCard', 'p46Sheet']) { await page.evaluate(id => { switchTab('today'); if (id === 'p46Sheet') { state.days['2026-12-20'].closing = { at: '21:00', on: '2026-12-20' }; p46Open(TODAY_STR); } }, id); await wait(page);
      out.push(await page.evaluate(id => { const m = document.getElementById(id), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { id, w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: all.filter(e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !(e.labels?.length || e.getAttribute('aria-label'))).length + all.filter(e => e.tagName === 'BUTTON' && !(e.innerText.trim() || e.getAttribute('aria-label'))).length }; }, id)); }
    const foot = await page.evaluate(() => { const b = document.getElementById('p46Done').getBoundingClientRect(), y = document.getElementById('p46Body'); return [b.bottom <= innerHeight, y.scrollHeight > y.clientHeight, document.getElementById('p46Late').innerText.length > 0]; });
    check('P11-G1', '320px: 안내·카드·마감 화면 모두 넘침 없음 · 11px 미만 없음 · 모든 칸과 버튼에 이름 · 마감 버튼은 늘 보임', out.every(o => o.w <= 320 && !o.out && !o.small && !o.no) && foot.every(Boolean), { out, foot });
  });
  /* P11-END */

  // ===== P12. Phase 4.6.1: 앱에 심어 둔 옛 엑셀 기록을 뺌 =====
  await scenario('P12-A', async open => {
    const { page } = await open(N45); const n = await page.evaluate(() => { enterDemoMode(); const d = Object.keys(state.days).filter(x => x < '2026-11-26').length; exitDemoMode(); return [Object.keys(state.days).length, d, Object.keys(buildFreshState(TODAY_STR).days).length]; });
    check('P12-A1', '처음 시작 · 데모 보기 · 새 상태 어디에도 미리 넣은 지난 기록이 없음', n.join() === '0,0,0', n);
    const again = async () => { await page.reload(); await ready(page); await wait(page); }; await addExcel(page); await again(); await page.evaluate(() => saveStateNow()); const a = (await stored(page)).days; await page.reload(); await ready(page); await wait(page); await page.evaluate(() => { toggleFastingSuccess(); }); const b = (await stored(page)).days, same = EXCEL6.every(([d, w, f, o, s]) => JSON.stringify(a[d]) === JSON.stringify(b[d]) && b[d].wakeTime === w && b[d].fastingSuccess === f && b[d].workoutDone === o && b[d].sober === s && b[d].source === 'excel' && b[d].planTargetWakeMin === 240);
    await page.evaluate(() => { switchTab('today'); onPickDate('2026-10-06'); }); const chip = await page.locator('#excelSourceChip').isVisible();
    check('P12-A2', '이미 저장돼 있던 엑셀 기록은 앱을 다시 열고 다른 날을 기록해도 바뀌지 않음 · 출처 표시도 그대로', same && Object.keys(b).length === 7 && chip, { n: Object.keys(b).length, same, chip });
    const drink = await page.evaluate(() => document.getElementById('alcoholDominoAlert').textContent); check('P12-A3', '음주 안내 문구에 개인 기록 수치가 없음', /기상이 늦어지고/.test(drink) && !/월 결과 시트|\+\d+~\d+분/.test(drink), drink.trim().slice(0, 80));
  });
  /* P12-END */

  // ===== P13. Phase 5.0: 안드로이드 앱 — 네이티브 쪽은 흉내 낸 것 (약속은 mobile/…/LifeRhythmPlugin.java와 Capacitor 공식 플러그인과 같음) =====
  // 앱 안쪽 폴더(DATA)와 알림 권한은 앱을 껐다 켜도 남으므로 localStorage(__fs · __notify)에, 임시 폴더(CACHE)는 메모리에 둠
  const phoneStub = g => {
    const G = window.__g = { list: [], files: {}, fail: {}, stay: {}, pick: 'full', answer: 'granted', exact: 'granted', cals: [], events: [], declined: [], calAnswer: 'granted', calAsked: 0, calAnswerW: 'granted', calAskedW: 0, touched: [], puts: 0, widgets: 0, pinned: 0, pin: true, look: { back: 100, card: 100, tone: 'auto' }, looked: 0, ...g, calls: [], saved: [], shared: [], open: {}, cache: {}, bars: [], ev: {}, on: {}, exit: 0, asked: 0, bells: {}, shade: [], chosen: null }, has = () => localStorage.getItem('__key') === '1';
    const ok = v => new Promise(r => setTimeout(() => r(v), 5)), no = (code, message) => new Promise((_, r) => setTimeout(() => r(Object.assign(new Error(message || code), { code })), 5));
    const fn = (name, f) => (o = {}) => { G.calls.push([name, name === 'garminConnect' ? '' : JSON.stringify(o, (k, v) => (typeof v === 'string' && v.length > 150 ? `(${v.length}자)` : v)).slice(0, 400)]); const bad = G.stay[name] || G.fail[name]; delete G.fail[name]; return bad ? no(...[].concat(bad)) : f(o); }, all = o => Object.fromEntries(Object.entries(o).map(([k, f]) => [k, fn(k, f)]));
    const st = () => ({ connected: has(), since: has() ? '2026-12-25' : '' }), utf8 = b => new TextDecoder().decode(Uint8Array.from(b, c => c.charCodeAt(0))), raw = t => String.fromCharCode(...new TextEncoder().encode(t)), text = f => utf8(f.parts.map(p => atob(p)).join(''));
    const disk = () => JSON.parse(localStorage.getItem('__fs') || '{}'), keep = d => localStorage.setItem('__fs', JSON.stringify(d)), at = (d, p, f) => { if (d === 'CACHE') return f(G.cache); const v = disk(), r = f(v); keep(v); return r; }, uri = (d, p) => `file:///data/user/0/app/${d === 'CACHE' ? 'cache' : 'files'}/${p.split('/').map(encodeURIComponent).join('/')}`, gone = () => no('OS-PLUG-FILE-0008', 'File does not exist'), folder = (v, p) => Object.keys(v).some(k => k.startsWith(p + '/'));
    const put = more => ({ path, data, directory, encoding, recursive }) => at(directory, path, v => { const dir = path.slice(0, path.lastIndexOf('/')); if (!recursive && dir && !folder(v, dir)) return no('OS-PLUG-FILE-0011', 'Parent folder does not exist'); const now = encoding ? unescape(encodeURIComponent(data)) : atob(data); v[path] = { b: (more ? v[path].b : '') + now, t: Date.now() }; return ok({ uri: uri(directory, path) }); });
    const LifeRhythm = all({
      garminStatus: () => ok(st()), garminConnect: ({ key }) => { if (key !== 'GOOD-KEY') return no('bad_key', '키 확인 401'); localStorage.setItem('__key', '1'); return ok(st()); }, garminForget: () => { localStorage.removeItem('__key'); return ok(st()); },
      garminList: ({ start, end, from, limit }) => ok({ body: typeof G.body === 'string' ? G.body : JSON.stringify(G.list.filter(a => a.startTimeLocal.slice(0, 10) >= start && a.startTimeLocal.slice(0, 10) <= end).slice(from, from + limit)) }),
      garminToken: ({ fresh }) => (has() ? ok({ token: `TOKEN-${fresh ? G.tokens = (G.tokens || 1) + 1 : G.tokens || 1}`, base: 'https://personal.connectapi.garmin.com' }) : no('no_key', '키 없음')),
      garminFile: ({ id }) => (G.files[id] ? ok({ data: G.files[id] }) : no('empty', '빈 파일')), openWeb: () => ok(),
      fileOpen: ({ name, type }) => { const id = `f${Object.keys(G.open).length}`; G.open[id] = { name, type, parts: [] }; return ok({ id }); }, fileWrite: ({ id, data }) => { G.open[id].parts.push(data); return ok(); },
      fileSave: ({ id }) => { const f = G.open[id]; G.saved.push({ name: f.name, type: f.type, n: f.parts.length, text: text(f) }); return ok(); }, fileCancel: ({ id }) => { G.open[id].cancelled = true; return ok(); },
      shareTarget: ({ since }) => ok({ app: G.chosen && G.chosen.t >= since ? G.chosen.app : '' }),
      calendarDeclined: ({ from, to }) => ok({ keys: G.declined.filter(k => Number(k.split('@')[1]) >= from - 864e5 && Number(k.split('@')[1]) < to) }), openSettings: () => ok(),
      widgetPut: ({ json, id, upTo }) => { const w = wid(); w.snap = JSON.parse(json); if (id === w.id) w.taps = w.taps.filter(t => t.i > upTo); G.puts++; keepWid(w); return ok({ widgets: G.widgets }); }, widgetTaps: () => { const w = wid(); keepWid(w); return ok({ id: w.id, taps: w.taps }); },
      widgetInfo: () => ok({ widgets: G.widgets, pin: G.pin, ...G.look }), widgetLook: () => { G.looked++; if (G.stay.widgetLook) return Promise.reject(Object.assign(new Error('look'), { code: 'failed' })); return ok(); }, widgetPin: () => { G.pinned++; return ok({ asked: G.pin }); },
      awayKey: () => ok(), awayInfo: () => ok({ widgets: G.widgets, ok: 0, at: 0, err: '', next: 0, limited: false, ...G.away }), noticeTest: () => ok({ shown: right() === 'granted' }),
      ...(() => {
        const get = () => JSON.parse(localStorage.getItem('__place') || '{"kind":"","phone":false,"name":"","files":{},"photos":{}}'), set = p => localStorage.setItem('__place', JSON.stringify(p)), info = p => ({ kind: p.kind, phone: p.phone, name: p.name, ok: !!p.kind && !G.placeLost });
        const all = o => Object.entries(o).map(([name, [b, time]]) => ({ name, size: atob(b).length, time })), sick = () => (G.placeLost ? 'lost' : G.placeErr || '');
        return {
          placeInfo: () => ok(info(get())), placeForget: () => { set({ ...get(), kind: '' }); return ok(info(get())); },
          placePick: o => { G.picking = o; if (G.pickErr) return no(G.pickErr); const p = get(); if (!G.noPick) { G.placeLost = false; set(o.file ? { ...p, kind: 'file', phone: !!G.saveHere, name: `${G.saveHere ? '다운로드' : 'Google 드라이브'} › ${o.name}` } : { ...p, kind: 'tree', phone: true, name: '내장 저장공간 › Documents › SWing_backup' }); } return ok({ ...info(get()), picked: !G.noPick }); },
          placeList: ({ photos }) => (sick() ? no(sick()) : ok({ files: all(photos ? get().photos : get().files) })),
          placeSave: ({ id, name, photo, over }) => { const f = G.open[id], p = get(), into = photo ? p.photos : p.files; if (sick()) return no(sick()); if (p.kind === 'file') name = '드라이브'; else if (into[name] && !over) name = name.replace('.', ' (1).'); into[name] = [btoa(f.parts.map(atob).join('')), Date.now()]; set(p); (G.placed ||= []).push(name); return ok(); },
          placeRead: ({ name, photo }) => { const p = get(), f = p.kind === 'file' ? p.files['드라이브'] : (photo ? p.photos : p.files)[name]; return sick() || !f ? no(sick() || 'gone') : ok({ data: f[0] }); },
          placeDelete: ({ name }) => { const p = get(); delete p.files[name]; set(p); return ok(); }
        };
      })()
    });
    const wid = () => JSON.parse(localStorage.getItem('__wid') || '{"id":"w1","n":0,"taps":[]}'), keepWid = w => localStorage.setItem('__wid', JSON.stringify(w));
    LifeRhythm.addListener = (n, f) => { (G.on[n] ||= []).push(f); if (n === 'widgetGo' && G.go) { const to = G.go; G.go = ''; setTimeout(() => f({ to }), 5); } return ok({ remove() {} }); };      // 앱이 준비되기 전에 누른 '열기'는 듣기 시작할 때 옴
    // 폰 달력(@ebarooni/capacitor-calendar 8.12.1): 권한은 앱을 껐다 켜도 남음(__cal) · 없는 달력 번호가 하나라도 섞이면 통째로 거절 · 참석 응답은 늘 null로 줌
    const made = () => JSON.parse(localStorage.getItem('__made') || '{"cals":[],"events":[],"n":5000}'), keepMade = m => localStorage.setItem('__made', JSON.stringify(m)), cals = () => [...G.cals, ...made().cals], events = () => [...G.events, ...made().events], mayWrite = () => localStorage.getItem('__calw') === 'granted' && calNow() === 'granted';
    const utcDay = t => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); }, times = (a, b, all) => (all ? { startDate: utcDay(a), endDate: utcDay(b ?? a) + 864e5 } : { startDate: a, endDate: b });
    const calNow = () => localStorage.getItem('__cal') || 'prompt', closed = () => no('EB-CLDR-0100', 'permission'), CapacitorCalendar = all({
      createCalendar: ({ title, color, accountName, ownerAccount }) => { if (!mayWrite()) return closed(); const m = made(), id = String(++m.n); m.cals.push({ id, title, internalTitle: title, color, accountName, ownerAccount, visible: true, allowsContentModifications: true }); keepMade(m); return ok({ id }); },
      deleteCalendar: ({ id }) => { const m = made(); if (!mayWrite() || !m.cals.some(c => c.id === id)) return no('EB-CLDR-0002', 'Calendar not found.'); m.cals = m.cals.filter(c => c.id !== id); m.events = m.events.filter(e => e.calendarId !== id); keepMade(m); return ok(); },
      createEvent: ({ title, calendarId, startDate, endDate, isAllDay, description, availability }) => { if (!mayWrite()) return closed(); if (!title || !cals().some(c => c.id === calendarId && c.allowsContentModifications !== false)) return no('EB-CLDR-0001', 'bad'); const m = made(), id = String(++m.n); m.events.push({ id, masterId: id, title, calendarId, description, availability, isAllDay: !!isAllDay, status: 'confirmed', isPartOfSeries: false, ...times(startDate, endDate, isAllDay) }); keepMade(m); return ok({ ics: null, id }); },
      modifyEvent: ({ id, title, startDate, endDate, isAllDay, description }) => { if (!mayWrite()) return closed(); const m = made(), e = m.events.find(x => x.id === id); if (!e) { G.touched.push(id); return no('EB-CLDR-0002', 'Event not found.'); } Object.assign(e, { title, description, isAllDay: !!isAllDay }, times(startDate, endDate, isAllDay)); keepMade(m); return ok(); },
      deleteEventsById: ({ ids }) => { if (!mayWrite()) return closed(); const m = made(), r = { deleted: [], failed: [] }; ids.forEach(id => { if (m.events.some(e => e.id === id)) { m.events = m.events.filter(e => e.id !== id); r.deleted.push(id); } else { G.touched.push(id); r.failed.push(id); } }); keepMade(m); return ok({ result: r }); },
      getEventById: ({ id }) => ok({ event: events().find(e => e.id === id) || null }),
      checkPermission: ({ scope }) => (scope === 'readCalendar' ? ok({ result: calNow() }) : scope === 'writeCalendar' ? ok({ result: mayWrite() ? 'granted' : 'prompt' }) : no('EB-CLDR-0101', 'scope')), requestPermission: ({ scope }) => { if (scope === 'writeCalendar') { G.calAskedW++; if (calNow() === 'granted' && G.calAnswerW === 'granted') localStorage.setItem('__calw', 'granted'); return ok({ result: mayWrite() ? 'granted' : G.calAnswerW === 'granted' ? 'prompt' : G.calAnswerW }); } G.calAsked++; if (!/granted|denied/.test(calNow())) localStorage.setItem('__cal', G.calAnswer); return ok({ result: calNow() }); },
      listCalendars: () => (calNow() === 'granted' ? ok({ result: cals() }) : closed()),
      listEventsInRange: ({ from, to, calendarIds }) => (calNow() !== 'granted' ? closed() : calendarIds?.some(id => !cals().some(c => c.id === id)) ? no('EB-CLDR-0002', 'CalendarNotFound') : ok({ result: events().filter(e => e.startDate < to && e.endDate >= from && (!calendarIds || calendarIds.includes(e.calendarId))).sort((a, b) => a.startDate - b.startDate) }))
    });
    const Filesystem = all({
      writeFile: put(false), appendFile: put(true),
      readdir: ({ path, directory }) => at(directory, path, v => (folder(v, path) ? ok({ files: Object.entries(v).filter(([k]) => k.startsWith(path + '/')).map(([k, f]) => ({ name: k.slice(path.length + 1), type: 'file', size: f.b.length, mtime: f.t, uri: uri(directory, k) })) }) : gone())),
      readFile: ({ path, directory, encoding }) => at(directory, path, v => (v[path] ? ok({ data: encoding ? utf8(v[path].b) : btoa(v[path].b) }) : gone())),
      rename: ({ from, to, directory }) => at(directory, from, v => { if (!v[from]) return gone(); v[to] = v[from]; delete v[from]; return ok({}); }),
      deleteFile: ({ path, directory }) => at(directory, path, v => { if (!v[path]) return gone(); delete v[path]; return ok(); })
    });
    // pick: 'full' 화면을 덮는 앱을 고름 · 'small' 작은 창으로 뜨는 앱(드라이브 등)을 고름 → 플러그인은 '취소'로 알리고, 고른 앱 신호는 조금 뒤에 옴 · 'close' 그냥 닫음
    const Share_ = all({ share: ({ files, title, dialogTitle }) => { const m = /\/cache\/(out\/[^/]+\/(.+))$/.exec(decodeURIComponent(files[0])), how = G.pick; if (!m || !G.cache[m[1]]) return no('', 'no file'); if (how === 'close') return no('', 'Share canceled'); const app = how === 'small' ? 'com.google.android.apps.docs' : 'com.kakao.talk'; const t = Date.now(); if (how === 'small') setTimeout(() => { G.chosen = { app, t }; }, 400); else G.chosen = { app, t }; G.shared.push({ name: m[2], title, dialogTitle, app, text: utf8(G.cache[m[1]].b) }); return how === 'small' ? no('', 'Share canceled') : ok({ activityType: app }); } });
    const right = () => localStorage.getItem('__notify') || 'prompt', LocalNotifications = all({
      checkPermissions: () => ok({ display: right() }), requestPermissions: () => { G.asked++; localStorage.setItem('__notify', G.answer); return ok({ display: G.answer }); }, checkExactNotificationSetting: () => ok({ exact_alarm: G.exact }), createChannel: () => ok(),
      schedule: ({ notifications }) => { if (right() !== 'granted') return no('', 'no permission'); notifications.forEach(n => { G.bells[n.id] = n; }); return ok({ notifications: notifications.map(n => ({ id: n.id })) }); }, cancel: ({ notifications }) => { notifications.forEach(n => delete G.bells[n.id]); return ok(); }, removeDeliveredNotificationsById: ({ ids }) => { G.shade = G.shade.filter(i => !ids.includes(i)); return ok(); }
    });
    // 플러그인은 어떤 상태 코드든 resolve하고, 연결이 안 될 때만 자바 예외 이름을 code로 넣어 reject함. nights: 하루치 원본, http: 주소 일부 → 정해 둔 답(함수처럼 한 번씩 꺼내 쓰는 목록이거나 계속 쓰는 하나)
    const between = (l, k, a, b) => (l || []).filter(x => x[k] >= a && x[k] <= b), answer = (status, data) => ok({ status, headers: {}, url: '', data }), CapacitorHttp = { request: fn('http', async ({ url, headers, responseType }) => {
      const hit = Object.keys(G.http || {}).find(k => url.includes(k)), u = new URL(url), q = k => u.searchParams.get(k), set = hit && G.http[hit], one = Array.isArray(set) ? (set.length > 1 ? set.shift() : set[0]) : set;
      if (one?.code) return no(one.code, one.message || ''); if (one) return answer(one.status ?? 200, one.data ?? '');
      if (u.host === 'personal.connectapi.garmin.com') {
        if (!/^Bearer TOKEN-\d+$/.test(headers.Authorization)) return answer(401, ''); const m = /\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)$/.exec(u.pathname);
        if (/dailySleepSummariesByDate$/.test(u.pathname)) return answer(200, between(G.sleep, 'calendarDate', q('startDate'), q('endDate')));
        if (/\/hrv-service\/hrv\/daily\//.test(u.pathname)) return answer(200, { hrvSummaries: between(G.hrv, 'calendarDate', m[1], m[2]) });
        if (/\/usersummary-service\/v2\/dailysummaries$/.test(u.pathname)) return answer(200, { data: between(G.daily, 'calendarDate', q('startDate'), q('endDate')) });
        if (/\/metrics-service\/metrics\/maxmet\/daily\//.test(u.pathname)) return answer(200, (G.maxmet || []).filter(x => x.generic.calendarDate >= m[1] && x.generic.calendarDate <= m[2]));
      }
      if (u.host === 'intervals.icu') {
        if (headers.Authorization !== `Basic ${btoa('API_KEY:IV-KEY')}`) return answer(401, { status: 401, error: 'Unauthorized' }); const f = /\/activity\/(i?\d+)\/(file|fit-file)$/.exec(u.pathname);
        if (/\/athlete\/(0|i12345)\/wellness$/.test(u.pathname)) return answer(200, between(G.wellness, 'id', q('oldest'), q('newest')));
        if (/\/athlete\/(0|i12345)\/activities$/.test(u.pathname)) return answer(200, (G.acts || []).filter(a => a.start_date_local.slice(0, 10) >= q('oldest') && a.start_date_local.slice(0, 10) <= q('newest')));
        if (f && G.files[f[1]] && responseType === 'arraybuffer') return answer(200, G.files[f[1]].replace(/(.{76})/g, '$1\n'));
      }
      return answer(404, '');
    }) };
    window.Capacitor = { isNativePlatform: () => true, Plugins: { CapacitorHttp, CapacitorCalendar, LifeRhythm, Filesystem, Share: Share_, LocalNotifications,
      App: { addListener: (n, f) => { (G.on[n] ||= []).push(f); G.ev[n] = x => Promise.all(G.on[n].map(h => h(x))); return { remove() {} }; }, getInfo: () => ok({ version: '5.6.0' }), exitApp: () => { G.exit++; return ok(); } }, SystemBars: { setStyle: o => { G.bars.push(`${o.bar}:${o.style}`); return ok(); } } } };
  };
  const NOW13 = '2026-12-25T08:12:00+09:00', sum = (l, k) => l.reduce((a, x) => a + x[k], 0);
  const item = (id, a, more = {}) => ({ activityId: Number(id), activityName: '아침 러닝', activityType: { typeId: 1, typeKey: 'running' }, startTimeLocal: `${a.at.slice(0, 10)} ${a.at.slice(11, 19)}`, distance: sum(a.laps, 'm'), duration: sum(a.laps, 'sec') + 0.4, averageHR: a.hr, maxHR: a.maxHr || a.hr + 15, ...more });
  const EASY = { at: '2026-12-25T06:10:00+09:00', laps: KM(8, 330, 138, 0), hr: 138 }, zipOf = (id, a) => mkZip([[`${id}_ACTIVITY.fit`, mkFit(a)]]).toString('base64');
  const RUNS = { list: [item('20000000003', EASY), item('20000000002', FIT_INT)], files: { 20000000003: zipOf('20000000003', EASY), 20000000002: zipOf('20000000002', FIT_INT) } };
  const app = (g = RUNS, o = {}) => ({ now: NOW13, ignore: /Failed to load resource/, ...o, init: `${o.key === false ? '' : "localStorage.setItem('__key', localStorage.getItem('__key') ?? '1');"}(${phoneStub})(${JSON.stringify(g)});` });
  // 하룻밤 기록을 Garmin의 네 주소와 Intervals.icu가 주는 모양 그대로 만듦. d = 일어난 날, …Local = 현지 시각을 UTC인 것처럼 적은 숫자
  const dayAdd = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10), wall = (d, hm) => Date.parse(`${d}T${hm}:00Z`);
  const night = (d, o = {}) => {
    const v = { bed: '22:10', wake: '04:50', deep: 80, light: 220, rem: 90, awake: 10, score: 82, hrv: 62, high: 88, week: 61, status: 'BALANCED', base: [48, 55, 72], rhr: 47, stress: 14, gain: 58, vo2: 48.2, ...o }, min = v.deep + v.light + v.rem;
    return {
      sleep: { calendarDate: d, sleepTimeSeconds: min * 60, napTimeSeconds: 0, deepSleepSeconds: v.deep * 60, lightSleepSeconds: v.light * 60, remSleepSeconds: v.rem * 60, awakeSleepSeconds: v.awake * 60, sleepStartTimestampLocal: wall(v.bed > '12:00' ? dayAdd(d, -1) : d, v.bed), sleepEndTimestampLocal: wall(d, v.wake), avgSleepStress: v.stress, bodyBatteryChange: v.gain, sleepScores: { overall: { value: v.score, qualifierKey: 'GOOD' } } },
      hrv: v.hrv && { calendarDate: d, weeklyAvg: v.week, lastNightAvg: v.hrv, lastNight5MinHigh: v.high, status: v.status, baseline: v.base && { lowUpper: v.base[0], balancedLow: v.base[1], balancedUpper: v.base[2], markerValue: 0.5 } },
      daily: { calendarDate: d, heartRate: { minValue: 41, maxValue: 160, restingValue: v.rhr }, stress: { avgLevel: 28 } }, maxmet: { userId: 1, generic: { calendarDate: d, vo2MaxPreciseValue: v.vo2, vo2MaxValue: Math.round(v.vo2) }, cycling: null },
      well: { id: d, restingHR: v.rhr, hrv: v.hrv ? v.hrv + 0.4 : null, sleepSecs: min * 60, sleepScore: v.score, avgSleepingHR: 50, vo2max: v.vo2, weight: null }
    };
  };
  const watch = ns => ({ sleep: ns.map(n => n.sleep).filter(Boolean), hrv: ns.map(n => n.hrv).filter(Boolean), daily: ns.map(n => n.daily).filter(Boolean), maxmet: ns.map(n => n.maxmet).filter(Boolean), wellness: ns.map(n => n.well).filter(Boolean) });
  const month28 = (end, o = () => ({})) => Array.from({ length: 28 }, (_, i) => { const d = dayAdd(end, i - 27), k = i % 5; return night(d, { deep: 70 + k * 6, rem: 80 + k * 4, light: 215 + k * 3, score: 74 + k * 3, hrv: 58 + k * 2, rhr: 46 + (i % 3), bed: `22:${String(5 + k * 6).padStart(2, '0')}`, wake: `04:${String(44 + k * 2).padStart(2, '0')}`, ...o(d, i) }); });
  const g13 = (page, f, a) => page.evaluate(f, a), calls = (page, n) => page.evaluate(n => window.__g.calls.filter(c => c[0] === n).length, n), idle = page => page.waitForFunction(() => !/중…/.test(document.body.innerText)), T13 = async (page, s) => (await page.$(s)) ? (await T(page, s)).replace(/\s+/g, ' ') : '';
  const calm = page => page.evaluate(async () => { await saveChain; await LR_NATIVE.idle(); });      // 저장 · 자동 백업 · 알림 맞추기가 끝날 때까지
  const box13 = page => T13(page, '#p42Box'), note13 = page => T13(page, '#p50New'), toWork = page => page.evaluate(() => { switchTab('workout'); p4ToggleAll(true); });

  await scenario('P13-A', async open => {
    const { page: w } = await open(N45); await toWork(w); const web = await box13(w);
    check('P13-A1', '웹에서는 그대로: Garmin 연결 화면이 없고 파일 가져오기가 바로 보임', !(await w.evaluate(() => PHONE || window.LR_P50)) && !/Garmin/.test(web) && /⌚ 워치 기록 가져오기/.test(web) && await w.isVisible('#p42PickText') && !(await w.$('#p50Move, #p50New')), web);
    const { page, o } = await open(app(RUNS, { key: false, sw: true })); await wait(page, 200); const sw = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), banner = await page.locator('#appNotice').isVisible(); await toWork(page); const off = await box13(page);
    check('P13-A2', '앱: 서비스 워커를 쓰지 않음 · 워치 연결하기가 먼저, 파일 가져오기는 접어 둠 · 연결 전에는 밖에 묻지 않음', sw === 0 && !banner && /⌚ 워치 연결하기/.test(off) && !(await page.isVisible('#p42PickText')) && (await calls(page, 'garminList')) + (await calls(page, 'garminToken')) + (await calls(page, 'http')) === 0, { sw, banner, off });
    await page.click('#p42Box button:has-text("워치 연결하기")'); await page.click('text=키 만드는 화면 열기'); const url = await page.evaluate(() => window.__g.calls.find(c => c[0] === 'openWeb')[1]);
    const say = async k => { await page.fill('#p50Key', k); await page.click('#p50Save'); await wait(page, 60); return T13(page, '#p50Msg'); }, m0 = await say(''), m1 = await say('abc def'), m2 = await say('키: abc'), n0 = await calls(page, 'garminConnect'), m3 = await say('WRONG');
    check('P13-A3', '키 넣기: 빈칸·한글이 섞이면 보내지 않고 안내, 틀린 키는 이유를 안내 · 키 만드는 화면은 브라우저로 엶', /connect\.garmin\.com\/app\/settings\/personalApiToken/.test(url) && /붙여 넣어 주세요/.test(m0) && /섞여 있어요/.test(m1) && /섞여 있어요/.test(m2) && n0 === 0 && /받지 않아요/.test(m3), { url, m0, m1, m2, m3, n0 });
    await page.fill('#p50Key', '  GOOD-KEY\n'); await page.click('#p50Save'); await page.waitForSelector('#p50Live'); await idle(page); const live = await T13(page, '#p50SheetBody'), ask = JSON.parse(await page.evaluate(() => window.__g.calls.find(c => c[0] === 'garminList')[1]));
    const leak = await page.evaluate(async () => { saveState(); await saveChain; return [JSON.stringify(localStorage), (await kvGet('state')).json, (await buildJsonBackup()).json, document.documentElement.outerHTML].some(s => s.includes('GOOD-KEY')); });
    check('P13-A4', '맞는 키: 연결되고 최근 30일에서 새 러닝을 찾음 · 키는 기기 저장소·기록·백업·화면 어디에도 남지 않음', /연결됨 12\/25에 넣은 키/.test(live) && /새 러닝 2개|없는 러닝 2개/.test(live) && /12\/25\(금\) 8\.0km · 44:00/.test(live) && ask.start === '2026-11-26' && ask.end === '2026-12-25' && !leak, { live, ask, leak });
    await page.click('#p50Live button'); await page.waitForSelector('#p42Modal.is-open'); const l = await list(page), before = await page.evaluate(() => Object.keys(state.days).length);
    check('P13-A5', '원본(FIT)을 받아 확인 창에 보여 줌: 본훈련·심박까지 · 저장 전에는 기록 그대로', l.length === 2 && l.every(x => x.on && x.tag === '새 기록') && /본훈련 5×1000m/.test(l[1].t) && /8\.00km · 44:00/.test(l[0].t) && before === 0 && !(await page.evaluate(() => document.getElementById('p50Sheet').classList.contains('is-open'))), { l, before });
    await save(page); const a = await run(page, '2026-12-22'), left = await box13(page); await page.evaluate(() => saveChain); await page.reload(); await ready(page); await wait(page, 200); await toWork(page); const re = await box13(page), days = await page.evaluate(() => Object.keys(state.days).sort().join());
    check('P13-A6', '저장: 확인한 러닝만 기록되고 새 러닝에서 빠짐 · 다시 열어도 연결 유지, 중복 없음 · 밖으로 나가는 요청 0건', a.km === 10 && a.avgHr === 158 && a.mainSet.reps === 5 && a.watch.src === 'FIT' && /새 러닝 없음/.test(left) && /Garmin 새 러닝 확인/.test(re) && days === '2026-12-22,2026-12-25' && !o.requests.some(u => !/127\.0\.0\.1|jsdelivr|^blob:|^data:/.test(u)), { left, re, days, out: o.requests.filter(u => !/127\.0\.0\.1|jsdelivr/.test(u)) });
  });

  await scenario('P13-B', async open => {
    const TM = { at: '2026-12-24T19:00:00+09:00', laps: KM(6, 320, 140, 0), hr: 140, sub: 1 }, EVE = { at: '2026-12-25T07:40:00+09:00', laps: KM(3, 400, 130, 0), hr: 130 }, HAND = { at: '2026-12-23T06:00:00+09:00', laps: KM(5, 360, 0, 0), hr: 0 };
    const g = { list: [item('20000000003', EASY), item('20000000004', TM, { distance: 6400, activityType: { typeKey: 'treadmill_running' } }), item('20000000005', HAND, { averageHR: null, maxHR: null }), item('20000000006', { at: '2026-12-21T07:00:00+09:00', laps: KM(1, 600, 100, 0), hr: 100 }, { activityType: { typeKey: 'walking' } })], files: { 20000000003: RUNS.files[20000000003], 20000000004: zipOf('20000000004', TM) } };
    const { page } = await open(app(g, { key: false })); await toWork(page); await page.click('#p42Box summary:has-text("파일로 가져오기")'); await pick(page, [F('easy.fit', mkFit(EASY))]); await save(page); const s0 = await shoeKm(page);
    await page.evaluate(() => { localStorage.setItem('__key', '1'); }); await page.reload(); await ready(page); await page.waitForSelector('#p42Modal.is-open'); await idle(page); await wait(page, 100); const n1 = await note13(page);
    check('P13-B1', '앱을 열면 새 러닝을 받아 확인 창이 바로 열림 · 파일로 이미 가져온 활동과 걷기는 빼고 셈', /Garmin 새 러닝 2개/.test(n1) && /12\/24\(목\) 6\.4km/.test(n1) && /12\/23\(수\) 5\.0km/.test(n1) && !/12\/25/.test(n1), n1);
    const l = await list(page), t = await T13(page, '#p42List');
    check('P13-B2', 'Garmin Connect에서 고친 거리(트레드밀 6.0→6.4km)를 따름 · 원본이 없는 활동은 요약만 가져오고 알림', l.length === 2 && /6\.40km · 32:00/.test(l[0].t) && /트레드밀/.test(l[0].t) && /5\.00km · 30:00/.test(l[1].t) && /심박 없음/.test(l[1].t) && /원본 파일이 없는 활동 1개는 거리·시간·심박만/.test(t) && !/읽지 못한/.test(t), { l, t });
    await save(page); const gone = await note13(page), src = [(await run(page, '2026-12-23')).watch.src, (await run(page, '2026-12-24')).watch.src];
    await page.evaluate(i => { window.__g.list.push(i[0]); window.__g.files[20000000007] = i[1]; }, [item('20000000007', EVE), zipOf('20000000007', EVE)]); await toWork(page); await page.click('#p42Box button:has-text("Garmin 새 러닝 확인")'); await idle(page); await page.evaluate(() => switchTab('today')); const n2 = await note13(page); await page.click('#p50New button:has-text("나중에")'); const later = await note13(page); await toWork(page); const still = await box13(page);
    check('P13-B3', "'나중에'는 오늘 탭 안내만 숨기고 운동 탭에는 남음", !gone && src.join() === 'Garmin,FIT' && /새 러닝 1개/.test(n2) && !later && /새 러닝 1개 확인하고 저장/.test(still), { gone, src, n2, later, still });
    await page.click('#p42Box button:has-text("새 러닝 1개")'); await page.waitForSelector('#p42Modal.is-open'); const add = (await list(page))[0]; await save(page); const d = await run(page, '2026-12-25'), s1 = await shoeKm(page);
    check('P13-B4', '같은 날 두 번째 러닝은 거리에 더함 (8+3km) · 러닝화 거리도 새로 뛴 만큼만', add.tag === '거리 더하기' && d.km === 11 && Math.round((sum(s1.map(v => ({ v })), 'v') - sum(s0.map(v => ({ v })), 'v')) * 10) <= 144, { add, km: d.km, s0, s1 });
  });

  await scenario('P13-C', async open => {
    const { page } = await open(app({ ...RUNS, list: [] })); await idle(page); const fail = async (n, v, act = '⌚') => { await page.evaluate(([n, v]) => { window.__g.fail[n] = v; }, [n, v]); await page.click(`#p42Box button:has-text("${act}")`); await wait(page, 60); await idle(page); return box13(page); };
    await toWork(page); const out = {};
    for (const [c, m] of [['offline', ''], ['rate', ''], ['server', '러닝 목록 503'], ['denied', '러닝 목록 403'], ['changed', '러닝 목록 302']]) out[c] = await fail('garminList', [c, m]);
    for (const [k, body] of [['html', '<html>'], ['shape', '[{"id":1}]'], ['none', '{"a":1}']]) { await page.evaluate(b => { window.__g.body = b; }, body); await page.click('#p42Box button:has-text("⌚")'); await wait(page, 60); out[k] = await box13(page); }
    await page.evaluate(l => { window.__g.body = JSON.stringify({ activities: l }); }, RUNS.list); await page.click('#p42Box button:has-text("⌚")'); await wait(page, 60); const wrap = await box13(page);
    check('P13-C1', '문제마다 다른 안내(인터넷·쉬기·서버·권한·형식 바뀜), 뒤의 셋은 확인용 번호까지 · 목록이 한 겹 싸여 와도 읽음', /인터넷에 연결되지/.test(out.offline) && /1분 뒤/.test(out.rate) && /서버가 응답하지.*\(러닝 목록 503\)/.test(out.server) && /볼 수 없어요.*403/.test(out.denied) && /예상과 달라요.*302/.test(out.changed) && ['html', 'shape', 'none'].every(k => /예상과 달라요/.test(out[k])) && /새 러닝 2개/.test(wrap), { out, wrap });
    await page.evaluate(() => { window.__g.stay.garminFile = ['offline', '']; }); await page.click('#p42Box button:has-text("새 러닝 2개")'); await wait(page, 80); await idle(page); const none = [await box13(page), await page.$('#p42Modal.is-open')];
    await page.evaluate(() => { const g = window.__g; delete g.stay.garminFile; const f = Capacitor.Plugins.LifeRhythm.garminFile; let n = 0; Capacitor.Plugins.LifeRhythm.garminFile = o => (++n === 2 ? Promise.reject(Object.assign(new Error('끊김'), { code: 'offline' })) : f(o)); }); await page.click('#p42Box button:has-text("새 러닝 2개")'); await page.waitForSelector('#p42Modal.is-open'); const half = [await list(page), await T13(page, '#p42List')]; await save(page); const rest = await box13(page);
    check('P13-C2', '받다가 끊기면: 하나도 못 받았으면 안내만, 일부 받았으면 받은 것만 확인 창에 · 못 받은 것은 새 러닝으로 남음', /인터넷에 연결되지/.test(none[0]) && !none[1] && half[0].length === 1 && /나머지 1개/.test(half[1]) && /새 러닝 1개/.test(rest), { none: none[0], half, rest });
    await page.evaluate(() => { window.__g.stay.garminList = ['bad_key', '러닝 목록 401']; }); await page.click('#p42Box button:has-text("설정")'); await page.click('text=지난 러닝 찾기'); await wait(page, 60); await page.keyboard.press('Escape'); await page.evaluate(() => switchTab('today')); const cut = await note13(page); await page.click('#p50New button'); const form = await page.isVisible('#p50Key');
    await page.evaluate(() => { delete window.__g.stay.garminList; }); await page.fill('#p50Key', 'GOOD-KEY'); await page.press('#p50Key', 'Tab'); await page.click('#p50Save'); await page.waitForSelector('#p50Live'); await idle(page); await page.keyboard.press('Escape'); const back = await note13(page);
    check('P13-C3', "키 기간이 끝나면 오늘 탭에 '연결이 끊겼어요'와 새 키 넣기 · 새 키를 넣으면 안내가 사라짐", /연결이 끊겼어요/.test(cut) && form && !/끊겼어요/.test(back), { cut, form, back });
    await page.evaluate(() => { switchTab('workout'); p50Open(); }); await page.click('text=연결 끊기'); await wait(page, 80); const gone = [await page.isVisible('#p50Key'), await page.evaluate(() => localStorage.getItem('__key'))]; await page.keyboard.press('Escape'); check('P13-C4', '연결 끊기: 물어본 뒤 키를 지우고 처음 화면으로 (기록은 그대로)', gone[0] && gone[1] === null && /워치 연결하기/.test(await box13(page)) && await page.evaluate(() => Object.keys(state.days).length) === 1, gone);
  });

  await scenario('P13-D', async open => {
    const many = Array.from({ length: 130 }, (_, i) => { const d = new Date(Date.parse('2026-12-25T06:00:00Z') - i * 864e5 / 1.5).toISOString(); return { activityId: 30000000000 + i, activityName: '러닝', activityType: { typeKey: 'running' }, startTimeLocal: `${d.slice(0, 10)} ${d.slice(11, 19)}`, distance: 8000 + i * 50, duration: 2600 + i * 20 }; });
    const { page, o } = await open(app({ list: many })); await page.waitForSelector('#p42Modal.is-open'); await idle(page); await page.keyboard.press('Escape'); await wait(page, 100); const c0 = await calls(page, 'garminList'), at = t => page.clock.setFixedTime(new Date(t)), resume = async () => { await page.evaluate(() => { window.__g.ev.resume({}); window.__g.ev.appStateChange({ isActive: true }); document.dispatchEvent(new Event('visibilitychange')); }); await wait(page, 420); await idle(page); return calls(page, 'garminList'); };
    await at('2026-12-25T08:20:00+09:00'); const c1 = await resume(); await at('2026-12-25T08:23:00+09:00'); const c2 = await resume();
    check('P13-D1', '앱으로 돌아올 때 자동 확인은 10분에 한 번만 (신호가 겹쳐 와도 한 번)', c0 === 1 && c1 === 1 && c2 === 2, [c0, c1, c2]);
    await toWork(page); await page.click('#p42Box button:has-text("설정")'); await page.uncheck('#p50SheetBody label:has-text("자동 동기화") input'); await at('2026-12-25T10:00:00+09:00'); const c3 = await resume(); await page.reload(); await ready(page); await wait(page, 150); const c4 = await calls(page, 'garminList');
    await page.evaluate(() => { enterDemoMode(); switchTab('workout'); }); await page.evaluate(() => p50Check()); const demo = [await calls(page, 'garminList'), await toast(page)]; await page.evaluate(() => exitDemoMode());
    check('P13-D2', '자동 확인을 끄면 앱을 다시 열어도 묻지 않음 · 데모 보기에서는 가져오지 않음', c3 === 2 && c4 === 0 && demo[0] === 0 && /데모 보기 중/.test(demo[1]), { c3, c4, demo });
    await toWork(page); await page.click('#p42Box button:has-text("설정")'); await page.selectOption('#p50Span', '90'); await page.click('text=지난 러닝 찾기'); await wait(page, 100); await idle(page); const live = await T13(page, '#p50Live'), q = await page.evaluate(() => window.__g.calls.filter(c => c[0] === 'garminList').map(c => JSON.parse(c[1])));
    await page.click('#p50Live button'); await page.waitForSelector('#p42Modal.is-open'); const files = await calls(page, 'garminFile'), n = (await list(page)).length;
    check('P13-D3', '지난 90일 찾기: 100개가 넘으면 이어서 받음 · 원본은 한 번에 40개씩', q.map(x => `${x.start}~${x.end}+${x.from}`).join() === '2026-09-27~2026-12-25+0,2026-09-27~2026-12-25+100' && /없는 러닝 130개 \(한 번에 40개씩/.test(live) && files === 40 && n > 20, { q, live, files, n });
    await page.evaluate(() => p42All(false)); await page.evaluate(() => { const b = document.querySelector('#p42List input[type=checkbox]'); b.click(); }); await save(page); await page.evaluate(() => p50Check()); await wait(page, 100); await idle(page); const again = await page.evaluate(() => document.querySelector('#p42Box button').innerText), seen = await page.evaluate(() => JSON.parse(localStorage.getItem('lifeRhythm365_garmin_v1')).done.length);
    await page.click('#p42Box button:has-text("설정")'); await page.click('text=지난 러닝 찾기'); await wait(page, 100); await idle(page); const past = await T13(page, '#p50Live'); check('P13-D4', '확인 창에서 끈 러닝은 새 러닝으로 다시 뜨지 않지만, 지난 러닝 찾기에서는 다시 보임', seen === 40 && /새 러닝 4개/.test(again) && /없는 러닝 43개/.test(past), { again, seen, past }); void o;
  });

  await scenario('P13-E', async open => {
    const { page } = await open(app({ list: [] })); await days46(page, '2026-12-20', '2026-12-24'); await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = c.height = 600; const x = c.getContext('2d'), d = x.createImageData(600, 600); for (let i = 0; i < d.data.length; i += 65536) crypto.getRandomValues(d.data.subarray(i, i + 65536)); for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255; x.putImageData(d, 0, 0); const b = await new Promise(r => c.toBlob(r, 'image/png')); await photoPut('big1', { blob: b, date: '2026-12-24', meal: 'lunch' }); state.days['2026-12-24'].meals.lunch.photo = 'idb:big1'; saveState(); await saveChain; });
    const want = await page.evaluate(async () => JSON.stringify(JSON.parse((await buildJsonBackup()).json).days)), label = await T(page, '#p46Backup'); await clearToast(page); await page.click('#p46Backup button:has-text("백업 내보내기")'); await page.waitForFunction(() => window.__g.shared.length === 1); const t = await waitToast(page), f = await page.evaluate(() => window.__g.shared[0]), mk = await page.evaluate(() => state.backup?.at || ''), wr = await page.evaluate(() => window.__g.calls.filter(c => /^(writeFile|appendFile)$/.test(c[0]) && /"directory":"CACHE"/.test(c[1]) || c[0] === 'share').map(c => c[0]));
    check('P13-E1', '백업 내보내기: 앱 임시 폴더에 나눠 쓴 뒤 공유 창을 엶 · 앱을 고른 뒤에만 백업한 날로 기록 · 내용과 사진이 그대로', f.name === 'SWing_Backup_2026-12-25.json' && f.title === f.name && /저장하거나 보낼까요/.test(f.dialogTitle) && wr[0] === 'writeFile' && wr.at(-1) === 'share' && wr.length > 3 && wr.slice(1, -1).every(x => x === 'appendFile') && JSON.stringify(JSON.parse(f.text).days) === want && Object.keys(JSON.parse(f.text).photos).join() === 'big1' && !!mk && /백업 파일을 내보냈어요/.test(t) && !/드라이브·메일로|기기에 저장/.test(label), { name: f.name, 나눔: wr.length - 1, len: f.text.length, mk, t, label });
    const { page: p2 } = await open(app({ list: [] })); await days46(p2, '2026-12-20', '2026-12-24'); await calm(p2); const out2 = async set => { await p2.evaluate(set => { Object.assign(window.__g, set.g || {}); Object.assign(window.__g.fail, set.fail || {}); }, set); await clearToast(p2); await p2.click('#p46Backup button:has-text("백업 내보내기")'); return [await waitToast(p2), await p2.evaluate(() => state.backup?.at || ''), await p2.evaluate(() => window.__g.shared.length)]; };
    const bad = await out2({ fail: { writeFile: 'failed' } }), broke = await out2({ fail: { share: ['', 'No activity'] } }), shut = await out2({ g: { pick: 'close' } }), small = await out2({ g: { pick: 'small' } });
    check('P13-E2', '임시 파일을 못 쓰거나 공유 창을 그냥 닫으면 백업으로 치지 않음 · 드라이브처럼 작은 창으로 떠서 취소로 돌아오는 앱도 고른 것으로 알아봄', [bad, broke].every(r => /내보내지 못했어요/.test(r[0]) && !r[1] && !r[2]) && /보내지 않았어요/.test(shut[0]) && !shut[1] && /백업 파일을 내보냈어요/.test(small[0]) && !!small[1] && small[2] === 1, { bad, broke, shut, small });
    await p2.evaluate(() => { window.__g.pick = 'full'; }); await clearToast(p2); await p2.evaluate(() => exportExcelResultCSV()); const c1 = await toast(p2); await clearToast(p2); await p2.evaluate(() => p4ExportLibraryCsv()); const c2 = await toast(p2), csv = await p2.evaluate(() => window.__g.shared.slice(1).map(x => [x.name, x.text.split('\r\n').length])); await p2.evaluate(() => switchTab('monthly')); await wait(p2, 200); const st = await T13(p2, '#storageStatusText');
    check('P13-E3', 'CSV 두 가지도 공유 창으로 (한글 파일 이름 그대로) · 저장 위치 안내가 앱에 맞음(앱을 지우면 기록도 지워짐, 앱 버전)', csv.length === 2 && /^생활시간표_결과트래커_2026-12-25\.csv$/.test(csv[0][0]) && /^SWing_내서재_2026-12-25\.csv$/.test(csv[1][0]) && csv.every(c => c[1] > 1) && /CSV를 내보냈어요/.test(c1) && /CSV로 내보냈어요/.test(c2) && /이 앱 안/.test(st) && /앱 5\.6\.0/.test(st) && /지우기 전에 꼭 백업/.test(st) && !/브라우저/.test(st) && !(await p2.isVisible('#btnPersistStorage')), { csv, c1, c2, st });
    const { page: p3 } = await open(app({ list: [] })); await days46(p3, '2026-12-20', '2026-12-24'); await p3.evaluate(() => switchTab('monthly')); const line = await T13(p3, '#p46BackupLine'), press = async set => { await p3.evaluate(set => { Object.assign(window.__g, set.g || {}); Object.assign(window.__g.fail, set.fail || {}); }, set); await clearToast(p3); await p3.click('#lr365ToFolder'); return [await waitToast(p3), await p3.evaluate(() => [state.backup?.at || '', window.__g.saved.length, window.__g.shared.length])]; };
    const no = await press({ fail: { fileSave: 'failed' } }), cancelled = await p3.evaluate(() => Object.values(window.__g.open)[0].cancelled), dl = await press({}), sv = await p3.evaluate(() => [window.__g.saved[0].name, window.__g.saved[0].type, !!JSON.parse(window.__g.saved[0].text).days['2026-12-22']]), old = await press({ fail: { fileSave: ['old', ''] }, g: { pick: 'full' } });
    check('P13-E4', "공유 창에 '내 파일'이 없는 폰을 위한 '다운로드 폴더에 저장': 실패하면 알리고 지움 · 저장되면 백업한 날로 · 안드로이드 9 이하는 공유 창으로", /다운로드 폴더에 저장/.test(line) && !/드라이브·메일로/.test(line) && /내보내지 못했어요/.test(no[0]) && !no[1][0] && no[1][1] === 0 && cancelled && /백업 파일을 다운로드 폴더에 저장했어요/.test(dl[0]) && !!dl[1][0] && dl[1][1] === 1 && dl[1][2] === 0 && sv.join() === 'SWing_Backup_2026-12-25.json,application/json,true' && /백업 파일을 내보냈어요/.test(old[0]) && old[1][2] === 1, { line, no, cancelled, dl, sv, old });
    await p3.evaluate(() => { window.__g.shared.length = 0; }); const twice = await p3.evaluate(async () => { const a = exportJsonBackup(), b = exportJsonBackup(); await Promise.all([a, b]); return window.__g.shared.length; }); check('P13-E5', '두 번 눌러도 공유 창은 하나만 열림', twice === 1, twice);
  });

  await scenario('P13-F', async open => {
    const { page: w } = await open(N45); await addExcel(w); await days46(w, '2026-12-01', '2026-12-24'); await w.evaluate(() => { state.shoes[0].mileageKm = 321.5; saveState(); }); await w.evaluate(() => saveChain); await w.reload(); await ready(w); await w.evaluate(() => saveStateNow()); const file = await w.evaluate(async () => (await buildJsonBackup()).json), src = await stored(w);
    const { page, o } = await open(app({ list: [] }, { key: false, seedD001: true })); await wait(page, 150); const card = await T13(page, '#p50Move'), has = await page.evaluate(() => Object.keys(state.days).join()); await clearToast(page); const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#p50Move label')]), acc = await page.evaluate(() => [...document.querySelectorAll('input[type=file]')].filter(i => i.onchange?.toString().includes('importJsonBackup')).map(i => i.accept));
    await fc.setFiles({ name: 'LifeRhythm365_Backup_2026-12-25.json', mimeType: 'application/octet-stream', buffer: Buffer.from(file) }); const t = await waitToast(page, 8000), st = await stored(page);
    check('P13-F1', '첫 실행: 쓰던 기록 옮기기 안내 → 백업 파일을 고르면 하루 기록·러닝화가 모두 옮겨지고 안내가 사라짐', /쓰던 기록 옮기기/.test(card) && has === '2026-11-26' && /복원 완료/.test(t) && JSON.stringify(st.days) === JSON.stringify(src.days) && st.shoes[0].mileageKm === 321.5 && !(await page.$('#p50Move')) && /하루 기록 30일/.test(o.dialogs[0]), { card, has, t, n: Object.keys(st.days).length, d: o.dialogs });
    await page.evaluate(() => switchTab('monthly')); const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('label:has-text("JSON 백업 복원")')]); const acc2 = await fc2.element().getAttribute('accept'); check('P13-F2', '파일 고르기 창에 형식 제한을 두지 않음 (안드로이드에서 고를 수 없는 파일이 생기지 않게)', acc2 === null, { acc, acc2 });
    const { page: p3 } = await open(app({ list: [] }, { key: false })); await p3.click('#p50Move button:has-text("새로 시작")'); const a = await p3.$('#p50Move'); await p3.reload(); await ready(p3); await wait(p3); check('P13-F3', "'새로 시작'을 누르면 다시 열어도 묻지 않음", !a && !(await p3.$('#p50Move')));
  });

  await scenario('P13-G', async open => {
    const { page } = await open(app({ list: [] })); await idle(page); const back = async () => { await clearToast(page); await page.evaluate(() => window.__g.ev.backButton({ canGoBack: false })); await wait(page, 40); return page.evaluate(() => [activeTab, selectedDate, !!document.querySelector('.ms3-modal-backdrop.is-open, #planEditorModal:not(.hidden), #mealPhotoModal:not(.hidden), #tagModal:not(.hidden), #shoeModal:not(.hidden)'), window.__g.exit, document.getElementById('toastMsg').textContent]); }, res = {};
    const show = id => { const m = document.getElementById(id); m.classList.remove('hidden'); m.classList.add('flex'); };
    for (const [k, f] of Object.entries({ plan: () => { switchTab('timetable'); openPlanEditor(); }, shoe: () => { switchTab('workout'); openAddShoeModal(); }, tag: () => { switchTab('today'); openCustomTagModal(); }, photo: show, close: () => { switchTab('today'); p46Open(TODAY_STR); }, api: () => { switchTab('workout'); ms3OpenApiModal(); }, edit: () => { switchTab('workout'); document.getElementById('ms3EditPlanModal').classList.add('is-open'); }, road: () => { switchTab('workout'); document.getElementById('ms3RoadmapModal').classList.add('is-open'); }, garmin: () => { switchTab('workout'); p50Open(); } })) { await page.evaluate(f, 'mealPhotoModal'); await wait(page, 60); const o = await page.evaluate(s => !!document.querySelector(s), '.ms3-modal-backdrop.is-open, #planEditorModal:not(.hidden), #mealPhotoModal:not(.hidden), #tagModal:not(.hidden), #shoeModal:not(.hidden)'), tab = await page.evaluate(() => activeTab), r = await back(); res[k] = o && !r[2] && r[0] === tab && r[3] === 0 && !r[4]; }
    check('P13-G1', '뒤로 가기 ①: 열린 창(계획 편집·러닝화·태그·사진·마감·AI 설정·계획 수정·로드맵·Garmin)만 닫고 탭은 그대로', Object.keys(res).length === 9 && Object.values(res).every(Boolean), res);
    await page.evaluate(() => { onPickDate('2026-12-22'); switchTab('monthly'); }); const s = [await back(), await back(), await back()]; check('P13-G2', '뒤로 가기 ②③: 창이 없으면 오늘 탭 → 안내 → 한 번 더 누르면 종료 (보던 날짜는 건드리지 않음)', s[0][0] === 'today' && s[0][3] === 0 && !s[0][4] && s[1][3] === 0 && s[1][4] === '한 번 더 누르면 앱이 종료됩니다.' && s[2][3] === 1 && s.every(x => x[1] === '2026-12-22'), s);
    await page.evaluate(() => onPickDate(TODAY_STR));
    const cam = page.locator('label:has(input[aria-label*="식단 사진 추가"])').first(), ask = async t => { await cam.click(); await page.waitForSelector('#p50Ask.is-open'); const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(`#p50Ask button:has-text("${t}")`)]); return [await fc.element().getAttribute('capture'), await fc.element().getAttribute('accept'), await page.$('#p50Ask.is-open') === null]; };
    const shot = await ask('사진 찍기'), album = await ask('앨범에서 고르기'); await cam.click(); await page.waitForSelector('#p50Ask.is-open'); const none = await Promise.race([page.waitForEvent('filechooser', { timeout: 400 }).then(() => true, () => false), back().then(() => wait(page, 300)).then(() => false)]); const [fc] = await (async () => { await cam.click(); return Promise.all([page.waitForEvent('filechooser'), page.click('#p50Ask button:has-text("앨범")')]); })(); await clearToast(page); await fc.setFiles({ name: 'm.png', mimeType: 'image/png', buffer: Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 40; return c.toDataURL('image/png').split(',')[1]; }), 'base64') }); await waitToast(page, 8000);
    check('P13-G3', '식단 사진: 찍기/앨범을 고르게 함 · 그냥 닫으면 아무것도 안 함 · 고른 사진이 저장됨', shot[0] === 'environment' && album[0] === null && shot[1] === 'image/*' && shot[2] && album[2] && !none && (await photoCount(page)) === 1, { shot, album, none, n: await photoCount(page) });
    const bar = async () => (await page.evaluate(() => window.__g.bars.slice(-2))).join(); await page.evaluate(() => { document.documentElement.style.setProperty('--safe-area-inset-top', '32px'); applyTheme(); }); const light = await bar(); await page.evaluate(() => toggleTheme()); const dark = await bar(); await page.evaluate(() => { document.documentElement.style.setProperty('--safe-area-inset-top', '0px'); toggleTheme(); }); const old = await bar();
    await page.setViewportSize({ width: 420, height: 520 }); await wait(page, 80); const kb = await page.isVisible('#bottomNav'); await page.setViewportSize({ width: 420, height: 900 }); await wait(page, 80);
    check('P13-G4', '위 표시줄 글자는 늘 흰색, 아래는 화면 밝기에 맞춤 · 자판이 올라오면 아래 탭을 숨겼다가 되돌림', light === 'StatusBar:DARK,NavigationBar:LIGHT' && dark === 'StatusBar:DARK,NavigationBar:DARK' && old === 'StatusBar:DARK,NavigationBar:DARK' && !kb && await page.isVisible('#bottomNav'), { light, dark, old, kb });
  });

  await scenario('P13-H', async open => {
    const { page, ctx } = await open(app(RUNS, { key: false, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } })); await page.setViewportSize({ width: 320, height: 640 }); await wait(page, 150); const out = [], look = async (name, id) => out.push(await page.evaluate(([name, id]) => { const m = document.getElementById(id), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { name, w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: [...m.querySelectorAll('button, input, select')].filter(e => !(e.getAttribute('aria-label') || e.innerText?.trim() || e.labels?.[0]?.innerText.trim())).length }; }, [name, id]));
    await look('옮기기', 'p50Move'); await toWork(page); await look('상자(연결 전)', 'p42Box'); await page.evaluate(() => p50Open()); await look('키 넣기', 'p50Sheet'); await page.fill('#p50Key', 'GOOD-KEY'); await page.click('#p50Save'); await page.waitForSelector('#p50Live'); await idle(page); await look('연결 뒤', 'p50Sheet'); await page.keyboard.press('Escape'); await look('상자(연결 뒤)', 'p42Box'); await page.evaluate(() => { switchTab('today'); }); await look('안내', 'p50New');
    check('P13-H1', '320px: 새 화면 여섯 곳 모두 넘침 없음 · 11px 미만 없음 · 모든 칸과 버튼에 이름', out.length === 6 && out.every(o => o.w <= 320 && !o.out && !o.small && !o.no), out);
    const cdp = await ctx.newCDPSession(page), set = await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 40, topMax: 40, bottom: 48, bottomMax: 48 } }).then(() => true, e => String(e)); await wait(page); const r = await page.evaluate(async () => { const b = id => document.querySelector(id).getBoundingClientRect(), nav = b('#bottomNav'), out = { head: parseFloat(getComputedStyle(document.getElementById('appHeader')).paddingTop), nav: innerHeight - b('#navBtn-today').bottom, pad: parseFloat(getComputedStyle(document.getElementById('appRoot')).paddingBottom) - nav.height }; showToast('시험'); out.toast = nav.top - b('#toastContainer').bottom; const foot = (o, s) => { o(); const v = innerHeight - b(s).bottom; return v; }; out.garmin = foot(() => p50Open(), '#p50SheetBody'); p50Open(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); out.close = foot(() => p46Open(TODAY_STR), '#p46Done'); p46Close(); switchTab('timetable'); openPlanEditor(); out.plan = innerHeight - [...document.querySelectorAll('#planEditorModal button')].pop().getBoundingClientRect().bottom; return out; });
    check('P13-H2', '시계 줄(40px)·홈 줄(48px)이 있는 폰: 머리글, 아래 탭, 알림, 아래에서 올라오는 창의 버튼이 가려지지 않음', set === true && r.head >= 52 && r.nav >= 48 && r.pad >= 8 && r.toast >= 0 && r.garmin >= 48 && r.close >= 48 && r.plan >= 48, { set, ...r });
  });

  await scenario('P13-I', async open => {
    const { page, o } = await open({ ...app(RUNS, { path: '/app.html' }), ...{ ignore: /Failed to load resource|Content Security Policy/ } }); await idle(page); await wait(page, 100); await page.route('https://generativelanguage.googleapis.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":1}' }));
    await page.waitForSelector('#p42Modal.is-open'); await save(page); const n = await page.evaluate(() => Object.keys(state.days).length), net = await page.evaluate(async () => [await fetch('https://generativelanguage.googleapis.com/v1beta/models').then(r => r.ok, () => 'x'), await fetch('https://example.com/').then(() => 'open', () => 'blocked'), await fetch('data:text/plain,a').then(r => r.ok)]);
    check('P13-I1', '앱에 담기는 화면: 새 러닝 저장까지 동작 · 밖으로는 Gemini만 연결 가능 · 글꼴은 앱 안의 파일 · 웹 설치 정보 없음', n === 2 && net.join() === 'true,blocked,true' && !o.requests.some(u => /jsdelivr/.test(u)) && o.requests.some(u => /fonts\/pretendard\.css/.test(u)) && !(await page.$('link[rel=manifest]')), { n, net, out: o.requests.filter(u => !/127\.0\.0\.1/.test(u)) });
  });
  await scenario('P13-J', async open => {
    const { page } = await open(app(RUNS)); await idle(page); const bad = [], seen = {};
    for (const w of [344, 360, 412]) { await page.setViewportSize({ width: w, height: 780 }); for (const f of [1, 1.3, 1.5]) for (const days of ['D+7', 'D+365']) {
      const r = await page.evaluate(({ f, days }) => { renderHeader(); const H = document.getElementById('appHeader'), chipEl = document.getElementById('headerModeChip'), badge = document.getElementById('headerSobrietyBadge'); badge.textContent = days;
        const all = [...H.querySelectorAll('*')].filter(e => e instanceof HTMLElement), m = all.map(e => [e, parseFloat(getComputedStyle(e).fontSize), parseFloat(getComputedStyle(e).lineHeight)]); if (f !== 1) m.forEach(([e, a, b]) => { e.style.fontSize = a * f + 'px'; if (b) e.style.lineHeight = b * f + 'px'; });      // 폰의 글자 크기 설정과 같은 효과
        const vis = e => { let { left: x0, right: x1, top: y0, bottom: y1 } = e.getBoundingClientRect(); for (let q = e.parentElement; q !== H; q = q.parentElement) if (getComputedStyle(q).overflowX !== 'visible') { const k = q.getBoundingClientRect(); x0 = Math.max(x0, k.left); x1 = Math.min(x1, k.right); y0 = Math.max(y0, k.top); y1 = Math.min(y1, k.bottom); } return { x0, x1, y0, y1, on: x1 - x0 > 1 && y1 - y0 > 1 }; };
        const chip = vis(chipEl), title = vis(H.querySelector('h1')), pill = vis(badge.parentElement), own = chipEl.getBoundingClientRect(), hit = (a, b) => a.on && b.on && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 1;
        const out = { chip: chip.on, hit: hit(chip, pill) || hit(title, pill) || hit(chip, title), cut: chip.on && (chip.y1 - chip.y0 < own.height - 1 || chip.x1 - chip.x0 < own.width - 1), over: document.documentElement.scrollWidth > innerWidth }; all.forEach(e => { e.style.fontSize = ''; e.style.lineHeight = ''; }); return out; }, { f, days });
      seen[`${w}/${f}/${days}`] = r.chip ? 1 : 0; if (r.hit || r.cut || r.over) bad.push([w, f, days, r]); } }
    check('P13-J1', '머리글: 글자를 크게 쓰는 폰 · 좁은 화면 · 긴 금주 일수에서도 겹치지 않음 (시간 칩은 자리가 있을 때만 통째로 보임)', !bad.length && seen['412/1/D+7'] === 1 && seen['360/1.3/D+7'] === 1 && seen['344/1.5/D+365'] === 0, { bad, seen });
  });
  await scenario('P13-K', async open => {
    const { page } = await open(app({ list: [] })); await idle(page); const res = {};      // 폰의 사진 고르기 기능이 처음 켜질 때 읽기가 한 번 실패하는 경우
    for (const mode of ['once', 'empty', 'never', 'bad']) { await clearToast(page); const n0 = await photoCount(page);
      const [reads, value] = await page.evaluate(async mode => { const c = document.createElement('canvas'); c.width = 900; c.height = 700; const png = await new Promise(r => c.toBlob(r, 'image/png')), f = new File([mode === 'bad' ? '사진이 아님' : png], '32.jpg', { type: 'image/jpeg' }), real = f.arrayBuffer.bind(f); let n = 0;
        f.arrayBuffer = () => { n++; return mode === 'never' || (mode === 'once' && n === 1) ? Promise.reject(new DOMException('not found', 'NotFoundError')) : mode === 'empty' && n < 3 ? Promise.resolve(new ArrayBuffer(0)) : real(); };
        const target = { files: [f], value: 'x' }; await uploadMealPhoto('lunch', { target }); return [n, target.value]; }, mode);
      const t = await waitToast(page, 8000); res[mode] = [reads, value, t, (await photoCount(page)) - n0]; }
    const saved = await page.evaluate(async () => { const r = await photoGet(state.days[TODAY_STR].meals.lunch.photo.slice(4)), m = await createImageBitmap(r.blob || r); return [m.width, m.height]; });
    check('P13-K1', '식단 사진: 첫 읽기가 실패하거나 비어 있으면 잠깐 뒤 다시 읽어 저장', res.once.join() === '2,,식단 사진이 저장되었습니다.,1' && res.empty.join() === '3,,식단 사진이 저장되었습니다.,1' && saved.join() === '640,498', { ...res, saved });
    check('P13-K2', '식단 사진: 끝내 못 읽으면 그렇게 알리고, 형식이 다르면 형식 때문이라고 알림 (기록은 그대로)', res.never.join() === '4,,사진을 읽지 못했어요. 다시 골라 보고, 계속 안 되면 기기를 껐다 켜 주세요.,0' && res.bad.join() === '1,,이 사진 형식은 열 수 없어요. JPG·PNG로 다시 올려 주세요.,0', res);
  });
  /* P13-END */

  // ===== P14. 5.0.1: 새 이름(SWing) · 새 아이콘 · 기록은 그대로 이어짐 =====
  const rd = f => readFileSync(join(ROOT, f), 'utf8'), AND = 'mobile/android/app/src/main/';
  await scenario('P14-A', async open => {
    const { page } = await open(N45); const n = await page.evaluate(async () => ({ title: document.title, h1: document.querySelector('#appHeader h1').innerText, ios: document.querySelector('meta[name="apple-mobile-web-app-title"]').content, web: await (await fetch('manifest.webmanifest')).json() })), cap = JSON.parse(rd('mobile/capacitor.config.json')), label = [...rd(AND + 'res/values/strings.xml').matchAll(/<string name="(?:app_name|title_activity_main)">([^<]*)</g)].map(m => m[1]);
    const left = await page.evaluate(() => { for (const t of ['today', 'timetable', 'workout', 'monthly']) { switchTab(t); p4ToggleAll(true); } const b = document.body.cloneNode(true); b.querySelectorAll('script, style').forEach(e => e.remove()); const attrs = [...b.querySelectorAll('*')].flatMap(e => [...e.attributes].filter(a => /^(title|alt|placeholder|aria-)/.test(a.name)).map(a => a.value)); return [b.textContent, ...attrs, ...Object.values(MASTER_DAYS_FOR_NAME()).map(String)].join('\n').match(/.{0,20}Life ?Rhythm.{0,20}/gi) || []; function MASTER_DAYS_FOR_NAME() { return [JSON.stringify(ms3PlanFor('2027-09-30'))]; } });
    check('P14-A1', '이름: 화면 제목 · 머리글 · 홈 화면(웹 · 아이폰 · 안드로이드)이 모두 SWing · 네 탭과 숨은 창 어디에도 옛 이름이 없음', /^SWing - /.test(n.title) && n.h1 === 'SWing' && n.ios === 'SWing' && n.web.short_name === 'SWing' && /^SWing - /.test(n.web.name) && cap.appName === 'SWing' && label.join() === 'SWing,SWing' && !left.length, { ...n, web: n.web.name, app: cap.appName, label, left });
    const inside = await page.evaluate(async () => { saveState(); await saveChain; return { db: IDB_NAME, all: (await indexedDB.databases()).map(d => d.name), keys: Object.keys(localStorage) }; }), gradle = rd('mobile/android/app/build.gradle'), plug = rd(AND + 'java/app/liferhythm365/LifeRhythmPlugin.java');
    check('P14-A2', '기록을 잇는 안쪽 이름은 그대로: 저장소 · 저장 키 · 앱 이름표 · 화면 주소 · 보관 이름 (바꾸면 쓰던 기록이 사라진 것처럼 보임)', inside.db === 'LifeRhythm365' && inside.all.join() === 'LifeRhythm365' && inside.keys.length > 0 && inside.keys.every(k => k.startsWith('lifeRhythm365')) && cap.appId === 'app.liferhythm365' && cap.server.hostname === 'localhost' && cap.server.androidScheme === 'https' && /applicationId 'app\.liferhythm365'/.test(gradle) && /@CapacitorPlugin\(name = "LifeRhythm"\)/.test(plug) && /`lr365-app-\$\{VERSION\}`/.test(rd('sw.js')), { ...inside, id: cap.appId, server: cap.server });
  });
  await scenario('P14-B', async open => {
    const { page: w } = await open(N45); await days46(w, '2026-12-10', '2026-12-24'); await w.evaluate(() => saveChain); await w.reload(); await ready(w); await w.evaluate(() => saveStateNow()); const made = await w.evaluate(async () => { const b = await buildJsonBackup(); return [b.name, b.json]; }), src = await stored(w), got = {};
    for (const name of ['LifeRhythm365_Backup_2026-12-24.json', 'SWing_Backup_2026-12-24.json', 'SWing_Backup_2026-12-24.json.txt']) { const { page } = await open(N45); await importFile(page, name, made[1]); const st = await stored(page); got[name] = JSON.stringify(st.days) === JSON.stringify(src.days) && JSON.stringify(st.shoes) === JSON.stringify(src.shoes); }
    const { page: bad } = await open(N45); await importFile(bad, 'x.json', '{"a":1}'); const no = await toast(bad);
    check('P14-B1', '백업: 새 파일은 SWing 이름으로 나오고, 옛 이름 파일도 새 이름 파일도 똑같이 복원됨 · 다른 파일은 새 이름으로 안내', made[0] === 'SWing_Backup_2026-12-24.json' && Object.values(got).every(Boolean) && /^SWing 백업 파일이 아니에요/.test(no), { name: made[0], got, no });
    const art = f => [...rd(AND + `res/drawable/${f}.xml`).matchAll(/<path\s([\s\S]*?)\/>/g)].map(m => [/pathData="([^"]+)"/.exec(m[1])[1], /(?:strokeColor|fillColor)="([^"]+)"/.exec(m[1])[1]]), fg = art('ic_launcher_foreground'), mono = art('ic_launcher_mono'), splash = rd(AND + 'res/values/styles.xml');
    const logo = await w.evaluate(() => { const s = document.querySelector('#appHeader svg'), b = s.getBoundingClientRect(); return { size: [b.width, b.height], paths: [...s.querySelectorAll('path')].map(p => [p.getAttribute('d'), (p.getAttribute('stroke') || p.getAttribute('fill'))]) }; }), at = async (buf, pts) => w.evaluate(async ([b, pts]) => { const m = await createImageBitmap(await (await fetch(b)).blob()), c = new OffscreenCanvas(m.width, m.height), g = c.getContext('2d'); g.drawImage(m, 0, 0); return pts.map(([x, y]) => [...g.getImageData(Math.min(m.width - 1, Math.round(x * m.width)), Math.min(m.height - 1, Math.round(y * m.height)), 1, 1).data]); }, [`data:image/png;base64,${buf.toString('base64')}`, pts]);
    const P = [[0, 0], [0.5, 0.06], [0.683, 0.19], [0.6, 0.345], [0.3, 0.68]], near = (c, h) => [1, 3, 5].every((i, k) => Math.abs(parseInt(h.slice(i, i + 2), 16) - c[k]) < 26), icon = await at(readFileSync(join(ROOT, 'icons/icon-512.png')), P), mask = await at(readFileSync(join(ROOT, 'icons/maskable-512.png')), [[0, 0], [1, 1]]), seen = await at(await w.locator('#appHeader svg').first().screenshot(), P.slice(1));
    const good = c => near(c[0], '#CDF75A') && near(c[1], '#FF5A3C') && near(c[2], '#14284B') && near(c[3], '#2E9E57');
    check('P14-B2', "아이콘 '달리는 S': 머리글 · 웹 · 안드로이드가 같은 그림 · 밝은 연두 바탕에 색이 제대로 나옴 · 여는 화면에서도 남색 그림이 묻히지 않음", logo.size.join() === '32,32' && logo.paths.length === 4 && JSON.stringify(logo.paths) === JSON.stringify(fg) && JSON.stringify(mono.map(p => p[0])) === JSON.stringify(fg.map(p => p[0])) && mono.every(p => p[1] === '#FFFFFF') && icon[0][3] === 0 && good(icon.slice(1)) && mask.every(c => c[3] === 255) && good(seen) && /windowSplashScreenIconBackgroundColor">@color\/lime</.test(splash), { size: logo.size, n: [logo.paths.length, fg.length, mono.length], icon, mask, seen });
  });
  /* P14-END */

  // ===== P15. 5.1: 네이티브 다리 — 자동 백업 · 뒤로 가기 · 시스템 바 여백 · 명상 알림 (내보내기는 P13-E) =====
  const DISK = page => page.evaluate(() => Object.entries(JSON.parse(localStorage.getItem('__fs') || '{}')).map(([k, f]) => [k, decodeURIComponent(escape(f.b))])), names = async page => (await DISK(page)).map(([k]) => k.replace('auto_backups/', '')).sort(), setDay = (page, d, t = '07:30:00') => page.clock.setFixedTime(new Date(`${d}T${t}+09:00`)).then(() => page.evaluate(() => checkDateRollover()));
  const saveDay = async (page, d, wake) => { await setDay(page, d); await page.evaluate(([d, w]) => { ensureDayRecord(d).wakeTime = w; saveState(); }, [d, wake || '05:05']); await calm(page); };
  await scenario('P15-A', async open => {
    const { page } = await open(app({ list: [] })); await calm(page); const none = await names(page); await saveDay(page, '2026-12-25'); const one = await DISK(page), now = await stored(page), wrote = await calls(page, 'writeFile'); await saveDay(page, '2026-12-25', '05:40'); const same = await DISK(page);
    check('P15-A1', '자동 백업: 기록이 처음 저장될 때 그날 파일 하나 (auto_backups/auto_backup_날짜.json) · 같은 날 다시 저장해도 한 번뿐 · 내용은 저장한 상태 그대로', one.length === 1 && one[0][0] === 'auto_backups/auto_backup_2026-12-25.json' && JSON.stringify(JSON.parse(one[0][1]).days) === JSON.stringify(now.days) && wrote === 1 && same[0][1] === one[0][1] && (await calls(page, 'writeFile')) === 1, { none, 파일: one.map(x => x[0]), wrote });
    await page.reload(); await ready(page); await page.evaluate(() => { ensureDayRecord(TODAY_STR).wakeTime = '05:50'; saveState(); }); await calm(page); const again = await calls(page, 'writeFile'); await page.evaluate(() => { enterDemoMode(); }); await setDay(page, '2026-12-26'); await page.evaluate(() => { TODAY_STR = '2026-12-26'; saveState(); return saveStateNow(); }); await calm(page); const demo = await names(page); await page.evaluate(() => exitDemoMode());
    check('P15-A2', '자동 백업: 앱을 다시 열어도 그날 것은 그대로 · 데모 보기 중에는 만들지 않음', again === 0 && demo.length === 1, { again, demo });
    for (const d of ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']) await saveDay(page, d); const week = await names(page); await saveDay(page, '2027-02-20'); const gap = await names(page);
    check('P15-A3', '자동 백업: 최근 7일 치만 남기고 정리 · 오래 쉬었다 열어도 예전 백업이 한꺼번에 사라지지 않음', week.length === 7 && week[0] === 'auto_backup_2026-12-26.json' && week[6] === 'auto_backup_2027-01-01.json' && gap.length === 7 && gap[0] === 'auto_backup_2026-12-27.json' && gap[6] === 'auto_backup_2027-02-20.json', { week, gap });
    const { page: p2, o } = await open(app({ list: [] })); await p2.evaluate(() => { window.__g.stay.writeFile = 'failed'; }); await clearToast(p2); await saveDay(p2, '2026-12-25'); const kept = (await stored(p2)).days['2026-12-25']?.wakeTime, quiet = await toast(p2), empty = await names(p2); await p2.evaluate(() => { delete window.__g.stay.writeFile; window.__g.fail.rename = 'killed'; }); await saveDay(p2, '2026-12-25'); const half = await names(p2); await p2.evaluate(() => switchTab('monthly')); await wait(p2, 60); const blank = await T13(p2, '#lr365AutoBackups'); await saveDay(p2, '2026-12-25'); await wait(p2, 60); const good = await names(p2), row = await T13(p2, '#lr365AutoBackups');
    check('P15-A4', '자동 백업에 실패해도 기록 저장은 그대로고 다음 저장 때 다시 만듦 · 쓰다 만 파일은 목록에 나오지 않음', kept === '05:05' && !quiet && !empty.length && half.join() === 'writing.tmp' && /아직 없어요/.test(blank) && !/복원/.test(blank) && good.join() === 'auto_backup_2026-12-25.json' && /12\/25\(금\)/.test(row), { kept, quiet, half, blank, good, row });
  });
  await scenario('P15-B', async open => {
    const { page, o } = await open(app({ list: [] })); for (const [d, w] of [['2026-12-23', '04:10'], ['2026-12-24', '04:20'], ['2026-12-25', '04:30']]) await saveDay(page, d, w); await page.evaluate(() => switchTab('monthly')); await wait(page, 80);
    const card = await page.evaluate(() => { const b = document.getElementById('lr365AutoBackups'), r = [...b.querySelectorAll('label')].map(l => l.innerText.replace(/\s+/g, ' ').trim()); return { last: b === document.getElementById('v6Body-backup').lastElementChild, r, on: b.querySelector('input:checked').value, btn: [...b.querySelectorAll('button')].map(x => x.innerText), json: document.querySelector('#v6Body-backup button[onclick="exportJsonBackup()"]').innerText }; });
    check('P15-B1', '월간 리포트 백업 카드 맨 아래에 자동 백업 목록: 새것부터 날짜 · 시각 · 크기, 처음에는 가장 새것을 골라 둠', card.last && card.r.length === 3 && /^12\/25\(금\) \d\d:\d\d · \d+KB · 오늘$/.test(card.r[0]) && /^12\/23\(수\) \d\d:\d\d · \d+KB$/.test(card.r[2]) && card.on === '2026-12-25' && card.btn.join() === '복원,외부로 공유' && card.json === 'JSON 백업 내보내기', card);
    await page.check('#lr365AutoBackups input[value="2026-12-24"]'); await clearToast(page); await page.click('#lr365AutoBackups button:has-text("외부로 공유")'); const t1 = await waitToast(page), sh = await page.evaluate(() => [window.__g.shared[0]?.name, Object.keys(JSON.parse(window.__g.shared[0]?.text || '{"days":{}}').days).filter(d => d >= '2026-12-20').join(), state.backup?.at || '']);
    check('P15-B2', "고른 날짜의 자동 백업을 '외부로 공유': 그날 파일이 공유 창으로 감 · 사진이 없는 파일이라 '마지막 백업'으로는 치지 않음", sh[0] === 'SWing_auto_backup_2026-12-24.json' && sh[1] === '2026-12-23,2026-12-24' && !sh[2] && /12\/24\(목\) 자동 백업을 내보냈어요/.test(t1), { sh, t1 });
    await page.evaluate(() => { state.settings.darkMode = true; ensureDayRecord('2026-12-25').pagesReadToday = 77; saveState(); renderAll(); }); await calm(page); await page.check('#lr365AutoBackups input[value="2026-12-24"]'); await clearToast(page); o.dialogs.length = 0; o.dialogMode = 'dismiss'; await page.click('#lr365AutoBackups button:has-text("복원")'); await page.waitForFunction(() => true); await wait(page, 250); const keep = (await stored(page)).days['2026-12-25']?.pagesReadToday; o.dialogMode = 'accept'; await page.click('#lr365AutoBackups button:has-text("복원")'); const t2 = await waitToast(page, 8000), st = await stored(page), files = await names(page); await clearToast(page); await page.click('#btnUndoRestore'); const t3 = await waitToast(page, 8000), un = await stored(page);
    check('P15-B3', "고른 날짜로 '복원': 물어보고, 취소하면 그대로 · 확인하면 그날 상태로 바뀜 · 자동 백업은 남아 있고 '직전 복원 되돌리기'도 됨", /이 파일로 복원할까요/.test(o.dialogs[0]) && keep === 77 && /복원 완료/.test(t2) && !st.days['2026-12-25'] && st.days['2026-12-24'].wakeTime === '04:20' && files.length === 3 && /되돌렸어요/.test(t3) && un.days['2026-12-25'].pagesReadToday === 77, { dialogs: o.dialogs, keep, t2, files, t3 });
    const pic = () => page.evaluate(async () => { await saveChain; return [state.days['2026-12-24'].meals.lunch.photo, state.days['2026-12-25']?.meals.dinner.photo ?? null, !!(await photoGet('here')), !!(await photoGet('later'))]; }); await page.evaluate(async () => { const b = await new Promise(r => { const c = document.createElement('canvas'); c.width = c.height = 8; c.toBlob(r, 'image/png'); }); const put = (id, d, m) => photoPut(id, { blob: b, date: d, meal: m, createdAt: Date.now() }).then(() => { state.days[d].meals[m].photo = `idb:${id}`; }); await put('here', '2026-12-24', 'lunch'); const fs = JSON.parse(localStorage.getItem('__fs')), old = fs['auto_backups/auto_backup_2026-12-24.json'], s = JSON.parse(decodeURIComponent(escape(old.b))); s.days['2026-12-24'].meals.lunch.photo = 'idb:here'; old.b = unescape(encodeURIComponent(JSON.stringify(s))); localStorage.setItem('__fs', JSON.stringify(fs)); await put('later', '2026-12-25', 'dinner'); saveState(); }); await calm(page);
    await page.check('#lr365AutoBackups input[value="2026-12-24"]'); await clearToast(page); await page.click('#lr365AutoBackups button:has-text("복원")'); await waitToast(page, 8000); await page.evaluate(() => gcPhotos()); const p1 = await pic(); await clearToast(page); await page.click('#btnUndoRestore'); await waitToast(page, 8000); const p2 = await pic();
    check('P15-B6', '자동 백업에는 사진이 없지만, 폰에 남아 있는 사진은 복원 뒤에도 보이고 되돌리면 새 사진까지 돌아옴', p1.join() === 'idb:here,,true,true' && p2.join() === 'idb:here,idb:later,true,true', { p1, p2 });
    await page.evaluate(() => { window.__g.fail.readFile = 'gone'; }); await clearToast(page); await page.click('#lr365AutoBackups button:has-text("복원")'); const t4 = await waitToast(page); check('P15-B4', '자동 백업 파일을 읽지 못하면 알리고 현재 데이터는 그대로', /읽지 못했어요/.test(t4) && (await stored(page)).days['2026-12-25'].pagesReadToday === 77, t4);
    for (const d of ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']) await saveDay(page, d); await page.setViewportSize({ width: 320, height: 640 }); await page.evaluate(() => { renderAll(); }); await wait(page, 80); const small = await page.evaluate(() => { const m = document.getElementById('v6Body-backup'), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, n: m.querySelectorAll('#lr365AutoBackups label').length, out: all.filter(e => e.getBoundingClientRect().right > 321).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: [...m.querySelectorAll('button, input:not([type=file])')].filter(e => !(e.getAttribute('aria-label') || e.innerText?.trim() || e.labels?.[0]?.innerText.trim())).length, tap: Math.min(...[...m.querySelectorAll('#lr365AutoBackups label')].map(l => l.getBoundingClientRect().height)) }; });
    check('P15-B5', '320px: 7일 치 목록까지 넘침 없음 · 11px 미만 없음 · 모든 칸과 버튼에 이름', small.w <= 320 && small.n === 7 && !small.out && !small.small && !small.no && small.tap >= 24, small);
  });
  await scenario('P15-C', async open => {
    const { page } = await open(app({ list: [] })); await idle(page); const back = async () => { await clearToast(page); await page.evaluate(() => window.__g.ev.backButton({ canGoBack: false })); await wait(page, 30); return toast(page); }, shownIds = () => page.evaluate(() => [...document.querySelectorAll('.ms3-modal-backdrop.is-open')].map(m => m.id).join());
    await page.evaluate(() => { p46Open(TODAY_STR); switchTab('workout'); p4ToggleAll(true); document.querySelector('#p42Box button, #p42Box label'); ms3OpenApiModal(); p50Open(); }); await page.evaluate(() => window.LR_P42.open([], { fails: [['x', 'y']], saved: () => {} })).catch(() => {}); await page.evaluate(() => { document.getElementById('p42Modal')?.classList.remove('is-open'); });
    const cover = await page.evaluate(() => { const known = window.LR_NATIVE.modals, all = [...document.querySelectorAll('.ms3-modal-backdrop, [role=dialog], .fixed.inset-0')].map(m => m.id || m.className); return { known, 빠짐: all.filter(id => !known.includes(id)), 요청: ['planEditorModal', 'mealPhotoModal', 'tagModal', 'shoeModal', 'ms3ApiModal', 'ms3EditPlanModal', 'ms3RoadmapModal', 'p42Modal'].filter(id => !known.includes(id)) }; });
    check('P15-C1', '뒤로 가기가 아는 창 목록에 빠진 것이 없음 (앱에 있는 모든 창 + 요청한 8개)', !cover.빠짐.length && !cover.요청.length, cover);
    const pile = [await shownIds()]; for (let i = 0; i < 3; i++) { await back(); pile.push(await shownIds()); } check('P15-C2', '창이 겹쳐 열렸으면 위에 보이는 것부터 하나씩 닫음', pile[0].split(',').length === 3 && pile[1].split(',').length === 2 && !pile[1].includes('p50Sheet') && pile[2].split(',').length === 1 && pile[3] === '' && (await page.evaluate(() => window.__g.exit)) === 0, pile);
    await page.evaluate(() => switchTab('today')); const a = await back(); await page.clock.setFixedTime(new Date(new Date(NOW13).getTime() + 2100)); const b = await back(), e1 = await page.evaluate(() => window.__g.exit); await page.evaluate(() => switchTab('monthly')); await back(); const c = await back(), e2 = await page.evaluate(() => window.__g.exit);
    check('P15-C3', '2초가 지난 뒤 누르면 종료하지 않고 다시 안내 · 중간에 다른 탭을 다녀와도 처음부터 셈', [a, b, c].every(t => /한 번 더 누르면/.test(t)) && e1 === 0 && e2 === 0, { a, b, c, e1, e2 });
    const order = await page.evaluate(async () => { const log = [], real = writeStateNow; writeStateNow = async function () { await new Promise(r => setTimeout(r, 200)); const v = await real(); log.push('저장'); return v; }; const n = window.__g.exit, exit = Capacitor.Plugins.App.exitApp; Capacitor.Plugins.App.exitApp = () => { log.push('종료'); return exit(); }; ensureDayRecord(TODAY_STR).waterMl = 750; saveState(); await window.__g.ev.backButton({}); writeStateNow = real; return log.concat(window.__g.exit - n); });
    check('P15-C4', '종료할 때 저장 중인 기록이 있으면 끝까지 저장하고 나감', order.join() === '저장,종료,1' && (await stored(page)).days['2026-12-25'].waterMl === 750, order);
  });
  await scenario('P15-D', async open => {
    const java = rd(AND + 'java/app/liferhythm365/MainActivity.java'), js = /"(\(s=>\{.*?\)\(document\.documentElement\?\.style\))"/.exec(java)?.[1] || '';
    const { page, ctx } = await open(app({ list: [] }, { device: { ...devices['Pixel 7'], viewport: { width: 412, height: 860 } } })); await page.setViewportSize({ width: 412, height: 860 }); const cdp = await ctx.newCDPSession(page), env = (top, bottom) => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, topMax: top, bottom, bottomMax: bottom } }), vars = (t, b) => page.evaluate(([js, t, b]) => { let i = 0; (0, eval)(js.replace(/%\.2f/g, () => [t, b][i++].toFixed(2))); }, [js, t, b]);
    const look = async () => { await wait(page, 60); return page.evaluate(() => { const px = (id, k) => parseFloat(getComputedStyle(document.getElementById(id))[k]); openPlanEditor(); const sheet = parseFloat(getComputedStyle(document.querySelector('#planEditorModal > div')).paddingBottom); closePlanEditor(); return [px('appHeader', 'paddingTop'), px('bottomNav', 'paddingBottom'), px('appRoot', 'paddingBottom'), px('toastContainer', 'bottom'), sheet].map(v => Math.round(v * 100) / 100); }); };
    const zero = await look(); await vars(23.81, 47.62); const onlyVar = await look(); await env(24, 48); const both = await look(); await vars(0, 0); const onlyEnv = await look(); await env(0, 0); const back0 = await look(), add = (l, t, b) => [l[0] + t, l[1] + b, l[2] + b, l[3] + b, l[4] + b], near = (x, y) => x.every((v, i) => Math.abs(v - y[i]) < 1.1);
    check('P15-D1', '여백: 앱이 알려 준 --safe-top · --safe-bottom만큼 머리글과 아래 탭이 비켜서고, 웹뷰의 env()와 겹쳐도 두 번 더해지지 않음', !!js && zero[0] === 14 && zero[1] === 6 && zero[4] === 0 && near(onlyVar, add(zero, 23.81, 47.62)) && near(both, onlyVar) && near(onlyEnv, onlyVar) && near(back0, zero), { zero, onlyVar, both, onlyEnv });
    check('P15-D2', 'MainActivity: 시스템 바와 카메라 구멍을 함께 보고, 화면 배율로 나눠 CSS 픽셀로 바꾸고, 웹뷰가 하던 처리도 이어 감', /setOnApplyWindowInsetsListener\(web,/.test(java) && /Type\.systemBars\(\) \| WindowInsetsCompat\.Type\.displayCutout\(\)/.test(java) && /bars\.top \/ density, bars\.bottom \/ density/.test(java) && /return ViewCompat\.onApplyWindowInsets\(view, insets\)/.test(java) && /Locale\.US/.test(java));
  });
  const press = page => page.click('#btnMedTimerToggle'), bells = page => page.evaluate(async () => { await LR_NATIVE.idle(); return { on: Object.values(window.__g.bells), asked: window.__g.asked, end: medTimer.endTs, run: medTimer.running, cancel: window.__g.calls.filter(c => c[0] === 'cancel').length, label: document.getElementById('medTimerLabel').textContent, btn: document.getElementById('btnMedTimerToggle').textContent, done: state.days[TODAY_STR]?.meditationDone ?? null }; });
  await scenario('P15-E', async open => {
    const ins = { install: true }, { page } = await open(app({ list: [] }, ins)); await idle(page); const first = await bells(page); await press(page); const on = await bells(page), n = on.on[0] || {}, ch = await page.evaluate(() => window.__g.calls.find(c => c[0] === 'createChannel')?.[1] || '');
    check('P15-E1', '명상 알림: 앱을 켤 때는 묻지 않고 [시작]을 처음 누를 때만 권한을 물음 · 끝나는 시각에 소리 · 진동 알림을 정확한 알람으로 맞춤', first.asked === 0 && !first.on.length && on.asked === 1 && on.on.length === 1 && Date.parse(n.schedule?.at) === on.end && n.schedule.allowWhileIdle === true && n.isExactNotification === true && n.title === '10분 명상이 완료되었습니다' && n.channelId === 'meditation' && /"importance":4/.test(ch) && /"vibration":true/.test(ch), { first: first.asked, asked: on.asked, n, ch });
    await page.clock.runFor(180000); await press(page); const off = await bells(page); await page.clock.runFor(60000); await press(page); const re = await bells(page); await page.click('button[title="초기화"]'); const rs = await bells(page);
    check('P15-E2', '명상 알림: 일시정지하면 취소 · 재개하면 남은 시간에 맞춰 다시 · 초기화하면 취소 · 권한은 다시 묻지 않음', !off.on.length && off.btn === '재개' && /^07:00$/.test(off.label) && re.on.length === 1 && Date.parse(re.on[0].schedule.at) === re.end && Math.abs(re.end - on.end - 60000) < 1500 && !rs.on.length && rs.label === '10:00' && rs.asked === 1, { off: [off.btn, off.label], re: re.on[0]?.schedule, rs: rs.on.length });
    await press(page); const c0 = (await bells(page)).cancel; await clearToast(page); await page.clock.runFor(601000); const fin = await bells(page), t = await toast(page); check('P15-E3', '10분을 다 채우면 기록에 O · 울릴 알림은 취소하지 않음', fin.done === true && !fin.run && fin.on.length === 1 && fin.cancel === c0 && /명상 10분 완료/.test(t), { done: fin.done, on: fin.on.length, t });
    await page.evaluate(() => { window.__g.shade = [1010]; return window.__g.ev.resume(); }); const early = await page.evaluate(() => window.__g.shade.length); await page.clock.runFor(8000); await page.evaluate(() => window.__g.ev.resume()); await wait(page, 40); check('P15-E4', '앱을 다시 열면 알림창에 남은 완료 알림을 치움 (막 울린 것은 소리가 끊기지 않게 둠)', early === 1 && (await page.evaluate(() => window.__g.shade.length)) === 0, early);
  });
  await scenario('P15-F', async open => {
    const { page } = await open(app({ list: [], answer: 'prompt-with-rationale' }, { install: true })); await idle(page); await clearToast(page); await press(page); await page.evaluate(() => LR_NATIVE.idle()); const t = await toast(page), a = await bells(page); await page.clock.runFor(60000); const run = await bells(page); await press(page); await press(page); const b = await bells(page); await page.clock.runFor(601000); const fin = await bells(page);
    check('P15-F1', '알림 권한을 거절해도 화면 타이머는 그대로 가고 완료로 기록됨 · 다시 눌러도 또 묻지 않음', /알림 없이도 타이머는 그대로/.test(t) && !a.on.length && a.run && run.label === '09:00' && b.asked === 1 && !b.on.length && fin.done === true, { t, label: run.label, asked: b.asked, done: fin.done });
    const { page: p2 } = await open(app({ list: [], exact: 'denied' }, { install: true })); await idle(p2); await press(p2); const loose = await bells(p2); await p2.evaluate(() => { window.__g.stay.schedule = 'failed'; }); await press(p2); await press(p2); const broken = await bells(p2); check('P15-F2', '정확한 알람을 못 쓰는 폰에서는 설정 화면을 띄우지 않고 보통 알람으로 · 알림을 맞추지 못해도 타이머는 감', loose.on[0]?.isExactNotification === false && broken.run && !broken.on.length, { loose: loose.on[0], broken: broken.run });
    const { page: p3 } = await open(app({ list: [] }, { install: true })); await idle(p3); await p3.evaluate(() => enterDemoMode()); await press(p3); const demo = await bells(p3), key = await p3.evaluate(() => localStorage.getItem('lifeRhythm365_med_timer_v1')); check('P15-F3', '데모 보기 중에는 권한을 묻거나 알림을 맞추지 않음', demo.run && demo.asked === 0 && !demo.on.length && key === null, { asked: demo.asked, key });
  });
  await scenario('P15-G', async open => {
    const { page } = await open(app({ list: [] }, { install: true })); await idle(page); await press(page); const a = await bells(page); await page.clock.runFor(240000); await page.reload(); await ready(page); await page.clock.runFor(1100); const b = await bells(page);
    check('P15-G1', '타이머가 가는 중에 앱이 꺼졌다 켜져도 남은 시간부터 이어 가고 알림도 같은 시각 그대로 · 켤 때 권한을 묻지 않음', b.run && b.end === a.end && b.btn === '일시정지' && /^05:5\d$/.test(b.label) && b.on.length === 1 && Date.parse(b.on[0].schedule.at) === a.end && b.asked === 0, { a: a.end, b: [b.end, b.label, b.btn], asked: b.asked });
    await page.goto(BASE + '/__seed'); await page.clock.runFor(900000); await page.goBack(); await ready(page); await page.clock.runFor(300); const c = await bells(page), left = await page.evaluate(() => localStorage.getItem('lifeRhythm365_med_timer_v1')); await page.reload(); await ready(page); await page.clock.runFor(300); const d = await bells(page);
    check('P15-G2', '앱이 꺼진 사이 10분이 지났으면 다시 열 때 완료(O)로 기록하고 타이머는 처음으로', c.done === true && !c.run && c.label === '10:00' && left === null && !d.run && d.done === true, { done: c.done, label: c.label, left });
  });
  await scenario('P15-I', async open => {
    // 저장소가 늦게(__slow ms) 열리거나 아예 열리지 않는(__slow = 'dead') 폰을 흉내 냄
    const slow = () => { const real = IDBFactory.prototype.open, how = localStorage.getItem('__slow'), t0 = Date.now(); window.__opens = 0; if (how) IDBFactory.prototype.open = function (...a) { window.__opens++; const f = {}, left = t0 + Number(how) - Date.now(); if (how === 'dead') { setTimeout(() => { f.error = new DOMException('Internal error opening backing store', 'UnknownError'); f.onerror?.(); }, 5); return f; } if (left <= 0) return real.apply(this, a); setTimeout(() => { const r = real.apply(this, a); r.onsuccess = () => { f.result = r.result; f.onsuccess?.(); }; }, left); return f; }; };
    const { page, ctx, o } = await open(app({ list: [] }, { install: true })); await ctx.addInitScript(slow); await days46(page, '2026-12-22', '2026-12-24'); await calm(page); const was = await stored(page);
    await page.evaluate(() => localStorage.setItem('__slow', '15000')); await page.reload(); await page.clock.runFor(6200); const mid = await page.evaluate(() => [document.body.dataset.ready || '', state === null || state === undefined, document.getElementById('toastMsg').textContent]); await page.clock.runFor(6000); await page.clock.runFor(4000); await ready(page); await page.clock.runFor(100); const got = await page.evaluate(() => [storageMode, Object.keys(state.days).length, window.__opens]);
    check('P15-I1', '기록 저장소가 15초 만에 열려도(업데이트 직후 바쁜 폰) 빈 앱으로 시작하지 않고 쓰던 기록으로 열림', !mid[0] && mid[1] && /기록을 여는 중/.test(mid[2]) && got[0] === 'idb' && got[1] === Object.keys(was.days).length && got[2] >= 3 && !(await page.isVisible('#appNotice')), { mid, got });
    const files = await names(page); await page.evaluate(() => { localStorage.setItem('__slow', 'dead'); const v = JSON.parse(localStorage.getItem('__fs')); localStorage.setItem('__fs', '{}'); window.__old = v; }); await page.reload(); for (let i = 0; i < 12; i++) { await page.clock.runFor(320); await wait(page, 10); } await ready(page); const note = await T13(page, '#appNotice'); await page.evaluate(() => { ensureDayRecord(TODAY_STR).waterMl = 250; saveState(); }); await page.clock.runFor(100); await calm(page); const none = await names(page), mode = await page.evaluate(() => storageMode); await page.evaluate(() => localStorage.removeItem('__slow')); await page.reload(); await ready(page); await page.clock.runFor(100); const back = await page.evaluate(() => [storageMode, Object.keys(state.days).length]);
    check('P15-I2', '저장소가 끝내 열리지 않으면 기록이 지워진 것이 아니라고 알리고, 그 빈 상태를 자동 백업으로 남기지 않음 · 다시 열면 기록이 그대로', files.length === 1 && mode === 'local' && /저장소를 열지 못했어요/.test(note) && /지워지지 않았어요/.test(note) && none.length === 0 && back[0] === 'idb' && back[1] === Object.keys(was.days).length, { files, mode, note, none, back });
  });
  await scenario('P15-H', async open => {
    const { page: w, o } = await open({ now: NOW13 }); await days46(w, '2026-12-20', '2026-12-24'); await w.evaluate(() => switchTab('monthly')); await wait(w); const web = await w.evaluate(() => ({ LR: typeof window.LR_NATIVE, box: !!document.getElementById('lr365AutoBackups'), folder: !!document.getElementById('lr365ToFolder'), json: document.querySelector('button[onclick="exportJsonBackup()"]').innerText, block: !!document.getElementById('lr365-native-bridge-addon') })); const [dl] = await Promise.all([w.waitForEvent('download'), w.click('#v6Body-backup button:has-text("JSON 백업 저장")')]), t = await toast(w); await w.evaluate(() => { switchTab('today'); toggleMedTimer(); }); const kept = await w.evaluate(() => Object.keys(localStorage).filter(k => /med_timer|__fs/.test(k)).length); await w.evaluate(() => resetMedTimer());
    check('P15-H1', '웹 브라우저: 네이티브 다리는 아무것도 바꾸지 않음 (내려받기 · 버튼 이름 · 타이머가 5.0과 같음)', web.LR === 'undefined' && !web.box && !web.folder && web.json === 'JSON 백업 저장' && web.block && dl.suggestedFilename() === 'SWing_Backup_2026-12-25.json' && /내려받았어요/.test(t) && kept === 0, { ...web, file: dl.suggestedFilename(), t, kept });
    const one = JSON.parse(rd('package.json')), mob = JSON.parse(rd('mobile/package.json')), gradle = rd('mobile/android/app/build.gradle'), man = rd(AND + 'AndroidManifest.xml'), cap = JSON.parse(rd('mobile/capacitor.config.json'));
    check('P15-H2', '버전과 묶음: 세 곳의 버전이 같고 업데이트 번호가 5.0.1(50001)보다 큼 · DebugProbesKt.bin 제외 · 저장소 권한 없음 · 알림 아이콘 있음', one.version === mob.version && rd('sw.js').includes(`VERSION = '${one.version}'`) && Number.isInteger(mob.versionCode) && mob.versionCode > 50001 && /versionCode info\.versionCode/.test(gradle) && /excludes \+= 'DebugProbesKt\.bin'/.test(gradle) && !/EXTERNAL_STORAGE|MEDIA_IMAGES/.test(man) && existsSync(join(ROOT, AND + `res/drawable/${cap.plugins.LocalNotifications.smallIcon}.xml`)) && !/sw\.js/.test(rd('mobile/build-www.mjs').split('\n').filter(l => /cpSync|copy/.test(l)).join()), { v: [one.version, mob.version, mob.versionCode] });
    const ig = rd('.gitignore').split('\n').map(l => l.trim()); check('P15-H3', '서명 키 · 비밀번호 · APK · 개인 백업 파일은 저장소 어디에 두어도 git에 올라가지 않음', ['*.p12', '*.jks', '*.keystore', 'signing.properties', '*signing_key*', '*.apk', '*.aab', 'node_modules/', 'SWing_Backup_*.json*'].every(x => ig.includes(x)), ig.filter(l => l && !l.startsWith('#')));
  });
  /* P15-END */

  // ===== P16. SWing 5.2: 수면 · 야간 HRV · 안정시 심박 · 러닝 무조작 자동연동 (Garmin · Intervals.icu) =====
  const SLEEP18 = 'bedTime,wakeTime,durationMin,deepMin,lightMin,remMin,awakeMin,score,hrvAvg,hrv5mHigh,hrvWeeklyAvg,hrvBaseline,hrvStatus,rhr,stressAvg,bodyBatteryGain,source,syncedAt', D25 = '2026-12-25', AT = hm => `${D25}T${hm}:00+09:00`;
  const settle = page => page.waitForFunction(() => window.LR_SLEEP && JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1') || '{}').tried > 0 && !LR_SLEEP.syncing()), dayOf = (page, d = D25) => page.evaluate(d => (state.days[d] ? JSON.parse(JSON.stringify(state.days[d])) : null), d);
  const urls = page => page.evaluate(() => window.__g.calls.filter(c => c[0] === 'http').map(c => JSON.parse(c[1]).url)), give = (page, ns, more = {}) => page.evaluate(g => Object.assign(window.__g, g), { ...watch(ns), ...more });
  // 화면으로 돌아옴 → 그 사이 나간 요청 수 (수면 · HRV · 심박을 한 번 받으면 3)
  const come = async (page, t, active = true) => { if (t) await page.clock.setFixedTime(new Date(/T/.test(t) ? t : AT(t))); await page.evaluate(a => { window.__g.calls.length = 0; window.__g.ev.appStateChange({ isActive: a }); }, active); await wait(page, 360); await page.waitForFunction(() => !LR_SLEEP.syncing()); return (await urls(page)).length; };
  const tap = async page => { await page.evaluate(() => { window.__g.calls.length = 0; document.getElementById('toastMsg').textContent = ''; switchTab('today'); }); await page.click('#lrSyncBtn'); await page.waitForFunction(() => !LR_SLEEP.syncing()); await waitToast(page, 8000); return toast(page); };
  const asSleep = n => ({ bedTime: '22:10', wakeTime: '04:50', durationMin: n.sleep.sleepTimeSeconds / 60, deepMin: n.sleep.deepSleepSeconds / 60, lightMin: n.sleep.lightSleepSeconds / 60, remMin: n.sleep.remSleepSeconds / 60, awakeMin: 10, score: n.sleep.sleepScores.overall.value, hrvAvg: n.hrv.lastNightAvg, hrv5mHigh: 88, hrvWeeklyAvg: 61, hrvBaseline: { low: 48, balancedLow: 55, balancedHigh: 72 }, hrvStatus: n.hrv.status, rhr: n.daily.heartRate.restingValue, stressAvg: 14, bodyBatteryGain: 58, source: 'garmin', syncedAt: '2026-12-25T00:00:00.000Z' });
  const putNights = (page, ns) => page.evaluate(list => { list.forEach(([d, s]) => { const r = ensureDayRecord(d); r.sleep = s; r.wakeTime = r.wakeTime || s.wakeTime; r.condition = { ...r.condition, rhr: s.rhr, hrv: s.hrvAvg }; }); saveState(); renderAll(); return saveChain; }, ns.map(n => [n.sleep.calendarDate, asSleep(n)]));

  await scenario('P16-A', async open => {
    const { page, o } = await open({ now: NOW13 }), s = await page.evaluate(() => { const f = v => normalizeDay({ sleep: v }, '2026-12-25').sleep; return { a: makeDefaultDay('2026-12-25').sleep, none: normalizeDay({ wakeTime: '05:00' }, '2026-12-25').sleep, bad: f({ bedTime: '25:00', wakeTime: '4:50', durationMin: '430', deepMin: -3, lightMin: 5000, score: 101, hrvAvg: 4, hrv5mHigh: {}, hrvStatus: 'SLOW', hrvBaseline: { low: 'x' }, rhr: 300, stressAvg: -1, bodyBatteryGain: 'a', source: 'etc', syncedAt: 5, extra: 1 }), good: f({ bedTime: '22:10', durationMin: 430.4, score: 0, hrvAvg: 68.4, hrvBaseline: { low: 48, balancedLow: 55, balancedHigh: 72, x: 1 }, hrvStatus: 'LOW', stressAvg: 0, bodyBatteryGain: -4, source: 'intervals' }), one: Object.keys(normalizeState({ ...clone(state), days: { '2026-12-20': { wakeTime: '05:00' } } }).days['2026-12-20'].sleep).join() }; });
    const EMPTY = { bedTime: '', wakeTime: '', durationMin: 0, deepMin: 0, lightMin: 0, remMin: 0, awakeMin: 0, score: null, hrvAvg: 0, hrv5mHigh: 0, hrvWeeklyAvg: 0, hrvBaseline: null, hrvStatus: '', rhr: 0, stressAvg: null, bodyBatteryGain: null, source: '', syncedAt: '' }, eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check('P16-A1', '모든 날짜 기록에 day.sleep 18칸이 정해진 모양으로 · 이상한 값은 빈칸, 0점과 마이너스 회복량은 그대로', Object.keys(s.a).join() === SLEEP18 && s.one === SLEEP18 && eq(s.a, EMPTY) && eq(s.none, EMPTY) && eq(s.bad, { ...EMPTY, durationMin: 430 }) && eq(s.good, { ...EMPTY, bedTime: '22:10', durationMin: 430, score: 0, hrvAvg: 68, hrvBaseline: { low: 48, balancedLow: 55, balancedHigh: 72 }, hrvStatus: 'LOW', stressAvg: 0, bodyBatteryGain: -4, source: 'intervals' }), s);
    const off = await page.evaluate(async () => { const t = Date.now(); await LR_SLEEP.settled(); return { row: !!document.getElementById('lrSyncRow'), box: !!document.getElementById('lrSleepBox'), fn: [typeof window.lrSyncNow, typeof window.LR_P50], keys: Object.keys(localStorage).filter(k => /sync|intervals|garmin/.test(k)), ms: Date.now() - t, chip: document.getElementById('v6Sum-run').textContent }; });
    await putNights(page, month28(D25)); const json = await page.evaluate(async () => (await buildJsonBackup()).json), { page: p2, o: o2 } = await open({ now: NOW13 }); await importFile(p2, 'phone.json', json); const same = eq((await stored(p2)).days[D25].sleep, asSleep(month28(D25)[27])), on = await p2.evaluate(() => { switchTab('today'); p4ToggleAll(); p4SetAllOpen(true); return { box: document.getElementById('lrSleepBox')?.innerText.replace(/\s+/g, ' '), row: !!document.getElementById('lrSyncRow'), refill: !!document.getElementById('lrRefillBtn') }; });
    check('P16-A2', '웹(PWA): 동기화 버튼 · 저장 칸 · 밖으로 나가는 요청이 없고, 폰에서 옮겨 온 수면 기록은 그대로 저장되고 보임', !off.row && !off.box && off.fn.join() === 'undefined,undefined' && !off.keys.length && off.ms < 200 && !/수면|HRV/.test(off.chip) && same && /😴 수면 6h 31m 22:10 → 04:50 점수 80/.test(on.box) && /야간 HRV 62ms/.test(on.box) && !on.row && !on.refill && ![...o.requests, ...o2.requests].some(u => /garmin|intervals/.test(u)), { off, same, on });
  });

  await scenario('P16-B', async open => {
    const N = month28(D25, (d, i) => (i === 27 ? { deep: 92, light: 236, rem: 102, awake: 14, score: 84, hrv: 68, high: 96, week: 63, bed: '21:28', wake: '04:52', rhr: 45 } : {})), { page, o } = await open(app(watch(N), { key: false, now: AT('05:04') })); await page.evaluate(() => { state.settings.hrZones = { max: 185 }; saveState(); }); await wait(page, 150); const before = [(await urls(page)).length, await T13(page, '#lrSyncRow')];
    await page.click('#lrSyncBtn'); await page.fill('#p50Key', 'GOOD-KEY'); await clearToast(page); await page.click('#p50Save'); await page.waitForFunction(() => /자동 반영/.test(document.getElementById('toastMsg').textContent)); const t = await toast(page); await page.waitForFunction(() => document.querySelectorAll('#lrCheck li').length >= 5 && !/중…/.test(document.getElementById('lrCheckBtn').textContent)); const u = await urls(page), sheet = await T13(page, '#p50SheetBody');
    const d = await dayOf(page), days = await page.evaluate(() => Object.keys(state.days).length), base = await page.evaluate(() => [LR_MS3.conditionBaseline(TODAY_STR, 'rhr'), LR_MS3.conditionBaseline(TODAY_STR, 'hrv')]);
    check('P16-B1', '처음 연결: 최근 28일의 수면 · 야간 HRV · 안정시 심박을 한 번에 받아 빈 날짜를 채우고 4주 평균이 바로 생김', before[0] === 0 && /워치 자동연동 켜기/.test(before[1]) && u.slice(0, 3).join() === ['sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-11-28&endDate=2026-12-25', 'hrv-service/hrv/daily/2026-11-28/2026-12-25', 'usersummary-service/v2/dailysummaries?startDate=2026-11-28&endDate=2026-12-25'].map(x => `https://personal.connectapi.garmin.com/${x}`).join() && days === 28 && base.join() === '47,62', { before, u, days, base });
    check('P16-B2', '오늘 밤 기록이 정해진 칸에 그대로 들어감 (현지 시각 · 분 단위 · 기준선 · 상태)', d.sleep.syncedAt === new Date(AT('05:04')).toISOString() && JSON.stringify({ ...d.sleep, syncedAt: '' }) === JSON.stringify({ bedTime: '21:28', wakeTime: '04:52', durationMin: 430, deepMin: 92, lightMin: 236, remMin: 102, awakeMin: 14, score: 84, hrvAvg: 68, hrv5mHigh: 96, hrvWeeklyAvg: 63, hrvBaseline: { low: 48, balancedLow: 55, balancedHigh: 72 }, hrvStatus: 'BALANCED', rhr: 45, stressAvg: 14, bodyBatteryGain: 58, source: 'garmin', syncedAt: '' }), d.sleep);
    await page.keyboard.press('Escape'); await page.evaluate(() => { switchTab('today'); p4SetAllOpen(true); }); const now = await page.evaluate(() => ({ wake: evaluateExcelVerdicts(TODAY_STR, state.days[TODAY_STR]).wake, input: document.getElementById('wakeTimeInput').value, rhr: document.getElementById('ms3CondRhr').value, hrv: document.getElementById('ms3CondHrv').value, chip: document.getElementById('v6Sum-run').textContent, row: document.getElementById('lrSyncRow').innerText.replace(/\s+/g, ' ') })); const zone = await page.evaluate(() => { switchTab('workout'); return [...document.querySelector('#p44ZoneCard tbody').rows].map(r => r.children[2].innerText).join(); }), want = [50, 60, 70, 80, 90].map(k => Math.round(45 + k / 100 * 140)).map((v, i, a) => `${v}~${i < 4 ? a[i + 1] - 1 : 185}`).join();
    check('P16-B3', '버튼 없이 기상 시각 · 안정시 심박 · HRV가 채워져 05:00 판정과 그날의 심박 존이 바로 계산됨 · 요약 칩과 토스트', d.wakeTime === '04:52' && d.condition.rhr === 45 && d.condition.hrv === 68 && now.wake === 'ok' && now.input === '04:52' && now.rhr === '45' && now.hrv === '68' && /\n수면 7h10m · HRV 68$/.test(now.chip) && /마지막 05:04/.test(now.row) && zone === want && /^⌚ 수면 7h 10m · 야간 HRV 68ms\(균형\) 자동 반영 · 지난 27일 수면 · HRV도 채웠어요$/.test(t), { t, now, zone, want });
    const leak = await page.evaluate(async () => { saveState(); await saveChain; await LR_NATIVE.idle(); return [JSON.stringify(localStorage), (await kvGet('state')).json, (await buildJsonBackup()).json, document.documentElement.outerHTML].map(s => /GOOD-KEY|TOKEN-/.test(s)); });
    check('P16-B4', '키와 하루짜리 토큰은 기록 · 백업 · 자동 백업 · 기기 저장 칸 · 화면 어디에도 남지 않음 · 동기화는 브라우저 요청을 쓰지 않음', !leak.some(Boolean) && !o.requests.some(x => /garmin|intervals/.test(x)), { leak });
    check('P16-B5', '설정 창의 연결 확인(스키마 점검): 항목마다 받은 날 수와 가장 최근 값을 보여 줌', /수면 7일 중 7일 · 12\/25 7h 10m \(21:28~04:52\) · 깊은 1h 32m · 점수 84/.test(sheet) && /야간 HRV 7일 중 7일 · 12\/25 68ms 균형 · 내 기준 55~72/.test(sheet) && /안정시 심박 7일 중 7일 · 12\/25 45bpm/.test(sheet) && /VO₂max 7일 중 7일 · 12\/25 48\.2/.test(sheet) && /러닝 목록 최근 30일 러닝 없음/.test(sheet), sheet.slice(0, 900));
  });

  await scenario('P16-C', async open => {
    const N = month28(D25), over = (o, d = D25) => N.map(n => (n.sleep.calendarDate === d ? night(d, o) : n)), { page } = await open(app(watch(over({ wake: '03:10', deep: 60, light: 150, rem: 40, hrv: 50, rhr: 49, score: 60 })), { now: AT('03:20') })); await settle(page); const half = await dayOf(page);
    await page.evaluate(() => { onPickDate('2026-12-24'); onWakeTimeChange('05:15'); ms3SetCondition('rhr', '52'); ms3SetCondition('hrv', '71'); onPickDate(TODAY_STR); }); const pre = await dayOf(page, '2026-12-24');
    await give(page, over({ wake: '04:55', deep: 90, light: 230, rem: 95, hrv: 66, rhr: 46, score: 85 }).map(n => (n.sleep.calendarDate === '2026-12-24' ? night('2026-12-24', { wake: '04:40', hrv: 64, rhr: 48 }) : n))); await come(page, '05:10'); const full = await dayOf(page), kept = await dayOf(page, '2026-12-24');
    check('P16-C1', '새벽에 먼저 받은 반쪽 기록은 다 잔 뒤의 값으로 고쳐지고 기상 시각 · 심박 · HRV도 따라 바뀜', half.sleep.wakeTime === '03:10' && half.wakeTime === '03:10' && half.condition.hrv === 50 && full.sleep.durationMin === 415 && full.wakeTime === '04:55' && full.condition.hrv === 66 && full.condition.rhr === 46, { half: [half.wakeTime, half.condition], full: [full.wakeTime, full.condition, full.sleep.durationMin] });
    check('P16-C2', '직접 고친 기상 시각 · 심박 · HRV는 다시 받아도 그대로이고, 워치 값은 day.sleep에만 새로 들어감', pre.wakeTime === '05:15' && kept.wakeTime === '05:15' && kept.condition.rhr === 52 && kept.condition.hrv === 71 && kept.sleep.wakeTime === '04:40' && kept.sleep.hrvAvg === 64 && kept.sleep.rhr === 48, { kept: [kept.wakeTime, kept.condition, kept.sleep.hrvAvg] });
    await page.evaluate(() => { switchTab('today'); p4SetAllOpen(true); onPickDate(TODAY_STR); }); const none = await page.$('#lrRefillBtn'); await page.evaluate(() => onPickDate('2026-12-24')); const label = await T13(page, '#lrRefillBtn'); await page.click('#lrRefillBtn'); const re = await dayOf(page, '2026-12-24');
    check('P16-C3', "값이 다를 때만 '워치 측정값으로 다시 채우기'가 보이고, 누르면 세 값이 워치 값으로 바뀜", !none && /⌚ 워치 측정값으로 다시 채우기 \(기상 04:40 · 심박 48 · HRV 64\)/.test(label) && re.wakeTime === '04:40' && re.condition.rhr === 48 && re.condition.hrv === 64 && !(await page.$('#lrRefillBtn')), { label, re: [re.wakeTime, re.condition] });
    await page.evaluate(() => { const r = state.days['2026-12-23']; r.wakeTime = ''; r.condition.rhr = 0; r.run.rhr = 55; r.condition.hrv = 0; r.condition.painScore = 2; saveState(); }); const part = over({ wake: '04:55', deep: 90, light: 230, rem: 95, rhr: 46 }).map(n => (n.sleep.calendarDate === D25 ? { ...n, hrv: null, daily: null } : n)); await give(page, part); await come(page, '15:00'); const filled = await dayOf(page, '2026-12-23'), still = await dayOf(page);
    check('P16-C4', '지운 칸은 다음 동기화 때 다시 채움 · 러닝 입력칸에 적은 안정시 심박은 사용자 값으로 보고 둠 · 통증 기록은 건드리지 않음 · 이번에 빠져서 온 값은 지우지 않음', filled.wakeTime === filled.sleep.wakeTime && !!filled.wakeTime && filled.condition.hrv === filled.sleep.hrvAvg && filled.condition.rhr === 0 && filled.run.rhr === 55 && filled.condition.painScore === 2 && still.sleep.hrvAvg === 66 && still.sleep.rhr === 46 && still.condition.hrv === 66, { filled: [filled.wakeTime, filled.condition, filled.run.rhr], still: still.condition });
    const { page: p2 } = await open(app(watch([night('2026-12-23'), night('2026-12-26'), { ...night('2026-12-22'), sleep: { calendarDate: '2026-12-22', sleepTimeSeconds: 0 }, hrv: null, daily: { calendarDate: '2026-12-22', heartRate: {} } }]))); await settle(p2); const only = await p2.evaluate(() => [Object.keys(state.days).join(), !!document.getElementById('p50Move'), LR_P46.info().mine, LR_SLEEP.only('2026-12-23')]); await p2.evaluate(() => { onPickDate('2026-12-23'); toggleFastingSuccess(); onPickDate(TODAY_STR); }); const after = await p2.evaluate(() => [!!document.getElementById('p50Move'), LR_P46.info().mine, LR_SLEEP.only('2026-12-23')]);
    check('P16-C5', "값이 없는 날과 앞날에는 기록을 만들지 않음 · 워치가 채우기만 한 날은 '쓰던 기록 옮기기'와 백업 알림에서 내 기록으로 세지 않음", only[0] === '2026-12-23' && only[1] && only[2] === 0 && only[3] && !after[0] && after[1] === 1 && !after[2], { only, after });
  });

  await scenario('P16-D', async open => {
    const N = month28(D25), upto = N.slice(0, 27), log = {}, { page } = await open(app(watch(upto), { now: AT('05:05') })); await settle(page); await come(page, '05:06'); log['7분 뒤'] = await come(page, '05:12'); log['11분 뒤'] = await come(page, '05:16'); const waiting = await T13(page, '#lrSyncRow'); await give(page, [...upto, { ...N[27], hrv: null }]); log['수면만 옴'] = await come(page, '05:27'); log['HRV 기다림'] = await come(page, '05:38'); await give(page, N); log['다 옴'] = await come(page, '05:49'); const full = await T13(page, '#lrSyncRow'); log['다 받은 뒤 1시간'] = await come(page, '06:50'); log['2시간 59분'] = await come(page, '08:48'); log['3시간'] = await come(page, '08:50');
    check('P16-D1', '오늘 수면이나 야간 HRV가 아직이면 10분 간격, 둘 다 받은 뒤에는 3시간 간격', JSON.stringify(log) === JSON.stringify({ '7분 뒤': 0, '11분 뒤': 3, '수면만 옴': 3, 'HRV 기다림': 3, '다 옴': 3, '다 받은 뒤 1시간': 0, '2시간 59분': 0, '3시간': 3 }) && /오늘 수면 아직 · 05:16 확인/.test(waiting) && /마지막 05:49/.test(full), { log, waiting, full });
    const eve = {}; eve['16:00'] = await come(page, '16:00'); eve['17:20'] = await come(page, '17:20'); eve['17:35'] = await come(page, '17:35'); eve['18:40'] = await come(page, '18:40'); eve['20:36'] = await come(page, '20:36');
    const { page: p2 } = await open(app({ ...watch([...month28('2026-12-26')]), list: [] }, { now: '2026-12-24T16:00:00+09:00' })); await settle(p2); const run = {}; for (const h of ['17:20', '17:35', '17:50', '18:06']) run[h] = await come(p2, `2026-12-24T${h}:00+09:00`); await p2.evaluate(() => { const r = ensureDayRecord(TODAY_STR); r.run.logged = true; r.run.km = 10; saveState(); }); run['기록 뒤 18:40'] = await come(p2, '2026-12-24T18:40:00+09:00'); const sat = {}; for (const h of ['16:00', '17:35']) sat[h] = await come(p2, `2026-12-26T${h}:00+09:00`);
    check('P16-D2', '평일 17:30부터는 3시간이 안 됐어도 한 번 더 · 처방 러닝이 아직 기록에 없으면 30분 간격 · 주말 저녁은 그대로 3시간 (VO₂max는 기록한 러닝에 비어 있을 때만 물어봄)', JSON.stringify(eve) === '{"16:00":3,"17:20":0,"17:35":3,"18:40":0,"20:36":3}' && JSON.stringify(run) === '{"17:20":0,"17:35":3,"17:50":0,"18:06":3,"기록 뒤 18:40":0}' && JSON.stringify(sat) === '{"16:00":4,"17:35":0}', { eve, run, sat });
    const no = {}; await p2.evaluate(() => lrSet('auto', false)); no['꺼 둠'] = await come(p2, '2026-12-27T05:00:00+09:00'); await p2.evaluate(() => { enterDemoMode(); lrSet('auto', true); }); no['데모 보기'] = await come(p2, '2026-12-27T05:00:00+09:00'); const demo = [await p2.$('#lrSyncRow'), await p2.evaluate(() => lrSyncNow())]; await p2.evaluate(() => { exitDemoMode(); Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }); }); no['인터넷 끊김'] = await come(p2, '2026-12-27T05:00:00+09:00'); await p2.evaluate(() => { delete navigator.onLine; }); no['화면에서 나감'] = await come(p2, '2026-12-27T05:00:00+09:00', false); no['돌아옴'] = await come(p2, '2026-12-27T05:00:00+09:00'); no['시계가 뒤로'] = await come(p2, '2026-12-27T01:00:00+09:00');
    check('P16-D3', '자동 동기화를 껐거나 데모 보기 · 인터넷 끊김 · 앱에서 나갈 때는 묻지 않음 · 켜면 다시 받음 · 폰 시계가 뒤로 가도 멈추지 않음', JSON.stringify(no) === JSON.stringify({ '꺼 둠': 0, '데모 보기': 0, '인터넷 끊김': 0, '화면에서 나감': 0, '돌아옴': 3, '시계가 뒤로': 3 }) && !demo[0] && demo[1] === null, { no, demo });
    const { page: p3 } = await open(app({ ...watch(N.map(n => ({ ...n, hrv: null }))) }, { now: AT('06:00') })); await settle(p3); const c = await p3.evaluate(() => ({ off: JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1')) })), w1 = await come(p3, '06:30'); const { page: p4 } = await open(app(watch(N), { now: AT('06:00'), seed: { lifeRhythm365_garmin_v1: '{"start":true,"auto":false,"at":0,"done":[],"hide":[]}' } })); await wait(p4, 300); const inherit = [await p4.evaluate(() => JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1')).auto), (await urls(p4)).length];
    check('P16-D4', "HRV를 재지 않는 워치면 수면만으로 3시간 간격 · 5.1에서 자동 확인을 꺼 두었으면 꺼진 채로 이어받음", c.off.ok > 0 && w1 === 0 && inherit[0] === false && inherit[1] === 0, { w1, inherit });
  });

  // 기록을 직접 만들어 경고 문장만 봄. day = 그날 칸, 앞 28일은 심박 47 · HRV 62
  const alertOf = (page, d, sleep, cond) => page.evaluate(([d, sleep, cond]) => { state.days = {}; for (let i = 1; i <= 28; i++) ensureDayRecord(addDaysYmd(d, -i)).condition = { rhr: 47, hrv: 62, painArea: '', painScore: null }; const r = ensureDayRecord(d); r.condition = { painArea: '', painScore: null, rhr: 47, hrv: 62, ...cond }; r.sleep = sleep; state.days[d] = normalizeDay(r, d); return LR_MS3.runnerAlerts(d).map(a => `${a.id}/${a.level}/${a.text}`); }, [d, sleep, cond]);
  await scenario('P16-E', async open => {
    const { page } = await open({ now: '2026-12-24T06:00:00+09:00' }), base = { low: 48, balancedLow: 55, balancedHigh: 72 }, S = { durationMin: 430, score: 84, hrvAvg: 62, hrvBaseline: base, hrvStatus: 'BALANCED' }, H = '2026-12-24', R = '2026-12-25', hard = ' — 오늘 고강도·장거리는 이지런으로 바꾸는 걸 권해요', soft = ' — 오늘은 가볍게, 잠을 더 자세요';
    const one = async (d, s, c) => (await alertOf(page, d, s, c)).join('|'), a = { ok: await one(H, S, {}), edge: await one(H, { ...S, durationMin: 360, score: 60, hrvAvg: 57 }, { hrv: 57 }), un: await one(H, { ...S, hrvStatus: 'UNBALANCED' }, {}), poor: await one(R, { ...S, hrvStatus: 'POOR' }, {}), floor: await one(H, { ...S, hrvAvg: 54, hrvBaseline: { low: 54, balancedLow: 57, balancedHigh: 70 } }, { hrv: 56 }), all: await one(H, { ...S, hrvAvg: 52, hrvStatus: 'LOW' }, { hrv: 52, rhr: 53 }) };
    check('P16-E1', '야간 HRV 경고: 워치 판정이 불균형 · 낮음 · 나쁨이거나 내 기준 하한 미만일 때 · 딱 6시간, 60점은 경고 없음 · 고강도 · 장거리 날이면 이지런 전환 권고', a.ok === '' && a.edge === '' && a.un === `cond/amber/HRV 62ms (워치 판정 불균형)${hard}` && a.poor === `cond/amber/HRV 62ms (워치 판정 나쁨)${soft}` && a.floor === `cond/amber/HRV 56ms (내 기준 57ms 미만)${hard}`, a);
    check('P16-E2', '4주 평균 규칙(+5bpm · -10%)과 겹치면 한 줄로 묶음', a.all === `cond/coral/아침 심박 53bpm (4주 평균 47보다 +6) · HRV 52ms (4주 평균 62보다 -16%, 내 기준 55ms 미만, 워치 판정 낮음)${hard}`, a.all);
    const b = { hour: await one(H, { ...S, durationMin: 355 }, {}), mark: await one(R, { ...S, score: 55 }, {}), both: await one(H, { ...S, durationMin: 300, score: 41 }, {}), only: await one(R, { score: 0 }, {}), mix: await one(H, { ...S, durationMin: 330 }, { rhr: 52 }), none: await one(H, {}, {}), old: await one(H, {}, { rhr: 52, hrv: 55 }), mine: await one(H, { ...S, hrvAvg: 50 }, { hrv: 66 }), pain: await one(H, { ...S, durationMin: 300 }, { painScore: 4, painArea: '왼 아킬레스' }) };
    check('P16-E3', '수면 부족 경고: 6시간 미만이거나 60점 미만일 때 이유와 함께 · 0점도 점수로 봄 · 수면 기록이 없으면 예전 규칙과 문장 그대로 · HRV를 직접 고쳤으면 그 값으로 판단 · 통증 경고는 따로', b.hour === `cond/amber/수면 5h 55m (6시간 미만)${hard}` && b.mark === `cond/amber/수면 7h 10m (점수 55)${soft}` && b.both === `cond/amber/수면 5h (6시간 미만 · 점수 41)${hard}` && b.only === `cond/amber/수면 (점수 0)${soft}` && b.mix === `cond/coral/아침 심박 52bpm (4주 평균 47보다 +5) · 수면 5h 30m (6시간 미만)${hard}` && b.none === '' && b.old === `cond/coral/아침 심박 52bpm (4주 평균 47보다 +5) · HRV 55ms (4주 평균 62보다 -11%)${hard}` && b.mine === '' && b.pain.split('|').length === 2 && /pain\/amber\/통증 4점 \(왼 아킬레스\)/.test(b.pain), b);
    await alertOf(page, H, { ...S, durationMin: 300, hrvStatus: 'LOW' }, {}); const ui = await page.evaluate(() => { onPickDate(TODAY_STR); renderAll(); switchTab('today'); p4SetAllOpen(true); const box = document.getElementById('ms3CondAlerts'), n = box.children.length, t = box.innerText; switchTab('workout'); p41Goto('judge'); return { n, t, judge: document.getElementById('tab-workout').innerText.match(/강도 완화[\s\S]{0,40}/)?.[0] || '' }; });
    check('P16-E4', "아침 컨디션 카드에 경고가 한 줄로 보이고, 앱의 오늘 강도 판단도 '강도 완화'로 바뀜", ui.n === 1 && /HRV 62ms \(워치 판정 낮음\) · 수면 5h \(6시간 미만\)/.test(ui.t) && !!ui.judge, ui);
  });

  await scenario('P16-F', async open => {
    const N = month28(D25), both = { ...RUNS, ...watch(N) }, shut = async page => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('p42Modal').classList.contains('is-open')); }, isOpen = page => page.evaluate(() => !!document.getElementById('p42Modal')?.classList.contains('is-open')), KMS = { 20000000003: 8, 20000000002: 10 };
    const { page } = await open(app(both)); await page.waitForSelector('#p42Modal.is-open'); const foc = await page.evaluate(() => { const a = document.activeElement, c = getComputedStyle(a); return [a.id, c.outlineStyle === 'none' || /^rgba\(0, 0, 0, 0\)$|transparent/.test(c.outlineColor)]; }), l = await list(page), sleepFirst = await dayOf(page); await shut(page); const note1 = await note13(page); await come(page, '11:20'); const again = await isOpen(page); await toWork(page); const kept = await box13(page); const t0 = await tap(page).catch(() => ''); const re = await isOpen(page);
    check('P16-F1', "새 러닝이 있으면 동기화가 끝난 뒤 '워치 기록 확인' 창이 바로 열림 · 그냥 닫으면 '나중에'로 보고 저절로 다시 띄우지 않음 · 동기화 버튼을 누르면 다시 열림 · 저절로 열려도 버튼에 초점 테두리가 생기지 않음", foc.join() === 'p42Title,true' && l.map(x => x.d).sort().join() === '2026-12-22,2026-12-25' && sleepFirst.sleep.durationMin > 0 && !note1 && !again && /새 러닝 2개/.test(kept) && re, { foc, l, note1, again, kept, re, t0 });
    await shut(page); await page.evaluate(() => { [['2026-12-15', 'Interval', 1], ['2026-12-16', 'Easy', 0]].forEach(([d, type, i]) => { const r = ensureDayRecord(d).run; Object.assign(r, { logged: true, type, km: 6, durationSec: 1900, shoeId: state.shoes[i].id, appliedShoeId: state.shoes[i].id, appliedKm: 6 }); }); saveState(); lrSet('save', true); }); const s0 = await shoeKm(page), before = await dayOf(page, '2026-12-22'); await clearToast(page); await page.evaluate(() => lrSyncNow()); await page.waitForFunction(() => /자동 저장/.test(document.getElementById('toastMsg').textContent)); const t1 = await toast(page), r22 = await run(page, '2026-12-22'), r25 = await run(page, D25), s1 = await shoeKm(page), win = await isOpen(page), d22 = await dayOf(page, '2026-12-22');
    check('P16-F2', "설정에서 켜면 이상 없는 러닝은 창 없이 저장: 거리 · 인터벌 본훈련 · 러닝화 마일리지까지 확인 창과 똑같이 · 그날 수면 기록은 그대로", !win && /^⌚ 러닝 [\d.]+km 자동 저장 · 되돌리기는 운동 정밀 탭$/.test(t1) && r25.logged && r25.km === 8 && r22.logged && r22.km > 9 && r22.mainSet?.reps === 5 && r22.mainSet?.repM === 1000 && r22.done === true && s1[0] - s0[0] === 8 && s1[1] - s0[1] === 10 && s1[2] === s0[2] && JSON.stringify(d22.sleep) === JSON.stringify(before.sleep), { t1, r22: [r22.km, r22.type, r22.mainSet, r22.done], r25: [r25.km, r25.type], s0, s1 });
    await page.evaluate(() => p42Undo()); await wait(page, 100); const u22 = await dayOf(page, '2026-12-22'), s2 = await shoeKm(page); const later = await come(page, '15:00'), n2 = await dayOf(page, '2026-12-22');
    check('P16-F3', '되돌리기: 러닝과 마일리지만 가져오기 전으로, 수면 기록은 남음 · 되돌린 러닝을 다음 동기화가 저절로 다시 넣지 않음', !u22.run.logged && u22.workoutDone === null && JSON.stringify(u22.sleep) === JSON.stringify(before.sleep) && u22.wakeTime === before.wakeTime && s2.join() === s0.join() && later > 0 && !n2.run.logged, { u: [u22.run.logged, u22.run.km], s2, later });
    const odd = { at: '2026-12-24T06:10:00+09:00', laps: KM(10, 140, 150, 0), hr: 150 }, { page: p2 } = await open(app({ list: [item('20000000009', odd), item('20000000003', EASY)], files: { 20000000009: zipOf('20000000009', odd), 20000000003: zipOf('20000000003', EASY) }, ...watch(N) }, { seed: { lifeRhythm365_sync_v1: '{"save":true}' } })); await p2.waitForSelector('#p42Modal.is-open'); const w = await list(p2), un = await run(p2, D25);
    check('P16-F4', '하나라도 이상하면(1km 2분 20초 등) 자동 저장하지 않고 확인 창으로', w.length === 2 && w.some(x => !x.on) && !(un && un.logged), { w, un });
    const { page: p3 } = await open(app({ list: [], ...watch(N) }, { seed: { lifeRhythm365_sync_v1: '{"save":true}' } })); await settle(p3); await p3.evaluate(g => { Object.assign(window.__g, g); }, RUNS); await toLog(p3); await p3.fill('#runKmInput', '5'); await p3.evaluate(() => document.activeElement.blur()); await come(p3, '11:30'); const half = [await isOpen(p3), (await run(p3, D25))?.logged || false, await p3.inputValue('#runKmInput')]; await p3.evaluate(() => switchTab('today')); const n3 = await note13(p3); await p3.evaluate(() => { switchTab('workout'); onPickDate('2026-12-20'); onPickDate(TODAY_STR); switchTab('today'); ms3OpenApiModal(); }); const busy = await p3.evaluate(() => (window.LR_NATIVE.modals || []).some(id => document.getElementById(id)?.classList.contains('is-open'))); await come(p3, '14:40'); const m3 = [await isOpen(p3), (await run(p3, D25))?.logged || false];
    check('P16-F5', '적다 만 러닝 입력이 있거나 다른 창을 열어 둔 동안에는 저절로 저장하거나 창을 띄우지 않고 오늘 탭에서 알려 줌', half.join() === 'false,false,5' && /새 러닝 2개/.test(n3) && busy && m3.join() === 'false,false', { half, n3, busy, m3 });
    const { page: p4 } = await open(app(both)); await p4.waitForSelector('#p42Modal.is-open'); await save(p4); await come(p4, '11:20'); const no = [await isOpen(p4), await note13(p4)], c = await p4.evaluate(() => window.__g.calls.filter(c => c[0] === 'garminFile').length), ask = await p4.evaluate(() => JSON.parse(window.__g.calls.find(c => c[0] === 'garminList')[1])), t4 = await tap(p4);
    check('P16-F6', '이미 저장한 활동은 건너뜀(파일도 다시 받지 않음) · 저절로 볼 때는 최근 7일만 · 버튼을 눌러도 새 것이 없으면 최신이라고 알림', !no[0] && !no[1] && c === 0 && ask.start === '2026-12-19' && ask.end === D25 && /^이미 최신이에요 · 수면 6h 31m · 야간 HRV 62ms\(균형\)$/.test(t4), { no, c, ask, t4 });
  });

  const AIKEY = "localStorage.setItem('lifeRhythm365_gemini_key_v1', 'SECRET-KEY');", phoneAi = (g, o = {}) => { const a = app(g, o); return { ...a, ignore: NOW9.ignore, init: AIKEY + a.init }; };
  await scenario('P16-G', async open => {
    const { page } = await open(phoneAi(watch(month28(D25, (d, i) => (i === 27 ? { deep: 60, light: 200, rem: 70, bed: '23:05', wake: '04:52', score: 58, hrv: 52, high: 71, status: 'LOW', rhr: 53 } : i === 26 ? { hrv: 0 } : {}))))); await settle(page);
    const reply = b => { const p = b.generationConfig.responseSchema?.properties || {}; return p.springPct ? PROB_OK : p.stance ? { stance: 'EASE', headline: 'h', reasons: ['r'], proposals: [] } : p.score ? { score: 70, verdictBadge: 'b', tone: 'amber', summary: 's', loadAnalysis: 'l', recoveryProtocol: 'r', adjustments: [] } : p.habitGood ? { habitGood: 'g', habitIssue: 'i', habitTodayTip: 't', bookAnalysis: 'b', bookTodayTip: 'k' } : { summary: '요약', changes: [] }; };
    const asks = await fakeGoogle(page, (m, b) => ({ text: JSON.stringify(reply(b)) })), last = () => { const b = asks[asks.length - 1].body; return { sys: (b.systemInstruction || b.system_instruction).parts[0].text, data: JSON.parse(b.contents[0].parts[0].text) }; }, got = {}, run = async (name, f, n) => { await page.evaluate(f); for (let i = 0; i < 60 && asks.length < n; i++) await wait(page, 50); got[name] = last(); await wait(page, 60); };
    await run('judge', () => { p41RunJudge(); }, 1); await run('prob', () => { p41RunProbability(); }, 2); await run('coach', () => { onPickDate('2026-12-24'); switchTab('workout'); const r = ensureDayRecord('2026-12-24').run; Object.assign(r, { logged: true, type: 'MP', km: 10, durationSec: 2700 }); saveState(); renderAll(); ms3RequestGeminiCoaching(); }, 3); await run('brief', () => { onPickDate(TODAY_STR); v6RunDailyBriefing(true); }, 4); await run('plan', () => { p45Ask(); }, 5);
    const s = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.data.sleep || v.data.actualSleep || v.data.context?.sleep])), D = { date: D25, bed: '23:05', wake: '04:52', sleepMin: 330, score: 58, deepMin: 60, remMin: 70, awakeMin: 10, hrvAvgMs: 52, hrv5minHighMs: 71, hrvBaselineMs: '55~72', hrvStatus: '낮음', restingHr: 53 }, eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check('P16-G1', '강도 판단 · 달성 확률 · 인사이트에 어젯밤과 앞 7일의 수면 · 야간 HRV가 그대로 전달 (시각 · 단계 · 5분 최고 · 기준선 · 상태)', ['judge', 'prob', 'brief'].every(k => eq(s[k]?.today, D) && s[k].last7Days.length === 7 && s[k].last7Days[0].date === '2026-12-24' && s[k].last7Days[6].date === '2026-12-18' && s[k].average.sleepMin > 330 && s[k].nightsUnder6h === 1 && s[k].nights === 8), { judge: s.judge?.today, prob: !!s.prob, brief: !!s.brief, keys: Object.fromEntries(Object.entries(got).map(([k, v]) => [k, Object.keys(v.data)])) });
    check('P16-G2', '훈련 코칭은 고른 날 기준으로 그날 밤과 앞 7일 · 재지 못한 값은 0이 아니라 null', s.coach?.today?.date === '2026-12-24' && s.coach.today.hrvAvgMs === null && s.coach.today.hrvStatus === null && s.coach.today.sleepMin > 0 && s.coach.last7Days[0].date === '2026-12-23' && s.coach.last7Days.length === 7, s.coach);
    const w = s.plan; check('P16-G3', '계획 편집 제안에는 최근 4주의 실제 취침 · 기상 시각과 잔 시간을 평균과 요일별로', w && w.nights >= 27 && /^22:/.test(w.bed) && /^04:/.test(w.wake) && w.sleepMin > 300 && w.nightsUnder6h >= 1 && Object.keys(w.byWakeWeekday).length === 7 && w.byWakeWeekday['월'].nights >= 3, w);
    check('P16-G4', '다섯 요청 모두 지시문에 수면 자료의 뜻과 \'null이면 추측 금지\'가 있고, 키는 본문에 없음', ['judge', 'prob', 'coach', 'brief', 'plan'].every(k => /sleep|actualSleep/i.test(got[k].sys) && /null/.test(got[k].sys)) && !asks.some(a => /SECRET-KEY|GOOD-KEY|TOKEN-/.test(a.text)), Object.fromEntries(Object.entries(got).map(([k, v]) => [k, (v.sys.match(/[^.\n]*[sS]leep[^\n]{0,120}/) || [''])[0].slice(0, 160)])));
    const { page: p2 } = await open({ ...N45, ...KEY }); const a2 = await fakeGoogle(p2, (m, b) => ({ text: JSON.stringify(reply(b)) })); await p2.evaluate(() => { p41RunJudge(); }); for (let i = 0; i < 40 && !a2.length; i++) await wait(p2, 50); const none = JSON.parse(a2[0].body.contents[0].parts[0].text); check('P16-G5', '워치 기록이 없으면 sleep은 null로 보냄', 'sleep' in none && none.sleep === null, Object.keys(none));
    const { page: p3 } = await open(phoneAi({ ...watch(month28(D25)), slow: 1 }, { now: AT('05:03'), seedState: null })); await p3.waitForFunction(() => window.LR_SLEEP); const order = await p3.evaluate(async () => { const t = []; const f = window.LR_AI.generate; await LR_SLEEP.settled(); t.push(state.days[TODAY_STR]?.sleep.durationMin || 0); return t; }); check('P16-G6', '매일 자동 AI 분석은 그날 밤 기록을 받은 뒤에 시작 (기다리는 신호가 받은 뒤에 풀림)', order[0] === 391, order);
  });

  // Intervals.icu 활동 목록이 주는 모양
  const icu = (id, a, more = {}) => ({ id, start_date_local: a.at.slice(0, 19), type: 'Run', name: '아침 러닝', distance: sum(a.laps, 'm'), moving_time: sum(a.laps, 'sec'), elapsed_time: sum(a.laps, 'sec') + 30, average_heartrate: a.hr, max_heartrate: a.hr + 15, average_cadence: 90, source: 'GARMIN_CONNECT', ...more });
  await scenario('P16-H', async open => {
    const N = month28(D25), g = { ...watch(N), sleep: [], hrv: [], daily: [], acts: [icu('i555', EASY), icu('i777', FIT_INT), { id: 'i888', start_date_local: '2026-12-24T06:00:00', source: 'STRAVA', _note: 'STRAVA activities are not available via the API' }, icu('i999', { ...EASY, at: '2026-12-23T06:00:00+09:00' }, { type: 'Ride' })], files: { i555: zipOf('1', EASY), i777: zipOf('2', FIT_INT) } }, { page, o } = await open(app(g, { key: false, now: AT('05:30') })); await wait(page, 100);
    await page.evaluate(() => p50Open()); await page.click('#p50SheetBody button:has-text("Intervals.icu")'); const form = await T13(page, '#p50SheetBody'), say = async (k, who) => { await page.fill('#p50Key', k); await page.fill('#p50Who', who); await page.click('#p50Save'); await wait(page, 120); return T13(page, '#p50Msg'); }, m1 = await say('WRONG', ''), m2 = await say('IV-KEY', '12a'), m3 = await say('IV-KEY', 'i99999'), nothing = await page.evaluate(() => localStorage.getItem('lifeRhythm365_intervals_key_v1'));
    check('P16-H1', 'Intervals.icu 연결: 순서 안내와 한계 표시 · 틀린 키, 잘못 적은 번호, 남의 번호는 이유를 알려 주고 저장하지 않음', /받을 항목 중 활동 · 수면 · HRV · 안정시 심박을 켜세요/.test(form) && /기상 시각은 직접 적어야 해요/.test(form) && /Intervals\.icu가 이 키를 받지 않아요/.test(m1) && /번호/.test(m2) && /선수 번호가 맞는지/.test(m3) && nothing === null, { m1, m2, m3, nothing });
    await page.fill('#p50Key', ' IV-KEY '); await page.fill('#p50Who', ''); await page.click('#p50Save'); await page.waitForFunction(() => document.querySelectorAll('#lrCheck li').length >= 6 && !/중…/.test(document.getElementById('lrCheckBtn')?.textContent || '중…')); const list1 = await T13(page, '#lrCheck'), d = await dayOf(page), reqs = await page.evaluate(() => window.__g.calls.filter(c => c[0] === 'http').map(c => c[1])), w = N[27].well;
    check('P16-H2', '총 수면 · 점수 · 야간 HRV · 안정시 심박을 28일치 받고 HRV와 심박 칸을 채움 · 주지 않는 취침 · 기상 시각, 단계, 기준선은 빈칸이고 기상 시각도 비워 둠', d.sleep.source === 'intervals' && d.sleep.durationMin === w.sleepSecs / 60 && d.sleep.score === w.sleepScore && d.sleep.hrvAvg === Math.round(w.hrv) && d.sleep.rhr === w.restingHR && d.condition.hrv === d.sleep.hrvAvg && d.condition.rhr === d.sleep.rhr && d.wakeTime === '' && d.sleep.bedTime === '' && d.sleep.deepMin === 0 && d.sleep.hrvBaseline === null && d.sleep.hrvStatus === '' && await page.evaluate(() => Object.keys(state.days).length) === 28 && /수면 7일 중 7일/.test(list1) && /러닝 목록 최근 30일 2개/.test(list1) && /원본 파일 FIT · 8\.0km/.test(list1), { sleep: d.sleep, list1 });
    check('P16-H3', '요청은 정해진 주소로만, 키는 Basic 인증으로만 (주소에는 없음)', reqs.length >= 4 && reqs.every(r => /"url":"https:\/\/intervals\.icu\/api\/v1\/(athlete\/(0|i99999)|activity\/i555)\//.test(r)) && reqs.every(r => /"Authorization":"Basic /.test(r)) && !reqs.some(r => /IV-KEY/.test(r)) && (await calls(page, 'garminToken')) === 0, reqs.map(r => JSON.parse(r + (r.endsWith('}') ? '' : '"}')).url).slice(0, 8));
    await page.keyboard.press('Escape'); await page.evaluate(() => lrSyncNow()); await page.waitForSelector('#p42Modal.is-open'); const l = await list(page); await save(page); const r22 = await run(page, '2026-12-22'), r25 = await run(page, D25);
    check('P16-H4', '러닝: 원본 파일을 받아 같은 확인 창으로 (인터벌 본훈련까지) · 자전거와 Strava에서 온 빈 활동은 빠짐', l.length === 2 && r25.km === 8 && r22.km === 10 && r22.mainSet?.reps === 5 && r25.watch.src === 'FIT', { l, r22: r22.mainSet, src: r25.watch });
    const leak = await page.evaluate(async () => { saveState(); await saveChain; await LR_NATIVE.idle(); const ls = { ...localStorage }, key = ls.lifeRhythm365_intervals_key_v1; delete ls.lifeRhythm365_intervals_key_v1; const csv = CSV_EXTRA_COLUMNS.map(c => c.value(TODAY_STR, state.days[TODAY_STR])).join(); return [JSON.parse(key).key, ...[JSON.stringify(ls), (await kvGet('state')).json, (await buildJsonBackup()).json, document.documentElement.outerHTML, csv].map(s => /IV-KEY|SVYtS0VZ/.test(s))]; });
    check('P16-H5', 'Intervals.icu 키는 이 폰의 따로 둔 칸에만 있고 기록 · JSON 백업 · 자동 백업 · CSV · 화면에는 없음', leak[0] === 'IV-KEY' && !leak.slice(1).some(Boolean) && !o.requests.some(u => /intervals/.test(u)), leak);
    // 자동 동기화의 원본이 없는 활동 → 요약만, 소스 바꾸기, 끊기
    await give(page, N, { acts: [icu('i556', { ...EASY, at: '2026-12-24T18:10:00+09:00' })] }); await come(page, '09:00'); await page.waitForSelector('#p42Modal.is-open'); const brief = await T13(page, '#p42Modal'), l2 = await list(page); await page.keyboard.press('Escape');
    check('P16-H6', '원본 파일이 없는 활동은 거리 · 시간 · 심박만 가져와 확인 창에서 알림', l2.length === 1 && /8\.00km · 44:00/.test(l2[0].t) && /심박 138/.test(l2[0].t) && /요약|원본/.test(brief), { l2, brief: brief.slice(0, 400) });
    await give(page, month28(D25, (x, i) => (i === 27 ? { deep: 99, light: 200, rem: 99, hrv: 80, bed: '22:01', wake: '04:41' } : {}))); await page.evaluate(() => { localStorage.setItem('__key', '1'); p50Open(); }); await page.click('#p50SheetBody button:has-text("Garmin Connect")'); await wait(page, 400); const conn = await page.evaluate(() => [LR_P50.src().id, JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1')).source]), both = await dayOf(page); 
    await page.keyboard.press('Escape'); await page.evaluate(() => lrSyncNow()); await page.waitForFunction(() => !LR_SLEEP.syncing()); const after = await dayOf(page);
    check('P16-H7', "두 곳을 바꿔도 이미 받은 밤의 값은 그대로 두고 빈칸(취침 · 기상 시각, 단계, 기준선)만 채움 · 기상 시각도 이때 채워짐", conn[0] === 'garmin' && conn[1] === 'garmin' && after.sleep.durationMin === d.sleep.durationMin && after.sleep.hrvAvg === d.sleep.hrvAvg && after.sleep.bedTime === '22:01' && after.sleep.wakeTime === '04:41' && after.sleep.deepMin === 99 && after.sleep.hrvBaseline?.balancedLow === 55 && after.wakeTime === '04:41', { conn, src: both.sleep.source, after: after.sleep, wake: after.wakeTime });
    await page.evaluate(() => p50Open()); await page.click('#p50SheetBody button:has-text("Intervals.icu")'); await wait(page, 200); await page.click('#p50SheetBody >> text=연결 끊기'); await wait(page, 150); const cut = await page.evaluate(() => [localStorage.getItem('lifeRhythm365_intervals_key_v1'), Object.keys(state.days).length, state.days[TODAY_STR].sleep.durationMin > 0]);
    check('P16-H8', '연결 끊기: 키를 지우고 기록은 그대로', cut[0] === null && cut[1] >= 28 && cut[2], cut);
  });

  const tidy = (page, name, id) => page.evaluate(([name, id]) => { const m = document.getElementById(id); if (!m) return { name, miss: 1 }; const all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length && !e.closest('svg')); return { name, w: document.documentElement.scrollWidth, over: all.filter(e => e.getBoundingClientRect().right > innerWidth + 1).length, cut: all.filter(e => ['BUTTON', 'B', 'SPAN'].includes(e.tagName) && getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1).map(e => e.innerText.slice(0, 20)), small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: [...m.querySelectorAll('button, input, select')].filter(e => !(e.getAttribute('aria-label') || e.innerText?.trim() || e.labels?.[0]?.innerText.trim())).length }; }, [name, id]);
  const isTidy = o => !o.miss && o.w <= 320 && !o.over && !o.small && !o.no;
  await scenario('P16-I', async open => {
    const N = month28(D25), { page } = await open(app(watch(N), { now: AT('06:20') })); await settle(page); await page.evaluate(() => { onPickDate('2026-12-24'); switchTab('today'); p4SetAllOpen(true); }); const box = await T13(page, '#lrSleepBox'); await page.evaluate(() => { onPickDate('2026-11-20'); }); const old = await page.$('#lrSleepBox'); await page.evaluate(() => { onPickDate(TODAY_STR); p4SetAllOpen(false); }); const chip = await page.evaluate(() => { const c = document.getElementById('v6Sum-run'); return [c.textContent, c.scrollWidth <= c.clientWidth + 1, c.getClientRects().length]; });
    check('P16-I1', '컨디션 카드의 요약 상자: 총 수면 · 취침→기상 · 점수 · 깊은/REM 비중 · 야간 HRV · 상태와 내 기준 범위 · 기록 없는 날은 상자 없음 · 접힌 칩에도 요약', box === '😴 수면 6h 18m 22:11 → 04:46 점수 77 깊은 1h 16m(20%) · REM 1h 24m(22%) · 깸 10m 💓 야간 HRV 60ms 균형 내 기준 55~72ms · 7일 평균 61 · 5분 최고 88' && !old && chip[0] === '정기회복 · RHR 46\n수면 6h31m · HRV 62' && chip[1] && chip[2] === 1, { box, old: !!old, chip });
    await page.evaluate(() => { window.__g.http = { dailySleepSummariesByDate: { status: 200, data: [] } }; }); const spin = await page.evaluate(async () => { const b = document.getElementById('lrSyncBtn'), look = () => [b.textContent.trim(), b.querySelector('svg').classList.contains('animate-spin'), b.getAttribute('aria-disabled')], a = look(); const p = lrSyncNow(); const c = look(); await p; return { a, c, d: look(), t: document.getElementById('lrSyncText').textContent, near: !!b.closest('.flex-wrap').querySelector('#wakeTimeInput') }; });
    check('P16-I2', '기상 시각 옆 [워치 동기화]: 받는 동안 화살표가 돌고, 끝나면 마지막 시각', spin.a.join() === '워치 동기화,false,false' && spin.c.join() === '동기화 중…,true,true' && spin.d.join() === '워치 동기화,false,false' && /마지막 06:20/.test(spin.t) && spin.near, spin);
    await page.evaluate(() => { switchTab('workout'); p41Goto('trend'); }); await wait(page); const look = () => page.evaluate(() => { const f = id => { const s = document.getElementById(id); return s && { dots: s.querySelectorAll('circle').length, line: s.querySelectorAll('path, polyline').length, label: s.getAttribute('aria-label') }; }, wrap = document.getElementById('p41TrendWrap'), P = [...wrap.children].map(e => e.id); return { P, hrv: f('lrHrvSvg'), sleep: f('lrSleepSvg'), text: document.getElementById('lrPHrv').innerText.replace(/\s+/g, ' ') + '|' + document.getElementById('lrPSleep').innerText.replace(/\s+/g, ' ') }; });
    const w4 = await look(); await page.hover('#lrHrvSvg', { position: { x: 42, y: 60 } }); await wait(page, 40); const tip = await page.evaluate(() => document.getElementById('lrHrvSvg-read').textContent); await page.evaluate(() => { for (let i = 28; i < 140; i++) { const d = addDaysYmd(TODAY_STR, -i), r = ensureDayRecord(d); r.sleep = { ...r.sleep, durationMin: 400 + i % 30, score: 80, hrvAvg: 60 + i % 7, source: 'garmin' }; } saveState(); renderAll(); }); const cnt = {}; for (const [k, t] of [['56', '8주'], ['all', '전체'], ['28', '4주']]) { await page.click(`#p41TrendBody button:text-is("${t}")`); await wait(page, 60); const v = await look(); cnt[k] = [v.sleep.label.match(/점 (\d+)개/)?.[1], v.hrv.label.match(/점 (\d+)개/)?.[1]]; }
    check('P16-I3', "현황 분석의 '야간 수면 HRV'와 '수면 시간' 추세: 기존 추세선 아래 같은 모양으로 · 내 기준선(점선)과 4주 이동평균(진한 선) · 4주/8주/전체 필터 (12주가 넘으면 주 평균 점) · 짚으면 그날 값", w4.P.slice(-2).join() === 'lrPHrv,lrPSleep' && w4.P.length === 5 && /점 28개/.test(w4.hrv.label) && /진한 선 4주 이동평균 · 점선 내 기준 55~72ms/.test(w4.text) && /최근 12\/25 · 62ms 균형 · 5분 최고 88/.test(w4.text) && /최근 12\/25 · 6h 31m \(22:17~04:48\) · 점수 80/.test(w4.text) && /^11\/28 · 58ms 균형/.test(tip) && cnt['28'].join() === '28,28' && cnt['56'].join() === '56,56' && Number(cnt.all[0]) >= 20 && Number(cnt.all[0]) <= 22, { w4, cnt, tip });
    const tab = await page.evaluate(() => { document.querySelector('#p41TrendBody details').open = true; const r = [...document.querySelectorAll('#lrSleepTable tbody tr')]; return [r.length, r[0].innerText.replace(/\s+/g, ' ')]; }); await page.evaluate(() => { switchTab('monthly'); p4SetAllOpen(true); }); const month = await page.evaluate(() => ['statMonthlySleep', 'statMonthlyHrv'].map(id => document.getElementById(id).innerText.replace(/\s+/g, ' '))), back = await page.evaluate(() => { selectedMonth = '2025-01'; renderMonthlyTab(); return document.getElementById('statMonthlySleep').innerText.replace(/\s+/g, ' '); });
    const dec = N.filter(n => n.sleep.calendarDate >= '2026-12'), mean = f => dec.reduce((a, n) => a + f(n), 0) / dec.length, wantS = Math.round(mean(n => n.sleep.sleepTimeSeconds / 60)), want = [`${Math.floor(wantS / 60)}h ${wantS % 60}m (${Math.round(mean(n => n.sleep.sleepScores.overall.value))}점) ${dec.length}일`, `${Math.round(mean(n => n.hrv.lastNightAvg))}ms ${dec.length}일`];
    check('P16-I4', '표로 보기와 월간 리포트: 월평균 수면 시간(점수) · 야간 HRV와 날 수 · 기록 없는 달은 기록 없음', tab[0] === 28 && tab[1] === '12/25 6h 31m 80 62ms 균형' && month.join() === want.join() && /기록 없음/.test(back), { tab, month, want, back });
    const heads = 'CSV'; await page.evaluate(() => { window.__g.shared.length = 0; exportExcelResultCSV(); }); await page.waitForFunction(() => window.__g.shared.length > 0); const csv = await page.evaluate(() => window.__g.shared[0].text), rows = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean), cells = l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(x => x.replace(/,$/, '').replace(/^"|"$/g, '')).slice(0, l.endsWith(',') ? undefined : -1), h = cells(rows[0]), row = cells(rows.find(r => r.includes('2026-12-25')));
    check('P16-I5', `${heads} 수면 7열 추가 (뒤에는 5.6의 열 3개) · 기존 열 순서는 그대로`, h.slice(-10, -3).join() === '취침시각,총수면(분),깊은수면(분),REM수면(분),수면점수,수면HRV평균(ms),HRV상태' && row.length === h.length && row.slice(-10, -3).join() === '22:17,391,82,88,80,62,균형', { h: h.slice(-9), row: row.slice(-9), n: [row.length, h.length] });
    const { page: p2 } = await open(app({ ...watch(month28(D25, (d, i) => (i === 27 ? { deep: 75, light: 190, rem: 80, status: 'UNBALANCED', hrv: 52, score: 57, rhr: 54 } : {}))), list: [item('20000000003', EASY)], files: RUNS.files }, { now: AT('06:20'), device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } })); await p2.setViewportSize({ width: 320, height: 640 }); await p2.waitForSelector('#p42Modal.is-open'); await p2.keyboard.press('Escape'); await p2.evaluate(() => { switchTab('today'); p4SetAllOpen(true); ms3SetCondition('hrv', '70'); renderAll(); }); const out = [];
    for (const dark of [false, true]) { await p2.evaluate(on => { document.documentElement.classList.toggle('dark', on); switchTab('today'); p4SetAllOpen(true); }, dark); out.push(await tidy(p2, '동기화 줄', 'lrSyncRow'), await tidy(p2, '요약 상자', 'lrSleepBox'), await tidy(p2, '요약 칩', 'v6Acc-run')); await p2.evaluate(() => { switchTab('workout'); p41Goto('trend'); document.querySelector('#p41TrendBody details').open = true; }); await wait(p2, 80); out.push(await tidy(p2, '추세', 'p41TrendBody')); await p2.evaluate(() => { switchTab('monthly'); }); out.push(await tidy(p2, '월간', 'tab-monthly')); await p2.evaluate(() => { p50Open(); return lrInspect(); }); out.push(await tidy(p2, '설정 창', 'p50Sheet')); await p2.click('#p50SheetBody button:has-text("Intervals.icu")'); await wait(p2, 60); out.push(await tidy(p2, 'Intervals 키', 'p50Sheet')); await p2.keyboard.press('Escape'); }
    check('P16-I6', '320px 화면(밝게 · 어둡게): 새 화면 일곱 곳 모두 넘침 없음 · 11px 미만 없음 · 모든 칸과 버튼에 이름', out.length === 14 && out.every(isTidy), out.filter(o => !isTidy(o)).concat(out.slice(0, 2)));
  });

  await scenario('P16-J', async open => {
    const N = month28(D25), quiet = async (http, t = AT('05:05')) => { const { page } = await open(app({ ...watch(N), http }, { now: t })); await page.waitForFunction(() => window.LR_SLEEP && JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1') || '{}').tried > 0 && !LR_SLEEP.syncing(), null, { timeout: 20000 }); return page; }, cfg = page => page.evaluate(() => JSON.parse(localStorage.getItem('lifeRhythm365_sync_v1')));
    const [a, b, c, d] = await Promise.all([
      (async () => { const page = await quiet({ 'personal.connectapi': { code: 'UnknownHostException', message: 'Unable to resolve host' } }), s = [await page.evaluate(() => document.getElementById('toastContainer').classList.contains('hidden')), Object.keys(await page.evaluate(() => state.days)).length, (await cfg(page)).ok, await note13(page)], t = await tap(page); await page.evaluate(() => { delete window.__g.http; }); const n = await come(page, '05:16'); return { s, t, n, days: await page.evaluate(() => Object.keys(state.days).length) }; })(),
      (async () => { const page = await quiet({ '/hrv-service/': { status: 403, data: { message: 'Forbidden' } } }), x = await dayOf(page), s = [await toast(page), (await cfg(page)).full.join(), x.sleep.durationMin, x.sleep.hrvAvg, x.sleep.rhr], n1 = await come(page, '05:20'), t = await tap(page); return { s, n1, t }; })(),
      (async () => { const page = await quiet({ dailySleepSummariesByDate: [{ status: 500 }, { status: 500 }, { status: 200, data: N.map(n => n.sleep) }] }), x = await dayOf(page), s = [(x.sleep.durationMin), x.sleep.hrvAvg, (await cfg(page)).full.join(), (await cfg(page)).ok], n = await come(page, '05:16'), y = await dayOf(page); return { s, n, after: y.sleep.durationMin, full: (await cfg(page)).full.join() }; })(),
      (async () => { const page = await quiet({ dailySleepSummariesByDate: [{ status: 429, data: { limit: 100, retryInSeconds: 1 } }, { status: 200, data: N.map(n => n.sleep) }], '/hrv-service/': [{ code: 'SocketTimeoutException', message: 'timeout' }, { status: 200, data: { hrvSummaries: N.map(n => n.hrv) } }] }), x = await dayOf(page); return { sleep: x.sleep.durationMin, hrv: x.sleep.hrvAvg }; })()
    ]);
    check('P16-J1', '인터넷이 안 되면: 저절로 받을 때는 아무 말 없이 넘어가고, 버튼을 눌렀을 때만 이유를 알림 · 10분 뒤 다시 열면 받음', a.s[0] === true && a.s[1] <= 1 && a.s[2] === 0 && !a.s[3] && /인터넷에 연결되지 않았어요/.test(a.t) && a.n === 3 && a.days === 28, a);
    check('P16-J2', '한 항목만 막혀도(403) 나머지는 받음 · 저절로 받을 때는 그 이유를 띄우지 않고 버튼을 누르면 알림', b.s[2] > 0 && b.s[3] === 0 && b.s[4] > 0 && /^⌚ 수면 6h 31m 자동 반영/.test(b.s[0]) && b.s[1] === 'garmin' && /볼 수 없어요|야간 HRV 403/.test(b.t), b);
    check('P16-J3', '서버 오류(500)는 한 번 더 해 보고, 그래도 안 되면 다음에 열 때 28일을 다시 채움', c.s[0] === 0 && c.s[1] === 62 && c.s[2] === '' && c.s[3] === 0 && c.n === 3 && c.after === 391 && c.full === 'garmin', c);
    check('P16-J4', "'잠시 쉬어 달라'(429)와 끊긴 연결은 잠깐 기다렸다 한 번 더 해서 받음", d.sleep === 391 && d.hrv === 62, d);
    const [e, f, h] = await Promise.all([
      (async () => { const page = await quiet({ dailySleepSummariesByDate: [{ status: 401, data: '' }, { status: 200, data: N.map(n => n.sleep) }] }), k = await page.evaluate(() => window.__g.calls.filter(c => c[0] === 'garminToken').map(c => JSON.parse(c[1]).fresh)); return { k, sleep: (await dayOf(page)).sleep.durationMin }; })(),
      (async () => { const page = await quiet({ 'personal.connectapi': { status: 401, data: '' } }), n = await note13(page), row = await T13(page, '#lrSyncRow'), days = await page.evaluate(() => Object.keys(state.days).length), later = await come(page, '05:30'), t = await page.evaluate(() => { document.getElementById('lrSyncBtn').click(); return document.getElementById('p50Sheet')?.classList.contains('is-open'); }); const back = await page.evaluate(async () => { delete window.__g.http; await lrInspect(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return [document.getElementById('lrSyncRow').innerText.replace(/\s+/g, ' '), !!document.getElementById('p50New')]; }); return { n, row, days, later, t, back, sync: await tap(page) }; })(),
      (async () => { const page = await quiet({ dailySleepSummariesByDate: { status: 200, data: { message: 'moved' } }, '/hrv-service/': { status: 200, data: '<html>점검 중</html>' }, 'usersummary-service': { status: 200, data: [{ day: '2026-12-25', bpm: 47 }] } }), days = await page.evaluate(() => Object.keys(state.days).length); await page.evaluate(() => { p50Open(); return lrInspect(); }); return { days, list: await T13(page, '#lrCheck'), t: await toast(page) }; })()
    ]);
    check('P16-J5', '하루짜리 토큰이 먼저 끝나면(401) 새로 받아 한 번만 다시 함', e.k.join() === 'false,true,false,false' && e.sleep === 391, e);
    check('P16-J6', "키 자체가 거절되면 오늘 탭에 '연결이 끊겼어요'와 새 키 넣기를 보이고, 자주 묻지 않음", /연결이 끊겼어요/.test(f.n) && /키 확인 필요/.test(f.row) && f.later === 0 && f.t === true, f);
    check('P16-J8', "거절됐던 키가 다시 통하면 '연결 확인'만 해도 안내가 사라지고, 버튼이 바로 동기화함", /워치 동기화/.test(f.back[0]) && f.back[1] === false && /^⌚ 수면 6h 31m/.test(f.sync), { back: f.back, sync: f.sync });
    check('P16-J7', '응답 모양이 달라져도 기록을 건드리지 않고, 스키마 점검이 항목마다 무엇이 다른지(받은 칸 이름까지) 보여 줌', h.days <= 1 && /수면 Garmin 응답이 예상과 달라요/.test(h.list) && /야간 HRV Garmin 응답이 예상과 달라요[^!]*형식/.test(h.list) && /안정시 심박 읽을 값이 없음 · 받은 칸: day, bpm/.test(h.list), h);
  });

  await scenario('P16-K', async open => {
    const N = month28(D25), slow = page => page.evaluate(() => { const C = window.Capacitor.Plugins.CapacitorHttp, f = C.request; C.request = async o => { await new Promise(r => { window.__go = r; }); C.request = f; return f(o); }; });
    const { page } = await open(app(watch(N.slice(0, 27)), { now: AT('05:05') })); await settle(page); await page.evaluate(() => { switchTab('today'); p4SetAllOpen(true); }); await give(page, N); await slow(page); await page.clock.setFixedTime(new Date(AT('05:20'))); await page.evaluate(() => window.__g.ev.appStateChange({ isActive: true })); await page.waitForFunction(() => LR_SLEEP.syncing() && window.__go); await page.focus('#ms3CondRhr'); await page.keyboard.type('51'); await page.evaluate(() => window.__go()); await page.waitForFunction(() => !LR_SLEEP.syncing()); await wait(page, 80);
    const mid = await page.evaluate(() => [document.activeElement.id, document.activeElement.value, state.days[TODAY_STR].sleep.durationMin, !!document.getElementById('lrSleepBox')]); await page.evaluate(() => document.activeElement.blur()); await wait(page, 200); const end = await page.evaluate(() => [state.days[TODAY_STR].condition.rhr, state.days[TODAY_STR].condition.hrv, !!document.getElementById('lrSleepBox'), document.getElementById('ms3CondRhr').value]);
    check('P16-K1', '칸에 적는 중에 기록이 도착해도 적던 글과 커서가 그대로이고, 적은 값이 남으며, 다 적은 뒤에 화면을 새로 그림', mid.join() === 'ms3CondRhr,51,391,false' && end.join() === '51,62,true,51', { mid, end });
    await give(page, [...N, night('2026-12-26', { bed: '21:40', wake: '05:31', hrv: 70, rhr: 45 })]); const n = await come(page, '2026-12-26T06:10:00+09:00'), nx = await dayOf(page, '2026-12-26'), t = await page.evaluate(() => [TODAY_STR, selectedDate, document.getElementById('wakeTimeInput').value]);
    check('P16-K2', '밤새 켜 둔 앱을 다음 날 아침에 열면 날짜가 넘어가고 새 밤의 기록을 받음', n === 3 && t.join() === '2026-12-26,2026-12-26,05:31' && nx.sleep.hrvAvg === 70 && nx.condition.rhr === 45, { n, t });
    const back = await page.evaluate(async () => { const s = JSON.parse((await buildJsonBackup()).json); Object.values(s.days).forEach(d => { delete d.sleep; }); return JSON.stringify(s); }); await importFile(page, 'SWing_Backup_2026-12-20.json', back); await wait(page, 100); const empty = await page.evaluate(() => Object.values(state.days).filter(d => d.sleep.durationMin).length); await come(page, '2026-12-26T09:30:00+09:00'); const first = await page.evaluate(() => JSON.parse(window.__g.calls.find(c => c[0] === 'http')?.[1] || '{}').url || ''), full = await page.evaluate(() => Object.values(state.days).filter(d => d.sleep.durationMin).length);
    check('P16-K3', '예전 백업을 불러와 수면 기록이 비면 다음 동기화가 28일을 다시 채움', empty === 0 && /startDate=2026-11-29&endDate=2026-12-26/.test(first) && full === 28, { empty, first, full });
    const { page: p2 } = await open(app(watch(N))); await settle(p2); await p2.evaluate(() => { [['2026-12-24', 0], ['2026-12-23', 51]].forEach(([d, vo2]) => Object.assign(ensureDayRecord(d).run, { logged: true, type: 'Easy', km: 8, vo2 })); saveState(); }); await come(p2, '11:30'); const v = await p2.evaluate(() => [state.days['2026-12-24'].run.vo2, state.days['2026-12-23'].run.vo2, state.days['2026-12-22'].run.vo2, window.__g.calls.filter(c => c[0] === 'http' && /maxmet/.test(c[1])).length]); await come(p2, '14:40'); const v2 = await p2.evaluate(() => window.__g.calls.filter(c => c[0] === 'http' && /maxmet/.test(c[1])).length);
    check('P16-K4', 'VO₂max는 뛴 기록이 있는데 값이 빈 날에만 채움 · 채울 날이 없으면 묻지 않음', v.join() === '48.2,51,0,1' && v2 === 0, { v, v2 });
    const two = await Promise.all([1, 2].map(() => page.evaluate(() => { window.__g.calls.length = 0; const a = lrSyncNow(), b = lrSyncNow(); return a === b; }))); await page.waitForFunction(() => !LR_SLEEP.syncing()); const off = await page.evaluate(async () => { const p = lrSyncNow(); window.p50Cut ? 0 : 0; LR_SLEEP.forgot(); const s = LR_SLEEP.syncing(); await p; return s; });
    check('P16-K5', '버튼을 여러 번 눌러도 한 번만 받음 · 받는 중에 연결이 바뀌면 받던 것은 버림', two.every(Boolean) && off === false, { two, off });
  });
  /* P16-END */

  // ===== P17. SWing 5.3: 폰 달력(읽기) — 러닝과 겹치는 일정 알림 · 다른 날로 옮기기 · AI에는 바쁜 시간만 · 목요일 러닝 칸 =====
  // 2026-12-25(금)부터: 토 LSD 16km 07:00~08:30 · 일 이지 8km 06:20~07:10 · 화 트랙 11km 17:45~18:45 · 수 이지 8km 17:45~18:35 · 목 역치 12km 17:45~18:45 · 월 · 금은 휴식
  {
  const [SAT, SUN, MON, TUE, WED, THU, FRI] = Array.from({ length: 7 }, (_, i) => dayAdd('2026-12-26', i)), T17 = (d, hm) => Date.parse(`${d}T${hm}:00+09:00`);
  const calOf = (id, title, account, o = {}) => ({ id, title, internalTitle: title, accountName: account, ownerAccount: account, color: '#2563EB', visible: true, ...o });
  const CALS = [calOf('1', '회사 일정', 'SECRET@company.example'), calOf('2', '내 캘린더', 'SECRET@home.example'), calOf('3', '대한민국 공휴일', 'SECRET@home.example', { ownerAccount: 'ko.south_korea#holiday@group.v.calendar.google.com' }), calOf('4', '기념할 날', 'SECRET@home.example', { ownerAccount: 'addressbook#contacts@group.v.calendar.google.com' }), calOf('5', '숨긴 달력', 'SECRET@home.example', { visible: false })];
  const ev = (id, d, a, b, title, o = {}) => ({ id, masterId: id, title, calendarId: '1', location: 'SECRET-PLACE', description: 'SECRET-NOTE', organizer: 'SECRET-BOSS', attendees: [{ email: 'SECRET-MAIL', status: null }], startDate: T17(d, a), endDate: T17(d, b), isAllDay: false, availability: 0, status: 'tentative', isPartOfSeries: false, ...o });
  const allDay = (id, a, b, title, o = {}) => ev(id, a, '00:00', '00:00', title, { startDate: Date.parse(`${a}T00:00:00Z`), endDate: Date.parse(`${dayAdd(b, 1)}T00:00:00Z`), isAllDay: true, ...o }), weekly = (id, d, a, b, title, o = {}) => ev(id, d, a, b, title, { isPartOfSeries: true, masterId: '900', ...o });
  const DINNER = ev('10', WED, '18:00', '20:00', 'SECRET 송년 회식'), CFG17 = 'lifeRhythm365_calendar_v1';
  const fresh17 = (events = [], g = {}, o = {}) => app({ cals: CALS, events, ...g }, { key: false, ...o });                 // 연동 전
  const phone17 = (events = [], g = {}, o = {}) => { const a = fresh17(events, g, o); return { ...a, ignore: NOW9.ignore, init: `${o.ai ? AIKEY : ''}if (!localStorage.getItem('__cal')) { localStorage.setItem('__cal', 'granted'); localStorage.setItem('${CFG17}', '{"on":true}'); }${a.init}` }; };      // 이미 연동한 폰
  const read17 = page => page.waitForFunction(() => window.LR_CAL && LR_CAL.look()), look17 = page => page.evaluate(() => LR_CAL.look()), brief17 = page => page.evaluate(() => (LR_CAL.look() || []).map(c => `${c.d.slice(5)} ${c.how.join('+')}`).join(' / ')), bar17 = (page, tab = 'today') => T13(page, `#lrCal-${tab}`), cfg17 = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), CFG17);
  const give17 = (page, g) => page.evaluate(async g => { Object.assign(window.__g, g); await LR_CAL.load(); }, g), counts17 = page => page.evaluate(() => window.__g.calls.filter(c => c[0] === 'listEventsInRange').length), goCard = async page => { await page.evaluate(() => { switchTab('timetable'); p4SetOpen('cal', true); }); await wait(page, 60); }, card17 = page => T13(page, '#v6Acc-cal');

  await scenario('P17-A', async open => {
    const { page: w } = await open({ ...N45, ...KEY }), asks = await fakeGoogle(w, () => ({ text: JSON.stringify({ stance: 'MAINTAIN', headline: 'h', reasons: ['r'], proposals: [] }) })); await w.evaluate(() => { switchTab('timetable'); p41RunJudge(); }); for (let i = 0; i < 60 && !asks.length; i++) await wait(w, 50);
    const web = await w.evaluate(() => [typeof window.LR_CAL, !!document.getElementById('v6Acc-cal'), !!document.querySelector('[id^="lrCal"]'), !!document.getElementById('lr365-phone-calendar')]), sent = asks[0] ? asks[0].text : ''; await w.evaluate(() => { switchTab('workout'); }); const label = await w.evaluate(() => document.getElementById('p41AutoChk').closest('label').innerText);
    check('P17-A1', '웹에서는 그대로: 달력 칸도 배너도 없고, Gemini에 보내는 내용과 안내 문구도 5.2와 같음', web.join() === 'undefined,false,false,true' && !/phoneCalendar|폰 달력/.test(sent) && /upcoming7Days/.test(sent) && !/바쁜 시간/.test(label), { web, label });
    const { page } = await open(fresh17([DINNER])); await wait(page, 250); const quiet = await page.evaluate(() => window.__g.calls.filter(c => /alend|Permission\b|listEvents/.test(c[0])).map(c => c[0])), bars = [await bar17(page)]; await goCard(page); const off = await card17(page);
    check('P17-A2', '켜기 전: 권한을 묻지도, 달력을 읽지도 않음 · 설정 칸에는 무엇을 읽고 무엇을 남기지 않는지 안내', quiet.length === 0 && !bars[0] && /폰 달력 연동 꺼짐/.test(off) && /읽기만 해요/.test(off) && /기록 · 백업에 남기지 않고, AI 강도 판단에는 겹치는 날의 바쁜 시간과 시간표의 근무 시간만/.test(off) && !/SECRET/.test(off), { quiet, off });
    await clearToast(page); await page.click('#lrCalOnBtn'); await read17(page); const t = await waitToast(page), on = await card17(page), arg = await page.evaluate(() => JSON.parse(window.__g.calls.find(c => c[0] === 'listEventsInRange')[1])), asked = await page.evaluate(() => window.__g.calAsked), rq = await page.evaluate(() => window.__g.calls.find(c => c[0] === 'requestPermission')[1]);
    check('P17-A3', '켤 때 처음으로 읽기 권한만 물음 → 보이는 달력만 저절로 고르고 공휴일 · 생일 · 숨긴 달력은 뺌 → 오늘 0시부터 7일 뒤 끝까지 읽음(종일 일정의 UTC 날짜 포함)', asked === 1 && rq === '{"scope":"readCalendar"}' && /1일 있어요/.test(t) && arg.calendarIds.join() === '1,2' && arg.from === T17('2026-12-25', '00:00') && arg.to === Date.parse('2027-01-02T00:00:00Z') && /겹침 1일/.test(on) && /러닝 5번 중 1번이 겹쳐요/.test(on), { asked, rq, t, arg, on });
    await page.reload(); await ready(page); await read17(page); const again = await page.evaluate(() => [window.__g.calAsked, window.__g.calls.filter(c => c[0] === 'listEventsInRange').length]), bar = await bar17(page);
    check('P17-A4', '앱을 다시 열면 묻지 않고 저절로 읽어 배너를 보여 줌', again.join() === '0,1' && /12\/30\(수\) 18:00~20:00/.test(bar), { again, bar });
    await goCard(page); await page.click('#lrCalOffBtn'); await wait(page, 60); const gone = [await bar17(page, 'timetable'), /꺼짐/.test(await card17(page))], n = await counts17(page); await page.clock.setFixedTime(new Date('2026-12-25T09:00:00+09:00')); await page.evaluate(() => window.__g.ev.appStateChange({ isActive: true })); await wait(page, 400); const n2 = await counts17(page); await page.reload(); await ready(page); await wait(page, 200);
    check('P17-A5', '끄면 배너가 사라지고, 돌아오거나 다시 열어도 읽지 않음', !gone[0] && gone[1] && n === n2 && await counts17(page) === 0 && !(await bar17(page)), { gone, n, n2 });
  });

  await scenario('P17-B', async open => {
    const { page } = await open(fresh17([DINNER], { calAnswer: 'prompt-with-rationale' })); await goCard(page); await clearToast(page); await page.click('#lrCalOnBtn'); const t1 = await waitToast(page), c1 = [await cfg17(page), await card17(page), await counts17(page)];
    check('P17-B1', '권한을 거절하면 켜지지 않고 이유를 알림 · 다시 누르면 또 물을 수 있음', /캘린더 권한이 없어/.test(t1) && !c1[0]?.on && /꺼짐/.test(c1[1]) && !/앱 설정 열기/.test(c1[1]) && c1[2] === 0, { t1, c1 });
    await page.evaluate(() => { window.__g.calAnswer = 'denied'; }); await page.click('#lrCalOnBtn'); await page.waitForSelector('#lrCalSet'); const c2 = await card17(page); await page.click('#lrCalSet'); const opened = await page.evaluate(() => window.__g.calls.filter(c => c[0] === 'openSettings').length), back = async ok => { await page.evaluate(ok => { if (ok) localStorage.setItem('__cal', 'granted'); window.__g.ev.appStateChange({ isActive: true }); }, ok); await wait(page, 420); };
    await back(false); const still = await cfg17(page); await page.click('#lrCalSet'); await back(true); await read17(page); const c3 = [await cfg17(page), await card17(page)];
    check('P17-B2', '두 번 거절하면 안드로이드가 더 묻지 않으므로 앱 설정으로 데려감 · 허용하고 돌아오면 저절로 연결됨', /권한 → 캘린더/.test(c2) && opened === 1 && !still?.on && c3[0].on && /겹침 1일/.test(c3[1]), { c2, opened, still, c3 });
    await page.evaluate(() => { localStorage.setItem('__cal', 'prompt'); }); await page.reload(); await ready(page); await wait(page, 200); await page.evaluate(() => { window.__g.calAnswer = 'granted'; }); await goCard(page); const c4 = await card17(page), bar = await bar17(page, 'timetable'); await page.click('#lrCalOnBtn'); await read17(page); const c5 = await card17(page);
    check('P17-B3', '켠 뒤 폰 설정에서 권한을 끄면 배너 없이 "권한 필요"로 보이고, 다시 허용하면 이어짐', /권한 필요/.test(c4) && /권한이 꺼져 있어/.test(c4) && !bar && /겹침 1일/.test(c5), { c4, bar, c5 });
    const box = id => `#v6Acc-cal input[data-cal="${id}"]`, ticks = () => page.$$eval('#v6Acc-cal input[data-cal]', l => l.map(x => x.dataset.cal + (x.checked ? 'O' : '-')).join(' ')), ids = () => page.evaluate(() => JSON.parse(window.__g.calls.filter(c => c[0] === 'listEventsInRange').pop()[1]).calendarIds.join()), picks = [await ticks()];
    await page.click(box(1)); await page.waitForFunction(() => !LR_CAL.look()?.length); picks.push(await ticks(), await ids(), await card17(page)); await page.click(box(5)); await wait(page, 120); picks.push(await ids()); await page.reload(); await ready(page); await read17(page); picks.push(await ids());
    check('P17-B4', '읽을 달력을 여러 개 고르고 뺄 수 있음 → 바로 다시 읽고, 다시 열어도 그대로', picks[0] === '1O 2O 3- 4- 5-' && picks[1] === '1- 2O 3- 4- 5-' && picks[2] === '2' && /겹침 없음/.test(picks[3]) && picks[4] === '2,5' && picks[5] === '2,5', picks);
    await page.evaluate(() => { window.__g.cals = window.__g.cals.filter(c => c.id !== '5'); }); await give17(page, { events: [{ ...DINNER, calendarId: '2' }] }); await goCard(page); const lost = [await card17(page), await ids(), await brief17(page)]; await page.click(box(2)); await wait(page, 120); const none = await card17(page), before = await counts17(page); await give17(page, {});
    check('P17-B5', '고른 달력이 폰에서 없어져도 나머지는 계속 읽고 다시 고르라고 안내 · 하나도 안 고르면 읽지 않고 안내', /고른 달력 1개가 폰에서 없어졌어요/.test(lost[0]) && lost[1] === '2' && lost[2] === '12-30 over' && /달력 고르기/.test(none) && await counts17(page) === before, { lost, none });
    await page.click(box(2)); await wait(page, 120); const kept = await cfg17(page); await give17(page, { cals: [] }); const empty = await card17(page); check('P17-B6', '새로 고르면 없어진 달력은 설정에서 지워짐 · 폰에 달력이 하나도 없으면 계정부터 연결하라고 안내', kept.ids.join() === '2' && /폰에 달력이 없어요/.test(empty), { kept, empty });
  });

  await scenario('P17-C', async open => {
    const { page } = await open(phone17()); await read17(page); const how = async (e, g = {}) => { await give17(page, { events: [].concat(e), declined: [], ...g }); return brief17(page); };
    const rows = [
      ['회식은 겹침', ev('1', WED, '18:00', '20:00', '팀 회식'), '12-30 over'], ['이름과 상관없이 바쁜 일정이면 겹침', ev('1', WED, '18:30', '19:30', 'Zoom'), '12-30 over'], ['러닝 시작 전에 끝나면 괜찮음', ev('1', WED, '16:00', '17:45', '회의'), ''],
      ['10분까지 늦어지는 것은 봐줌', ev('1', WED, '16:00', '17:55', '회의'), ''], ['11분이면 겹침', ev('1', WED, '16:00', '17:56', '회의'), '12-30 over'], ['끝나고 15분 안에 시작하면 빠듯함', ev('1', WED, '18:49', '19:30', '회의'), '12-30 near'], ['15분 뒤면 괜찮음', ev('1', WED, '18:50', '19:30', '회의'), ''],
      ['약속 · 저녁은 1시간까지 넉넉히', ev('1', WED, '19:34', '21:00', '저녁 약속'), '12-30 near'], ['1시간 뒤면 괜찮음', ev('1', WED, '19:35', '21:00', '저녁 약속'), ''], ['가족 저녁은 시간표에도 있으니 넉넉히 보지 않음', ev('1', WED, '19:00', '20:00', '가족 저녁'), ''],
      ['출장은 끝나고 1시간까지', ev('1', WED, '09:00', '17:00', '대전 출장'), '12-30 near'], ['출장이 일찍 끝나면 괜찮음', ev('1', WED, '09:00', '16:45', '대전 출장'), ''], ['끝 시각이 없는 약속도 1시간은 봄', ev('1', WED, '18:20', '18:20', '저녁 약속'), '12-30 over'], ['끝 시각이 없는 보통 일정은 알림일 뿐', ev('1', WED, '18:20', '18:20', '약 먹기'), ''],
      ['한가함으로 적은 일정은 뺌', ev('1', WED, '18:00', '19:00', '집중 시간', { availability: 1 }), ''], ['한가함이어도 회식은 봄', ev('1', WED, '18:00', '20:00', '부서 회식', { availability: 1 }), '12-30 over'], ['미정도 봄', ev('1', WED, '18:00', '19:00', '리뷰', { availability: 2 }), '12-30 over'],
      ['내가 적어 둔 러닝은 겹침이 아님', ev('1', WED, '17:45', '18:35', '저녁 러닝 8km'), ''], ['영어로 적은 러닝도', ev('1', WED, '17:45', '18:35', 'Easy run with crew'), ''], ['run이 들어간 다른 낱말은 러닝이 아님', ev('1', WED, '17:45', '18:35', 'Runway 점검 회의'), '12-30 over'], ['휴가 · 연차는 쉬는 날이라 겹침이 아님', ev('1', WED, '14:00', '18:30', '반차'), ''],
      ['취소된 일정은 뺌', ev('1', WED, '18:00', '20:00', '팀 회식', { status: 'canceled' }), ''], ['종일 출장은 걸친 날의 러닝 모두', allDay('1', TUE, THU, '부산 출장'), '12-29 day / 12-30 day / 12-31 day'], ['종일 일정은 한국 날짜로 하루만', allDay('1', WED, WED, '워크샵'), '12-30 day'], ['종일 회식 표시도 봄', allDay('1', THU, THU, '송년회'), '12-31 day'],
      ['이름만 적힌 종일 일정은 뺌', allDay('1', WED, WED, '분리수거'), ''], ['종일 연차 · 기념일도 뺌', [allDay('1', WED, WED, '연차'), allDay('2', THU, THU, '결혼기념일')], ''], ['며칠에 걸친 시각 있는 일정', ev('1', MON, '09:00', '18:00', '전시회 부스', { endDate: T17(WED, '18:00') }), '12-29 over / 12-30 over'],
      ['토요일 아침 장거리', ev('1', SAT, '08:00', '09:00', '병원'), '12-26 over'], ['장거리 뒤 씻을 시간', ev('1', SAT, '08:44', '10:00', '병원'), '12-26 near'], ['일요일 아침', ev('1', SUN, '07:00', '08:00', '예배'), '12-27 over'], ['회복일은 겹칠 러닝이 없음', [ev('1', MON, '18:00', '20:00', '회식'), ev('2', FRI, '18:00', '20:00', '회식')], ''], ['8일 뒤는 아직 보지 않음', ev('1', dayAdd(FRI, 1), '07:30', '09:00', '병원'), ''],
      ['두 달력에 같이 들어온 회의는 하나로', [ev('1', WED, '18:00', '19:00', '주간 회의'), ev('2', WED, '18:00', '19:00', '주간 회의', { calendarId: '2' })], '12-30 over'], ['같은 날 여러 건은 겹치는 것부터', [ev('1', WED, '18:45', '19:30', '보고'), ev('2', WED, '18:00', '18:30', '회의')], '12-30 over+near']
    ], bad = []; for (const [why, e, want] of rows) { const got = await how(e); if (got !== want) bad.push([why, got, want]); }
    check('P17-C1', `겹침 규칙 ${rows.length}가지: 시각 경계 · 키워드 여유 · 한가함 · 러닝 자체 · 휴가 · 취소 · 종일/UTC · 주말 아침 · 중복`, !bad.length, bad);
    const key = `1@${T17(WED, '18:00')}`, no = [await how(ev('1', WED, '18:00', '20:00', '팀 회식'), { declined: [key] }), await how([ev('1', WED, '18:00', '20:00', '팀 회식'), ev('2', WED, '18:30', '19:00', '1:1')], { declined: [key] })], ask = await page.evaluate(() => JSON.parse(window.__g.calls.filter(c => c[0] === 'calendarDeclined').pop()[1]));
    check('P17-C2', '내가 거절한 일정은 뺌 (플러그인이 알려 주지 않아 폰에 따로 물음)', no[0] === '' && no[1] === '12-30 over' && ask.from === T17('2026-12-25', '00:00'), { no, ask });
    const alone = await how(DINNER, { stay: { calendarDeclined: ['failed', 'x'] } }); await page.evaluate(() => { window.__g.stay = {}; }); check('P17-C3', '거절 여부를 묻지 못해도 나머지는 그대로 동작', alone === '12-30 over', alone);
    const moved = await page.evaluate(d => { const t = state.schedule; state.marathonOverrides[d] = { cat: '장거리주(LSD/특화)', km: 20, pace: '', prog: '', by: '시험' }; const r = LR_CAL.look().map(c => `${c.run} ${c.from}~${c.to}`); delete state.marathonOverrides[d]; return r; }, WED), base = await page.evaluate(() => LR_CAL.look().map(c => `${c.run} ${c.from}~${c.to}`));
    check('P17-C4', '러닝 시간은 고정값이 아니라 그날 처방으로 계산 (거리를 바꾸면 끝나는 시각도 바뀜)', base.join() === '이지 8km 17:45~18:35' && /^LSD 20km 17:45~19:[3-5]\d$/.test(moved.join()), { base, moved });
    await how([ev('1', '2026-12-25', '18:00', '20:00', '회식'), ev('2', TUE, '18:00', '18:30', '회의')]); await page.clock.setFixedTime(new Date(`${TUE}T18:20:00+09:00`)); await page.evaluate(() => checkDateRollover()); await page.waitForFunction(() => LR_CAL.look()?.length === 1); const live = await brief17(page); await page.clock.setFixedTime(new Date(`${TUE}T18:31:00+09:00`)); const over = await brief17(page); await page.clock.setFixedTime(new Date(`${TUE}T18:20:00+09:00`)); const ran = await page.evaluate(d => { const r = ensureDayRecord(d).run; Object.assign(r, { logged: true, type: 'Interval', km: 11, durationSec: 3400 }); return LR_CAL.look().length; }, TUE);
    check('P17-C5', '오늘 일정은 끝나면 알리지 않음 · 오늘 러닝을 이미 기록했으면 오늘은 보지 않음', live === '12-29 over' && over === '' && ran === 0, { live, over, ran });
  });

  await scenario('P17-D', async open => {
    const o = phone17([DINNER, ev('11', THU, '18:30', '20:30', '저녁 약속')]), { page } = await open(o); await read17(page); const b1 = await bar17(page), snap = () => page.evaluate(async () => { await saveChain; return JSON.stringify(state); }), s0 = await snap(); await page.evaluate(() => { for (let i = 0; i < 3; i++) renderAll(); switchTab('timetable'); }); const b2 = await bar17(page, 'timetable'), s1 = await snap(), one = await page.evaluate(() => document.querySelectorAll('[id^="lrCal-"]').length), first = await page.evaluate(() => document.getElementById('tab-timetable').firstElementChild.id);
    check('P17-D1', '오늘 습관과 시간표 탭 맨 위에 한 줄 알림: 언제 · 무슨 일정 · 어떤 러닝과 겹치는지 · 금요일이 비었는지', /📅 12\/30\(수\) 18:00~20:00 SECRET 송년 회식 이지 8km\(17:45~18:35\)와 겹쳐요\. 금요일은 비어 있어요\. 금요일로 옮기기 AI 조정안 그대로 뛰기 겹치는 날 1일 더 보기/.test(b1) && b1 === b2 && one === 1 && first === 'lrCal-timetable', { b1, one, first });
    check('P17-D2', '옮길 수 있는지 미리 볼 때 기록과 주간 계획에 흔적을 남기지 않음', s0 === s1, s0.length - s1.length);
    await page.click('#lrCal-timetable button:has-text("더 보기")'); const more = await bar17(page, 'timetable'); await page.click('#lrCal-timetable button:has-text("접기")');
    await page.evaluate(() => { onPickDate('2026-12-15'); switchTab('today'); }); await clearToast(page); await page.click('#lrCal-today button:has-text("금요일로 옮기기")'); await wait(page, 80); const t = await toast(page), r = await page.evaluate(() => ({ sel: selectedDate, weeks: Object.entries(state.weeks).filter(([, w]) => w.wedThuSwapped).map(([k]) => k), wed: ms3PlanFor('2026-12-30').km, fri: ms3PlanFor('2027-01-01'), slot: slotsForDate('2027-01-01').find(x => x.link === 'workout')?.title })), b3 = await bar17(page);
    check('P17-D3', '다른 주를 보고 있어도 겹친 날짜의 주만 바꿈 → 수요일은 쉬고 금요일에 같은 러닝 · 배너는 다음 겹침으로', r.sel === '2026-12-15' && r.weeks.join() === '2026-12-28' && r.wed === 0 && r.fri.km === 8 && /이지 8/.test(r.slot || '') && /이지 8km를 금요일\(1\/1\)로 옮겼어요/.test(t) && /12\/31\(목\)/.test(b3) && !/12\/30/.test(b3), { r, t, b3 });
    check('P17-D4', '목요일처럼 바꿔 줄 날이 없으면 옮기기 버튼 없이 AI 조정안을 앞에', /12\/31\(목\) 18:30~20:30 저녁 약속 역치 12km\(17:45~18:45\)와 겹쳐요\. AI 조정안 그대로 뛰기$/.test(b3) && /12\/31\(목\)/.test(more), { b3, more });
    await give17(page, { events: [ev('12', FRI, '18:00', '20:00', '회식')] }); const b4 = await bar17(page); await page.click('#lrCal-today button:has-text("수요일로 옮기기")'); await wait(page, 60); const undo = await page.evaluate(() => [!!state.weeks['2026-12-28'].wedThuSwapped, ms3PlanFor('2026-12-30').km, ms3PlanFor('2027-01-01').km]);
    check('P17-D5', '이미 옮긴 주에 금요일 일정이 생기면 반대로 수요일로 되돌릴 수 있음', /1\/1\(금\) 18:00~20:00 회식 이지 8km/.test(b4) && /수요일은 비어 있어요/.test(b4) && undo.join() === 'false,8,0', { b4, undo });
    await give17(page, { events: [DINNER, ev('12', FRI, '18:00', '20:00', '동창 모임')] }); const busy = await bar17(page); await give17(page, { events: [DINNER, allDay('13', FRI, FRI, '강릉 여행')] }); const trip = await bar17(page); await give17(page, { events: [DINNER] }); await page.evaluate(d => { state.marathonOverrides[d] = { cat: '이지/회복주', km: 5, pace: '', prog: '', by: '주간 리뷰' }; renderAll(); }, FRI); const other = await bar17(page); await page.evaluate(d => { delete state.marathonOverrides[d]; renderAll(); }, FRI);
    check('P17-D6', '금요일에도 일정이 있거나 금요일 계획을 따로 정해 두었으면 옮기기를 권하지 않음', [busy, trip, other].every(x => !/옮기기 AI|요일로 옮기기/.test(x) && /AI 조정안 그대로 뛰기/.test(x)) && /금요일도 일정\(18:00~20:00\)이 있어 옮기기는 어려워요/.test(busy) && /금요일도 일정\(종일\)이 있어/.test(trip), { busy, trip, other });
    const thu = await page.evaluate(() => { const a = buildOptimizedSchedule(3).find(x => x.link === 'workout'); return a?.start; }); await give17(page, { events: [DINNER, weekly('14', THU, '17:30', '18:00', '주간 보고')] }); const keep = await bar17(page); check('P17-D7', '목요일에 원래 있던 겹침 때문에 수요일 옮기기가 막히지 않음', /금요일로 옮기기/.test(keep) && thu === '17:45', { keep, thu });
    const { page: late } = await open(phone17([ev('12', FRI, '18:00', '20:00', '회식')], {}, { now: `${WED}T18:10:00+09:00` })); await read17(late); await late.evaluate(() => { toggleWedThuSwap('2026-12-30'); }); await wait(late, 60); const past = await bar17(late); check('P17-D8', '옮겨 갈 날의 러닝 시각이 이미 지났으면 권하지 않음', /1\/1\(금\)/.test(past) && !/요일로 옮기기/.test(past), past);
  });

  await scenario('P17-E', async open => {
    const { page } = await open(phone17([DINNER, ev('11', THU, '18:30', '20:30', '저녁 약속')])); await read17(page); await clearToast(page); await page.click('#lrCal-today button:has-text("그대로 뛰기")'); await wait(page, 60); const t = await toast(page), b = await bar17(page), c = await cfg17(page); await page.reload(); await ready(page); await read17(page); const b2 = await brief17(page);
    check('P17-E1', '[그대로 뛰기]를 누른 일정은 다시 알리지 않음 (다시 열어도) · 다른 날은 계속', /12\/30\(수\)은 그대로 뛰어요/.test(t) && /12\/31\(목\)/.test(b) && !/12\/30/.test(b) && b2 === '12-31 over' && Object.keys(c.done).join() === WED, { t, b, c, b2 });
    await give17(page, { events: [{ ...DINNER, startDate: T17(WED, '17:30') }] }); const moved = await brief17(page); await give17(page, { events: [DINNER, ev('15', WED, '18:20', '19:00', '새 회의')] }); const added = [await brief17(page), await bar17(page)]; check('P17-E2', '그 일정의 시각이 바뀌거나 같은 날 새 일정이 생기면 다시 알림', moved === '12-30 over' && added[0] === '12-30 over' && /새 회의/.test(added[1]), { moved, added });
    const W = [weekly('20', TUE, '18:00', '19:00', '주간 보고')]; await give17(page, { events: W }); await page.click('#lrCal-today button:has-text("그대로 뛰기")'); const ask = await bar17(page), focus = await page.evaluate(() => document.activeElement.textContent); await page.click('#lrCal-today button:has-text("다음에도 알리기")'); const once = [await brief17(page), (await cfg17(page)).mute.length]; await give17(page, { events: [weekly('20', TUE, '18:00', '19:00', '주간 보고'), weekly('20', THU, '18:00', '19:00', '주간 보고')] }); const next = await brief17(page);
    check('P17-E3', '되풀이되는 일정은 한 번 더 물음 → [다음에도 알리기]면 그 회차만 넘김', /되풀이되는 일정이에요\. 다음에도 알릴까요\? 다음에도 알리기 이제 알리지 않기/.test(ask) && focus === '다음에도 알리기' && once.join() === ',0' && next === '12-31 over', { ask, focus, once, next });
    await page.click('#lrCal-today button:has-text("그대로 뛰기")'); await page.click('#lrCal-today button:has-text("이제 알리지 않기")'); const off = [await brief17(page), (await cfg17(page)).mute.join()]; await give17(page, { events: [weekly('20', THU, '17:45', '18:30', '주간 보고', { id: '77' }), DINNER] }); const mute = [await brief17(page)]; await goCard(page); mute.push(await card17(page)); await page.click('#lrCalUnmute'); mute.push(await brief17(page));
    check('P17-E4', '[이제 알리지 않기]면 그 반복 일정은 시각을 옮긴 회차도 계속 조용함 · 설정의 [다시 알리기]로 넘긴 날과 반복 일정을 모두 되돌림', off.join() === ',900' && mute[0] === '' && /알리지 않기: 그대로 뛰는 날 3일 · 반복 일정 1개/.test(mute[1]) && mute[2] === '12-30 over / 12-31 over', { off, mute });
    await page.evaluate(() => { switchTab('today'); }); await page.click('#lrCal-today button:has-text("그대로 뛰기")'); const c1 = await cfg17(page); await page.clock.setFixedTime(new Date(`${THU}T07:00:00+09:00`)); await page.evaluate(() => { checkDateRollover(); }); await wait(page, 200); await page.evaluate(() => { switchTab('today'); }); await give17(page, { events: [ev('30', dayAdd(FRI, 1), '07:30', '09:00', '병원')] }); await page.click('#lrCal-today button:has-text("그대로 뛰기")'); const c2 = await cfg17(page); check('P17-E5', '지난 날짜의 기억은 저절로 지움', Object.keys(c1.done).join() === WED && Object.keys(c2.done).join() === dayAdd(FRI, 1), { c1, c2 });
  });

  const WORK17 = ['06:00~07:00', '07:00~07:30', '08:00~11:30', '12:00~17:00', '18:35~19:00'];
  await scenario('P17-F', async open => {
    const { page } = await open(phone17([DINNER, ev('16', WED, '17:00', '17:58', 'SECRET 보고'), ev('17', WED, '21:00', '23:30', 'SECRET 배포'), allDay('18', THU, THU, 'SECRET 출장'), ev('19', THU, '10:00', '11:00', 'SECRET 회의'), ev('21', TUE, '09:00', '10:00', 'SECRET 아침 회의')], {}, { ai: 1 })); await read17(page); await page.evaluate(() => { for (let d = '2026-11-26'; d <= '2026-12-24'; d = addDaysYmd(d, 1)) { const p = ms3PlanFor(d); if (p && p.km > 0) Object.assign(ensureDayRecord(d).run, { logged: true, type: 'Easy', km: p.km, durationSec: p.km * 330, avgHr: 140 }); } saveState(); renderAll(); });
    let props = [{ date: WED, newCategory: '이지/회복주', newKm: 4, newPace: '6:00/km', newProgram: '이지 4km', reason: '18:00부터 일정' }]; const asks = await fakeGoogle(page, () => ({ text: JSON.stringify({ stance: 'EASE', headline: '수요일은 짧게', reasons: ['일정'], proposals: props }) })), done = async n => { for (let i = 0; i < 80 && asks.length < n; i++) await wait(page, 50); await page.waitForFunction(() => !document.getElementById('p41BtnJudge')?.disabled); await wait(page, 60); }, last = () => { const b = asks[asks.length - 1].body; return { sys: (b.systemInstruction || b.system_instruction).parts[0].text, data: JSON.parse(b.contents[0].parts[0].text) }; };
    await page.click('#lrCal-today button:has-text("AI 조정안")'); await done(1); const a = last(), at = await page.evaluate(() => [activeTab, p4IsOpen('rx'), document.getElementById('p41AutoChk').closest('label').innerText]);
    check('P17-F1', '[AI 조정안]: 겹치는 날의 날짜 · 러닝 시각 · 바쁜 시간 · 시간표의 근무 시간만 보냄 (겹치지 않는 화요일은 없음)', JSON.stringify(a.data.phoneCalendar) === JSON.stringify({ days: [{ date: WED, plannedRun: '17:45~18:35', busy: ['17:00~17:58', '18:00~20:00', '21:00~23:00'], work: WORK17 }, { date: THU, plannedRun: '17:45~18:45', busy: ['종일 (시각 모름)', '10:00~11:00'], work: WORK17 }] }) && /phoneCalendar\.days는/.test(a.sys) && a.sys.split('\n').length === 8, a.data.phoneCalendar);
    check('P17-F2', '요청 어디에도 일정 이름 · 장소 · 메모 · 참석자 · 달력 이름 · 계정이 없음 · 켜 두면 안내 문구에도 바쁜 시간이 들어감', !/SECRET|회사 일정|내 캘린더|송년|배포/.test(asks[0].text) && /러닝과 겹치는 날의 바쁜 시간·근무 시간이 Google Gemini로 전송돼요/.test(at[2]), at[2]);
    check('P17-F3', '눌렀을 때 운동 정밀 탭의 강도 판단 카드가 열림', at[0] === 'workout' && at[1] === true, at.slice(0, 2));
    await page.evaluate(() => switchTab('today')); const wait1 = await bar17(page); await page.click('#lrCal-today button:has-text("AI 제안 보기")'); await wait(page, 150); const n = asks.length, km0 = await page.evaluate(d => ms3PlanFor(d).km, WED); await page.evaluate(() => { p41Confirm(0); switchTab('today'); }); const ok = [await brief17(page), await page.evaluate(d => ms3PlanFor(d).km, WED)]; await page.evaluate(() => { p41Undo(0); switchTab('today'); }); const undo = [await brief17(page), await page.evaluate(d => ms3PlanFor(d).km, WED)];
    check('P17-F4', '제안이 와 있으면 다시 묻지 않고 보여 줌 · 컨펌하기 전에는 계획이 그대로 · 컨펌하면 그날은 정리되고, 되돌리면 다시 알림', /AI 제안 보기/.test(wait1) && n === 1 && km0 === 8 && ok.join() === '12-31 day,4' && undo.join() === '12-30 over+over / 12-31 day,8', { wait1, n, km0, ok, undo });
    await page.evaluate(() => p41Confirm(0)); await give17(page, { events: [DINNER, ev('16', WED, '17:00', '17:58', 'SECRET 보고'), ev('22', WED, '17:50', '18:20', 'SECRET 새 회의')] }); const added = await brief17(page); props = [{ date: WED, newCategory: '휴식/회복', newKm: 0, newProgram: '휴식', reason: '시간 없음' }]; await page.evaluate(() => p41RunJudge()); await page.evaluate(() => { p41Confirm(0); }); const rest = [await brief17(page), await page.evaluate(d => ms3PlanFor(d).km, WED)];
    check('P17-F5', '정리한 날에 새 일정이 더 생기면 다시 알리고, 다시 물어 회복일로 바꾸면 사라짐', added === '12-30 over' && rest.join() === ',0', { added, rest });
    await give17(page, { events: [] }); await page.evaluate(() => p41RunJudge()); const z = last(); check('P17-F6', '겹치는 날이 없으면 달력 이야기를 아예 보내지 않음', !('phoneCalendar' in z.data) && !/phoneCalendar/.test(z.sys), Object.keys(z.data));
    await give17(page, { events: [ev('31', dayAdd(TUE, 0), '18:00', '19:00', 'SECRET 회의')] }); await page.evaluate(() => { switchTab('today'); }); await page.click('#lrCal-today button:has-text("그대로 뛰기")'); const leak = await page.evaluate(async () => { saveState(); await saveChain; await LR_NATIVE.idle(); return { local: JSON.stringify(localStorage), db: (await kvGet('state')).json, file: (await buildJsonBackup()).json }; });
    check('P17-F7', '기록 · 백업 파일 · 자동 백업 · 폰에 둔 설정 어디에도 일정 이름 · 장소 · 계정이 없고, 달력 설정은 백업에 들어가지 않음', Object.values(leak).every(s => !/SECRET(?!-KEY)|송년|회사 일정|내 캘린더/.test(s)) && !/calendar_v1|"mute"/.test(leak.db + leak.file), Object.fromEntries(Object.entries(leak).map(([k, s]) => [k, (s.match(/.{0,40}SECRET(?!-KEY).{0,20}/) || [''])[0]])));
    const { page: p2 } = await open(phone17([DINNER])); await read17(p2); await p2.click('#lrCal-today button:has-text("AI 조정안")'); await wait(p2, 120); const modal = await p2.evaluate(() => [activeTab, !!document.querySelector('#ms3ApiModal.is-open, .ms3-modal-backdrop.is-open')]); check('P17-F8', 'Gemini 키가 없으면 키 넣는 창을 엶', modal[1] === true, modal);
  });

  await scenario('P17-G', async open => {
    const { page } = await open(phone17([DINNER])); await read17(page); await give17(page, { stay: { listEventsInRange: ['EB-CLDR-9', 'boom'] } }); await goCard(page); const bad = [await card17(page), await bar17(page, 'timetable')], n = await counts17(page); await page.clock.setFixedTime(new Date(`${SAT}T06:00:00+09:00`)); await page.evaluate(() => { checkDateRollover(); renderAll(); }); await wait(page, 400); const n2 = await counts17(page);
    check('P17-G1', '읽지 못하면 앞서 읽은 알림은 두고 "읽지 못함"으로 표시 · 날짜가 넘어가도 쉬지 않고 되풀이해 읽지 않음', /읽지 못함/.test(bad[0]) && /다시 확인해 주세요/.test(bad[0]) && /12\/30/.test(bad[1]) && n2 - n <= 2, { bad, n, n2 });
    await page.evaluate(() => { window.__g.stay = {}; }); await page.click('#lrCalAgain'); await page.waitForFunction(() => /겹침 1일/.test(document.getElementById('v6Sum-cal').textContent)); const arg = await page.evaluate(() => JSON.parse(window.__g.calls.filter(c => c[0] === 'listEventsInRange').pop()[1])); check('P17-G2', '[다시 확인]으로 이어지고, 날짜가 넘어가면 새 7일을 읽음', arg.from === T17(SAT, '00:00') && arg.to === Date.parse('2027-01-03T00:00:00Z'), arg);
    const c0 = await counts17(page), come17 = async t => { await page.clock.setFixedTime(new Date(t)); await page.evaluate(() => { window.__g.ev.appStateChange({ isActive: true }); document.dispatchEvent(new Event('visibilitychange')); }); await wait(page, 420); return await counts17(page) - c0; }, back = [await come17(`${SAT}T06:00:02+09:00`), await come17(`${SAT}T06:00:30+09:00`)]; check('P17-G3', '다른 앱(달력 등)에 다녀오면 다시 읽음 · 신호가 겹쳐도 한 번', back.join() === '0,1', back);
    await page.evaluate(() => { toggleDemoMode?.(); }).catch(() => {}); const demo = await page.evaluate(() => demoMode); if (!demo) await page.evaluate(() => { demoMode = true; renderAll(); }); const d1 = [await bar17(page, 'timetable'), await card17(page)], c1 = await counts17(page); await page.evaluate(() => LR_CAL.load()); const c2 = await counts17(page); await page.evaluate(() => { demoMode = false; renderAll(); }); const d2 = await bar17(page, 'timetable'); check('P17-G4', '데모 보기에서는 실제 일정을 보여 주지도 읽지도 않음', !d1[0] && /데모 보기 중에는/.test(d1[1]) && !/SECRET|회사 일정/.test(d1[1]) && c1 === c2 && /12\/30/.test(d2), { d1, c1, c2, d2 });
    const gate = await page.evaluate(() => LR_MS3.GATES.map(g => g.date).find(d => d > TODAY_STR && ms3PlanFor(d)?.km > 0 && slotsForDate(d).some(x => x.link === 'workout'))), { page: g } = await open(phone17([], {}, { now: `${dayAdd(gate, -2)}T08:00:00+09:00` })); await read17(g); const run = await g.evaluate(d => slotsForDate(d).find(x => x.link === 'workout').start, gate); await give17(g, { events: [ev('40', gate, run, '23:00', '가족 행사')] }); const race = await bar17(g); check('P17-G5', '대회 · Gate 날에는 처방을 바꾸자고 하지 않음', /대회 · Gate 날이라/.test(race) && !/AI 조정안|옮기기/.test(race) && /그대로 뛰기/.test(race), { gate, run, race });
    const out = []; for (const dark of [false, true]) { const { page: s } = await open(phone17([DINNER, weekly('20', TUE, '17:30', '18:30', 'https://meet.example.com/' + 'a'.repeat(90)), ev('11', THU, '18:30', '20:30', '저녁 약속')])); await read17(s); await s.setViewportSize({ width: 320, height: 640 }); await s.evaluate(dark => { document.documentElement.classList.toggle('dark', dark); lrCalMore(); }, dark); await wait(s, 60); out.push(await tidy(s, `today${dark}`, 'lrCal-today')); await s.evaluate(d => { lrCalStay(d); }, TUE); out.push(await tidy(s, `ask${dark}`, 'lrCal-today')); await goCard(s); out.push(await tidy(s, `card${dark}`, 'v6Acc-cal'), await tidy(s, `table${dark}`, 'lrCal-timetable')); await s.evaluate(() => lrCalOff()); await wait(s, 40); out.push(await tidy(s, `off${dark}`, 'v6Acc-cal')); }
    check('P17-G6', '320px(밝게 · 어둡게): 배너 · 되묻기 · 설정 칸 모두 넘침 없음 · 11px 미만 없음 · 모든 버튼과 칸에 이름', out.length === 10 && out.every(isTidy) && out.every(o => !o.cut.length), out.filter(o => !isTidy(o) || o.cut.length));
    const { page: t } = await open(phone17([ev('50', WED, '16:00', '24:00', `[전사 공지] ${'가'.repeat(40)} 시상 후 회식`), ev('51', THU, '18:00', '19:00', '<img src=x onerror="window.__xss=1"> 회의')])); await read17(t); await t.evaluate(() => lrCalMore()); const long = await bar17(t), xss = await t.evaluate(() => [window.__xss, document.querySelectorAll('#lrCal-today img').length]); check('P17-G7', '긴 제목은 40자까지만 보여 주되 판정은 전체 제목으로 · 자정에 끝나면 24:00 · 제목에 든 태그는 글자 그대로', /16:00~24:00 \[전사 공지\] 가+… 이지 8km/.test(long) && !/시상/.test(long) && /<img src=x/.test(long) && !xss[0] && xss[1] === 0, { long, xss });
    const broken = phone17([DINNER]), { page: k } = await open({ ...broken, ignore: /\[달력\]/, init: `localStorage.setItem('__cal', 'granted'); localStorage.setItem('${CFG17}', ${JSON.stringify(JSON.stringify({ on: true, ids: 'b', mute: 'a', done: { [WED]: 5, x: [] }, asked: { [WED]: null, [THU]: 3 } }))});` + broken.init }); await read17(k); const ok = await brief17(k); await k.evaluate(() => { LR_P41.todayCounted = () => { throw new Error('시험'); }; switchTab('timetable'); }); const alive = await k.evaluate(() => [activeTab, document.querySelectorAll('#dailyTimelineList > *').length > 5, document.getElementById('v6Acc-weekplan').getClientRects().length > 0]);
    check('P17-G8', '저장해 둔 달력 설정이 깨져 있어도 그대로 읽고, 달력 쪽에서 오류가 나도 시간표 화면은 정상으로 뜸', ok === '12-30 over' && alive.join() === 'timetable,true,true', { ok, alive });
  });

  await scenario('P17-H', async open => {
    const { page } = await open({ now: NOW13 }); const thu = await page.evaluate(() => { const f = (mode, d) => slotsForDateIn(mode, d).filter(x => x.domain === 'run' || x.link === 'workout' || /반성|회복일/.test(x.title)).map(x => `${x.id} ${x.start}~${x.end} ${x.title}${x.link ? ' #' + x.link : ''}`); const a = { opt: f('optimized', '2026-12-31'), org: f('original', '2026-12-31') }; state.marathonOverrides['2026-12-31'] = { cat: '휴식/회복', km: 0, pace: '', prog: '' }; a.rest = f('optimized', '2026-12-31'); delete state.marathonOverrides['2026-12-31']; return a; });
    check('P17-H1', '목요일 러닝은 15분짜리 워밍업 칸이 아니라 17:45~18:35 칸에 · 워밍업 칸은 그대로 · 원본안도 1시간 칸에 · 쉬는 목요일은 예전 그대로', thu.opt.join(' | ') === 'o_10 17:30~17:45 소화 버퍼 & 동적 워밍업 스트레칭 | o_11 17:45~18:35 러닝 처방 · 역치 12.0km #workout' && thu.org.join(' | ') === 'x_10 17:30~18:30 러닝 처방 · 역치 12.0km #workout' && /^o_10 17:30~17:45 정기 회복일/.test(thu.rest[0]), thu);
    const all = await page.evaluate(() => { const bad = []; for (let d = '2026-11-26'; d <= '2027-10-31'; d = addDaysYmd(d, 1)) { const p = ms3PlanFor(d); if (!p || !(p.km > 0)) continue; for (const m of ['optimized', 'original']) { const s = slotsForDateIn(m, d).filter(x => x.link === 'workout'); if (s.length !== 1 || timeToMin(s[0].end) - timeToMin(s[0].start) < 30) bad.push([d, m, s.map(x => x.start + x.end).join()]); } } return bad; });
    check('P17-H2', '계획이 있는 모든 러닝 날짜(두 시간표)에서 러닝 칸은 하나이고 30분 이상', !all.length, all.slice(0, 6));
    const sw = await page.evaluate(() => { onPickDate('2026-12-15'); const on = () => Object.entries(state.weeks).filter(([, w]) => w.wedThuSwapped).map(([k]) => k).join(); toggleWedThuSwap('2027-01-08'); const a = on(); toggleWedThuSwap('2027-01-08'); toggleWedThuSwap(); const b = on(); toggleWedThuSwap('엉뚱한 값'); return [a, b, on(), document.getElementById('btnTimetableSwapToggle').getAttribute('onclick')]; });
    check('P17-H3', '수↔목 스왑: 날짜를 주면 그 주를, 안 주면 지금처럼 화면에서 고른 날의 주를 바꿈', sw.join('|') === '2027-01-04|2026-12-14||toggleWedThuSwap()', sw);
    const rd = f => readFileSync(join(ROOT, f), 'utf8'), man = rd('mobile/android/app/src/main/AndroidManifest.xml'), mob = JSON.parse(rd('mobile/package.json')), java = rd('mobile/android/app/src/main/java/app/liferhythm365/Declined.java'), html = rd('index.html'), cal = html.slice(html.indexOf('<script id="lr365-phone-calendar">'));
    const reader = cal.slice(0, cal.indexOf('</script>'));
    check('P17-H4', '묶음: 겹침을 찾는 부분에는 달력에 쓰는 코드가 없음 · 플러그인 버전 고정 · 거절 여부는 번호와 시각만 읽음', /uses-permission android:name="android\.permission\.READ_CALENDAR"/.test(man) && mob.dependencies['@ebarooni/capacitor-calendar'] === '8.12.1' && reader.length > 5000 && !/createEvent|modifyEvent|deleteEvent|createCalendar|writeCalendar/.test(reader) && /want = \{ Instances\.EVENT_ID, Instances\.BEGIN \}/.test(java) && !/\.TITLE|insert\(|update\(|delete\(/.test(java), mob.dependencies);
  });
  }
  /* P17-END */

  // ===== P18. SWing 5.4: 달력에 쓰기 — 러닝 계획 · 가족 시간 · 대회를 폰 달력에 넣고, 계획이 바뀌면 함께 고침 =====
  // 2026-12-25(금)부터: 토 LSD 16km 07:00~08:30 · 일 이지 8km 06:20~07:10 / 다음 주: 화 트랙 11 · 수 이지 8 · 목 역치 12 · 토 LSD 24 · 일 이지 9
  {
  const T18 = (d, hm) => Date.parse(`${d}T${hm}:00+09:00`), CFGW = 'lifeRhythm365_calendar_write_v1', KOR = '일월화수목금토';
  const calOf = (id, title, account, o = {}) => ({ id, title, internalTitle: title, accountName: account, ownerAccount: account, color: '#2563EB', visible: true, allowsContentModifications: true, ...o });
  const CALS = [calOf('1', '회사 일정', 'SECRET@company.example'), calOf('2', '내 캘린더', 'SECRET@home.example'), calOf('3', '대한민국 공휴일', 'SECRET@home.example', { ownerAccount: 'ko.south_korea#holiday@group.v.calendar.google.com', allowsContentModifications: false })];
  const mine = (id, d, a, b, title, o = {}) => ({ id, masterId: id, title, calendarId: '2', description: '', startDate: T18(d, a), endDate: T18(d, b), isAllDay: false, availability: 0, status: 'confirmed', isPartOfSeries: false, ...o });
  const OWN = [mine('10', '2026-12-30', '20:00', '21:00', '치과'), mine('11', '2026-12-26', '07:30', '08:00', '러닝 크루 모임')];
  const phone18 = (g = {}, o = {}) => { const a = app({ cals: CALS, events: OWN, ...g }, { key: false, ...o }); return { ...a, ignore: NOW9.ignore, init: `${o.ai ? AIKEY : ''}if (!localStorage.getItem('__cal')) { localStorage.setItem('__cal', 'granted'); localStorage.setItem('lifeRhythm365_calendar_v1', '{"on":true}'); ${o.on ? `localStorage.setItem('__calw', 'granted'); localStorage.setItem('${CFGW}', '{"on":true}');` : ''} }${a.init}` }; };
  const card18 = async page => { await page.waitForFunction(() => window.LR_CAL && LR_CAL.look()); await page.evaluate(() => { switchTab('timetable'); p4SetOpen('cal', true); }); await page.waitForSelector('#lrPlanBox'); return T13(page, '#lrPlanBox'); }, box18 = page => T13(page, '#lrPlanBox');
  const settle = async page => { await page.evaluate(async () => { await LR_PLAN.idle(); await saveChain; }); await wait(page, 30); }, made = page => page.evaluate(() => JSON.parse(localStorage.getItem('__made') || '{"cals":[],"events":[]}'));
  const seoul = (t, o) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hourCycle: 'h23', ...o }).format(t), hm18 = t => seoul(t, { hour: '2-digit', minute: '2-digit' }), md18 = t => seoul(t, { month: '2-digit', day: '2-digit' }).split('/').reverse().join('-');
  const lines = async page => (await made(page)).events.map(e => (e.isAllDay ? `${new Date(e.startDate).toISOString().slice(0, 10)}~${new Date(e.endDate).toISOString().slice(0, 10)} ${e.title}` : `${md18(e.startDate)} ${hm18(e.startDate)}~${hm18(e.endDate)} ${e.title}`)).sort();
  const press = async (page, id) => { await clearToast(page); await page.click(`#${id}`); await settle(page); return toast(page); }, count = (page, n) => page.evaluate(n => window.__g.calls.filter(c => c[0] === n).length, n), cfg18 = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), CFGW);
  const edit = (page, key, f) => page.evaluate(([key, f]) => { const m = JSON.parse(localStorage.getItem('__made')), e = m.events.find(x => x.description.includes(`[SWing ${key} `)); const r = new Function('e', 'm', f)(e, m); localStorage.setItem('__made', JSON.stringify(m)); return r === undefined ? e : r; }, [key, f]);
  const back = async page => { await page.clock.setFixedTime(new Date(await page.evaluate(() => Date.now()) + 60000)); await page.evaluate(() => window.__g.ev.appStateChange({ isActive: true })); await wait(page, 380); await settle(page); };
  const change = async (page, d, o) => { await clearToast(page); await page.evaluate(([d, o]) => { if (o) state.marathonOverrides[d] = { reason: '시험', confirmedAt: TODAY_STR, by: 'AI', ...o }; else delete state.marathonOverrides[d]; saveState(); renderAll(); }, [d, o]); await wait(page, 1000); await settle(page); return toast(page); };
  const THIS = ['12-26 07:00~08:30 [러닝] 장거리주(LSD) 16.0km', '12-27 06:20~07:10 [러닝] 이지/회복주 8.0km'], NEXT = ['12-29 17:45~18:45 [러닝] 트랙 인터벌 11.0km', '12-30 17:45~18:35 [러닝] 이지/회복주 8.0km', '12-31 17:45~18:45 [러닝] 역치/템포주 12.0km', '01-02 07:00~09:15 [러닝] 장거리주(LSD) 24.0km', '01-03 06:20~07:15 [러닝] 이지/회복주 9.0km'], both = [...THIS, ...NEXT].sort();
  const EASY5 = { cat: '이지/회복주', km: 5, pace: '5:30~5:50/km | Z1~Z2', prog: '천천히 5km' }, REST0 = { cat: '휴식/회복', km: 0, pace: '완전 휴식', prog: '' };

  await scenario('P18-A', async open => {
    const { page: w } = await open(N45); check('P18-A1', '웹에서는 그대로: 달력에 쓰는 부분이 없음', await w.evaluate(() => typeof window.LR_PLAN === 'undefined' && !!document.getElementById('lr365-calendar-write') && !document.getElementById('lrPlanBox')));
    const { page } = await open(phone18()); const off = await card18(page), asked0 = await page.evaluate(() => window.__g.calAskedW), t0 = await press(page, 'lrPlanOnBtn'), on = await box18(page), rq = await page.evaluate(() => window.__g.calls.filter(c => c[0] === 'requestPermission').map(c => c[1])), none = await made(page);
    check('P18-A2', '켜기 전에는 쓰기 권한을 묻지 않음 → 켤 때 처음으로 물음 → 켜기만 해서는 달력에 아무것도 만들지 않고, 넣을 내용을 먼저 보여 줌', asked0 === 0 && /원래 있던 일정은 건드리지 않아요/.test(off) && rq.join() === '{"scope":"writeCalendar"}' && /\[넣기\]/.test(t0) && !none.cals.length && !none.events.length && /이번 주 12\/21~12\/27 2개/.test(on) && /토 LSD 16 · 일 이지 8/.test(on) && /다음 주 12\/28~1\/3 5개/.test(on) && /화 트랙 11 · 수 이지 8 · 목 역치 12 · 토 LSD 24 · 일 이지 9/.test(on) && /대회 날짜 \(종일\) 5개/.test(on), { asked0, rq, t0, on });
    const t1 = await press(page, 'lrPlan-this'), m1 = await made(page), l1 = await lines(page), e = m1.events.find(x => /LSD/.test(x.title)), line = await page.evaluate(() => p44Line('2026-12-26')), b1 = await box18(page);
    check('P18-A3', '이번 주 [넣기] → 이 폰에만 있는 SWing 전용 달력을 만들고 오늘 뒤의 러닝만 넣음. 설명에 달리는 순서 · 목표 페이스 · 꼬리표', m1.cals.length === 1 && m1.cals[0].title === 'SWing' && m1.cals[0].accountName === 'SWing' && l1.join('|') === THIS.join('|') && /이번 주 계획을 달력에 반영했어요 \(2개 넣음\)/.test(t1) && e.description.startsWith(`${line}\n목표 5:`) && /\n\[SWing run:2026-12-26 [0-9a-z]+ [0-9a-z]+\]$/.test(e.description) && e.availability === 0 && m1.events.every(x => x.calendarId === m1.cals[0].id) && /이번 주 12\/21~12\/27 ✓ 2개 들어 있어요/.test(b1), { t1, l1, e, b1 });
    const t2 = await press(page, 'lrPlan-next'), l2 = await lines(page); check('P18-A4', '다음 주 [넣기] → 회복일을 뺀 러닝 5개. 시각은 시간표의 운동 칸 + 처방대로 뛸 때 걸리는 시간', l2.join('|') === both.join('|') && /다음 주 계획을 달력에 반영했어요 \(5개 넣음\)/.test(t2), { t2, l2 });
    await page.reload(); await ready(page); await card18(page); await settle(page); await back(page); const l3 = await lines(page), n3 = [await count(page, 'createEvent'), await count(page, 'modifyEvent'), await count(page, 'deleteEventsById')], look = await page.evaluate(() => [LR_CAL.look().length, LR_PLAN.look().asks.length]), b3 = await T13(page, '#v6Acc-cal');
    check('P18-A5', '앱을 다시 열거나 돌아와도 다시 넣지 않음 · 앱이 넣은 일정은 겹침으로 세지 않고, 전용 달력은 읽을 달력 목록에 나오지 않음', l3.join('|') === both.join('|') && n3.join() === '0,0,0' && look.join() === '0,0' && !/SWing(?! 전용)(?!이)/.test(b3.split('달력에 쓰기')[0]), { l3, n3, look });
    const touched = await page.evaluate(() => window.__g.touched.length); const t4 = await press(page, 'lrPlan-next'), l4 = await lines(page); check('P18-A6', '[빼기] → 그 주에 앱이 넣은 것만 달력에서 지움', l4.join('|') === THIS.join('|') && /다음 주 일정을 달력에서 뺐어요/.test(t4) && touched === 0 && /다음 주 12\/28~1\/3 5개/.test(await box18(page)), { t4, l4 });
  });

  await scenario('P18-B', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-next'); await clearToast(page); await page.evaluate(() => { toggleWedThuSwap('2026-12-30'); }); await wait(page, 1000); await settle(page); const l1 = await lines(page), t1 = await toast(page);
    check('P18-B1', '수↔목 스왑 → 수요일 러닝은 달력에서 빠지고 옮겨 간 금요일에 들어감 (모두 5개 그대로)', l1.length === 5 && !l1.some(x => x.startsWith('12-30')) && l1.some(x => /^01-01 .*이지\/회복주 8\.0km/.test(x)) && /바뀐 계획을 달력에 반영했어요 \(1개 넣음 · 1개 지움\)/.test(t1), { l1, t1 });
    await page.evaluate(() => { toggleWedThuSwap('2026-12-30'); }); await wait(page, 1000); await settle(page); const back1 = await lines(page), id = (await edit(page, 'run:2026-12-29', '')).id, n = await count(page, 'createEvent'); const t2 = await change(page, '2026-12-29', EASY5), e = await edit(page, 'run:2026-12-29', ''), l2 = await lines(page);
    check('P18-B2', 'AI 조정안 컨펌으로 처방이 바뀜 → 새로 넣지 않고 같은 일정의 제목 · 시각 · 설명을 고침', back1.join('|') === [...NEXT].sort().join('|') && e.id === id && /이지\/회복주 5\.0km/.test(e.title) && hm18(e.startDate) === '17:45' && hm18(e.endDate) === '18:15' && /편하게 4km/.test(e.description) && l2.length === 5 && await count(page, 'createEvent') === n && /\(1개 고침\)/.test(t2), { id, e, t2 });
    const t3 = await change(page, '2026-12-29', REST0), l3 = await lines(page), t4 = await change(page, '2026-12-29', null), l4 = await lines(page); check('P18-B3', '회복일로 바뀌면 지우고, 되돌리면 다시 넣음', l3.length === 4 && /1개 지움/.test(t3) && l4.join('|') === [...NEXT].sort().join('|') && /1개 넣음/.test(t4), { t3, l3, t4 });
    await clearToast(page); const c0 = await page.evaluate(() => window.__g.calls.length); await page.evaluate(() => { onPickDate(TODAY_STR); switchTab('today'); addWater(250); }); await wait(page, 1100); await settle(page); const c1 = await page.evaluate(c0 => window.__g.calls.slice(c0).map(c => c[0]).filter(x => /vent|alendar/.test(x)), c0); check('P18-B4', '계획과 상관없는 기록(물 등)을 저장할 때는 달력을 읽지도 쓰지도 않음', c1.length === 0 && !/달력/.test(await toast(page)), c1);
    await page.clock.setFixedTime(new Date('2026-12-29T19:30:00+09:00')); await page.evaluate(() => { checkDateRollover(); }); await wait(page, 100); await settle(page); await change(page, '2026-12-29', REST0); const l5 = await lines(page); check('P18-B5', '이미 지난 오늘 러닝과 지난 날은 계획이 바뀌어도 달력에 그대로 둠', l5.join('|') === [...NEXT].sort().join('|'), l5);
  });

  await scenario('P18-C', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-next'); const WED = 'run:2026-12-30', move = h => `e.startDate += ${h * 36e5}; e.endDate += ${h * 36e5};`, wedLine = async () => (await lines(page)).filter(x => /^12-30/.test(x)).join('|'), asks = page => page.evaluate(() => LR_PLAN.look().asks.map(a => a.join(':')).join());
    await edit(page, WED, move(2)); await back(page); const q0 = [await asks(page), await wedLine()]; check('P18-C1', '달력에서 직접 옮긴 일정: 앱 계획이 그대로면 묻지도 되돌리지도 않음', q0[0] === '' && q0[1] === '12-30 19:45~20:35 [러닝] 이지/회복주 8.0km', q0);
    const t1 = await change(page, '2026-12-30', EASY5), b1 = await box18(page), chip = await page.evaluate(() => document.getElementById('v6Sum-cal').textContent), l1 = await wedLine();
    check('P18-C2', '그 뒤 앱 계획이 바뀌면 덮어쓰지 않고 먼저 물음 (달력의 시각과 앱 계획을 나란히)', await asks(page) === `${WED}:edit` && l1 === q0[1] && /12\/30\(수\) 러닝: 달력에서 직접 고친 일정이에요/.test(b1) && /달력: 19:45~20:35 이지\/회복주 8\.0km/.test(b1) && /앱 계획: 17:45~18:15 이지\/회복주 5\.0km/.test(b1) && chip === '확인 1' && /직접 고친 일정은 그대로 뒀어요/.test(t1), { t1, b1, chip });
    await page.click(`[data-ask="${WED}"] button:text-is("달력대로 두기")`); await settle(page); await back(page); const k1 = [await asks(page), await wedLine()]; await change(page, '2026-12-30', { ...EASY5, km: 6 }); const k2 = await asks(page); check('P18-C3', '[달력대로 두기] → 그대로 두고 다시 묻지 않음. 계획이 또 바뀌면 다시 물음', k1[0] === '' && k1[1] === q0[1] && k2 === `${WED}:edit`, { k1, k2 });
    await clearToast(page); await page.click(`[data-ask="${WED}"] button:text-is("앱 계획대로")`); await settle(page); const l3 = await wedLine(), t3 = await toast(page); check('P18-C4', '[앱 계획대로] → 그 일정만 앱 계획으로 바뀌고 두 개가 되지 않음', l3 === '12-30 17:45~18:20 [러닝] 이지/회복주 6.0km' && await asks(page) === '' && /앱 계획을 달력에 반영했어요/.test(t3), { l3, t3 });
    const THU = 'run:2026-12-31'; await edit(page, THU, 'm.events = m.events.filter(x => x !== e);'); await back(page); const g0 = [await asks(page), (await lines(page)).length]; await page.reload(); await ready(page); await card18(page); await settle(page); const g1 = (await lines(page)).length, bg = await box18(page); await change(page, '2026-12-31', EASY5); const g2 = [await asks(page), (await lines(page)).length, await box18(page)];
    check('P18-C5', '달력에서 직접 지운 일정: 저절로 되살리지 않음 → 계획이 바뀌면 다시 넣을지 물음', g0.join() === ',4' && g1 === 4 && /5개 중 4개 들어 있어요/.test(bg) && g2[0] === `${THU}:gone` && g2[1] === 4 && /달력: 지우셨어요/.test(g2[2]) && /다시 넣기/.test(g2[2]), { g0, g1, bg, g2 });
    await page.click(`[data-ask="${THU}"] button:text-is("다시 넣기")`); await settle(page); const g3 = await lines(page); check('P18-C6', '[다시 넣기] → 새 계획으로 한 번만 들어감', g3.length === 5 && g3.filter(x => /^12-31 17:45~18:15 .*5\.0km/.test(x)).length === 1, g3);
    const SAT = 'run:2027-01-02'; await edit(page, SAT, 'e.title = "내가 바꾼 이름";'); await change(page, '2027-01-02', REST0); const d0 = [await asks(page), await box18(page)]; await clearToast(page); await page.click(`[data-ask="${SAT}"] button:text-is("일정 지우기")`); await settle(page); const d1 = await lines(page), dt = await toast(page);
    check('P18-C7', '직접 고친 일정이 앱 계획에서 빠지면 지우기 전에도 물음', d0[0] === `${SAT}:drop` && /앱 계획: 없음 \(회복일\)/.test(d0[1]) && d1.length === 4 && !d1.some(x => /내가 바꾼 이름/.test(x)) && /지웠어요/.test(dt), { d0, d1, dt });
  });

  await scenario('P18-D', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-next'); const TUE = 'run:2026-12-29', asks = () => page.evaluate(() => LR_PLAN.look().asks.map(a => a.join(':')).join());
    await edit(page, TUE, 'e.description = "신발은 노란 것\\n" + e.description;'); await back(page); const m0 = await asks(); await change(page, '2026-12-29', EASY5); const m1 = [await asks(), (await edit(page, TUE, '')).description.startsWith('신발은 노란 것')]; check('P18-D1', '설명에 적어 둔 내 메모도 말없이 덮어쓰지 않음', m0 === '' && m1[0] === `${TUE}:edit` && m1[1], { m0, m1 }); await change(page, '2026-12-29', null); await edit(page, TUE, 'e.description = e.description.replace("신발은 노란 것\\n", "");');
    await edit(page, 'run:2026-12-30', 'e.description = e.description.replace(/\\n/g, "<br>"); e.title += " ";'); await change(page, '2026-12-30', EASY5); const h = await edit(page, 'run:2026-12-30', ''); check('P18-D2', '달력 앱이 줄바꿈만 바꿔 저장한 것은 직접 고친 것으로 보지 않음', await asks() === '' && /5\.0km/.test(h.title) && !/<br>/.test(h.description), h);
    await edit(page, 'run:2026-12-31', 'e.startDate += 864e5 * 20; e.endDate += 864e5 * 20;'); await back(page); const far = await lines(page); check('P18-D3', '다른 주로 옮긴 일정도 번호로 찾아서, 없어진 줄 알고 또 넣지 않음', far.length === 5 && far.filter(x => /역치/.test(x)).length === 1 && await asks() === '', far);
    await edit(page, 'run:2027-01-03', 'const c = { ...e, id: "copy", masterId: "copy", startDate: e.startDate + 36e5, endDate: e.endDate + 36e5 }; m.events.push(c); return 1;'); await change(page, '2027-01-03', EASY5); const two = (await lines(page)).filter(x => /^01-03/.test(x)); check('P18-D4', '달력에서 복사한 일정은 사용자의 것으로 보고, 앱이 넣은 것만 고침', two.length === 2 && two.some(x => /06:20~06:50 .*5\.0km/.test(x)) && two.some(x => /07:20~08:15 .*9\.0km/.test(x)) && await asks() === '', two);
  });

  await scenario('P18-E', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-this'); await clearToast(page); await page.click('#lrPlanFamBox'); await settle(page); const l1 = (await lines(page)).filter(x => /\[가족\]/.test(x)), t1 = await toast(page), def = JSON.parse(await page.evaluate(k => localStorage.getItem(k), CFGW)).fam;
    check('P18-E1', '가족 시간은 처음에는 꺼져 있음 → 켜면 넣은 주의 블록을 요일별로. 끝 시각은 시간표의 같은 시각 가족 칸을 따름', def === true && l1.length === 3 && /^12-25 19:00~19:45 \[가족\]/.test(l1[0]) && /^12-26 09:30~12:00 \[가족\]/.test(l1[1]) && /^12-27 11:30~17:00 \[가족\]/.test(l1[2]) && /3개 넣음/.test(t1), { l1, t1 });
    await page.evaluate(() => { const w = ensureWeekPlan(getMondayYmd(TODAY_STR)); w.familyBlocks.push({ id: 'z', slot: '토 09:30', title: '영화', done: false }); w.familyBlocks = w.familyBlocks.filter(f => !/^일/.test(f.slot)); saveState(); }); await wait(page, 1000); await settle(page); const l2 = (await lines(page)).filter(x => /\[가족\]/.test(x)); await page.click('#lrPlanFamBox'); await settle(page); const l3 = await lines(page);
    check('P18-E2', '같은 시각 블록은 하나로 합치고, 앱에서 지운 블록은 달력에서도 빠짐 → 끄면 가족 일정만 모두 빠짐', l2.length === 2 && / · 영화$/.test(l2[1]) && l3.join('|') === THIS.join('|'), { l2, l3 });
    const t4 = await press(page, 'lrPlan-gate'), g = (await made(page)).events.filter(e => e.isAllDay), l4 = (await lines(page)).filter(x => /\[대회\]/.test(x)); check('P18-E3', '대회 5개를 한 번에: 하루짜리 종일 일정이고 날짜가 하루도 밀리지 않음 · 그날을 "바쁨"으로 막지 않음', l4.join('|') === ['2027-02-21~2027-02-22 [대회] 하프 TT 검증', '2027-03-21~2027-03-22 [대회] 2027 춘계 풀코스', '2027-05-23~2027-05-24 [대회] 10km 전력 TT', '2027-08-22~2027-08-23 [대회] 하프 전력 모의고사', '2027-09-26~2027-09-27 [대회] 2027 추계 풀 Sub-3 결전'].join('|') && g.every(e => e.availability === 1) && /5개 넣음/.test(t4) && /대회 날짜 \(종일\) ✓ 5개 들어 있어요/.test(await box18(page)), { t4, l4 });
    await edit(page, 'gate:1', 'e.startDate -= 864e5; e.endDate -= 864e5;'); await back(page); const l5 = await lines(page), a5 = await page.evaluate(() => LR_PLAN.look().asks.length); const t6 = await press(page, 'lrPlan-gate'), l6 = await lines(page); check('P18-E4', '대회 날짜를 달력에서 옮겨도 그대로 둠 · [빼기]는 앱이 넣은 그대로인 것만 지우고 직접 고친 것은 남김', l5.length === 7 && a5 === 0 && l6.length === 3 && l6.some(x => /^2027-02-20/.test(x)) && /직접 고친 1개는 남겼어요/.test(t6), { l5, a5, l6, t6 });
  });

  await scenario('P18-F', async open => {
    const { page } = await open(phone18({}, { on: true })); const b0 = await card18(page); await press(page, 'lrPlan-next'); await edit(page, 'run:2026-12-30', 'e.startDate += 36e5; e.endDate += 36e5;'); await edit(page, 'run:2027-01-03', 'm.events = m.events.filter(x => x !== e);'); await clearToast(page);
    const opts = await page.$$eval('#lrPlanCalPick option', o => o.map(x => x.textContent)); await page.selectOption('#lrPlanCalPick', '2'); await settle(page); const m = await made(page), own = m.cals[0].id, inNew = m.events.filter(e => e.calendarId === '2').map(e => e.title), inOld = m.events.filter(e => e.calendarId === own).map(e => e.title), t1 = await toast(page), b1 = await box18(page);
    check('P18-F1', '넣을 달력을 내 구글 달력으로 바꾸면 앱이 넣은 것만 옮겨 감 · 직접 고치거나 지운 것은 새 달력에 또 넣지 않음 · 고칠 수 없는 달력은 목록에 없음', /추천/.test(opts[0]) && opts.length === 3 && !opts.some(x => /공휴일/.test(x)) && inNew.length === 3 && inOld.length === 1 && /이지/.test(inOld[0]) && /3개를 새 달력으로 옮겼어요/.test(t1) && /회사 달력을 고르면/.test(b1) && /PC에서도 보려면/.test(b0), { opts, inNew, inOld, t1 });
    await back(page); const again = (await made(page)).events.length, look = await page.evaluate(() => LR_CAL.look().length), touched = await page.evaluate(() => window.__g.touched.length); check('P18-F2', '겹침을 찾는 달력에 넣어도 앱이 넣은 러닝을 겹침으로 세지 않음 · 원래 있던 일정은 한 번도 건드리지 않음', again === 4 && look === 0 && touched === 0, { again, look, touched });
    await page.click('#lrPlanOffBtn'); const q = await box18(page); await clearToast(page); await page.click('#lrPlanWipe'); await settle(page); const m2 = await made(page), t2 = await toast(page), c2 = await cfg18(page); check('P18-F3', '끄기 → 넣은 일정을 둘지 지울지 물음 → [모두 지우기]: 내 달력에서는 앱이 넣은 것만 지우고 달력은 그대로', /이미 넣은 일정은 어떻게 할까요/.test(q) && m2.events.length === 1 && m2.cals.length === 1 && c2.on === false && !Object.keys(c2.put).length && /지우고 껐어요/.test(t2) && /달력에 쓰기 켜기/.test(await box18(page)), { q, m2, t2, c2 });
    const { page: p2 } = await open(phone18({}, { on: true })); await card18(p2); await press(p2, 'lrPlan-next'); await p2.click('#lrPlanOffBtn'); await p2.click('#lrPlanStay'); await settle(p2); const s1 = [(await made(p2)).events.length, (await cfg18(p2)).on]; await p2.evaluate(() => { toggleWedThuSwap('2026-12-30'); }); await wait(p2, 1000); await settle(p2); const s2 = (await lines(p2)).join('|'); await p2.click('#lrPlanOnBtn'); await wait(p2, 60); await settle(p2); const s3 = await lines(p2); await p2.click('#lrPlanOffBtn'); await p2.click('#lrPlanWipe'); await settle(p2); const s4 = await made(p2);
    check('P18-F4', '[달력에 두기]로 끄면 계획이 바뀌어도 달력을 고치지 않음 → 다시 켜면 이어서 맞춤 → 전용 달력은 [모두 지우기]로 통째로 지움', s1.join() === '5,false' && s2 === [...NEXT].sort().join('|') && s3.length === 5 && s3.some(x => /^01-01/.test(x)) && !s4.cals.length && !s4.events.length, { s1, s3, s4 });
  });

  await scenario('P18-G', async open => {
    const { page } = await open(phone18({}, { on: true, now: SUN7.now })); await wait(page, 300); await clearToast(page); await page.evaluate(() => { switchTab('timetable'); p4SetOpen('review', true); }); await wait(page, 60); await page.click('#p43BtnDone'); const t0 = await toast(page); await wait(page, 1700); await settle(page); const l = await lines(page), t1 = await toast(page), c = await cfg18(page), planned = () => page.evaluate(() => [1, 2, 3, 5, 6].map(i => { const d = addDaysYmd('2026-12-28', i); return `${d.slice(5)} ${LR_MS3.getEffectivePlanForDate(d).km.toFixed(1)}km`; }).sort().join()), kms = l => l.map(x => `${x.slice(0, 5)} ${x.split(' ').pop()}`).sort().join(), p1 = await planned();
    check('P18-G1', '주간 리뷰를 마치면 리뷰에서 컨펌한 대로(여기서는 완화된 거리) 다음 주 러닝이 저절로 달력에 들어감 (리뷰 안내를 먼저 보여 준 뒤)', /러닝 5일 완화/.test(t0) && kms(l) === p1 && p1 !== kms(NEXT) && /다음 주 계획을 달력에 반영했어요 \(5개 넣음\)/.test(t1) && c.weeks.join() === '2026-12-28', { t0, t1, l, p1 });
    await page.evaluate(() => { p43Undo('2026-12-21'); }); await wait(page, 1000); await settle(page); const u = await lines(page); await page.evaluate(() => { p43Confirm(); }); await wait(page, 1700); await settle(page); const r = await lines(page); check('P18-G2', '리뷰를 되돌리면 달력도 원래 계획으로 돌아가고, 다시 마치면 다시 고침 · 두 번 들어가지 않음', u.join('|') === [...NEXT].sort().join('|') && r.join('|') === l.join('|'), { u, r });
    const { page: p2 } = await open(phone18({}, { now: SUN7.now })); await wait(p2, 300); await p2.evaluate(() => { switchTab('timetable'); p4SetOpen('review', true); }); await wait(p2, 60); await p2.click('#p43BtnDone'); await wait(p2, 1700); check('P18-G3', '달력에 쓰기를 켜지 않았으면 리뷰를 마쳐도 달력에 아무것도 쓰지 않음', !(await made(p2)).cals.length && await count(p2, 'createEvent') === 0);
  });

  await scenario('P18-H', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-next'); await page.evaluate(k => { localStorage.removeItem(k); }, CFGW); await page.reload(); await ready(page); await card18(page); await press(page, 'lrPlanOnBtn'); const t1 = await press(page, 'lrPlan-next'), l1 = await lines(page), m1 = await made(page);
    check('P18-H1', '앱을 다시 깔거나 폰을 바꿔 설정이 사라져도, 설명의 꼬리표로 찾아 두 번 넣지 않음', l1.join('|') === [...NEXT].sort().join('|') && m1.cals.length === 1 && /이미 모두 들어 있어요/.test(t1), { t1, l1 });
    await change(page, '2026-12-29', EASY5); check('P18-H2', '그 뒤에도 이어서 고침', (await lines(page)).some(x => /^12-29 17:45~18:15 .*5\.0km/.test(x)) && (await lines(page)).length === 5);
    const { page: p2 } = await open(phone18({}, { on: true })); await card18(p2); await p2.evaluate(() => { let n = 0; const c = Capacitor.Plugins.CapacitorCalendar, f = c.createEvent; c.createEvent = o => (++n === 3 ? Promise.reject(Object.assign(new Error('x'), { code: 'EB-CLDR-0004' })) : f(o)); }); const f1 = await press(p2, 'lrPlan-next'), n1 = (await lines(p2)).length, b1 = await box18(p2); await back(p2); const l2 = await lines(p2), b2 = await box18(p2);
    check('P18-H3', '하나를 넣다가 실패하면 알리고, 다음에 이어서 빠진 것만 넣음', /1개를 달력에 쓰지 못했어요/.test(f1) && n1 === 4 && /쓰지 못한 것이 있어요/.test(b1) && l2.join('|') === [...NEXT].sort().join('|') && !/쓰지 못한 것이 있어요/.test(b2), { f1, n1, l2 });
    await p2.evaluate(() => { const m = JSON.parse(localStorage.getItem('__made')); m.cals = []; m.events = []; localStorage.setItem('__made', JSON.stringify(m)); }); await back(p2); const m3 = await made(p2), b3 = await box18(p2); const t4 = await press(p2, 'lrPlan-next'), l4 = await lines(p2);
    check('P18-H4', '폰에서 SWing 달력을 지웠으면 저절로 다시 만들지 않고 알려 줌 → [넣기]를 누르면 새로 만듦', !m3.cals.length && /폰에서 없어졌어요/.test(b3) && /다음 주 12\/28~1\/3 5개/.test(b3) && l4.length === 5 && /5개 넣음/.test(t4), { m3, b3, t4 });
    await p2.evaluate(() => { localStorage.setItem('__calw', ''); }); const before = await lines(p2); await change(p2, '2026-12-30', EASY5); check('P18-H5', '권한이 꺼지면 고치지 못한 것을 화면에 알리고 멈추지 않음', (await lines(p2)).join('|') === before.join('|') && /캘린더 권한을 확인해 주세요/.test(await box18(p2)));
    const { page: p3 } = await open(phone18({ calAnswerW: 'denied' })); await card18(p3); const t5 = await press(p3, 'lrPlanOnBtn'); check('P18-H6', '쓰기 권한을 거절하면 켜지지 않고 이유를 알림', /캘린더 권한이 없어/.test(t5) && !(await cfg18(p3))?.on && /달력에 쓰기 켜기/.test(await box18(p3)), t5);
  });

  await scenario('P18-I', async open => {
    const { page } = await open(phone18({}, { on: true })); await card18(page); await press(page, 'lrPlan-next'); const before = (await lines(page)).join('|'); await page.evaluate(() => { enterDemoMode(); state.marathonOverrides = {}; }); await wait(page, 100); await page.evaluate(() => { switchTab('timetable'); }); await wait(page, 60); const demo = await T13(page, '#v6Acc-cal'); await page.evaluate(m => { window.lrPlanWeek(m); }, '2026-12-28'); await wait(page, 1000); await settle(page); await page.evaluate(() => { exitDemoMode(); }); await wait(page, 1000); await settle(page);
    check('P18-I1', '데모 보기 중에는 달력에 쓰지 않음', (await lines(page)).join('|') === before && !/달력에 쓰기/.test(demo), demo);
    await page.evaluate(() => { storageMode = 'local'; state.marathonOverrides['2026-12-29'] = { cat: '이지/회복주', km: 3, pace: '6:00/km', prog: '', reason: 'x', confirmedAt: TODAY_STR, by: 'AI' }; saveState(); }); await wait(page, 1000); await settle(page); check('P18-I2', '기록 저장소를 열지 못해 빈 앱처럼 보일 때는 그 계획으로 달력을 고치지 않음', (await lines(page)).join('|') === before);
    const { page: p2 } = await open(phone18({}, { on: true, ai: true })); await card18(p2); await press(p2, 'lrPlan-next'); await press(p2, 'lrPlan-this'); const json = await p2.evaluate(async () => { saveState(); await saveChain; return (await kvGet('state')).json; }); check('P18-I3', '달력 설정과 일정 번호는 이 폰에만: 기록 · 백업에 들어가지 않음', !/SWing run|calendar_write|SECRET/.test(json), json.length);
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8'), man = readFileSync(join(ROOT, 'mobile/android/app/src/main/AndroidManifest.xml'), 'utf8'), from = html.indexOf('<script id="lr365-calendar-write">'), own = html.slice(from, html.indexOf('</script>', from)), rest = html.slice(0, from) + html.slice(from + own.length);
    check('P18-I4', '묶음: 쓰기 권한 선언 · 달력을 고치는 코드는 이 블록에만 있고, 지우기 · 고치기는 꼬리표를 확인한 일정 번호로만', /uses-permission android:name="android\.permission\.WRITE_CALENDAR"/.test(man) && !/CAL\.(?:createEvent|modifyEvent|deleteEvent|createCalendar|deleteCalendar)/.test(rest) && (own.match(/CAL\.modifyEvent/g) || []).length === 1 && (own.match(/CAL\.deleteEventsById/g) || []).length === 1 && (own.match(/CAL\.deleteCalendar/g) || []).length === 1 && /own = all\.find\(isOwn\);\n\s+if \(!cfg\.cal && own\) await CAL\.deleteCalendar/.test(own));
  });

  await scenario('P18-J', async open => {
    const { page } = await open(phone18({}, { on: true, device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } })); await page.setViewportSize({ width: 320, height: 640 }); await card18(page); await press(page, 'lrPlan-next'); await press(page, 'lrPlan-gate'); await edit(page, 'run:2026-12-30', 'e.startDate += 72e5; e.endDate += 72e5;'); await change(page, '2026-12-30', EASY5); const out = [];
    for (const dark of [false, true]) { await page.evaluate(d => { document.documentElement.classList.toggle('dark', d); }, dark); await wait(page, 40); out.push(await page.evaluate(() => { const m = document.getElementById('lrPlanBox'), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).map(e => e.outerHTML.slice(0, 120)), small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length, no: all.filter(e => /^(BUTTON|INPUT|SELECT)$/.test(e.tagName) && !(e.innerText || e.getAttribute('aria-label') || e.closest('label')?.innerText || '').trim()).length, low: all.filter(e => e.tagName === 'BUTTON' && e.getBoundingClientRect().height < 30).length }; })); }
    check('P18-J1', '320px: 넘침 없음 · 11px 미만 글자 없음 · 버튼과 칸에 모두 이름 · 너무 낮은 버튼 없음 (밝은 · 어두운 화면)', out.every(o => o.w <= 320 && !o.out.length && !o.small && !o.no && !o.low), out);
  });
  }
  /* P18-END */

  // ===== P19. SWing 5.4: 홈 화면 위젯 — 요약 넘기기 · 위젯에서 누른 것을 딱 한 번 넣기 · 위젯에서 화면 열기 =====
  {
  const phone19 = (g = {}, o = {}) => app({ widgets: 1, ...g }, { key: false, ...o }), D19 = '2026-12-25';
  const wid = page => page.evaluate(() => JSON.parse(localStorage.getItem('__wid') || '{"id":"w1","n":0,"taps":[]}')), quiet = async page => { await wait(page, 30); await page.evaluate(async () => { await LR_WIDGET.idle(); await saveChain; await LR_WIDGET.idle(); }); };
  const pushed = async page => { await wait(page, 820); await quiet(page); return wid(page); };
  // 위젯에서 누름: WidgetStore처럼 번호를 붙여 쌓고, 앱이 살아 있으면 알림
  const tap19 = async (page, list, tell = true) => { await page.evaluate(([list, tell]) => { const w = JSON.parse(localStorage.getItem('__wid') || '{"id":"w1","n":0,"taps":[]}'); list.forEach(t => w.taps.push({ i: ++w.n, t: Date.now(), d: TODAY_STR, x: '', f: null, ...t })); localStorage.setItem('__wid', JSON.stringify(w)); if (tell) window.__g.on.widgetTap?.forEach(f => f({})); }, [list, tell]); await quiet(page); };
  const go19 = async (page, to) => { await page.evaluate(to => window.__g.on.widgetGo.forEach(f => f({ to })), to); await quiet(page); await wait(page, 120); return page.evaluate(() => ({ tab: activeTab, d: selectedDate, y: Math.round(scrollY), open: LR_NATIVE.modals.filter(id => { const m = document.getElementById(id); return m && (m.classList.contains('ms3-modal-backdrop') ? m.classList.contains('is-open') : !m.classList.contains('hidden')); }).join() })); };

  await scenario('P19-A', async open => {
    const { page: w } = await open(N45); check('P19-A1', '웹에서는 그대로: 위젯 코드는 있어도 아무것도 하지 않음', await w.evaluate(() => { switchTab('monthly'); return !!document.getElementById('lr365-home-widget') && typeof window.LR_WIDGET === 'undefined' && !document.getElementById('v6Acc-widget'); }));
    const { page } = await open(phone19({ cals: [{ id: '2', title: '내 캘린더', accountName: 'SECRET@home.example', ownerAccount: 'SECRET@home.example', visible: true }], events: [{ id: '10', masterId: '10', title: 'SECRET 팀 회식', calendarId: '2', startDate: Date.parse('2026-12-29T18:00:00+09:00'), endDate: Date.parse('2026-12-29T20:00:00+09:00'), isAllDay: false, availability: 0, status: 'confirmed', isPartOfSeries: false }] }, {}));
    const a = await pushed(page), s = a.snap, days = Object.keys(s.days), n0 = await page.evaluate(() => window.__g.puts), sat = s.days['2026-12-26'], fri = s.days[D19];
    check('P19-A2', '앱을 열면 이번 주 월요일부터 2주치 요약을 넘김: 할 일 · 러닝 처방 · 시각 · 달리는 순서', days.length === 14 && days[0] === '2026-12-21' && days[13] === '2027-01-03' && sat.run.cat === 'LSD' && sat.run.km === 16 && sat.run.time === '07:00~08:30' && sat.run.line.length > 5 && sat.slots.some(x => x[4] === 'workout') && !fri.run && fri.rec === false && fri.fast === undefined && s.races.length === 5 && s.top['2026-12-21'].length === 3, { days, sat: sat.run, fri });
    await page.evaluate(() => { toggleFastingSuccess(); }); const b = await pushed(page), n1 = await page.evaluate(() => window.__g.puts); await page.evaluate(() => { saveState(); renderAll(); }); await pushed(page); const n2 = await page.evaluate(() => window.__g.puts);
    check('P19-A3', '앱에서 기록하면 위젯에도 바로 넘김 · 바뀐 것이 없으면 다시 보내지 않음', b.snap.days[D19].fast === true && b.snap.days[D19].rec && n1 === n0 + 1 && n2 === n1, { n0, n1, n2 });
    await page.evaluate(() => localStorage.setItem('__cal', 'granted')); await page.evaluate(() => window.lrCalOn()); await page.waitForFunction(() => window.LR_CAL.look()?.length > 0); const c = await pushed(page), raw = JSON.stringify(c.snap);
    check('P19-A4', '달력과 겹치면 시각만 넘기고 일정 이름 · 계정 · 키는 넘기지 않음', c.snap.days['2026-12-29'].run.hit === '18:00' && !/SECRET|회식|home\.example/.test(raw) && !/gemini|api_?key|token/i.test(raw), c.snap.days['2026-12-29'].run);
    await page.evaluate(() => { enterDemoMode(); renderAll(); }); await wait(page, 200); const n3 = await page.evaluate(() => window.__g.puts); await page.evaluate(() => { addWater(500); window.__g.ev.appStateChange({ isActive: false }); }); await tap19(page, [{ k: 'water', x: '250', v: 250, f: 0 }]); const demo = [await page.evaluate(() => window.__g.puts), (await wid(page)).taps.length]; await page.evaluate(() => { exitDemoMode(); window.__g.ev.appStateChange({ isActive: true }); }); await wait(page, 100); await quiet(page);
    check('P19-A5', '데모를 보는 동안에는 위젯을 건드리지 않고, 끝내면 그 사이 누른 것을 진짜 기록에 넣음', demo[0] === n3 && demo[1] === 1 && await page.evaluate(d => state.days[d].waterMl === 250, D19) && (await wid(page)).taps.length === 0, { n3, demo });
  });

  // 앱의 단추로만 기록을 만들고(FILL), 위젯의 각 단추를 앱에서 눌렀을 때의 답을 모음(CASE). WidgetModelTest.java가 같은 파일로 위젯의 계산을 확인함
  const FILL = seed => {
    let s = seed; const r = n => (s = s * 16807 % 2147483647) % n, mon = getMondayYmd(TODAY_STR); if (!seed) return;
    for (let d = addDaysYmd(mon, -3); d <= TODAY_STR; d = addDaysYmd(d, 1)) {
      if (r(6) === 0) continue; selectedDate = d;
      const acts = [toggleFastingSuccess, toggleSobriety, quickToggleWorkout, toggleMeditationDone, quickToggleReadingVerdict, () => addReadPages(10), () => addWater(500), () => onWakeTimeChange(['04:55', '05:25', '05:31', '06:40'][r(4)]), toggleSobriety, toggleFastingSuccess];
      for (let i = r(16); i > 0; i--) acts[r(acts.length)](); const slots = slotsForDate(d); for (let i = r(12); i > 0; i--) toggleTimetableSlot(d, slots[r(slots.length)].id);
      const p = ms3PlanFor(d); if (p?.km > 0 && r(3) === 0) Object.assign(ensureDayRecord(d).run, { logged: true, type: 'Easy', km: p.km - r(3) / 10, durationSec: 2000 + r(3000) });
      if (r(3) === 0) ensureDayRecord(d).closing = { at: '21:10', on: d, ...(r(2) ? { late: true } : {}) }; if (r(2)) ms3SetCondition('painScore', r(4)); if (r(2)) LR_P45.setRev(d, { rate: 1 + r(5) });
    }
    selectedDate = TODAY_STR; const top = ensureWeekPlan(mon).top3Work; top[0].title = '보고서 마무리'; top[2].title = '예산 정리'; top[2 * r(2)].done = true; saveState(); renderAll();
  };
  // 폰 안 시험(WidgetTest)이 그림으로 그려 보는 하루: 잠 · 습관 · 러닝이 고르게 적힌 목요일
  const NICE = () => {
    const mon = getMondayYmd(TODAY_STR); for (let d = addDaysYmd(mon, -11); d < TODAY_STR; d = addDaysYmd(d, 1)) { const r = ensureDayRecord(d); r.sober = true; }
    for (let d = mon; d <= TODAY_STR; d = addDaysYmd(d, 1)) {
      const r = ensureDayRecord(d), now = d === TODAY_STR; selectedDate = d; onWakeTimeChange(now ? '05:05' : '05:10'); toggleFastingSuccess(); if (d !== addDaysYmd(mon, 1)) toggleMeditationDone(); if (!now) addReadPages(20); else addReadPages(10); addWater(now ? 1000 : 2000);
      slotsForDate(d).filter(s => !s.link && (now ? s.end <= '12:00' : s.start < '20:00')).forEach(s => toggleTimetableSlot(d, s.id)); const p = ms3PlanFor(d); if (!now && p?.km > 0) { Object.assign(r.run, { logged: true, type: 'Easy', km: p.km, durationSec: p.km * 290 }); syncLinkedSlots(r, d, 'workout', true); }
    }
    selectedDate = TODAY_STR; Object.assign(ensureDayRecord(TODAY_STR), { sleep: { durationMin: 402, hrvAvg: 58, rhr: 47 }, condition: { rhr: 47, hrv: 58, painScore: 0, painArea: '' } }); const top = ensureWeekPlan(mon).top3Work; ['문서 점검', '자동화 정리', '월말 결산'].forEach((x, i) => { top[i].title = x; top[i].done = i === 0; }); saveState(); renderAll();
  };
  const CASE = name => {
    const d = TODAY_STR, mon = getMondayYmd(d), sun = addDaysYmd(mon, 6), was = JSON.stringify(state), rec = () => getDayRecord(d), n = new Date(), diff = [];
    const is = () => { const v = evaluateExcelVerdicts(d, rec()), e = p45Debug.evalDay(d), p = p45Debug.period(mon, sun), a = LR_P41.agg(mon, sun); return { habits: [v.wake, v.fasting, v.workout, v.reading, v.meditation, v.sober].join(' '), score: `${v.passedCount}/${v.applicableCount}`, day: `${e.ok}/${e.tot}`, week: p.pct ?? -1, sober: calcSobrietyStreak(d), on: e.items.filter(x => x.id && x.on).map(x => x.id).join(' '), book: getActiveBook().title, km: `${Math.round(a.act * 10) / 10}/${Math.round(a.now * 10) / 10}` }; };
    const GET = { fast: () => rec().fastingSuccess, sober: () => rec().sober, work: () => rec().workoutDone, med: () => rec().meditationDone, read: () => rec().readingManualDone, water: () => rec().waterMl || 0, pages: () => rec().pagesReadToday || 0, book: () => getActiveBook().id, pain: () => rec().condition?.painScore, rate: () => LR_P45.revOf(d).rate || 0, slot: x => p45Debug.evalDay(d).items.find(i => i.id === x).on, top: x => getWeekPlan(mon).top3Work[x.split('/')[1]].done };
    const DO = { fast: toggleFastingSuccess, sober: toggleSobriety, work: quickToggleWorkout, med: toggleMeditationDone, read: quickToggleReadingVerdict, water: x => addWater(Number(x)), pages: x => addReadPages(Number(x)), book: () => { const r = LR_READ.reading(); state.activeBookId = r[(r.indexOf(getActiveBook()) + 1) % r.length].id; }, pain: x => ms3SetCondition('painScore', Math.max(0, Math.min(10, (rec().condition?.painScore || 0) + Number(x)))), rate: x => { p46Open(d); p46Rate(Number(x)); p46Close(); }, slot: x => toggleTimetableSlot(d, x), top: x => { ensureWeekPlan(mon); toggleWorkTop3(Number(x.split('/')[1])); } };
    const buttons = [...['fast', 'sober', 'work', 'med', 'read'].map(k => [k, '']), ['water', '250'], ...(rec().waterMl ? [['water', '-250']] : []), ['pages', '10'], ...(rec().pagesReadToday ? [['pages', '-10']] : []), ...(LR_READ.reading().length > 1 ? [['book', '']] : []), ['pain', '1'], ['pain', '-1'], ['rate', '3'], ['rate', '5'], ...slotsForDate(d).map(s => ['slot', s.id]), ...getWeekPlan(mon).top3Work.flatMap((w, i) => (w.title ? [['top', `${mon}/${i}`]] : []))];
    const base = is(), snap = LR_WIDGET.summary(), kept = o => JSON.stringify([o.days[d], o.books, o.weeks[mon], o.activeBookId]); snap.days = Object.fromEntries(Object.entries(snap.days).slice(0, 8));      // 뒤쪽 날짜는 답과 상관없어 견본에서 뺌
    const taps = buttons.map(([k, x]) => {
      state = JSON.parse(was); const f = GET[k](x) ?? null, b = k === 'pages' ? { b: getActiveBook().id } : {}, link = k === 'slot' ? slotsForDate(d).find(s => s.id === x).link : k === 'work' ? 'workout' : k === 'read' ? 'reading' : ''; if ((link === 'workout' && hasWorkoutData(rec())) || (link === 'reading' && rec().pagesReadToday >= 20)) return { k, x, lock: true };
      DO[k](x); const v = GET[k](x) ?? null, after = is(), own = kept(state); state = JSON.parse(was); LR_WIDGET.use({ d, k, x, v, f, ...b }); if (kept(state) !== own) diff.push([k, x, own, kept(state)]);
      return { k, x, v, ...b, is: Object.fromEntries(Object.entries(after).filter(([q, w]) => w !== base[q])) };      // 바뀐 것만
    });
    state = JSON.parse(was); saveState(); renderAll(); return { diff, one: { name, today: d, now: n.getHours() * 60 + n.getMinutes(), is: base, taps, snap } };
  };
  const CASEFILE = join(ROOT, 'mobile/android/app/src/test/resources/widget-cases.json');
  await scenario('P19-B', async open => {
    const { page } = await open(phone19({}, { now: '2026-12-26T09:05:00+09:00' })), base = await page.evaluate(() => JSON.stringify(state)), out = [], diff = [];
    for (const [name, now, seed, mode] of [['처음 쓰는 날', '2026-12-26T09:05:00+09:00', 0], ['토요일 아침', '2026-12-26T09:05:00+09:00', 11], ['화요일 낮', '2026-12-29T14:20:00+09:00', 27], ['수요일 새벽', '2026-12-30T04:40:00+09:00', 35], ['수요일 밤 · 마감한 뒤', '2026-12-30T21:45:00+09:00', 52], ['금요일(회복일) 저녁', '2027-01-01T20:10:00+09:00', 64], ['신정 저녁 · 쉬는 날 시간표', '2027-01-01T20:10:00+09:00', 71], ['일요일 밤', '2027-01-03T23:30:00+09:00', 78], ['월요일 낮 · 원래 시간표', '2026-12-28T12:00:00+09:00', 93, 'original'], ['목요일 낮 · 고르게 적은 날', '2026-12-31T14:20:00+09:00', -1]]) {
      await at(page, now); await page.evaluate(([b, mode]) => { checkDateRollover(); state = normalizeState(JSON.parse(b)); selectedDate = TODAY_STR; if (mode) setScheduleMode(mode); renderAll(); }, [base, mode]); if (/신정/.test(name)) await page.evaluate(() => LR_OFF.set([TODAY_STR], true)); await page.evaluate(seed < 0 ? NICE : FILL, seed); if (/마감/.test(name)) await page.evaluate(() => { ensureDayRecord(TODAY_STR).closing = { at: '21:10', on: TODAY_STR }; });
      const r = await page.evaluate(CASE, name); out.push(r.one); diff.push(...r.diff.map(x => [name, ...x]));
    }
    const text = `[\n${out.map(c => JSON.stringify(c)).join(',\n')}\n]\n`; if (process.env.WRITE_CASES) { mkdirSync(dirname(CASEFILE), { recursive: true }); writeFileSync(CASEFILE, text); }
    const n = out.reduce((s, c) => s + c.taps.length, 0), kinds = new Set(out.flatMap(c => c.taps.map(t => t.k))); check('P19-B1', '위젯에서 누른 것을 넣은 결과가 앱에서 그 단추를 누른 결과와 똑같음 (열 상황 × 모든 단추)', diff.length === 0 && n > 200 && kinds.size === 12, { n, diff: diff.slice(0, 2) });
    check('P19-B2', '안드로이드 쪽 시험(WidgetModelTest)이 쓰는 견본이 지금 앱의 답과 같음 (다르면: WRITE_CASES=1 ONLY=P19-B npm test)', existsSync(CASEFILE) && readFileSync(CASEFILE, 'utf8') === text, { bytes: text.length });
  });

  await scenario('P19-C', async open => {
    const start = phone19({}, { seed: { __wid: JSON.stringify({ id: 'w1', n: 3, taps: [{ i: 1, t: 1, d: '2026-12-24', k: 'sober', x: '', v: true, f: null }, { i: 2, t: 2, d: D19, k: 'water', x: '250', v: 250, f: 0 }, { i: 3, t: 3, d: D19, k: 'water', x: '250', v: 500, f: 250 }] }) } }), { page, ctx } = await open(start); await pushed(page);
    const a = await wid(page), s = await stored(page), ui = await T(page, '#tab-today'); check('P19-C1', '앱이 꺼져 있을 때 누른 것: 앱을 열면 누른 날짜의 기록에 들어가고 저장됨 → 위젯의 대기 목록이 비워짐', s.days['2026-12-24'].sober === true && s.days[D19].waterMl === 500 && s.widgetTaps.id === 'w1' && s.widgetTaps.n === 3 && a.taps.length === 0 && a.snap.days[D19].water === 500 && a.snap.sober === 0 && a.snap.days['2026-12-24'].sober === true && /0\.50L/.test(ui), { taps: s.widgetTaps, left: a.taps, ui: /[\d.]+L \/ 2\.00L/.exec(ui)?.[0] });
    await tap19(page, [{ k: 'fast', v: true }, { k: 'pages', x: '10', v: 10, f: 0 }]); const b = await page.evaluate(d => [state.days[d].fastingSuccess, state.days[d].pagesReadToday, state.books[0].currentPages, evaluateExcelVerdicts(d, state.days[d]).fasting, document.getElementById('btnFastingCheck').innerText], D19);
    check('P19-C2', '앱이 떠 있을 때 누르면 바로 화면까지 바뀜 · 읽은 쪽수는 읽는 책에도 더해짐', b[0] === true && b[1] === 10 && b[2] === 220 && b[3] === 'ok' && /O|성공/.test(b[4]) && (await wid(page)).taps.length === 0, b);
    // 저장은 됐는데 위젯에 알리기 전에 앱이 꺼짐
    await page.evaluate(() => { window.__g.stay.widgetPut = 'io'; }); await tap19(page, [{ k: 'water', x: '250', v: 750, f: 500 }]); const left = (await wid(page)).taps.length, mid = (await stored(page)).days[D19].waterMl; await page.reload(); await ready(page); await pushed(page); const c = [(await stored(page)).days[D19].waterMl, (await wid(page)).taps.length];
    check('P19-C3', '기록은 저장됐지만 위젯에 알리기 전에 앱이 꺼져도 두 번 들어가지 않음', left === 1 && mid === 750 && c.join() === '750,0', { left, mid, c });
    // 저장에 실패하면 지우지 않음
    await page.evaluate(() => { window.__w0 = writeStateNow; writeStateNow = async () => false; }); await tap19(page, [{ k: 'water', x: '250', v: 1000, f: 750 }]); const kept = (await wid(page)).taps.length; await page.evaluate(() => { writeStateNow = window.__w0; }); await tap19(page, [{ k: 'med', v: true }]); const d = [(await stored(page)).days[D19].waterMl, (await stored(page)).days[D19].meditationDone, (await wid(page)).taps.length];
    check('P19-C4', '저장하지 못했으면 대기 목록에 남겨 두었다가 다음에 함께 저장 (물은 한 번만 더함)', kept === 1 && d.join() === '1000,true,0', { kept, d });
    await page.evaluate(() => { addWater(500); }); await tap19(page, [{ k: 'water', x: '250', v: 1250, f: 1000 }]); const e = await page.evaluate(d => state.days[d].waterMl, D19); await page.evaluate(() => { const w = JSON.parse(localStorage.getItem('__wid')); w.id = 'w2'; w.n = 0; w.taps = []; localStorage.setItem('__wid', JSON.stringify(w)); }); await tap19(page, [{ k: 'water', x: '-250', v: 1500, f: 1750 }]); const f = await page.evaluate(d => [state.days[d].waterMl, state.widgetTaps.id, state.widgetTaps.n], D19);
    check('P19-C5', '그 사이 앱에서도 물을 더했으면 둘 다 더해짐 · 위젯 저장 파일이 새로 생겨 번호가 1부터여도 빠뜨리지 않음', e === 1750 && f.join() === '1500,w2,1', { e, f });
    await ctx.close();
    const { page: q } = await open(phone19()); await wait(q, 100); await q.evaluate(d => { const r = ensureDayRecord(d); Object.assign(r.run, { logged: true, type: 'Easy', km: 5, durationSec: 1700 }); r.pagesReadToday = 25; r.wakeTime = '05:00'; saveState(); renderAll(); }, D19); await tap19(q, [{ k: 'work', v: false }, { k: 'read', v: false }, { k: 'wake', v: '09:10', f: '' }, { k: 'slot', x: 'no-such', v: true }, { k: 'top', x: '2026-12-21/9', v: true }, { k: 'zzz', v: 1 }, { k: 'pain', x: '1', v: 99 }, { k: 'rate', x: '4', v: 4, f: 0 }]);
    const g = await q.evaluate(d => { const r = state.days[d], v = evaluateExcelVerdicts(d, r); return [v.workout, r.workoutDone, v.reading, r.readingManualDone, r.wakeTime, r.condition.painScore, r.dayReview.rate, Object.keys(r.slotChecks).includes('no-such')]; }, D19);
    check('P19-C6', '그 사이 들어온 러닝 기록 · 읽은 쪽수 · 기상 시각이 우선 · 없는 칸이나 이상한 값은 건너뜀', g.join() === 'ok,,ok,,05:00,10,4,false' && (await wid(q)).taps.length === 0, g);
    await q.evaluate(() => { switchTab('workout'); p4SetOpen('log', true); }); await q.fill('#runKmInput', '7.7'); await tap19(q, [{ k: 'sober', v: true }]); const typing = await q.evaluate(() => document.activeElement.id); await q.evaluate(() => document.activeElement.blur()); await tap19(q, [{ k: 'sober', v: false, f: true }]); check('P19-C7', '앱에 적다 만 러닝 기록은 위젯을 눌러도 지워지지 않음', typing === 'runKmInput' && await q.inputValue('#runKmInput') === '7.7' && await q.evaluate(d => state.days[d].sober === false, D19), typing);
  });

  await scenario('P19-D', async open => {
    const { page } = await open(phone19({ go: 'close' })); await wait(page, 300); await quiet(page); const cold = await page.evaluate(() => [activeTab, document.getElementById('p46Sheet').classList.contains('is-open'), document.getElementById('p46Title').textContent]); await clearToast(page);
    check('P19-D1', "앱이 꺼져 있을 때 위젯의 '하루 마감'을 누르면 앱이 열리면서 바로 마감 화면", cold[0] === 'today' && cold[1] && /12\/25/.test(cold[2]), cold);
    await page.evaluate(() => { onPickDate('2026-12-20'); }); const r = {}; for (const to of ['run', 'table', 'body', 'top', 'week', 'today', 'close']) r[to] = await go19(page, to); const seen = await page.evaluate(() => { const q = id => { const b = document.getElementById(id)?.getBoundingClientRect(); return !!b && b.height > 0 && b.top < innerHeight && b.bottom > 0; }; return q('p46Sheet'); });
    check('P19-D2', '위젯의 각 칸은 오늘 날짜의 해당 화면을 엶 · 열려 있던 창은 닫힘', ['today', 'table', 'top', 'run', 'week', 'body', 'close'].map(k => `${r[k].tab}/${r[k].open}`).join() === 'today/,timetable/,timetable/,workout/,workout/,today/,today/p46Sheet' && Object.values(r).every(x => x.d === D19) && seen, r);
    await go19(page, 'body'); const body = await page.evaluate(() => { const b = document.getElementById('ms3ConditionCard').getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), innerHeight, p4IsOpen('run')]; }); await go19(page, 'top'); const top = await page.evaluate(() => { const b = document.getElementById('v6Acc-weekplan').getBoundingClientRect(); return [Math.round(b.top), innerHeight]; });
    check('P19-D3', '아침 컨디션 · 이번 주 핵심 업무는 그 카드가 화면에 보이게 펼치고 옮김', body[0] < body[2] && body[1] > 0 && body[3] && top[0] < top[1] && top[0] > -5, { body, top });
    const s = await go19(page, 'sync'), n = await page.evaluate(() => document.getElementById('p50Sheet')?.classList.contains('is-open')); await go19(page, 'nowhere'); await page.evaluate(() => p50Close()); check('P19-D4', "'동기화'는 연결 전이면 연결 창을, 모르는 이름이면 아무것도 하지 않음", s.tab === 'today' && n === true, { s, n });
    const { page: k } = await open(phone19({ list: [] }, { key: true, init: undefined })); await wait(k, 400); await k.evaluate(() => { window.__g.calls.length = 0; }); await go19(k, 'sync'); await wait(k, 200); check('P19-D5', '연결돼 있으면 바로 동기화를 시작함', await k.evaluate(() => window.__g.calls.some(c => /^garmin(Token|List)$/.test(c[0]) || c[0] === 'http')), await k.evaluate(() => window.__g.calls.map(c => c[0]).slice(0, 6)));
    const { page: d } = await open(phone19()); await pushed(d); await clearToast(d); const goes = to => d.evaluate(to => { window.__g.on.widgetGo.forEach(f => f({ to })); return [activeTab, !!document.getElementById('p46Sheet')?.classList.contains('is-open'), (getDayRecord(TODAY_STR).waterMl || 0), getDayRecord(TODAY_STR).sober ?? null]; }, to), then = async () => { await quiet(d); return d.evaluate(() => [activeTab, !!document.getElementById('p46Sheet')?.classList.contains('is-open'), (getDayRecord(TODAY_STR).waterMl || 0), getDayRecord(TODAY_STR).sober ?? null]); };
    const w0 = await d.evaluate(() => (getDayRecord(TODAY_STR).waterMl || 0)); await tap19(d, [{ k: 'water', x: '250', v: w0 + 250, f: w0 }], false); const a1 = await goes('run'), a2 = await then(); await tap19(d, [{ k: 'sober', v: true }], false); const c1 = await goes('close'), c2 = await then();
    check('P19-D6', '위젯에서 열면 화면부터 바뀌고 누른 것은 이어서 들어감 · 하루 마감은 누른 것까지 넣은 다음에 열림', a1[0] === 'workout' && a1[2] === w0 && a2[2] === w0 + 250 && a2[0] === 'workout' && c1[1] === false && c2[1] === true && c2[3] === true && c2[0] === 'today', { w0, a1, a2, c1, c2 });
  });

  await scenario('P19-E', async open => {
    const { page } = await open(phone19({ widgets: 0 })); await wait(page, 200); await page.evaluate(() => { switchTab('monthly'); p4SetOpen('widget', true); }); await quiet(page); const at0 = await T(page, '#v6Acc-widget'); await page.click('#lrWidgetAdd'); await quiet(page); const n = await page.evaluate(() => window.__g.pinned);
    check('P19-E1', "월간 리포트에 '홈 화면 위젯' 칸: 추가 단추를 누르면 폰의 위젯 추가 창을 부름", n === 1 && /홈 화면에 위젯 추가/.test(at0) && /5칸 × 7칸/.test(at0) && !/사용 중/.test(at0), { n, at0: at0.slice(0, 200) });
    await page.evaluate(() => { window.__g.widgets = 1; }); await page.uncheck('#lrWidgetBody input[value="days"]'); await page.uncheck('#lrWidgetBody input[value="fill"]'); await page.check('#lrWidgetBody input[value="days"]'); await quiet(page); const h = (await wid(page)).snap.hide, sum = await T(page, '#v6Sum-widget'); await page.reload(); await ready(page); await page.evaluate(() => { switchTab('monthly'); p4SetOpen('widget', true); }); await quiet(page);
    const st = await page.evaluate(async () => { const b = [...document.querySelectorAll('#lrWidgetBody input')]; return { on: b.map(x => `${x.value}:${x.checked}`).join(' '), inState: JSON.stringify(state).includes('"hide"'), names: b.every(x => x.labels.length === 1) }; });
    check('P19-E2', '위젯에 보일 칸을 켜고 끄면 바로 넘어가고, 다시 열어도 그대로 · 이 폰의 설정이라 백업에는 없음', h.join() === 'fill' && sum === '사용 중' && st.on === 'now:true run:true habit:true fill:false part:true week:true days:true' && !st.inState && st.names, { h, sum, st });
    const { page: x } = await open(phone19({ widgets: 0, pin: false }, { device: { ...devices['iPhone SE'], viewport: { width: 320, height: 640 } } })); await x.setViewportSize({ width: 320, height: 640 }); await wait(x, 200); await x.evaluate(() => { switchTab('monthly'); p4SetOpen('widget', true); }); await quiet(x); const how = await T(x, '#lrWidgetBody');
    const box = await x.evaluate(() => { const m = document.getElementById('v6Acc-widget'), all = [...m.querySelectorAll('*')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 321).length, small: all.filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).length }; });
    check('P19-E3', '위젯 추가 창을 지원하지 않는 홈 화면이면 직접 놓는 방법을 알려 줌 · 320px에서 넘침 없음 · 11px 미만 없음', /빈 곳을 길게 누르고/.test(how) && !/추가$/m.test(how) && box.w <= 320 && !box.out && !box.small, { how: how.slice(0, 160), box });
  });

  await scenario('P19-F', async () => {
    const main = join(ROOT, 'mobile/android/app/src/main'), read = p => readFileSync(join(main, p), 'utf8'), man = read('AndroidManifest.xml'), views = read('java/app/liferhythm365/WidgetViews.java'), plug = read('java/app/liferhythm365/LifeRhythmPlugin.java'), info = read('res/xml/widget_info.xml'), html = readFileSync(join(ROOT, 'index.html'), 'utf8'), js = html.slice(html.indexOf('id="lr365-home-widget"'));
    const parts = [...views.matchAll(/section\("(\w+)", R\.id/g)].map(m => m[1]).sort().join(), mine = [.../const PART = \{([^}]*)\}/.exec(js)[1].matchAll(/(\w+): '/g)].map(m => m[1]).sort().join(), opens = new Set([...views.matchAll(/open\(c, "(\w+)"\)|press\([^;]*?, "(\w+)"\)/g)].map(m => m[1] || m[2])), goes = new Set([.../const GO = \{([\s\S]*?)\n {2}\};/.exec(js)[1].matchAll(/(\w+): \(\) =>/g)].map(m => m[1])), calls = [...new Set([...js.matchAll(/N\.(widget\w+)\(/g)].map(m => m[1]))];
    check('P19-F1', '위젯과 앱이 같은 이름을 씀: 칸 이름 · 여는 화면 · 플러그인 함수', parts === mine && parts.split(',').length === 7 && [...opens].every(o => goes.has(o)) && opens.size >= 7 && calls.length === 5 && calls.every(c => new RegExp(`@PluginMethod\\s+public void ${c}\\(`).test(plug)) && /getData\(\)\.optLong\("upTo"\)/.test(plug), { parts, mine, opens: [...opens], goes: [...goes], calls });
    const xml = readdirSync(join(main, 'res/layout')).filter(f => /^w/.test(f)).map(f => read(`res/layout/${f}`)).join('\n') + read('res/values/widget_styles.xml'), sizes = [...xml.matchAll(/textSize[^0-9]*([\d.]+)(sp|dp)/g)].map(m => [Number(m[1]), m[2]]);
    check('P19-F2', '위젯: 5칸 × 7칸으로 놓이고 크기를 바꿀 수 있음 · 밖에서는 부를 수 없음 · 글자는 11sp 이상', /targetCellWidth="5"/.test(info) && /targetCellHeight="7"/.test(info) && /resizeMode="horizontal\|vertical"/.test(info) && /<receiver\s+android:name="\.HomeWidget"\s+android:exported="false"/.test(man) && sizes.length > 10 && sizes.every(([n, u]) => n >= 11 && u === 'sp'), sizes.filter(([n, u]) => n < 11 || u !== 'sp'));
  });
  }
  /* P19-END */

  // ===== P20. SWing 5.5: 읽는 책 — 여러 권을 함께 · 읽던 쪽부터 등록 · 지금 쪽 적기 · 저자 =====
  {
  const N20 = { now: '2026-12-28T06:10:00+09:00' }, D20 = '2026-12-28';
  const shelf = page => page.evaluate(() => [...document.querySelectorAll('#lrBooks li')].map(li => li.innerText.replace(/\s+/g, ' ').trim() + (li.querySelector('[data-at]') ? ` @${li.querySelector('[data-at]').value}` : ''))), at = (id, a, n) => `#lrBooks [data-book="${id}"] [data-a="${a}"]${n ? `[data-n="${n}"]` : ''}`;
  const day20 = (page, d = D20) => page.evaluate(d => { const r = getDayRecord(d); return [r.pagesReadToday, r.readLog || null, evaluateExcelVerdicts(d, r).reading]; }, d), book = (page, id) => page.evaluate(id => { const b = state.books.find(x => x.id === id); return b && [b.title, b.author ?? null, b.currentPages, b.totalPages, b.done ?? null]; }, id);
  const type20 = async (page, id, v) => { await page.fill(`#lrBooks [data-book="${id}"] [data-at]`, String(v)); await page.press(`#lrBooks [data-book="${id}"] [data-at]`, 'Enter'); await wait(page, 60); }, fill20 = async (page, o) => { for (const [k, v] of Object.entries(o)) await page.fill(`#lrBooks [data-f="${k}"]`, String(v)); };

  await scenario('P20-A', async open => {
    const { page } = await open(N20); const a = await shelf(page), old = await page.evaluate(() => ['currentBookTitleText', 'bookPagesBar', 'bookEditInlineBox', 'v6BtnFinishBook'].map(id => document.getElementById(id).getClientRects().length)), chip = await T(page, '#v6Sum-mind');
    check('P20-A1', '읽는 책이 모두 보임 (제목 · 쪽수 · 진행률) · 한 권만 보이던 예전 칸은 숨김 · 접힌 줄에 권수', a.length === 2 && /아주 작은 습관의 힘.*\/ 360쪽 · 58%.*@210/.test(a[0]) && /다니엘스의 러닝 포뮬러.*\/ 410쪽 · 31%.*@130/.test(a[1]) && old.every(n => n === 0) && /^2권 · 오늘 0쪽/.test(chip), { a, old, chip });
    await page.click('#lrBooks [data-a="new"]'); const ask = async () => { await clearToast(page); await page.click('#lrBooks [data-a="save"]'); return waitToast(page); }, m0 = await ask(); await fill20(page, { title: '  총균쇠 ' }); const m1 = await ask(); await fill20(page, { page: '800', total: '752' }); const m2 = await ask(); await fill20(page, { author: '재레드 다이아몬드', page: '120' }); await page.press('#lrBooks [data-f="total"]', 'Enter'); await wait(page, 80);
    const id = await page.evaluate(() => state.activeBookId), b = await shelf(page), t = await toast(page);
    check('P20-A2', '읽던 책을 중간 쪽부터 넣음: 제목 · 저자 · 읽은 쪽 · 총 쪽수 · 오늘 읽은 쪽에는 더하지 않음 · 빠졌거나 맞지 않는 칸은 알려 줌', /제목을/.test(m0) && /총 쪽수를/.test(m1) && /총 쪽수보다 커요/.test(m2) && b.length === 3 && /^총균쇠 재레드 다이아몬드.*\/ 752쪽 · 15%.*@120$/.test(b[2]) && /120쪽부터/.test(t) && (await day20(page))[0] === 0 && (await page.evaluate(d => !!state.days[d], D20)) === false, { m0, m1, m2, b, t });
    await clearToast(page); await type20(page, id, 145); const c = await day20(page), t1 = await toast(page), d = (await stored(page)).days[D20];
    check('P20-A3', '지금 쪽만 적으면 나아간 만큼이 오늘 읽은 쪽: 120 → 145 = 25쪽, 독서 O · 아침 독서 칸도 체크', c[0] === 25 && c[1][id] === 25 && c[2] === 'ok' && /120 → 145쪽\. 오늘 총 25쪽/.test(t1) && d.pagesReadToday === 25 && d.slotChecks.o_2 === true && /오늘 25쪽/.test((await shelf(page))[2]), { c, t1 });
    await type20(page, id, 130); const e = await day20(page); await type20(page, id, 100); const f = await day20(page), fb = await book(page, id);
    check('P20-A4', '잘못 적은 쪽을 뒤로 고치면 오늘 읽은 쪽도 그만큼 줄고, 오늘 적은 것보다 더 빼지는 않음', e[0] === 10 && e[2] === 'bad' && f[0] === 0 && !f[1][id] && fb[2] === 100, { e, f, fb });
    await clearToast(page); await type20(page, 'b1', 361); const over = [await toast(page), (await shelf(page))[0], (await day20(page))[0]]; await type20(page, 'b1', ''); const blank = (await shelf(page))[0];
    check('P20-A5', '총 쪽수보다 큰 쪽은 받지 않고 알려 줌 · 비워 두면 그대로', /총 360쪽보다 커요/.test(over[0]) && /@210$/.test(over[1]) && over[2] === 0 && /@210$/.test(blank), { over, blank });
    await page.click(at('b2', 'plus', 10)); await page.click(at(id, 'plus', 20)); await wait(page, 60); const g = [await day20(page), await book(page, 'b1'), await book(page, 'b2'), await book(page, id)];
    check('P20-A6', '+10 · +20은 누른 책에만 더하고 오늘 합계는 함께 셈', g[0][0] === 30 && g[0][1].b2 === 10 && g[0][1][id] === 20 && g[1][2] === 210 && g[2][2] === 140 && g[3][2] === 120 && await page.evaluate(id => getActiveBook().id === id, id), g);
    await page.click(at('b1', 'author')); const foc = await page.evaluate(() => document.activeElement.dataset.f); await fill20(page, { author: '제임스 클리어', page: 350, total: 355 }); await page.click(at('b1', 'save')); await wait(page, 60); const h = [await book(page, 'b1'), await day20(page)]; await page.click(at('b1', 'plus', 20)); await wait(page, 60); const i = [await book(page, 'b1'), await day20(page), (await shelf(page))[0]];
    check('P20-A7', '저자 · 총 쪽수 고치기는 오늘 읽은 쪽에 더하지 않음 · 끝에서는 남은 쪽만 더하고 완독 버튼으로 바뀜', foc === 'author' && h[0].join('|') === '아주 작은 습관의 힘 (Atomic Habits)|제임스 클리어|350|355|false' && h[1][0] === 30 && i[0][2] === 355 && i[1][0] === 35 && i[1][1].b1 === 5 && /100%.*완독 → 서재/.test(i[2]) && !(await page.$(at('b1', 'plus'))), { foc, h, i });
    await page.fill(`#lrBooks [data-book="b2"] [data-at]`, '15'); await page.evaluate(() => { renderAll(); renderTodayTab(); }); await wait(page, 60); const keep = await page.evaluate(() => [document.activeElement.value, document.querySelector('#lrBooks [data-book="b2"] [data-at]') === document.activeElement]); await page.keyboard.type('5'); await page.keyboard.press('Tab'); await wait(page, 120);
    check('P20-A8', '쪽수를 적는 동안 화면이 새로 그려져도 적던 것이 지워지지 않음 · 칸을 벗어나면 저장', keep[0] === '15' && keep[1] && (await book(page, 'b2'))[2] === 155 && (await day20(page))[0] === 50, keep);
  });

  await scenario('P20-B', async open => {
    const { page, o } = await open({ ...N20, viewport: { width: 320, height: 800 } });
    await page.evaluate(() => { state.books = [{ id: 'x1', title: '동물 농장', currentPages: 150, totalPages: 150 }, { id: 'x2', title: '다 읽었지만 서재에 없는 책', currentPages: 90, totalPages: 90 }, { id: 'x3', title: '읽는 중인 책 <b>이름</b>', author: '"홍" & 길동', currentPages: 10, totalPages: 200 }]; state.activeBookId = 'x1'; state.readBooks.unshift({ id: 'rbz', seedId: '', date: '2026-12-01', title: '동물농장', author: '조지 오웰', category: '문학·고전', review: '' }); saveState(); renderAll(); });
    await page.setViewportSize({ width: 320, height: 800 }); const a = await shelf(page), act = await page.evaluate(() => getActiveBook().id), wide = await page.evaluate(() => document.documentElement.scrollWidth);
    check('P20-B1', '5.4까지 쓰던 책: 다 읽어 서재에 있는 책은 목록에서 빠지고, 서재에 없으면 완독 버튼으로 남음 · 이름의 특수문자는 글자 그대로 · 320px에서 넘치지 않음', a.length === 2 && /다 읽었지만 서재에 없는 책.*완독 → 서재/.test(a[0]) && /읽는 중인 책 <b>이름<\/b> "홍" & 길동/.test(a[1]) && act === 'x2' && wide === 320, { a, act, wide });
    await page.click(at('x3', 'edit')); await page.click(at('x3', 'shelf')); await wait(page, 120); const pre = await page.evaluate(() => [document.getElementById('v6NewBookTitle').value, document.getElementById('v6NewBookAuthor').value, document.activeElement.id]); await page.click('button[onclick="window.v6SaveNewReadBook()"]'); await wait(page, 100);
    const s = await stored(page), done = s.books.find(b => b.id === 'x3'), lib = s.readBooks.find(b => b.title === '읽는 중인 책 <b>이름</b>');
    check('P20-B2', '완독 → 서재: 제목과 저자가 채워져 열리고, 저장하면 읽는 책 목록에서 빠짐', pre[0] === '읽는 중인 책 <b>이름</b>' && pre[1] === '"홍" & 길동' && pre[2] === 'v6NewBookReview' && done.done === true && done.currentPages === 200 && lib.author === '"홍" & 길동' && (await shelf(page)).length === 1, { pre, done, lib });
    o.dialogMode = 'dismiss'; await page.click(at('x2', 'edit')); await page.click(at('x2', 'drop')); await wait(page, 60); const no = await page.evaluate(() => state.books.length); await page.evaluate(() => { state.books = state.books.filter(b => b.id === 'x2'); delete state.books[0].done; state.activeBookId = 'x2'; }); o.dialogMode = 'accept'; await page.click(at('x2', 'drop')); await wait(page, 80);
    const empty = await page.evaluate(() => document.getElementById('lrBooks').innerText); await page.evaluate(() => { addReadPages(20); return saveChain; }); await page.reload(); await ready(page); await wait(page, 120); const again = [await shelf(page), await day20(page), await page.evaluate(() => [state.books.length, state.books[0].currentPages, document.getElementById('v6Sum-mind').textContent])];
    check('P20-B3', '목록에서 빼기: 한 번 묻고 뺌 · 마지막 책까지 빼면 빈 목록(예시 책이 다시 생기지 않음) · 책 없이도 읽은 쪽은 기록됨', no === 3 && /읽는 책이 없어요/.test(empty) && again[0].length === 0 && again[1][0] === 20 && again[1][2] === 'ok' && again[2][0] === 1 && again[2][1] === 90 && /^오늘 20쪽/.test(again[2][2]), { no, empty, again });
    const bad = await page.evaluate(() => { const v = normalizeState({ ...JSON.parse(JSON.stringify(state)), days: { '2026-12-27': { pagesReadToday: 30, readLog: { 'b1': 10, "x');alert(1)": 5, b2: -3, b3: 'abc', b4: 99999 } }, '2026-12-26': { pagesReadToday: 5, readLog: 'zz' }, '2026-12-25': { pagesReadToday: 5 } } }); return ['2026-12-27', '2026-12-26', '2026-12-25'].map(d => v.days[d].readLog ?? null); });
    check('P20-B4', '백업 파일의 책별 기록은 안전한 값만 받음', JSON.stringify(bad) === JSON.stringify([{ b1: 10, b4: 2000 }, {}, null]), bad);
  });

  await scenario('P20-C', async open => {
    const { page } = await open(N20);
    await page.evaluate(async () => { for (let i = 1; i <= 14; i++) { const r = ensureDayRecord(addDaysYmd(TODAY_STR, -i)); r.pagesReadToday = 20; if (i <= 3) r.readLog = { b1: 5, b2: 15 }; } saveState(); await saveChain; renderAll(); });
    const p = await page.evaluate(() => window.p4ReadingPace(TODAY_STR)), foot = await page.evaluate(() => document.querySelector('#lrBooks > p').innerText), hub = await T(page, '#v6AiHubBody'); await page.evaluate(() => switchTab('monthly')); const mon = await T(page, '#p4PatternBody');
    check('P20-C1', '여러 권이면 남은 쪽을 모두 더해 완독 예상 (150 + 280 = 430쪽, 하루 20쪽 → 1/19)', p.count === 2 && p.leftAll === 430 && p.etaAllText === '1/19' && /2권에 430쪽 남음 · 하루 20쪽이면 1\/19쯤 모두 다 읽어요/.test(foot) && /함께 읽는 2권, 남은 430쪽 · 최근 속도면 1\/19 모두 완독/.test(hub) && /읽는 책 2권 완독 예상 1\/19/.test(mon), { p, foot, hub: hub.slice(0, 200) });
    check('P20-C2', 'Gemini에는 함께 읽는 책의 제목 · 저자 · 쪽수 · 최근에 읽은 쪽을 보냄', p.books.length === 2 && p.books[0].page === 210 && p.books[0].pagesLast14Days === 15 && p.books[1].pagesLast14Days === 45 && p.books[1].author === '' && await page.evaluate(() => /readingPace\.books는/.test(window.v6RunDailyBriefing.toString())), p.books);
    await page.evaluate(() => { state.books = [{ ...state.books[0], done: false }]; saveState(); switchTab('today'); renderAll(); }); const one = await page.evaluate(() => [document.querySelector('#lrBooks > p').innerText, document.getElementById('lrReadGo').innerText.replace(/\s+/g, ' ')]); await page.evaluate(() => { window.p4SetOpen('mind', false); document.getElementById('lrReadGo').click(); }); await wait(page, 120);
    check('P20-C3', '한 권이면 그 책의 완독 예상 · 서재 위의 "지금 읽는 책"을 누르면 목록이 열림', /^150쪽 남음 · 하루 20쪽이면 1\/5쯤 다 읽어요/.test(one[0]) && /지금 읽는 책 1권/.test(one[1]) && await page.isVisible('#lrBooks li'), one);
  });

  await scenario('P20-D', async open => {
    const { page } = await open(app({ widgets: 1 }, { key: false })), W = '2026-12-25', put = async (v, f) => { await page.evaluate(([v, f]) => { const w = JSON.parse(localStorage.getItem('__wid')); w.taps.push({ i: ++w.n, t: Date.now(), d: TODAY_STR, x: '', k: 'pages', v, f }); localStorage.setItem('__wid', JSON.stringify(w)); window.__g.on.widgetTap.forEach(h => h({})); }, [v, f]); await wait(page, 60); await page.evaluate(async () => { await LR_WIDGET.idle(); await saveChain; }); };
    await wait(page, 900); await type20(page, 'b2', 135); await put(15, 5); const a = [await day20(page, W), await book(page, 'b1'), await book(page, 'b2')]; await type20(page, 'b1', 213); await put(8, 18); const b = [await day20(page, W), await book(page, 'b1'), await book(page, 'b2')];
    check('P20-D1', '위젯의 +10쪽은 마지막에 쪽수를 적은 책에 · −10쪽은 그날 적은 만큼만 되돌림 (이 책부터, 모자라면 다른 책)', a[0][0] === 15 && a[2][2] === 145 && a[1][2] === 210 && b[0][0] === 8 && b[1][2] === 210 && b[2][2] === 138 && b[0][1].b2 === 8 && !b[0][1].b1, { a, b });
    await page.evaluate(() => { state.books.find(x => x.id === 'b1').currentPages = 355; saveState(); }); await type20(page, 'b1', 356); await put(19, 9); const c = [await day20(page, W), await book(page, 'b1')]; await put(9, 19); const d = [await day20(page, W), await book(page, 'b1')];
    check('P20-D2', '책 끝에서 위젯을 눌러도 책 쪽수가 엉키지 않음: 하루 합계는 +10, 책은 총 쪽수까지 · 되돌리면 제자리', c[0][0] === 19 && c[1][2] === 360 && d[0][0] === 9 && d[1][2] >= 355 && d[1][2] <= 356, { c, d });
  });
  }

  // ===== P21. SWing 5.5: 위젯 배경 — 지금 값 보기 · 홈 화면에서 맞추기 · 위젯에 읽는 책 이름 =====
  {
  const phone21 = (g = {}, o = {}) => app({ widgets: 1, ...g }, { key: false, ...o }), wid = page => page.evaluate(() => JSON.parse(localStorage.getItem('__wid') || 'null'));
  const card = async page => { await page.evaluate(() => { switchTab('monthly'); p4SetOpen('widget', true); }); await wait(page, 120); return T(page, '#v6Acc-widget'); };

  await scenario('P21-A', async open => {
    const { page, ctx } = await open(phone21({ widgets: 0 })); await wait(page, 200); const none = await card(page); await ctx.close();
    check('P21-A1', '위젯을 놓기 전에는 배경 칸이 없음 (맞춰 볼 위젯이 없으므로)', !/위젯 배경/.test(none) && /위젯에 보일 칸/.test(none), none.slice(0, 160));
    const { page: q } = await open(phone21()); await wait(q, 200); const a = await card(q); await q.click('#lrWidgetLook'); await wait(q, 100);
    const b = await q.evaluate(() => { const g = window.__g; g.look = { back: 0, card: 60, tone: 'day' }; g.ev.appStateChange({ isActive: true }); return [g.looked, g.puts]; }); await wait(q, 200); const c = await T(q, '#lrWidgetNow');
    check('P21-A2', "'홈 화면에서 맞추기'를 누르면 홈 화면 위의 창을 엶 · 돌아오면 고른 값이 보임", /바탕 100% · 칸 100%/.test(a) && b[0] === 1 && b[1] >= 1 && c === '바탕 없음 · 칸 60% · 밝은 색', { b, c });
    await q.evaluate(() => { window.__g.stay.widgetLook = 1; }); await q.click('#lrWidgetLook'); await wait(q, 100); check('P21-A3', '창을 열지 못하면 홈 화면에서 여는 방법을 알려 줌', /길게 눌러/.test(await T(q, '#toastContainer')));
    await q.setViewportSize({ width: 320, height: 700 }); await wait(q, 80); const box = await q.evaluate(() => { const all = [...document.querySelectorAll('#v6Acc-widget *')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length }; });
    check('P21-A4', '320px: 넘침 없음 · 11px 미만 글자 없음', box.w <= 320 && !box.out && !box.small, box);
  });

  await scenario('P21-B', async open => {
    const { page } = await open(phone21()); const put = async () => { await wait(page, 820); await page.evaluate(() => LR_WIDGET.idle()); return (await wid(page)).snap; }, first = await put(), title = await page.evaluate(() => getActiveBook().title);
    const one = await page.evaluate(() => { const b = state.books[0]; state.books = [{ ...b, id: 'b1', title: '첫째 책', author: '가', currentPages: 10, totalPages: 300, done: false }, { ...b, id: 'b2', title: '둘째  책', author: '나', currentPages: 50, totalPages: 200, done: false }]; state.activeBookId = 'b1'; saveState(); renderAll(); addReadPages(5, 'b2'); return getActiveBook().id; }), two = await put();
    await page.evaluate(() => { state.books.forEach(b => { b.done = true; }); saveState(); renderAll(); }); const none = await put();
    check('P21-B1', '위젯에 넘기는 책: 읽는 책 모두와 마지막에 쪽수를 적은 책 · 읽는 책이 없으면 비움', first.books.length === 2 && first.books[0][0] === first.book && first.books[0][1] === title.trim() && one === 'b2' && two.book === 'b2' && JSON.stringify(two.books) === '[["b1","첫째 책"],["b2","둘째 책"]]' && none.book === '' && !none.books.length, { first: [first.book, first.books], two: [two.book, two.books], none: [none.book, none.books] });
  });
  }
  /* P21-END */

  // ===== P22. SWing 5.5: 앱을 닫아 둔 동안 — 닫아 둬도 워치 기록 받기 · 알림. 폰 쪽(WatchReader · Clash)의 답이 앱의 답과 같은지 견줄 견본도 여기서 만듦 =====
  {
  const CFG22 = 'lifeRhythm365_calendar_v1', T22 = (d, hm) => Date.parse(`${d}T${hm}:00+09:00`);
  const phone22 = (g = {}, o = {}) => app({ widgets: 1, ...g }, { ...o }), snap22 = async page => { await wait(page, 820); return page.evaluate(async () => { await LR_WIDGET.idle(); return JSON.parse(localStorage.getItem('__wid') || '{}').snap || null; }); };
  const sheet22 = async page => { await page.evaluate(() => p50Open()); await wait(page, 60); return T13(page, '#p50SheetBody'); }, now22 = page => T13(page, '#lrAwayNow'), keys22 = page => page.evaluate(() => window.__g.calls.filter(c => c[0] === 'awayKey').map(c => JSON.parse(c[1])));
  const IVKEY = `if (!localStorage.getItem('lifeRhythm365_sync_v1')) { localStorage.setItem('lifeRhythm365_intervals_key_v1', '{"key":"IV-KEY","athlete":"i12345","since":"2026-12-20"}'); localStorage.setItem('lifeRhythm365_sync_v1', '{"source":"intervals"}'); }`;
  const iv22 = (g = {}) => { const a = phone22(g, { key: false }); return { ...a, init: IVKEY + a.init }; };
  const ON22 = `if (!localStorage.getItem('lifeRhythm365_away_v1')) localStorage.setItem('lifeRhythm365_away_v1', '{"bell":"on"}'); if (!localStorage.getItem('__notify')) localStorage.setItem('__notify', 'granted');`;
  const bell22 = (g = {}, o = {}) => { const a = phone22(g, { key: false, ...o }); return { ...a, init: ON22 + a.init }; };
  const month22 = async page => { await page.evaluate(() => { switchTab('monthly'); p4SetOpen('notice', true); }); await wait(page, 80); return T13(page, '#v6Acc-notice'); };

  await scenario('P22-A', async open => {
    const { page: w } = await open(N45); check('P22-A1', '웹에서는 그대로: 받기 · 알림 코드는 있어도 아무것도 하지 않음', await w.evaluate(() => { switchTab('monthly'); return !!document.getElementById('lr365-away') && typeof window.LR_AWAY === 'undefined' && !document.getElementById('v6Acc-notice') && !document.getElementById('lrBellAsk'); }));
    const { page, ctx } = await open(phone22({ list: [], ...watch(month28('2026-12-25')) })); await page.waitForFunction(() => state.days[TODAY_STR]?.sleep?.durationMin > 0); const s = await snap22(page), text = await sheet22(page), day = s.days['2026-12-25'];
    check('P22-A2', '워치를 연결해 두면 저절로 켜짐: 위젯 요약에 받아 올 곳만 실음 (키는 없음) · 워치 기록이 들어온 때도', JSON.stringify(s.away) === '{"src":"garmin","athlete":"","save":false,"hrv":true}' && Array.isArray(s.seen) && Date.now() - day.sync < 1e11 && day.sync > 0 && !day.mine && !/GOOD-KEY|TOKEN/.test(JSON.stringify(s)) && /앱을 닫아 둬도 받기/.test(text), { away: s.away, sync: day.sync, mine: day.mine });
    await page.evaluate(() => { window.__g.away = { ok: Date.parse('2026-12-25T05:42:00+09:00'), at: Date.parse('2026-12-25T05:42:00+09:00'), next: Date.parse('2026-12-26T05:10:00+09:00') }; }); await sheet22(page); const t1 = await now22(page);
    await page.evaluate(() => { window.__g.widgets = 0; }); await sheet22(page); const t2 = await now22(page); await page.evaluate(() => { window.__g.widgets = 1; window.__g.away.err = 'bad_key'; }); await sheet22(page); const t3 = await now22(page); await page.evaluate(() => { window.__g.away = { limited: true }; }); await sheet22(page); const t4 = await now22(page);
    check('P22-A3', '설정 창에 형편을 보여 줌: 마지막 · 다음 · 위젯이 없음 · 키 거절 · 배터리 제한', t1 === '마지막 05:42 · 다음 내일 05:10쯤' && /위젯을 놓으면/.test(t2) && /키가 거절되어/.test(t3) && /배터리 사용이 제한/.test(t4), { t1, t2, t3, t4 });
    await page.evaluate(() => { lrAway('watch', false); }); const off = await snap22(page); await page.evaluate(() => { lrAway('watch', true); lrSet('save', true); }); const on = await snap22(page); await page.reload(); await ready(page); await wait(page, 300);
    check('P22-A4', '끄면 받아 올 곳을 싣지 않음 → 폰이 받으러 가지 않음 · 다시 켜기 · 저절로 저장 설정도 넘김 · 앱을 다시 열어도 남음', !off.away && !off.seen && on.away?.save === true && (await page.evaluate(() => LR_AWAY.pack())).away?.save === true, { off: off.away, on: on.away });
    await page.evaluate(() => { const d = ensureDayRecord(TODAY_STR); d.wakeTime = '05:02'; d.condition = { ...d.condition, hrv: 70 }; saveState(); }); const own = (await snap22(page)).days['2026-12-25']; await page.evaluate(() => { const g = window.__g; ensureDayRecord('2026-12-26').wakeTime = '06:00'; saveState(); }); const bare = (await snap22(page)).days['2026-12-26'];
    check('P22-A5', '직접 고친 칸(기상 · HRV)은 이름을 알려 주어 폰이 받은 값으로 덮지 않게 함 · 워치 기록이 없는 날에 적은 기상도', own.mine?.sort().join() === 'hrv,wake' && own.body[1] === 70 && bare.mine?.join() === 'wake' && !bare.sync, { own: own.mine, bare: bare.mine }); await ctx.close();
  });

  await scenario('P22-B', async open => {
    const { page, ctx } = await open(iv22({ wellness: watch(month28('2026-12-25')).wellness, acts: [] })); await page.waitForFunction(() => state.days[TODAY_STR]?.sleep?.durationMin > 0); const s = await snap22(page), k1 = await keys22(page), raw = JSON.stringify(s);
    check('P22-B1', 'Intervals.icu: 키 사본은 보안 저장소로 한 번만 넘기고 요약에는 선수 번호까지만', k1.length === 1 && k1[0].key === 'IV-KEY' && s.away.src === 'intervals' && s.away.athlete === 'i12345' && !/IV-KEY/.test(raw), { k1, away: s.away });
    await page.evaluate(() => { window.__g.away = { err: 'bad_key', at: Date.now() - 6e5 }; window.__g.ev.appStateChange({ isActive: false }); }); await wait(page, 120); const k2 = await keys22(page); await page.evaluate(() => { window.__g.away = { err: 'bad_key', at: Date.now() + 6e5 }; window.__g.ev.appStateChange({ isActive: false }); }); await wait(page, 120); const k3 = await keys22(page);
    check('P22-B2', '폰은 키가 거절된 줄 아는데 그 뒤 앱에서 통했으면 다시 받게 함 · 앱에서도 통한 적이 없으면 그대로 쉼', k2.length === 2 && k2[1].again === true && k2[1].key === 'IV-KEY' && k3.length === 2, { k2, k3 });
    await page.evaluate(async () => { p50Open(); p50Forget(); }); await wait(page, 120); await page.evaluate(() => document.querySelector('#p50Ask.is-open button[data-i="0"], #p50Ask.is-open .bg-coral, #p50Ask.is-open button')?.textContent); const ask = await T13(page, '#p50Ask.is-open'); if (ask) { await page.locator('#p50Ask.is-open button', { hasText: '끊기' }).first().click(); await wait(page, 200); }
    const k4 = await keys22(page), s4 = await snap22(page); check('P22-B3', '연결을 끊으면 키 사본도 지우고 받기도 멈춤', k4[k4.length - 1].key === '' && !s4.away, { ask, k4, away: s4.away }); await ctx.close();
  });

  // 폰 쪽(WatchReader.java)이 같은 답을 같은 뜻으로 읽는지: 가짜 서버의 답(raw)과, 앱이 그 답을 받아 적은 기록(night · did)
  const WATCHFILE = join(ROOT, 'mobile/android/app/src/test/resources/watch-cases.json'), D22 = '2026-12-25';
  await scenario('P22-C', async open => {
    const F = night(D22), Y = night('2026-12-24', { wake: '05:31' }), L = (id, at, km, sec, more = {}) => ({ activityId: id, activityName: '러닝', activityType: { typeId: 1, typeKey: 'running' }, startTimeLocal: `${D22} ${at}:00`, distance: km * 1000, duration: sec, ...more }), A = (id, at, km, sec, more = {}) => ({ id, type: 'Run', name: '러닝', start_date_local: `${D22}T${at}:00`, distance: km * 1000, moving_time: sec, elapsed_time: sec + 40, ...more });
    const g = (name, o) => ({ name, src: 'garmin', sleep: [], hrv: [], day: [], runs: [], ...o }), i = (name, o) => ({ name, src: 'intervals', well: [], runs: [], ...o }), cut = (o, ...ks) => { const c = JSON.parse(JSON.stringify(o)); ks.forEach(k => delete c[k]); return c; };
    const list = [
      g('다 있음', { sleep: [Y.sleep, F.sleep], hrv: { hrvSummaries: [Y.hrv, F.hrv] }, day: { data: [Y.daily, F.daily] }, runs: [L(1, '05:32', 8.02, 2650.4)] }),
      g('한 겹 감싼 답', { sleep: [{ dailySleepDTO: F.sleep, bodyBatteryChange: 40 }], hrv: [{ hrvSummary: F.hrv }], day: [F.daily], runs: { activities: [L(2, '05:30', 21.1, 6605.2)] } }),
      g('시각이 글자로 옴', { sleep: [{ ...F.sleep, sleepEndTimestampLocal: '2026-12-25T04:57:00.0' }], hrv: [F.hrv], day: [{ calendarDate: D22, restingHeartRate: 51 }], runs: [L(3, '05:30', 3, 1080), L(4, '18:10', 5.1, 1700.6)] }),
      g('현지 시각 없이 GMT만', { sleep: [{ ...cut(F.sleep, 'sleepEndTimestampLocal', 'sleepStartTimestampLocal'), sleepEndTimestampGMT: Date.parse('2026-12-25T05:12:00+09:00'), sleepStartTimestampGMT: Date.parse('2026-12-24T22:00:00+09:00') }], hrv: [], day: [], runs: [L(5, '05:30', 10, 3000, { activityType: { typeKey: 'cycling' } }), L(6, '06:40', 4.04, 1400, { activityType: 'trail_running' })] }),
      g('어젯밤이 아직', { sleep: [Y.sleep], hrv: [Y.hrv], day: [Y.daily], runs: [{ ...L(7, '05:30', 9, 3000), startTimeLocal: '2026-12-24 05:30:00' }] }),
      g('반올림 · 범위 밖', { sleep: [{ ...cut(F.sleep, 'sleepTimeSeconds'), totalSleepSeconds: 23430 }], hrv: [{ ...F.hrv, lastNightAvg: 61.5 }], day: [{ calendarDate: D22, heartRate: { restingValue: 20 } }], runs: [L(8, '05:30', 12.349, 3999.5, { activityType: null, startTimeLocal: `${D22}T05:30:00` })] }),
      g('하루보다 긴 수면', { sleep: [{ ...F.sleep, sleepTimeSeconds: 90000 }], hrv: [{ ...F.hrv, lastNightAvg: 300 }], day: [F.daily] }),
      g('HRV 없는 워치', { sleep: [F.sleep], hrv: {}, day: [F.daily], runs: [L(9, '17:50', 0.95, 400)] }),
      i('다 있음', { well: [Y.well, F.well], runs: [A('i11', '05:32', 8.02, 2650)] }),
      i('수면만 먼저', { well: [cut(F.well, 'hrv', 'restingHR')], runs: [A('i12', '05:30', 3, 1080), A('i13', '18:00', 5.1, 1701), { id: 14, start_date_local: `${D22}T19:00:00`, source: 'STRAVA' }] }),
      i('심박만', { well: [{ id: D22, restingHR: 48, hrv: null, sleepSecs: null }], runs: [A('i15', '18:00', 6.26, 0, { type: 'VirtualRun', moving_time: null, elapsed_time: 2222 }), A('i16', '05:00', 30, 3600, { type: 'Ride' })] }),
      i('아직 없음', { well: [], runs: [] })
    ];
    const take = async (page, c) => page.evaluate(async ([c, D]) => {
      const G = window.__g, ok = data => ({ status: 200, data }); state = normalizeState(JSON.parse(window.__base ||= JSON.stringify(state))); selectedDate = TODAY_STR; delete state.days[D]; G.list = []; G.acts = c.src === 'intervals' ? c.runs : []; G.body = JSON.stringify(c.runs);
      G.http = c.src === 'garmin' ? { dailySleepSummariesByDate: ok(c.sleep), '/hrv-service/': ok(c.hrv), 'usersummary-service': ok(c.day), maxmet: ok([]) } : { wellness: ok(c.well), '/activity/': { status: 404, data: '' } };
      await lrSyncNow(); if (document.querySelector('#p42Modal.is-open')) await p42Save(true); await saveChain; const s = state.days[D]?.sleep || {}, night = Object.fromEntries(Object.entries({ min: s.durationMin, hrv: s.hrvAvg, rhr: s.rhr, wake: s.wakeTime }).filter(x => x[1])); return { ...c, day0: c.day, today: D, night, did: LR_WIDGET.summary().days[D].did || null };
    }, [c, D22]);
    const { page: a } = await open(phone22({ list: [] })); await wait(a, 300); const { page: b } = await open(iv22()); await wait(b, 300); const out = []; for (const c of list) out.push(await take(c.src === 'garmin' ? a : b, c)); out.forEach(c => { delete c.day0; });
    const text = `[\n${out.map(c => JSON.stringify(c)).join(',\n')}\n]\n`; if (process.env.WRITE_CASES) { mkdirSync(dirname(WATCHFILE), { recursive: true }); writeFileSync(WATCHFILE, text); }
    const of = n => out.find(c => c.name === n), one = of('다 있음'), two = of('시각이 글자로 옴');
    check('P22-C1', '견본: 앱이 여러 모양의 답을 읽은 결과 (감싼 답 · 글자 시각 · GMT · 두 번 뛴 날 · 러닝 아닌 활동 · 범위 밖)', out.length === 12 && one.night.min === 390 && one.night.wake === '04:50' && one.did.km === 8 && two.night.wake === '04:57' && two.night.rhr === 51 && of('현지 시각 없이 GMT만').night.wake === '05:12' && of('반올림 · 범위 밖').night.min === 391 && !of('어젯밤이 아직').did && !of('하루보다 긴 수면').night.min, out.map(c => [c.name, c.night, c.did]));
    check('P22-C2', '안드로이드 쪽 시험(WatchReaderTest)이 쓰는 견본이 지금 앱의 답과 같음 (다르면: WRITE_CASES=1 ONLY=P22-C npm test)', existsSync(WATCHFILE) && readFileSync(WATCHFILE, 'utf8') === text, { bytes: text.length });
  });

  await scenario('P22-D', async open => {
    const { page, ctx } = await open(phone22({}, { key: false, init: '' })); await page.evaluate(() => { ensureDayRecord('2026-12-24').wakeTime = '05:00'; saveState(); renderAll(); }); await wait(page, 200); await page.click('#lrOffAsk [data-a="usual"]'); await wait(page, 120); const card = await T13(page, '#lrBellAsk'), asked = await page.evaluate(() => window.__g.asked), s0 = await snap22(page);
    check('P22-D1', '오늘 탭에서 한 번 물어봄: 무엇을 언제 알리는지 · 누르기 전에는 폰 권한을 묻지 않고 알림도 없음', /러닝 30분 전 · 내일 러닝이 일정과 겹칠 때 · 저녁 마감\(21:00\)/.test(card) && asked === 0 && !s0.notice, { card, asked });
    await page.click('#lrBellAsk button:has-text("나중에")'); await page.reload(); await ready(page); await wait(page, 200); const later = await page.$('#lrBellAsk'), p = await month22(page), sum = await T13(page, '#v6Sum-notice'); check('P22-D2', '나중에를 누르면 다시 묻지 않음 · 월간 리포트 탭에서 켤 수 있음', !later && /알림 켜기/.test(p) && sum === '꺼짐', { p, sum });
    await page.click('#lrBellOnBtn'); await wait(page, 100); const a1 = await page.evaluate(() => window.__g.asked), s1 = await snap22(page), p1 = await T13(page, '#v6Acc-notice');
    check('P22-D3', '켜면 그때 폰 권한을 묻고, 세 가지가 모두 켜짐 · 달력 연동을 켜지 않았으면 겹침 알림은 쉬고 켜는 곳을 알려 줌', a1 === 1 && JSON.stringify(s1.notice) === '{"run":30,"clash":1200,"close":1260}' && !s1.cal && /폰 달력 연동을 켜면/.test(p1) && await page.isDisabled('#lrNoticeBody input[value="clash"]') && await T13(page, '#v6Sum-notice') === '2개 켜짐', { a1, n: s1.notice, p1 });
    await page.selectOption('#lrNoticeBody select[aria-label="러닝 시작 전 알림 시각"]', '60'); await page.selectOption('#lrNoticeBody select[aria-label="저녁 마감 알림 시각"]', '1290'); await page.click('#lrNoticeBody input[value="close"]'); const s2 = await snap22(page); await page.click('#lrNoticeBody input[value="close"]'); const s3 = await snap22(page); await page.reload(); await ready(page); const s4 = await page.evaluate(() => LR_AWAY.pack().notice);
    check('P22-D4', '하나씩 끄고 시각을 바꿈 · 앱을 다시 열어도 남음', JSON.stringify(s2.notice) === '{"run":60,"clash":1200}' && s3.notice.close === 1290 && JSON.stringify(s4) === '{"run":60,"clash":1200,"close":1290}', { s2: s2.notice, s3: s3.notice, s4 });
    await month22(page); await page.evaluate(() => { window.__g.calls.length = 0; }); await page.click('#lrBellTry'); await wait(page, 100); const n1 = await page.evaluate(() => window.__g.calls.map(c => c[0]).join()); await clearToast(page); await page.evaluate(() => localStorage.setItem('__notify', 'denied')); await page.click('#lrBellTry'); const t2 = await waitToast(page); await ctx.close();
    check('P22-D5', '시험 알림: 바로 보내 봄 · 폰에서 알림이 꺼져 있으면 알려 줌', /noticeTest/.test(n1) && /알림을 확인해 주세요/.test(t2), { n1, t2 });
    const { page: q } = await open(phone22({ answer: 'denied' }, { key: false })); await month22(q); await q.click('#lrBellOnBtn'); await wait(q, 100); const h = await T13(q, '#v6Acc-notice'), hs = await T13(q, '#v6Sum-notice'); await q.click('#lrBellSet'); const set = await q.evaluate(() => { localStorage.setItem('__notify', 'granted'); window.__g.ev.appStateChange({ isActive: true }); return window.__g.calls.filter(c => c[0] === 'openSettings').length; }); await wait(q, 100); const h2 = await T13(q, '#v6Acc-notice');
    check('P22-D6', '권한을 거절했으면 앱 설정에서 켜는 방법을 보여 주고, 켜고 돌아오면 바로 쓸 수 있음', /앱 설정의 알림을 허용/.test(h) && hs === '권한 필요' && set === 1 && /러닝 시작 전/.test(h2) && !/허용한 뒤/.test(h2), { h, hs, h2 });
    await q.setViewportSize({ width: 320, height: 700 }); await wait(q, 80); const box = await q.evaluate(() => { const all = [...document.querySelectorAll('#v6Acc-notice *')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length, bare: all.filter(e => /^(SELECT|INPUT|BUTTON)$/.test(e.tagName) && !(e.getAttribute('aria-label') || e.closest('label') || e.textContent.trim())).length }; });
    check('P22-D7', '320px: 넘침 없음 · 11px 미만 글자 없음 · 이름 없는 단추 없음', box.w <= 320 && !box.out && !box.small && !box.bare, box);
  });

  // 폰 쪽(Clash.java)의 판정이 앱의 판정과 같은지: 일정 하나씩 내일 러닝과 견준 답
  const CLASHFILE = join(ROOT, 'mobile/android/app/src/test/resources/clash-cases.json');
  await scenario('P22-E', async open => {
    const W22 = '2026-12-30', K = hm => T22(W22, hm), ev = (id, title, a, b, more = {}) => ({ id: String(id), masterId: String(id), title, calendarId: '2', startDate: a, endDate: b, isAllDay: false, availability: 0, status: 'confirmed', isPartOfSeries: false, ...more }), CALS22 = [{ id: '2', title: '내 캘린더', accountName: 'me', ownerAccount: 'me', visible: true }];
    const { page, ctx } = await open({ ...bell22({ cals: CALS22, events: [] }, { now: '2026-12-29T20:00:00+09:00' }), init: `localStorage.setItem('__cal', 'granted'); if (!localStorage.getItem('${CFG22}')) localStorage.setItem('${CFG22}', '{"on":true}');${bell22({ cals: CALS22, events: [] }).init}` }); await page.waitForFunction(() => window.LR_CAL?.look()); const run = await page.evaluate(d => LR_CAL.runOn(d), W22), [s, e] = [run.s, run.e].map(m => T22(W22, '00:00') + m * 6e4), M = 6e4; let n = 100; const list = [], add = (title, a, b, more) => list.push(ev(++n, title, a, b, more));
    const titles = ['팀 회의', '회식', '저녁 약속', '가족 저녁', '부산 출장', '외근', 'Workshop', 'trip', '아침run모임', 'evening run', '인터벌 훈련', '연차', '엄마 생일', 'Dinner with J', '', '러닝 크루 회식', 'jogging', 'tripod 구매', '휴가 여행'];
    titles.forEach(t => { add(t, s + 5 * M, s + 35 * M); add(t, e + 10 * M, e + 70 * M); add(t, e + 14 * M, e + 74 * M); add(t, e + 16 * M, e + 76 * M); add(t, e + 59 * M, e + 119 * M); add(t, e + 60 * M, e + 120 * M); add(t, s - 60 * M, s); add(t, s - 60 * M, s + 10 * M); add(t, s - 60 * M, s + 11 * M); add(t, s - 120 * M, s - 50 * M); add(t, s - 40 * M, s - 40 * M); add(t, s - 40 * M, s - 40 * M, { availability: 1 }); add(t, s + 5 * M, s + 35 * M, { availability: 1 }); add(t, Date.parse('2026-12-30T00:00:00Z'), Date.parse('2026-12-31T00:00:00Z'), { isAllDay: true }); add(t, Date.parse('2026-12-29T00:00:00Z'), Date.parse('2026-12-30T00:00:00Z'), { isAllDay: true }); add(t, Date.parse('2026-12-28T00:00:00Z'), Date.parse('2027-01-02T00:00:00Z'), { isAllDay: true }); });
    const got = await page.evaluate(async ([list, d]) => { const out = []; for (const x of list) { window.__g.events = [x]; await LR_CAL.load(); out.push(LR_CAL.look().some(c => c.d === d)); } return out; }, [list, W22]);
    const cases = list.map((x, i) => [x.id, x.title, x.startDate, x.endDate, x.availability === 1, x.isAllDay, got[i]]), text = `${JSON.stringify({ day: W22, now: T22('2026-12-29', '20:00'), run: await page.evaluate(d => LR_WIDGET.summary().days[d].run.time, W22) })}\n${cases.map(c => JSON.stringify(c)).join('\n')}\n`; if (process.env.WRITE_CASES) writeFileSync(CLASHFILE, text);
    check('P22-E1', '견본: 내일 러닝과 일정 하나씩 견준 답 (이름 19가지 × 시각 16가지)', got.length === 304 && got.filter(Boolean).length > 80 && got.filter(x => !x).length > 80, { yes: got.filter(Boolean).length });
    check('P22-E2', '안드로이드 쪽 시험(ClashTest)이 쓰는 견본이 지금 앱의 답과 같음 (다르면: WRITE_CASES=1 ONLY=P22-E npm test)', existsSync(CLASHFILE) && readFileSync(CLASHFILE, 'utf8') === text, { bytes: text.length });
    await page.evaluate(([a, b]) => { window.__g.events = [a, b]; return LR_CAL.load(); }, [ev(7, 'SECRET 회식', s, e), ev(8, 'SECRET 주간회의', s, e, { isPartOfSeries: true, masterId: '80' })]); const s1 = await snap22(page); await page.evaluate(d => { lrCalStay(d, 2); }, W22); const s2 = await snap22(page), raw = JSON.stringify([s1, s2]);
    check('P22-E3', '겹침 알림에 넘기는 것: 고른 달력 · 답한 일정의 번호뿐 (이름 없음) · 앱에서 그대로 뛰기를 고르면 저녁에 다시 알리지 않음', s1.cal.ids.join() === '2' && !Object.keys(s1.cal.done).length && s2.cal.done[W22].join() === `7@${s},8@${s}` && s2.cal.mute.join() === '80' && !/SECRET|회식|회의/.test(raw), { s1: s1.cal, s2: s2.cal });
    await page.evaluate(k => { const c = JSON.parse(localStorage.getItem(k)); c.on = false; localStorage.setItem(k, JSON.stringify(c)); lrCalOff(); }, CFG22); const s3 = await snap22(page); check('P22-E4', '달력 연동을 끄면 달력 설정을 넘기지 않음 → 저녁에도 달력을 읽지 않음', !s3.cal, s3.cal); await ctx.close();
  });

  await scenario('P22-F', async () => {
    const read = f => readFileSync(join(ROOT, 'mobile/android/app/src/main', f), 'utf8'), man = read('AndroidManifest.xml'), J = 'java/app/liferhythm365/', plug = read(`${J}LifeRhythmPlugin.java`), html = readFileSync(join(ROOT, 'index.html'), 'utf8'), a = html.indexOf('id="lr365-away"'), block = html.slice(a, html.indexOf('</script>', a)), calls = [...new Set([...block.matchAll(/\bN\.(\w+)\(/g)].map(m => m[1]))];
    check('P22-F1', '화면이 부르는 폰 기능이 모두 안드로이드 쪽에 있음', calls.length === 4 && calls.every(c => new RegExp(`@PluginMethod\\s+public void ${c}\\(`).test(plug)), calls);
    check('P22-F2', '폰을 껐다 켜거나 앱을 업데이트해도 이어짐 · 받기는 안드로이드만 부를 수 있음 · 새로 묻는 권한 없음', /BOOT_COMPLETED" \/>/.test(man) && !/BOOT_COMPLETED" tools:node="remove"/.test(man) && /action\.BOOT_COMPLETED/.test(man) && /action\.MY_PACKAGE_REPLACED/.test(man) && /android:name="\.WatchJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE"/.test(man) && !/ACCESS_FINE_LOCATION|READ_EXTERNAL|MANAGE_EXTERNAL|SYSTEM_ALERT/.test(man));
    check('P22-F3', '키 사본은 새 폰으로 옮길 때 빠지고, 알림에는 일정 이름을 쓰지 않음', /path="intervals\.xml"/.test(read('res/xml/data_extraction_rules.xml')) && /path="garmin\.xml"/.test(read('res/xml/data_extraction_rules.xml')) && !/\btitle\b.*event|e\.title/.test(read(`${J}Notices.java`)));
  });
  }
  /* P22-END */

  // ===== P23. SWing 5.5: 앱 밖에 매일 사본 (고른 폴더 · 드라이브의 파일) =====
  {
  const day23 = (more = {}) => ({ fastingSuccess: true, sober: true, ...more }), PIC23 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const phone23 = (g = {}, o = {}) => { const a = app(g, { key: false, ...o }); return { ...a, init: (o.init || '') + a.init }; }, box23 = page => T13(page, '#lrPlace'), files23 = (page, k = 'files') => page.evaluate(k => Object.keys(JSON.parse(localStorage.getItem('__place') || '{"files":{},"photos":{}}')[k]).sort(), k), sum23 = page => T13(page, '#lrPlaceSum');
  const calm23 = async page => { await wait(page, 40); await page.evaluate(async () => { for (let i = 0; i < 3; i++) { await saveChain; await LR_PLACE.idle(); } }); }, back23 = async page => { await page.evaluate(() => { switchTab('monthly'); p4SetOpen('backup', true); }); await calm23(page); };
  const rec23 = (page, d, more) => page.evaluate(([d, more]) => { Object.assign(ensureDayRecord(d), more); saveState(); renderAll(); }, [d, day23(more)]), meal23 = (page, d, k) => page.evaluate(async ([d, k, pic]) => { const id = newId('p'); await photoPut(id, { blob: dataUrlToBlob(pic), date: d, meal: k, createdAt: Date.now() }); ensureDayRecord(d).meals[k].photo = 'idb:' + id; saveState(); return id; }, [d, k, PIC23]);
  const text23 = (page, name) => page.evaluate(name => { const f = JSON.parse(localStorage.getItem('__place')).files[name]; return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(f[0]), c => c.charCodeAt(0)))); }, name);

  await scenario('P23-A', async open => {
    const { page: w } = await open(N45); check('P23-A1', '웹에서는 그대로: 사본 코드는 있어도 아무것도 하지 않음', await w.evaluate(() => { switchTab('monthly'); return !!document.getElementById('lr365-folder') && typeof window.LR_PLACE === 'undefined' && !document.getElementById('lrPlace'); }));
    const { page, ctx } = await open(phone23()); await rec23(page, '2026-12-24'); const pic = await meal23(page, '2026-12-24', 'lunch'); await back23(page); const off = await box23(page), n0 = (await files23(page)).length;
    check('P23-A2', '고르기 전: 무엇을 어디에 남기는지 안내하고 아무 데도 쓰지 않음', /앱 밖에 매일 사본 꺼짐/.test(off) && /폰 안 폴더 고르기/.test(off) && /드라이브에 저장/.test(off) && n0 === 0, off);
    await clearToast(page); await page.click('#lrPlaceFolder'); const t = await waitToast(page); await calm23(page); const on = await box23(page), f1 = await files23(page), p1 = await files23(page, 'photos'), body = await text23(page, f1[0]);
    check('P23-A3', '폴더를 고르면 바로 한 번 저장: 하루치 기록과 사진(한 장씩) · 지금 형편을 보여 줌', /저장했어요/.test(t) && f1.join() === 'SWing_auto_2026-12-25.json' && p1.join() === `${pic}.png` && body.days['2026-12-24'].sober === true && !!body.exportedAt && /오늘 \d\d:\d\d/.test(on) && /내장 저장공간 › Documents › SWing_backup/.test(on) && /사진 1장/.test(on) && /폰을 잃어버리면/.test(on), { t, f1, p1, on });
    check('P23-A4', '키는 사본에 들어가지 않음', !/GOOD-KEY|IV-KEY|AIza/.test(JSON.stringify(body)));
    const w1 = await page.evaluate(() => window.__g.placed.length); await rec23(page, '2026-12-25', { sober: false }); await calm23(page); const w2 = await page.evaluate(() => window.__g.placed.length); await page.click('#lrPlaceNowBtn'); await calm23(page); const w3 = await page.evaluate(() => window.__g.placed), again = await text23(page, f1[0]);
    check('P23-A5', '저절로는 하루 한 번만 · 지금 저장을 누르면 오늘 파일을 새로 고치고, 이미 넣은 사진은 다시 넣지 않음', w1 === w2 && w3.length === w2 + 1 && (await files23(page)).join() === f1.join() && again.days['2026-12-25'].sober === false, { w1, w2, w3 });
    await page.clock.setFixedTime(new Date('2026-12-26T06:10:00+09:00')); await page.evaluate(() => { checkDateRollover(); }); const pic2 = await meal23(page, '2026-12-26', 'dinner'); await calm23(page); const f2 = await files23(page), p2 = await files23(page, 'photos'); await page.reload(); await ready(page); await back23(page); const re = await box23(page);
    check('P23-A6', '다음 날 기록을 저장하면 저절로 하루치를 더하고 새 사진만 넣음 · 앱을 다시 열어도 이어짐', f2.join() === 'SWing_auto_2026-12-25.json,SWing_auto_2026-12-26.json' && p2.length === 2 && p2.includes(`${pic2}.png`) && /오늘 06:1/.test(re), { f2, p2, re });
    await page.clock.setFixedTime(new Date('2026-12-26T21:40:00+09:00')); const e0 = await page.evaluate(() => window.__g.placed?.length || 0); await rec23(page, '2026-12-26'); await calm23(page); const e1 = await page.evaluate(() => window.__g.placed?.length || 0); await page.evaluate(() => { p46Open(TODAY_STR); }); await page.click('#p46Done'); await calm23(page); await rec23(page, '2026-12-26'); await calm23(page); const e2 = await page.evaluate(() => window.__g.placed), last = await text23(page, 'SWing_auto_2026-12-26.json');
    check('P23-A8', '저녁 마감을 하면 그날 기록까지 담기게 한 번 더 저장', e0 === e1 && e2.length === e1 + 1 && last.days['2026-12-26'].closing?.at === '21:40', { e0, e1, e2 });
    await page.click('#lrPlacePics'); await calm23(page); const pic3 = await meal23(page, '2026-12-26', 'lunch'); await page.click('#lrPlaceNowBtn'); await calm23(page); const p3 = await files23(page, 'photos'), t3 = await box23(page); await page.click('#lrPlacePics'); await calm23(page); const p4 = await files23(page, 'photos');
    check('P23-A7', '사진은 뺄 수 있음 · 다시 켜면 빠진 것을 채움', p3.length === 2 && /기록만 남겨요/.test(t3) && p4.length === 3 && p4.includes(`${pic3}.png`), { p3, p4 }); await ctx.close();
  });

  await scenario('P23-B', async open => {
    const old = d => `SWing_auto_${d}.json`, days = Array.from({ length: 16 }, (_, i) => dayAdd('2026-12-09', i)), b64 = s => Buffer.from(s).toString('base64'), was = { version: 5, exportedAt: '2026-12-25T01:00:00.000Z', settings: {}, days: { '2026-12-20': { sober: true, meals: { lunch: { photo: 'idb:pOLD1' } } }, '2026-12-21': { fastingSuccess: true, meals: { dinner: { photo: 'idb:pGONE' } } } } };
    const files = Object.fromEntries([...days.map(d => [old(d), [b64('{"x":1}'), 1]]), [old('2026-12-25'), [b64(JSON.stringify(was)), 2]], ['SWing_Backup_2026-12-01.json', [b64('내 파일'), 3]]]), init = `if (!localStorage.getItem('__place')) localStorage.setItem('__place', ${JSON.stringify(JSON.stringify({ kind: '', files, photos: { 'pOLD1.png': [PIC23.split(',')[1], 1], 'pOTHER.jpg': ['QUJD', 1] } }))});`;
    const { page, o, ctx } = await open(phone23({}, { init })); await page.evaluate(() => { state.days = {}; saveState(); }); await back23(page); await clearToast(page); await page.click('#lrPlaceFolder'); const t = await waitToast(page); await calm23(page); const f1 = await files23(page), sel = await page.$$eval('#lrPlaceDay option', a => a.map(x => x.textContent));
    check('P23-B1', '새 폰에서 전에 쓰던 폴더를 고름: 사본이 있다고 알려 주고, 빈 앱의 기록으로 덮지 않음 · 날짜 목록은 새것부터', /사본이 17개 있어요/.test(t) && f1.length === 18 && /^12\/25\(금\) .*전에 남긴 것$/.test(sel[0]) && sel.length === 17, { t, n: f1.length, sel: sel.slice(0, 2) });
    o.dialogMode = 'dismiss'; await page.click('#lrPlaceBack'); await wait(page, 150); const none = await page.evaluate(() => Object.keys(state.days).length); o.dialogMode = 'accept'; await clearToast(page); await page.click('#lrPlaceBack'); await page.waitForFunction(() => Object.keys(state.days).length === 2); await calm23(page);
    const after = await page.evaluate(async () => ({ a: state.days['2026-12-20'].meals.lunch.photo, b: state.days['2026-12-21'].meals.dinner.photo, got: (await photoGet('pOLD1'))?.blob?.size, other: !!(await photoGet('pOTHER')), day: (await photoGet('pOLD1'))?.date })); await wait(page, 3400); const said = await T13(page, '#toastContainer');
    check('P23-B2', '복원: 묻고 나서 바꿈 · 이 폰에 없는 사진은 폴더에서 가져오고(쓰는 것만), 어디에도 없는 사진은 빈칸', none === 0 && after.a === 'idb:pOLD1' && after.got > 60 && !after.other && after.b === '' && after.day === '2026-12-20' && /사진 1장도/.test(said), { none, after, said });
    const pat = await T13(page, '#v6Sum-pattern'); check('P23-B7', '되살린 기록이 월간 탭의 생활 패턴에도 바로 보임', /^2일/.test(pat), pat);
    const f2 = await files23(page), kept = (await text23(page, old('2026-12-25'))).exportedAt;
    check('P23-B3', '전에 남긴 사본은 같은 날이어도 덮어쓰지 않고 _2로 남김', kept === was.exportedAt && f2.includes('SWing_auto_2026-12-25_2.json') && f2.length === 19, f2);
    const pick = await page.$eval('#lrPlaceDay', e => e.value); check('P23-B6', '막 설치한 앱에서는 이 앱이 방금 남긴 것보다 전에 남긴 사본이 먼저 골라져 있음', pick === old('2026-12-25'), pick);
    await rec23(page, '2026-12-25'); await page.click('#lrPlaceNowBtn'); await calm23(page); check('P23-B4', '같은 날 다시 저장하면 앞서 이 폰이 쓴 _2를 새로 고침', (await files23(page)).join() === f2.join() && (await text23(page, 'SWing_auto_2026-12-25_2.json')).days['2026-12-25'].sober === true);
    for (let i = 26; i < 41; i++) { const d = dayAdd('2026-12-01', i - 1); await page.clock.setFixedTime(new Date(`${d}T07:00:00+09:00`)); await page.evaluate(() => checkDateRollover()); await rec23(page, d); await calm23(page); }
    const f3 = await files23(page), own = f3.filter(n => /^SWing_auto/.test(n) && !files[n]);
    check('P23-B5', '오래된 것은 이 앱이 쓴 사본만 지워 새것 14개를 둠 · 앱을 지우기 전에 남긴 사본과 직접 넣어 둔 파일은 그대로', own.length === 14 && own[0] === old('2026-12-27') && own[13] === old('2027-01-09') && Object.keys(files).every(n => f3.includes(n)), own); await ctx.close();
  });

  await scenario('P23-C', async open => {
    const { page, o, ctx } = await open(phone23()); await rec23(page, '2026-12-24'); await meal23(page, '2026-12-24', 'lunch'); await back23(page); await page.evaluate(() => { window.__g.noPick = true; }); await page.click('#lrPlaceFile'); await wait(page, 60); const none = await box23(page); await page.evaluate(() => { window.__g.noPick = false; }); await page.click('#lrPlaceFile'); await calm23(page); const on = await box23(page), f = await page.evaluate(() => [window.__g.picking, JSON.parse(localStorage.getItem('__place'))]), mark = await page.evaluate(() => state.backup?.at);
    check('P23-C1', '드라이브: 고르지 않고 닫으면 그대로 · 고르면 파일 하나에 기록만 저장하고, 폰 밖에 남겼으므로 마지막 백업으로 침', /꺼짐/.test(none) && f[0].file === true && Object.keys(f[1].files).join() === '드라이브' && !Object.keys(f[1].photos).length && /Google 드라이브 › SWing_자동백업\.json/.test(on) && /식단 사진은 들어 있지 않아요/.test(on) && !(await page.$('#lrPlacePics')) && !!mark, { none, on, f: Object.keys(f[1].files), mark });
    await page.evaluate(() => { state.days = { '2026-12-23': {} }; state = normalizeState(state); }); await page.click('#lrPlaceBack'); await page.waitForFunction(() => !!state.days['2026-12-24']); check('P23-C2', '드라이브의 파일에서도 바로 복원', await page.evaluate(() => state.days['2026-12-24'].sober === true)); await calm23(page);
    await page.evaluate(() => { window.__g.placeErr = 'full'; }); await clearToast(page); await page.click('#lrPlaceNowBtn'); const t1 = await waitToast(page), e1 = [await sum23(page), await box23(page)]; await page.evaluate(() => { window.__g.placeErr = ''; window.__g.placeLost = true; window.__g.ev.appStateChange({ isActive: true }); }); await wait(page, 80); const e2 = [await sum23(page), await box23(page)];
    check('P23-C3', '공간이 없거나 고른 곳이 없어지면 이유를 보여 주고 다시 고르게 함', /남은 공간이 없어/.test(t1) && e1[0] === '확인 필요' && /남은 공간이 없어/.test(e1[1]) && e2[0] === '확인 필요' && /찾지 못했어요/.test(e2[1]) && /다시 고르기/.test(e2[1]), { t1, e1, e2 });
    await page.evaluate(() => { window.__g.saveHere = true; }); await clearToast(page); await page.click('#lrPlaceMove'); const t2 = await waitToast(page); await calm23(page); const here = await box23(page), m0 = await page.evaluate(() => { state.backup = { at: '2026-12-01T00:00:00.000Z' }; return lrPlaceNow().then(() => state.backup.at); });
    check('P23-C5', '드라이브 대신 폰 안에 저장했으면 알려 주고 백업으로 치지 않음', /폰 안에 저장했어요/.test(t2) && /다운로드 › /.test(here) && /드라이브가 아니라 폰 안/.test(here) && m0 === '2026-12-01T00:00:00.000Z', { t2, here, m0 }); await page.evaluate(() => { window.__g.saveHere = false; });
    await page.click('#lrPlaceMove'); await calm23(page); const back = await sum23(page); o.dialogMode = 'dismiss'; await page.click('#lrPlaceStop'); await wait(page, 60); const stay = await sum23(page); o.dialogMode = 'accept'; await page.click('#lrPlaceStop'); await wait(page, 60); const gone = await sum23(page), n = await page.evaluate(() => window.__g.placed.length); await page.clock.setFixedTime(new Date('2026-12-26T09:00:00+09:00')); await page.evaluate(() => checkDateRollover()); await rec23(page, '2026-12-26'); await calm23(page);
    check('P23-C4', '끄기: 묻고 나서 멈추고, 이미 남긴 사본은 그대로', /오늘/.test(back) && /오늘/.test(stay) && gone === '꺼짐' && await page.evaluate(() => window.__g.placed.length) === n && (await files23(page)).length === 1, { back, stay, gone }); await ctx.close();
  });

  await scenario('P23-D', async open => {
    const tree = `if (!localStorage.getItem('__place')) { localStorage.setItem('__place', '{"kind":"tree","phone":true,"name":"내장 저장공간 › Documents › SWing_backup","files":{},"photos":{}}'); }`, { page, ctx } = await open(phone23({}, { init: tree }));
    await page.evaluate(() => { for (let i = 1; i < 14; i++) Object.assign(ensureDayRecord(addDaysYmd(TODAY_STR, -i)), { sober: true }); state.backup = { at: '2026-12-11T00:00:00.000Z' }; saveState(); }); await calm23(page); await page.evaluate(() => { switchTab('today'); renderAll(); }); const a = await page.$('#p46Backup'), wrote = (await files23(page)).length; await page.evaluate(() => { state.backup = { at: '2026-11-20T00:00:00.000Z' }; saveState(); renderAll(); }); const b = await T13(page, '#p46Backup');
    check('P23-D1', '폰 안 폴더에 매일 남기는 중이면 백업 안내는 한 달에 한 번만 · 폰 밖으로 보내라고 알려 줌', !a && wrote === 1 && /사본은 폰 안에 있어요/.test(b) && /드라이브로 한 번 보내/.test(b), { a: !!a, wrote, b });
    await page.evaluate(() => { window.__g.placeLost = true; window.__g.ev.appStateChange({ isActive: true }); }); await wait(page, 80); await page.evaluate(() => { state.backup = { at: '2026-12-11T00:00:00.000Z' }; saveState(); renderAll(); }); check('P23-D2', '사본이 끊기면 예전처럼 일주일마다 안내', /그 뒤 기록/.test(await T13(page, '#p46Backup')));
    await page.evaluate(() => { window.__g.placeLost = false; window.__g.ev.appStateChange({ isActive: true }); enterDemoMode(); }); await wait(page, 80); const n = (await files23(page)).length; await page.evaluate(() => { saveState(); }); await back23(page); await page.click('#lrPlaceNowBtn'); await wait(page, 80); const n2 = (await files23(page)).length; await page.evaluate(() => exitDemoMode()); check('P23-D3', '데모를 보는 동안에는 쓰지 않음', n === n2, { n, n2 });
    await back23(page); await page.setViewportSize({ width: 320, height: 700 }); await wait(page, 80); const box = await page.evaluate(() => { const all = [...document.querySelectorAll('#lrPlace *')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length, tall: all.filter(e => e.tagName === 'BUTTON' && e.getBoundingClientRect().height > 48).map(e => e.textContent) }; });
    check('P23-D4', '320px: 넘침 없음 · 11px 미만 글자 없음 · 단추 글이 두 줄이 되지 않음', box.w <= 320 && !box.out && !box.small && !box.tall.length, box); await ctx.close();
  });

  await scenario('P23-E', async () => {
    const plug = readFileSync(join(ROOT, 'mobile/android/app/src/main/java/app/liferhythm365/LifeRhythmPlugin.java'), 'utf8'), html = readFileSync(join(ROOT, 'index.html'), 'utf8'), a = html.indexOf('id="lr365-folder"'), block = html.slice(a, html.indexOf('</script>', a)), calls = [...new Set([...block.matchAll(/\bN\.(\w+)\(/g)].map(m => m[1]))];
    check('P23-E1', '화면이 부르는 폰 기능이 모두 안드로이드 쪽에 있음', calls.length === 10 && calls.every(c => new RegExp(`@PluginMethod\\s+public void ${c}\\(`).test(plug)), calls);
  });
  }
  /* P23-END */

  // ===== P24. SWing 5.6: 쉬는 날 — 평일 공휴일 · 휴가는 먼저 묻고, 그날만 쉬는 날 시간표로 (오늘 탭 · 판정 · 위젯 · 알림 · 폰 달력이 함께) =====
  {
  const at24 = (now, o = {}) => ({ now: `${now}T09:00:00+09:00`, ignore: NOW9.ignore, ...o }), ph24 = (now, g = {}, o = {}) => app({ widgets: 1, ...g }, { key: false, now: `${now}T09:00:00+09:00`, ...o });
  const ask24 = page => T13(page, '#lrOffAsk'), kept24 = page => page.evaluate(() => JSON.stringify(state.offDays)), day24 = (page, d) => page.evaluate(d => { const s = slotsForDate(d), w = s.find(x => x.link === 'workout'); return { n: s.length, job: s.filter(x => x.domain === 'work').length, run: w ? w.start : '', aim: planTargetWakeMin(state.settings.scheduleMode, d) }; }, d), stamp24 = (page, d) => page.evaluate(d => { const r = state.days[d]; return r && { aim: r.planTargetWakeMin, links: r.planLinks, fast: [r.fastingPreset, r.planFasting] }; }, d);
  const show24 = async (page, d, tab = 'timetable') => { await page.evaluate(([d, tab]) => { selectedDate = d; syncWeekdayIdx(); switchTab(tab); renderAll(); }, [d, tab]); await wait(page, 60); }, sum24 = page => T13(page, '#planSummaryText'), panel24 = async page => { await page.evaluate(() => { switchTab('timetable'); p4SetOpen('off', true); }); await wait(page, 60); return T13(page, '#lrOffBody'); };

  await scenario('P24-A', async open => {
    // 견줄 값: 관공서의 공휴일에 관한 규정(대체공휴일 포함)으로 따로 센 평일 공휴일 — python-holidays 0.111과 같음
    const WANT = { 2026: '01-01 02-16 02-17 02-18 03-02 05-01 05-05 05-25 07-17 08-17 09-24 09-25 10-05 10-09 12-25', 2027: '01-01 02-08 02-09 03-01 05-03 05-05 05-13 07-19 08-16 09-14 09-15 09-16 10-04 10-11 12-27', 2028: '01-26 01-27 01-28 03-01 04-12 05-01 05-02 05-05 06-06 07-17 08-15 10-02 10-03 10-04 10-05 10-09 12-25', 2029: '01-01 02-12 02-13 02-14 03-01 05-01 05-07 05-21 06-06 07-17 08-15 09-21 09-24 10-03 10-09 12-25', 2030: '01-01 02-04 02-05 03-01 03-27 05-01 05-06 05-09 06-06 06-12 07-17 08-15 09-11 09-12 09-13 10-03 10-09 12-25' };
    const { page, o } = await open(at24('2026-12-28')), got = await page.evaluate(() => Object.fromEntries([2026, 2027, 2028, 2029, 2030].map(y => [y, Object.keys(LR_OFF.holidays(y)).filter(d => parseYmd(d).getDay() % 6).map(d => d.slice(5)).sort().join(' ')])));
    check('P24-A1', '평일 공휴일을 인터넷 없이 셈 (2026~2030년 · 음력 명절 · 대체공휴일 · 정해진 선거일)', Object.keys(WANT).every(y => got[y] === WANT[y]) && !o.requests.some(u => /holiday|calendar/i.test(u)), Object.keys(WANT).filter(y => got[y] !== WANT[y]).map(y => [y, got[y]]));
    const more = await page.evaluate(() => ({ 이름: ['2027-02-09', '2027-05-03', '2028-10-03', '2028-10-05', '2027-12-27', '2027-02-10', '2025-03-03'].map(LR_OFF.holiday), 빈말: [2031, 2040, 2050].map(y => Object.values(LR_OFF.holidays(y)).filter(n => !n || /undefined/.test(n)).length) }));
    check('P24-A2', '공휴일 이름: 대체공휴일 · 겹친 날 · 평일은 빈 글자', more.이름.join('|') === '설날 대체공휴일|노동절 대체공휴일|추석 · 개천절|추석 대체공휴일|성탄절 대체공휴일||' && more.빈말.every(n => !n), more);
  });

  await scenario('P24-B', async open => {
    const { page } = await open(at24('2026-12-28')), card = await ask24(page), before = await day24(page, '2027-01-01'), none = await kept24(page), rec = await page.evaluate(() => Object.keys(state.days).length);
    check('P24-B1', '일주일 안의 평일 공휴일을 오늘 탭에서 물어봄 · 답하기 전에는 아무것도 바꾸지 않음', /^🏖️ 1\/1\(금\) 신정, 쉬는 날인가요\?/.test(card) && /쉬는 날로 평소대로$/.test(card) && before.job > 0 && none === '{}' && rec === 0, { card, before });
    await clearToast(page); await page.click('#lrOffAsk [data-a="off"]'); const t = await waitToast(page), after = await day24(page, '2027-01-01'), near = [await day24(page, '2026-12-31'), await day24(page, '2027-01-08')];
    check('P24-B2', '[쉬는 날로] → 그날만 업무가 빠진 시간표 (다른 날과 다음 주 금요일은 그대로) · 묻는 칸은 사라짐', /1\/1\(금\)을 쉬는 날로 정했어요/.test(t) && after.job === 0 && after.n === 13 && after.aim === 315 && near.every(x => x.job > 0) && !(await ask24(page)), { t, after, near });
    await page.evaluate(() => saveChain); await page.reload(); await ready(page); const again = [await kept24(page), (await day24(page, '2027-01-01')).job, await ask24(page)]; check('P24-B3', '앱을 다시 열어도 남고 다시 묻지 않음', again.join('|') === '{"2027-01-01":true}|0|', again);
    // 여러 날: 설 연휴 (2/8 월 · 2/9 화 대체공휴일). 화요일 트랙은 저녁 → 오전
    const { page: p2 } = await open(at24('2027-02-03')), two = await ask24(p2); await p2.click('#lrOffAsk input[data-d="2027-02-08"]'); await p2.evaluate(() => renderAll()); const still = await p2.isChecked('#lrOffAsk input[data-d="2027-02-08"]'); await p2.click('#lrOffAsk [data-a="off"]'); await wait(p2, 60); const m = await kept24(p2), tue = await day24(p2, '2027-02-09'), mon = await day24(p2, '2027-02-08');
    check('P24-B4', '연휴는 한 번에 묻고 날마다 고를 수 있음 (다시 그려도 고른 것은 그대로) · 저녁 러닝은 오전으로', /곧 있을 평일 휴일/.test(two) && /2\/8\(월\) 설날 연휴/.test(two) && /2\/9\(화\) 설날 대체공휴일 트랙 [\d.]+km 17:45 → 08:30/.test(two) && !still && m === '{"2027-02-08":false,"2027-02-09":true}' && tue.run === '08:30' && tue.job === 0 && mon.job > 0, { two, still, m, tue, mon });
    const { page: p3 } = await open(at24('2026-12-28')); await clearToast(p3); await p3.click('#lrOffAsk [data-a="usual"]'); const t3 = await waitToast(p3), k3 = await kept24(p3); check('P24-B5', '[평소대로] → 그대로 두고 다시 묻지 않음', /평소 시간표 그대로/.test(t3) && k3 === '{"2027-01-01":false}' && !(await ask24(p3)) && (await day24(p3, '2027-01-01')).job > 0, { t3, k3 });
    const { page: p4 } = await open(at24('2026-12-19')); const far = await ask24(p4); await p4.evaluate(() => { enterDemoMode(); renderAll(); }); await wait(p4, 150); const demo = await p4.evaluate(() => [LR_OFF.asks().length, LR_OFF.set(['2027-01-01'], true)]); check('P24-B6', '7일보다 먼 공휴일은 아직 묻지 않음 · 데모에서는 묻지도 바꾸지도 않음', far.includes('12/25(금) 성탄절') && !/1\/1/.test(far) && demo.join() === '0,false', { far, demo });
  });

  await scenario('P24-C', async open => {
    // 이미 적은 날을 쉬는 날로 바꾸면 그날의 판정 기준만 새로 새기고, 되돌리면 처음과 같아짐
    const D = '2027-02-09', { page, o } = await open(at24(D)); await page.evaluate(() => { toggleMeditationDone(); addReadPages(20); onWakeTimeChange('05:40'); }); await wait(page, 60); const a = await stamp24(page, D), v0 = await page.evaluate(d => evaluateExcelVerdicts(d, state.days[d]), D), raw0 = await page.evaluate(d => JSON.stringify(state.days[d]), D);
    await page.evaluate(d => LR_OFF.set([d], true), D); const b = await stamp24(page, D), v1 = await page.evaluate(d => evaluateExcelVerdicts(d, state.days[d]), D), marks = await page.evaluate(d => { const s = slotsForDate(d), c = state.days[d].slotChecks; return ['meditation', 'reading'].map(k => s.filter(x => x.link === k).every(x => c[x.id])); }, D), live = await T13(page, '#v6ModeBadge'), chip = await T13(page, '#headerModeChip'), head = await T13(page, '#p45DayCard h2');
    check('P24-C1', '오늘을 쉬는 날로: 목표 기상 05:15 · 단식 14:10 · 계획 항목이 쉬는 날 것으로, 해 둔 명상 · 독서는 새 시간표에도 체크', a.aim === 300 && b.aim === 315 && b.fast.join() === '14:10_0730,14:10_0730' && b.links.join() === 'meditation,reading,workout,bedStretch' && marks.every(Boolean) && v0.wake !== v1.wake, { a, b, marks, wake: [v0.wake, v1.wake] });
    check('P24-C2', '화면에 표시: 오늘 탭의 이름표 · 머리글 · 하루 평가', live === '쉬는 날 시간표' && /05:15 쉬는 날/.test(chip) && /설날 대체공휴일 · 쉬는 날/.test(head), { live, chip, head });
    await page.evaluate(d => LR_OFF.set([d], false), D); const raw1 = await page.evaluate(d => { const r = JSON.parse(JSON.stringify(state.days[d])); Object.keys(r.slotChecks).filter(k => /^h_/.test(k)).forEach(k => delete r.slotChecks[k]); return JSON.stringify(r); }, D), c = await stamp24(page, D);
    check('P24-C3', '평소대로 되돌리면 판정 기준이 처음과 같음', JSON.stringify(c) === JSON.stringify(a) && raw1 === raw0 && await T13(page, '#v6ModeBadge') === '05:00 최적화 루틴' && !/쉬는 날/.test(await T13(page, '#headerModeChip')), { a, c });
    // 직접 고른 단식 방식은 유지
    await page.evaluate(d => { ensureDayRecord(d).fastingPreset = '16:8_0900'; saveState(); }, D); const own = await page.evaluate(d => { const p = FASTING_PRESETS.find(x => x !== '14:10_0730' && x !== state.days[d].planFasting); state.days[d].fastingPreset = p; LR_OFF.set([d], true); const r = state.days[d].fastingPreset === p && state.days[d].planFasting === '14:10_0730'; LR_OFF.set([d], null); return r; }, D); check('P24-C4', '그날 직접 고른 단식 방식은 바꾸지 않음', own, own);
    // 지난 날은 먼저 물어봄
    const P = '2027-02-08'; await page.evaluate(d => { const r = ensureDayRecord(d); r.wakeTime = '05:12'; r.meditationDone = true; saveState(); }, P); const w0 = await stamp24(page, P); await show24(page, P); o.dialogMode = 'dismiss'; o.dialogs.length = 0; await page.click('#planSummaryText button'); await wait(page, 60); const no = [o.dialogs.join(), await kept24(page), JSON.stringify(await stamp24(page, P)) === JSON.stringify(w0)];
    o.dialogMode = 'accept'; await page.click('#planSummaryText button'); await wait(page, 60); const w1 = await stamp24(page, P), s1 = await sum24(page); await page.click('#planSummaryText button'); await wait(page, 60); const w2 = await stamp24(page, P);
    check('P24-C5', '지난 날은 실천율이 다시 세어진다고 먼저 물어봄 → 취소하면 그대로 · 확인하면 바꿈 · 되돌릴 수 있음', /2\/8\(월\)은 지난 날이에요[\s\S]*다시 셀까요/.test(no[0]) && !/2027-02-08/.test(no[1]) && no[2] && w1.aim === 315 && /^쉬는 날 · 설날 연휴 · 목표 기상 05:15 · 단식 14:10/.test(s1) && JSON.stringify(w2) === JSON.stringify(w0), { no, w1, s1, w2 });
  });

  await scenario('P24-D', async open => {
    // 시간표 탭: 표시 · 접는 칸 · 휴가 넣기와 빼기
    const { page } = await open(at24('2027-02-03')); await show24(page, '2027-02-09'); const days = await page.$$eval('#weekdaySelectorBar button', b => b.map(x => x.getAttribute('aria-label') || '')), s0 = await sum24(page); await page.click('#planSummaryText button'); await wait(page, 60); const s1 = await sum24(page), note = await T13(page, '#matrixNote'), th = await page.$$eval('#weeklyMatrixThead th', x => x.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
    check('P24-D1', '시간표 탭: 공휴일 요일에 이름 · [쉬는 날로 바꾸기]를 누르면 요약과 격자표에 표시', /2월 9일 설날 대체공휴일/.test(days[1]) && /설날 대체공휴일 · 쉬는 날로 바꾸기/.test(s0) && /^쉬는 날 · 설날 대체공휴일/.test(s1) && /평소 화요일로/.test(s1) && /쉬는 날: 2\/9\(화\)/.test(note) && /쉬는 날/.test(th[2]) && !/쉬는 날/.test(th[3]), { days, s0, s1, note, th });
    const p = await panel24(page), rows = await page.$$eval('#lrOffBody input[type=checkbox]', x => x.length); await page.click('#lrOffBody [data-a="more"]'); const all = await page.$$eval('#lrOffBody input[type=checkbox]', x => x.length), focus = await page.evaluate(() => document.activeElement?.dataset.a);
    check('P24-D2', '접는 칸: 다가오는 평일 공휴일(1년치) · 눌러도 초점이 남음', /다가오는 평일 공휴일/.test(p) && rows === 4 && all > 12 && focus === 'more' && await T13(page, '#v6Sum-off') === '정할 날 1', { rows, all, focus });
    const add = async (a, b) => { await page.fill('#lrOffFrom', a); await page.fill('#lrOffTo', b); await clearToast(page); await page.click('#lrOffBody [data-a="add"]'); return waitToast(page); };
    const bad = [await add('', ''), await add('2027-03-10', '2027-03-08'), await add('2027-01-20', ''), await add('2027-03-10', '2027-06-10'), await add('2027-02-20', '2027-02-21')], k0 = await kept24(page);
    check('P24-D3', '휴가 넣기: 빈칸 · 거꾸로 · 지난 날 · 너무 긴 기간 · 주말만이면 알려 주고 넣지 않음', /첫날을 골라/.test(bad[0]) && /첫날보다 빨라/.test(bad[1]) && /일주일 전까지만/.test(bad[2]) && /두 달까지/.test(bad[3]) && /평일이 없어요/.test(bad[4]) && k0 === '{"2027-02-09":true}', { bad, k0 });
    const t1 = await add('2027-02-25', '2027-03-03'), k1 = Object.keys(JSON.parse(await kept24(page))).join(' '), list = await T13(page, '#lrOffBody'), empty = await page.$$eval('#lrOffFrom, #lrOffTo', x => x.map(e => e.value).join(''));
    check('P24-D4', '휴가 넣기: 사이의 주말은 빼고, 공휴일은 함께 · 이어진 날은 한 줄로', /2\/25\(목\) ~ 3\/3\(수\) 5일을 쉬는 날로/.test(t1) && k1 === '2027-02-09 2027-02-25 2027-02-26 2027-03-01 2027-03-02 2027-03-03' && /2\/25\(목\) ~ 3\/3\(수\) · 4일/.test(list) && !empty, { t1, k1, list: list.slice(-160) });
    await clearToast(page); await page.click('#lrOffBody [data-a="drop"]'); const t2 = await waitToast(page), k2 = Object.keys(JSON.parse(await kept24(page))).join(' '); check('P24-D5', '[빼기] → 휴가만 돌리고 공휴일(삼일절)은 그대로', /2\/25\(목\)부터 4일을 평소 시간표로/.test(t2) && k2 === '2027-02-09 2027-03-01', { t2, k2 });
    await page.evaluate(() => { [...document.querySelectorAll('#lrOffBody input[type=checkbox]')].find(x => x.dataset.d === '2027-02-09').click(); }); await wait(page, 60); const k3 = await kept24(page); check('P24-D6', '접는 칸에서 체크를 빼면 평소대로 (다시 묻지 않음)', /"2027-02-09":false/.test(k3) && /평소대로/.test(await T13(page, '#lrOffBody')), k3);
  });

  await scenario('P24-E', async open => {
    // 쉬는 날 시간표 고치기: 요일 계획 창을 함께 쓰지만 요일 계획은 건드리지 않음 · 지난 쉬는 날은 고치기 전 것으로
    const { page } = await open(at24('2027-02-10')); await page.evaluate(() => { LR_OFF.set(['2027-02-08', '2027-02-09', '2027-02-11'], true); const r = ensureDayRecord('2027-02-09'); r.wakeTime = '05:14'; saveState(); }); await panel24(page); const plans0 = await page.evaluate(() => JSON.stringify([state.plans, state.planHistory]));
    await page.click('#lrOffBody [data-a="edit"]'); await wait(page, 80); const title = [await T13(page, '#peTitle'), await T13(page, '#peModeLabel')], n = await page.$$eval('#peSlotList > *', x => x.length).catch(() => -1), reset = await page.isVisible('#planEditorModal button[onclick="resetAllPlans()"]');
    check('P24-E1', '고치는 창: 쉬는 날 시간표라고 알려 주고, 요일 전체 되돌리기는 감춤', title[0] === '쉬는 날 시간표 편집' && /평일에 쉬는 날마다/.test(title[1]) && !reset, { title, n, reset });
    await page.evaluate(() => { peSyncFromDom(); const s = planEditor.slots; s.find(x => x.link === 'workout').start = '09:00'; s.find(x => x.link === 'workout').end = '10:20'; planEditor.wake = '05:40'; renderPlanEditor(); }); await clearToast(page); await page.evaluate(() => savePlanEditor()); const t = await waitToast(page);
    const now = [await day24(page, '2027-02-11'), await day24(page, '2027-02-09'), await stamp24(page, '2027-02-09')], kept = await page.evaluate(() => ({ plan: Object.keys(state.offPlan), wake: state.offPlan.wake, old: state.offPlanOld.map(h => h.to), plans: JSON.stringify([state.plans, state.planHistory]) }));
    check('P24-E2', '저장: 앞으로의 쉬는 날에만 적용 · 지난 쉬는 날은 고치기 전 일정과 판정 그대로 · 요일 계획은 바뀌지 않음', /쉬는 날 시간표를 저장했어요/.test(t) && now[0].run === '09:00' && now[1].run === '08:30' && now[2].aim === 315 && kept.wake === '05:40' && kept.old.join() === '2027-02-10' && kept.plans === plans0, { t, now, kept: { ...kept, plans: kept.plans === plans0 } });
    await show24(page, '2027-02-09'); const old = await sum24(page); check('P24-E3', '지난 쉬는 날을 보면 고치기 전 일정이라고 알려 줌', /고치기 전 이 날의 일정/.test(old), old);
    // 잘못 적으면 저장하지 않음 · 기본값 불러오기
    await page.evaluate(() => { openPlanEditor('off'); peSyncFromDom(); planEditor.slots[1].end = '05:00'; renderPlanEditor(); savePlanEditor(); }); const err = await T13(page, '#peError'), open1 = await page.evaluate(() => !!planEditor); await page.evaluate(() => { peLoadDefault(); savePlanEditor(); }); const back = await page.evaluate(() => JSON.stringify([state.offPlan, state.offPlanOld.length]));
    check('P24-E4', '시각이 맞지 않으면 저장하지 않고 알려 줌 · 기본값을 불러와 저장하면 처음 시간표로', err.length > 5 && open1 && back === '[{},1]' && (await day24(page, '2027-02-11')).run === '08:30', { err, open1, back });
    const wk = await page.evaluate(() => { onPickDate('2027-02-10'); switchTab('timetable'); selectedWeekdayMonIdx = 2; openPlanEditor(); const r = [planEditor.off === true, document.getElementById('peTitle').textContent, planEditor.dow]; closePlanEditor(); return r; }); check('P24-E5', '평소 요일에서 열면 그 요일을 고침', wk[0] === false && !/쉬는 날/.test(wk[1]) && wk[2] !== 7, wk);
  });

  await scenario('P24-F', async open => {
    // 폰: 위젯 · 알림 요약, 달력에 쓴 러닝 시각, 겹침, 폰 달력의 휴가
    const V = (id, title, d, more = {}) => ({ id, masterId: id, title, calendarId: '2', location: 'SECRET-PLACE', startDate: Date.parse(`${d}T00:00:00Z`), endDate: Date.parse(`${dayAdd(d, 1)}T00:00:00Z`), isAllDay: true, availability: 0, status: 'confirmed', isPartOfSeries: false, ...more }), hm = (d, t) => Date.parse(`${d}T${t}:00+09:00`);
    const CALS = [{ id: '2', title: '내 캘린더', internalTitle: '내 캘린더', accountName: 'SECRET@home.example', ownerAccount: 'SECRET@home.example', visible: true, allowsContentModifications: true }], EV = [V('1', '연차', '2026-12-29'), V('2', '홍길동 연차', '2026-12-30'), V('3', '오전 반차', '2026-12-31'), V('4', '연차 사용 회의', '2026-12-28', { isAllDay: false, startDate: hm('2026-12-28', '10:00'), endDate: hm('2026-12-28', '11:00') }), V('5', 'SECRET 저녁 모임', '2026-12-29', { isAllDay: false, startDate: hm('2026-12-29', '18:00'), endDate: hm('2026-12-29', '20:00') })];
    const a = ph24('2026-12-26', { cals: CALS, events: EV }), init = `if (!localStorage.getItem('__cal')) { localStorage.setItem('__cal', 'granted'); localStorage.setItem('__calw', 'granted'); localStorage.setItem('lifeRhythm365_calendar_v1', '{"on":true}'); localStorage.setItem('lifeRhythm365_calendar_write_v1', '{"on":true}'); }${a.init}`;
    const { page } = await open({ ...a, init }), until = t => page.waitForFunction(t => JSON.parse(localStorage.getItem('__made') || '{"events":[]}').events.some(e => /트랙/.test(e.title) && new Date(e.startDate).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(11, 16) === t), t, { timeout: 8000 }).catch(() => {}), calm = async () => { await wait(page, 1000); await page.evaluate(async () => { await LR_PLAN.idle(); await LR_WIDGET.idle(); await saveChain; }); }, snap = () => page.evaluate(() => JSON.parse(localStorage.getItem('__wid') || '{}').snap), made = () => page.evaluate(() => JSON.parse(localStorage.getItem('__made') || '{"events":[]}').events.filter(e => /트랙/.test(e.title)).map(e => new Date(e.startDate).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(5, 16)).join());
    await page.evaluate(() => { ensureDayRecord('2026-12-25').wakeTime = '05:00'; saveState(); renderAll(); }); await page.waitForFunction(() => window.LR_CAL.look()); await wait(page, 150); const card = await ask24(page);
    check('P24-F1', '폰 달력의 종일 "연차 · 휴가"가 있는 평일도 물어봄 — 다른 사람 이름 · 반차 · 시간이 정해진 일정은 빼고', /12\/29\(화\) 휴가/.test(card) && /1\/1\(금\) 신정/.test(card) && !/12\/28|12\/30|12\/31/.test(card), card);
    await page.evaluate(() => { switchTab('timetable'); p4SetOpen('cal', true); }); await page.waitForSelector('#lrPlanBox'); await page.click('#lrPlan-next'); await until('17:45'); await calm(); const e0 = await made(), h0 = await page.evaluate(() => (LR_CAL.look() || []).map(c => c.d).join()), s0 = await snap(); await page.evaluate(() => switchTab('today')); await wait(page, 60);
    await page.click('#lrOffAsk input[data-d="2027-01-01"]'); await page.click('#lrOffAsk [data-a="off"]'); await until('08:30'); await calm(); const e1 = await made(), h1 = await page.evaluate(() => (LR_CAL.look() || []).map(c => c.d).join()), s1 = await snap(), x = s1.days['2026-12-29'];
    check('P24-F2', '쉬는 날로 정하면 폰 달력에 넣어 둔 러닝도 17:45 → 08:30으로 옮기고, 저녁 약속과의 겹침이 풀림', e0 === '12-29 17:45' && e1 === '12-29 08:30' && /2026-12-29/.test(h0) && !/2026-12-29/.test(h1), { e0, e1, h0, h1 });
    check('P24-F3', '위젯 요약: 쉬는 날 이름 · 목표 기상 · 러닝 시각 · 칸이 함께 바뀜 (다른 날은 그대로) · 일정 제목과 장소는 넘기지 않음', !s0.days['2026-12-29'].off && s0.days['2026-12-29'].run.time.startsWith('17:45') && x.off === '휴가' && x.aim === 315 && x.run.time === '08:30~09:30' && x.slots.length === 13 && !s1.days['2026-12-30'].off && !/SECRET|연차|길동/.test(JSON.stringify(s1)), { x: { ...x, slots: x.slots.length } });
    const raw = JSON.stringify(await stored(page)); check('P24-F4', '기록 · 백업에도 달력의 제목은 남기지 않고 날짜만', /"offDays":\{"2027-01-01":false,"2026-12-29":true\}|"offDays":\{"2026-12-29":true,"2027-01-01":false\}/.test(raw) && !/SECRET|연차|길동/.test(raw), (raw.match(/"offDays":\{[^}]*\}/) || [])[0]);
    // 이미 끝난 저녁: 쉬는 날의 러닝은 오전이라 자동 받기를 저녁까지 미루지 않음
    const sync = await page.evaluate(() => /LR_OFF\?\.is\(today\)/.test(document.getElementById('lr365-sleep-sync')?.textContent || [...document.scripts].map(s => s.textContent).join(''))); check('P24-F5', '워치 자동 받기도 쉬는 날에는 주말처럼 오전 러닝을 기다림', sync);
    // 안내는 한 번에 하나씩: 쉬는 날을 답하기 전에는 알림을 켤지 묻지 않음
    const { page: q } = await open(ph24('2026-12-28')); await q.evaluate(() => { ensureDayRecord('2026-12-27').wakeTime = '05:00'; saveState(); renderAll(); }); await wait(q, 250); const one = await q.evaluate(() => [!!document.getElementById('lrOffAsk'), !!document.getElementById('lrBellAsk')]); await q.click('#lrOffAsk [data-a="usual"]'); await wait(q, 120); const two = await q.evaluate(() => [!!document.getElementById('lrOffAsk'), !!document.getElementById('lrBellAsk')]); check('P24-F6', '쉬는 날을 답한 뒤에 알림을 켤지 물음 (안내는 한 번에 하나)', one.join() === 'true,false' && two.join() === 'false,true', { one, two });
  });

  await scenario('P24-G', async open => {
    // 수↔목 스왑 · CSV · 백업 · 깨진 값 · Gemini 계획 편집 제안
    const { page, o } = await open(at24('2027-02-12', KEY)); const W = '2027-02-10', H = '2027-02-11'; await page.evaluate(([W, H]) => { [W, H].forEach(d => { const r = ensureDayRecord(d); r.wakeTime = '05:10'; }); LR_OFF.set([W], true); saveState(); }, [W, H]); const a = [await stamp24(page, W), await day24(page, W)]; await page.evaluate(W => toggleWedThuSwap(W), W); const b = [await stamp24(page, W), await day24(page, W)], th = await stamp24(page, H); await page.evaluate(W => toggleWedThuSwap(W), W); const c = [await stamp24(page, W), await day24(page, W)];
    check('P24-G1', '수↔목을 바꿔도 쉬는 날은 쉬는 날 시간표 그대로 (판정 기준도)', JSON.stringify(a) === JSON.stringify(c) && JSON.stringify(a[0]) === JSON.stringify(b[0]) && a[1].run === '08:30' && b[1].job === 0 && b[1].n === 13 && !b[1].run && !!th, { a, b, c });      // 바꾼 주의 수요일은 처방이 회복일
    const csv = await page.evaluate(([W, H]) => { const x = CSV_EXTRA_COLUMNS.find(q => q.header === '쉬는 날'); return [x.value(W, state.days[W]), x.value(H, state.days[H]), x.value('2027-02-09', undefined)]; }, [W, H]); await page.evaluate(() => LR_OFF.set(['2027-02-09'], true)); const csv2 = await page.evaluate(() => CSV_EXTRA_COLUMNS.find(q => q.header === '쉬는 날').value('2027-02-09')); check('P24-G2', 'CSV: 쉬는 날 이름 (휴가 · 공휴일), 평소 날은 빈칸', csv.join('|') === '휴가||' && csv2 === '설날 대체공휴일', { csv, csv2 });
    const json = await page.evaluate(async () => { await saveChain; return (await buildJsonBackup()).json; }); await page.evaluate(async () => { state.offDays = {}; state.offPlan = {}; saveState(); renderAll(); await saveChain; }); const gone = (await day24(page, W)).job; await importFile(page, 'SWing_Backup_2027-02-12.json', json); await wait(page, 120); const back = [await kept24(page), (await day24(page, W)).job]; check('P24-G3', '백업에 함께 담기고, 불러오면 쉬는 날도 돌아옴', gone > 0 && back[0] === '{"2027-02-10":true,"2027-02-09":true}' && back[1] === 0, { gone, back });
    const bad = JSON.stringify({ ...JSON.parse(json), offDays: { '2027-02-10': 'yes', 'x': true, '2027-02-13': true, '2027-02-15': true, '__proto__x': 1 }, offPlan: { slots: [{ start: '99:99' }], wake: '25:00', fasting: '없음' }, offPlanOld: 'x' }); await importFile(page, 'SWing_Backup_2027-02-13.json', bad); await wait(page, 120); const fix = await page.evaluate(() => JSON.stringify([state.offDays, state.offPlan, state.offPlanOld, LR_OFF.is('2027-02-13'), LR_OFF.is('2027-02-15')]));
    check('P24-G4', '깨진 값이 든 백업: 쓸 수 있는 것만 남기고, 주말은 쉬는 날로 치지 않음', fix === '[{"2027-02-13":true,"2027-02-15":true},{},[],false,true]', fix);
    // Gemini 계획 편집 제안: 쉬는 날을 따로 알려 줌
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8'); check('P24-G5', 'Gemini 계획 편집 제안: 쉬는 날을 따로 보내고, 그날로 평소 요일을 판단하지 말라고 함', /offDays: window\.LR_OFF\?\.list\(s\.from, s\.to\)/.test(html) && /offDays는 공휴일이나 휴가라 업무가 없는 다른 시간표로 지낸 평일입니다/.test(html)); void o;
  });

  await scenario('P24-H', async open => {
    // 화면 규칙: 320px · 글자 크기 · 이름 · 어두운 화면
    const { page, ctx } = await open(at24('2027-02-03')); await page.setViewportSize({ width: 320, height: 700 });
    const look = sel => page.evaluate(sel => { const box = document.querySelector(sel), all = [...box.querySelectorAll('*')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length, bare: all.filter(e => /^(SELECT|INPUT|BUTTON)$/.test(e.tagName) && !(e.getAttribute('aria-label') || e.closest('label') || e.textContent.trim())).length }; }, sel), good = r => r.w <= 320 && !r.out && !r.small && !r.bare;
    const a = await look('#lrOffAsk'); await page.click('#lrOffAsk [data-a="off"]'); await show24(page, '2027-02-09'); await panel24(page); await page.fill('#lrOffFrom', '2027-02-25'); await page.fill('#lrOffTo', '2027-03-03'); await page.click('#lrOffBody [data-a="add"]'); await wait(page, 60); await page.click('#lrOffBody [data-a="more"]'); const b = await look('#v6Acc-off'), c = await look('#tab-timetable');
    check('P24-H1', '320px: 묻는 칸 · 접는 칸 · 시간표 탭이 넘치지 않고, 11px 미만 글자와 이름 없는 단추가 없음', good(a) && good(b) && c.w <= 320 && !c.small, { a, b, c });
    const live = await page.evaluate(() => { const l = [...document.querySelectorAll('#lrOffBody label, #lrOffBody legend')]; return l.length > 10 && document.querySelector('#v6Acc-off button[aria-expanded]') !== null; }); check('P24-H2', '체크 상자마다 이름(라벨)이 있고, 접는 단추는 열림 상태를 알려 줌', live, live); await ctx.close();
  });
  }
  /* P24-END */

  // ===== P25. SWing 5.6: 반복별 기록 — 워치 랩에서 인터벌 · 템포를 한 번씩 찾아 처방과 나란히 =====
  {
  const l = (m, sec, int, hr = 160) => ({ m, sec, int, hr }), times = (n, f) => Array.from({ length: n }, (_, i) => f(i)).flat(), UP = [l(2000, 660, 2, 130)], DOWN = [l(1000, 345, 3, 140)], five = [238, 239, 241, 245, 248].flatMap((s, i) => [l(1000, s, 5, 166 + i * 3), l(400, 150 + i * 5, 4, 140)]);
  const at25 = (now = '2027-01-08T09:30:00+09:00', o = {}) => ({ now, ignore: NOW9.ignore, ...o }), reps25 = page => T13(page, '#lrReps'), go25 = async (page, d) => { await page.evaluate(d => { selectedDate = d; syncWeekdayIdx(); switchTab('workout'); p4ToggleAll(true); renderAll(); }, d); await wait(page, 80); }, watch25 = (page, d) => page.evaluate(d => state.days[d]?.run?.watch || null, d);
  const put25 = (page, d, type, reps) => page.evaluate(([d, type, reps]) => { const r = ensureDayRecord(d); Object.assign(r.run, { logged: true, type, km: 10, durationSec: 3000, watch: { src: 'FIT', parts: [], maxHr: 0, asc: 0, reps } }); saveState(); }, [d, type, reps]);

  await scenario('P25-A', async open => {
    const { page } = await open(at25('2027-05-26T09:30:00+09:00'));
    // [이름, 운동 종류, 날짜(처방), 랩, 찾은 모양과 수, 처방과 짝이 맞는지, 문장]
    const CASES = [
      ['훈련으로 넣어 표시가 있는 5×1000m', 'Interval', '2027-01-05', [...UP, ...five, ...DOWN], 'rep 5', true, '4번째부터 느려졌어요. 앞 3번 평균보다 한 번에 7초씩 느렸어요.'],
      ['랩 단추로 나눈 5×1000m (표시 없음)', 'Interval', '2027-01-05', [l(1000, 330, 0), l(1000, 325, 0), l(500, 160, 0), ...[238, 236, 239, 238, 237].flatMap(s => [l(1012, s, 0), l(395, 150, 0)]), l(1000, 345, 0)], 'rep 5', true, '끝까지 고르게 뛰었어요. 가장 빠를 때와 느릴 때의 차이가 한 번에 3초예요.'],
      ['사다리 400-800-1200-800-400 (표시 없음)', 'Interval', '2027-05-25', [l(1000, 330, 0), l(1000, 325, 0), ...[[400, 91], [800, 183], [1200, 275], [800, 188], [400, 95]].flatMap(([m, s]) => [l(m, s, 0), l(400, 150, 0)]), l(1000, 345, 0)], 'rep 5', true, '처방에 견주면 4번째부터 느려졌어요. 앞 3번 평균보다 1km에 8초씩 느렸어요.'],
      ['두 부분 6×400m + 4×200m', 'Interval', '2027-05-04', [...UP, ...times(6, i => [l(400, 91 + i, 0), l(400, 150, 1)]), ...times(4, () => [l(200, 45, 0), l(200, 80, 1)]), l(1500, 500, 3)], 'rep 10', true, '처방에 견주면 7번째부터 빨라졌어요. 앞 6번 평균보다 1km에 9초씩 빨랐어요.'],
      ['언덕 6×150m', 'Hill', '2026-12-01', [l(2000, 680, 0), ...times(6, i => [l(150, 37 + i, 0), l(150, 60, 0)]), l(3000, 1000, 0)], 'rep 6', true, '조금씩 느려졌어요. 마지막이 첫 번째보다 5초 느려요.'],
      ['시간으로 나눈 7×2분', 'Hill', '2026-12-15', [l(2000, 680, 2), ...times(7, i => [l(490 - i * 5, 120, 0), l(260, 90, 1)]), l(2000, 700, 3)], 'rep 7', true, '조금씩 느려졌어요. 마지막이 첫 번째보다 1km에 16초 느려요.'],
      ['이어 달린 5km (자동 랩) 가운데 한 번 느려짐', 'Tempo', '2026-12-03', [l(1000, 330, 0), l(1000, 325, 0), l(500, 165, 0), ...[266, 268, 292, 269, 277].map(s => l(1000, s, 0)), l(1000, 335, 0), l(1000, 340, 0)], 'km 5', true, '들쭉날쭉했어요. 가장 빠른 1km째와 가장 느린 3km째가 1km에 26초 달라요.'],
      ['이어 달린 5km (훈련 표시)', 'Tempo', '2026-12-03', [l(2500, 825, 2), ...[266, 268, 270, 269, 267].map(s => l(1000, s, 0)), l(2500, 840, 3)], 'km 5', true, '끝까지 고르게 뛰었어요. 가장 빠를 때와 느릴 때의 차이가 1km에 4초예요.'],
      ['역치 4×2km를 1km 자동 랩이 끊음', 'Tempo', '2026-12-31', [...UP, ...times(4, i => [l(1000, 264, 0), l(1000, 265 + i * 3, 0), l(300, 120, 4)]), ...DOWN], 'rep 4', true, '조금씩 느려졌어요. 마지막이 첫 번째보다 9초 느려요.'],
      ['처방(5×1000m)과 다르게 6×800m', 'Interval', '2027-01-05', [...UP, ...[187, 186, 188, 187, 186, 180].flatMap(s => [l(800, s, 5), l(400, 150, 4)]), ...DOWN], 'rep 6', false, '마지막 6번째만 7초 빨랐어요.'],
      ['이지 10km', 'Easy', '2027-01-06', times(10, i => l(1000, 330 + (i % 3) * 14, 0)), ''], ['빠르게 끝낸 장거리', 'LSD', '2027-01-09', [...times(18, () => l(1000, 325, 0)), ...times(4, () => l(1000, 285, 0))], ''], ['이지 뒤 100m 질주 6번', 'Easy', '2027-01-06', [l(6000, 1980, 2), ...times(6, () => [l(100, 19, 0), l(100, 45, 1)]), l(500, 200, 3)], ''], ['고른 달리기를 템포로 적음', 'Tempo', '2027-01-14', times(10, i => l(1000, 300 + i % 2 * 3, 0)), ''], ['랩이 없는 파일', 'Interval', '2027-01-05', [], '']
    ];
    const got = await page.evaluate(list => list.map(([, type, d, laps]) => { const r = LR_REPS.find(laps, type, d); if (!r) return ['']; delete state.days[d]; const day = ensureDayRecord(d); Object.assign(day.run, { logged: true, type, km: 10, watch: { src: 'FIT', parts: [], reps: r } }); const x = LR_REPS.look(d); return [`${r.k} ${r.list.length}`, x.all, LR_REPS.trend(x)]; }), CASES);
    const bad = CASES.filter((c, i) => got[i][0] !== c[4] || (c[4] && (got[i][1] !== c[5] || got[i][2] !== c[6]))).map(c => [c[0], got[CASES.indexOf(c)]]); check('P25-A1', '랩 15가지 모양: 반복을 제대로 찾고, 처방과 짝지어, 몇 번째부터 느려졌는지 말해 줌 · 이지 · 장거리 · 질주는 찾지 않음', !bad.length, bad);
    const say = await page.evaluate(() => { const f = v => { const d = '2027-01-05', r = ensureDayRecord(d); Object.assign(r.run, { logged: true, type: 'Interval', km: 10, watch: { src: 'FIT', parts: [], reps: { k: 'rep', list: v.map(s => [1000, s, 160, 150]) } } }); return LR_REPS.trend(LR_REPS.look(d)); }; return { 두번: f([240, 240]), 두번느림: f([240, 249]), 똑같이: f([240, 240, 240, 241]), 하나만: f([240, 241, 255, 240, 241]), 빨라짐: f([250, 249, 241, 240, 241]), 마지막만: f([240, 241, 240, 241, 252]) }; });
    check('P25-A2', '문장: 두 번 · 똑같이 · 한 번만 · 빨라짐 · 마지막만', say.두번 === '두 번을 고르게 뛰었어요.' && say.두번느림 === '두 번째가 9초 느렸어요.' && say.똑같이 === '처음부터 끝까지 똑같이 뛰었어요.' && say.하나만 === '3번째만 한 번에 15초 느렸어요. 나머지는 고르게 뛰었어요.' || /3번째만 15초 느렸어요\. 나머지는 고르게/.test(say.하나만) && /^3번째부터 빨라졌어요\. 앞 2번 평균보다 한 번에 9초씩 빨랐어요\.$/.test(say.빨라짐) && say.마지막만 === '마지막 5번째만 12초 느렸어요.', say);
  });

  await scenario('P25-B', async open => {
    // 진짜 파일을 가져와 확인 창 → 저장 → 처방 카드의 표 · CSV · Gemini
    const { page } = await open(at25('2027-01-08T09:30:00+09:00', KEY)); await toLog(page); const mp = [...UP, ...[281, 279, 282, 280, 283, 281, 288, 291].map((s, i) => l(1000, s, 0, 150 + i * 2)), ...DOWN];
    await pick(page, [F('a.fit', mkFit({ at: '2027-01-05T17:50:00+09:00', laps: [...UP, ...five, ...DOWN], hr: 158, maxHr: 181 })), F('b.fit', mkFit({ at: '2027-01-07T17:50:00+09:00', laps: mp, hr: 158, maxHr: 171 })), F('c.fit', mkFit({ at: '2027-01-06T17:50:00+09:00', laps: KM(8, 330, 138, 0), hr: 138 }))]); const rows = await list(page);
    check('P25-B1', '확인 창에서 저장하기 전에 한 줄로 보여 줌 (이지는 없음)', /반복 3:58 · 3:59 · 4:01 · 4:05 · 4:08/.test(rows.find(x => x.d === '2027-01-05').t) && /1km마다 4:41 · 4:39 · 4:42/.test(rows.find(x => x.d === '2027-01-07').t) && !/반복 \d|1km마다/.test(rows.find(x => x.d === '2027-01-06').t), rows.map(x => x.t));
    await save(page); const w = await watch25(page, '2027-01-05'), e = await watch25(page, '2027-01-06'); await go25(page, '2027-01-05'); const t = await reps25(page);
    check('P25-B2', '저장: 한 번마다 거리 · 시간 · 심박 · 쉰 시간 · 이지에는 남기지 않음', JSON.stringify(w.reps) === '{"k":"rep","list":[[1000,238,166,150],[1000,239,169,155],[1000,241,172,160],[1000,245,175,165],[1000,248,178,0]]}' && w.src === 'FIT' && !e.reps, { w: w.reps, e });
    check('P25-B3', '처방 카드에 표: 반복 수 · 처방 범위 · 몇 번째부터 느려졌는지 · 한 번마다 처방과의 차이와 심박 · 쉰 시간', /반복별 기록 1000m × 5번 처방 3:55~4:05 4번째부터 느려졌어요/.test(t) && /1 3:58 처방 안 166/.test(t) && /5 4:08 3초 느림 178/.test(t) && /사이 쉰 시간 평균 2:38 · 처방 약/.test(t), t);
    const table = await page.evaluate(() => { const b = document.querySelector('#lrReps table'); return { cap: b.caption.textContent.trim(), rows: b.tBodies[0].rows.length, scope: [...b.querySelectorAll('tbody th')].every(x => x.scope === 'row'), hidden: [...b.querySelectorAll('.lr-rep')].every(x => x.getAttribute('aria-hidden') === 'true'), dot: [...b.querySelectorAll('.lr-rep i')].map(x => parseFloat(x.style.left)) }; });
    check('P25-B4', '표에 이름과 머리 칸이 있고, 점은 느릴수록 오른쪽', /처방의 차이/.test(table.cap) && table.rows === 5 && table.scope && table.hidden && table.dot.every((v, i) => v >= 0 && v <= 100 && (!i || v > table.dot[i - 1])), table);
    const out = await page.evaluate(() => [LR_REPS.csv('2027-01-05'), LR_REPS.ai('2027-01-05'), LR_REPS.csv('2027-01-06'), LR_REPS.ai('2027-01-06')]); check('P25-B5', 'CSV와 Gemini 조언에도 함께 (이지는 빈칸)', out[0] === '1000m 3:58(166) · 3:59(169) · 4:01(172) · 4:05(175) · 4:08(178)' && out[1].prescribed === '3:55~4:05' && out[1].each.length === 5 && /4번째부터/.test(out[1].trend) && out[1].avgRest === '2:38' && out[2] === '' && out[3] === null, out);
    await go25(page, '2027-01-07'); const m = await reps25(page), card = await T13(page, '#ms3PrescriptionCard').catch(() => ''), whole = card || await page.evaluate(() => document.getElementById('tab-workout').innerText.replace(/\s+/g, ' '));
    check('P25-B6', '이어 달린 마라톤 페이스: 1km마다 페이스 · 판정도 웜업과 쿨다운을 뺀 본훈련으로', /1km마다 기록 처방 4:38~4:45\/km/.test(m) && /8 4:51 6초 느림/.test(m) && /본훈련 구간 \/ 전체 평균/.test(whole), { m, whole: whole.slice(0, 600) });
    // 손으로 고쳐 저장해도 워치가 잰 값은 그대로
    await go25(page, '2027-01-05'); await page.fill('#runMemoInput', '바람이 셌다'); await page.evaluate(() => saveWorkoutSession()); await wait(page, 80); const w2 = await watch25(page, '2027-01-05'), memo = await page.evaluate(() => state.days['2027-01-05'].run.memo); check('P25-B7', '기록을 손으로 고쳐 저장해도 반복별 기록은 남음', JSON.stringify(w2?.reps) === JSON.stringify(w.reps) && memo === '바람이 셌다' && /4번째부터/.test(await reps25(page)), { w2, memo });
    await page.evaluate(() => saveChain); await page.reload(); await ready(page); await go25(page, '2027-01-05'); check('P25-B8', '앱을 다시 열어도 그대로', /4번째부터 느려졌어요/.test(await reps25(page)), await reps25(page));
    const asks = await fakeGoogle(page, () => ({ text: '{}' })), send = async d => { const n = asks.length; await go25(page, d); await page.evaluate(() => { window.ms3RequestGeminiCoaching(); }); for (let i = 0; i < 60 && asks.length === n; i++) await wait(page, 50); return asks[n] ? asks[n].text : ''; }, a = await send('2027-01-05'), z = await send('2027-01-06');
    check('P25-B9', '러닝 코치에게 보내는 내용에 반복별 기록과 읽는 법이 함께 감 (이지는 비워 보냄)', /repLaps/.test(a) && /3:58\(166\)/.test(a) && /4번째부터 느려졌어요/.test(a) && /2-1\) repLaps가 있으면/.test(a) && /\\?"repLaps\\?":\s*null/.test(z), { a: (a.match(/.{0,20}repLaps.{0,260}/g) || []).slice(-1), z: (z.match(/.{0,5}repLaps.{0,30}/g) || []).slice(-1) });
  });

  await scenario('P25-C', async open => {
    // 5.5까지 저장한 날(평균만 있음): 연결된 곳에서 원본을 다시 받아 빈칸만 채움
    const { page, o } = await open(app({ ...RUNS })), D = '2026-12-22'; await wait(page, 200); await page.evaluate(() => window.LR_P50.check?.()); await wait(page, 300); await page.evaluate(() => { document.querySelector('#p50New button, #p50Live button')?.click(); }); await page.waitForSelector('#p42Modal.is-open'); await save(page); const full = await watch25(page, D);
    const old = () => page.evaluate(d => { delete state.days[d].run.watch.reps; state.days[d].run.memo = '내 메모'; state.days[d].run.rpe = 8; saveState(); renderAll(); }, D), ask = async () => (await page.$('#tab-workout button[onclick^="window.lrRepsGet"]')) !== null; await old(); await go25(page, D); const b = await ask(), hid = await reps25(page), files0 = await calls(page, 'garminFile');
    await clearToast(page); await page.click('#tab-workout button[onclick^="window.lrRepsGet"]'); await page.waitForFunction(d => state.days[d].run.watch.reps, D); const t = await waitToast(page), now = await page.evaluate(d => { const r = state.days[d].run; return { reps: r.watch.reps, memo: r.memo, rpe: r.rpe, km: r.km, parts: r.watch.parts.length }; }, D);
    check('P25-C1', '예전에 저장한 날에는 [반복마다 걸린 시간 받기] → 원본을 다시 받아 반복별 기록만 채움 (적어 둔 메모 · RPE · 거리는 그대로)', full.reps.list.length === 5 && b && !hid && await calls(page, 'garminFile') === files0 + 1 && JSON.stringify(now.reps) === JSON.stringify(full.reps) && now.memo === '내 메모' && now.rpe === 8 && now.km === 10 && now.parts === 1 && /반복 5번의 시간을 채웠어요/.test(t) && !(await ask()) && /1000m × 5번/.test(await reps25(page)), { b, hid, now, t });
    const undo = await page.evaluate(() => { const n = Object.keys(state.watchImportLast?.days || {}).length; window.p42Undo(); return n; }); await wait(page, 100); check('P25-C2', '채운 것도 가져오기 되돌리기로 되돌릴 수 있음', undo === 1 && !(await watch25(page, D)).reps && await page.evaluate(d => state.days[d].run.memo, D) === '내 메모', { undo, asked: o.dialogs });
    // 받지 못했을 때 · 그날 러닝이 없을 때 · 랩이 없는 기록
    await go25(page, D); await page.evaluate(() => { window.__g.fail.garminFile = ['offline', '연결 안 됨']; }); await clearToast(page); await page.click('#tab-workout button[onclick^="window.lrRepsGet"]'); const t2 = await waitToast(page); await wait(page, 60); const still = await ask();
    await page.evaluate(() => { window.__keep = window.__g.list; window.__g.list = []; }); await clearToast(page); await page.click('#tab-workout button[onclick^="window.lrRepsGet"]'); const t3 = await waitToast(page); await wait(page, 60); const still3 = await ask(); await page.evaluate(f => { window.__g.list = window.__keep; window.__g.files['20000000002'] = f; }, zipOf('20000000002', { ...FIT_INT, laps: [{ m: 10000, sec: 3045, hr: 158, int: 0 }] })); await clearToast(page); await page.click('#tab-workout button[onclick^="window.lrRepsGet"]'); const t4 = await waitToast(page); await wait(page, 60);
    check('P25-C3', '못 받으면 이유를 알리고 단추는 남음 · 나눈 랩이 없는 기록이면 그렇다고 하고 단추를 치움 · 기록은 그대로', t2.length > 5 && still && /이 날 러닝을 찾지 못했어요/.test(t3) && still3 && /반복마다 나눈 랩이 없어요/.test(t4) && !(await ask()) && await page.evaluate(d => state.days[d].run.km === 10 && state.days[d].run.memo === '내 메모', D), { t2, still, t3, still3, t4 });
    await go25(page, '2026-12-25'); const easy = await ask(); await page.evaluate(() => { enterDemoMode(); renderAll(); }); await wait(page, 100); const demo = await ask(); check('P25-C4', '이지인 날과 데모에는 단추가 없음', !easy && !demo, { easy, demo });
    // 웹(연결 없음): 같은 파일을 다시 고르면 채움
    const { page: w } = await open(NOW6); await toLog(w); await pick(w, F('i.fit', mkFit(FIT_INT))); await save(w); await w.evaluate(d => { delete state.days[d].run.watch.reps; saveState(); renderAll(); }, D); await go25(w, D); const web = await w.$('#tab-workout button[onclick^="window.lrRepsGet"]'); await pick(w, F('i.fit', mkFit(FIT_INT))); const l1 = await list(w); await save(w); const w1 = await watch25(w, D); await pick(w, F('i.fit', mkFit(FIT_INT))); const l2 = await list(w);
    check('P25-C5', '웹: 같은 파일을 다시 고르면 "빈칸 채우기"로 반복별 기록을 채우고, 그다음부터는 "이미 가져옴"', !web && l1[0].tag === '빈칸 채우기' && w1.reps.list.length === 5 && l2[0].tag === '이미 가져옴', { l1, l2, reps: w1.reps });
  });

  await scenario('P25-D', async open => {
    // Intervals.icu로 연결한 폰 · 긴 표 · 깨진 값 · 좁은 화면
    const icu = (id, a) => ({ id, start_date_local: a.at.slice(0, 19), type: 'Run', name: '아침 러닝', distance: sum(a.laps, 'm'), moving_time: sum(a.laps, 'sec'), elapsed_time: sum(a.laps, 'sec') + 30, average_heartrate: a.hr, max_heartrate: a.hr + 15, average_cadence: 90, source: 'GARMIN_CONNECT' }), a = app({ acts: [icu('i777', FIT_INT)], files: { i777: zipOf('2', FIT_INT) } }, { key: false }), D = '2026-12-22';
    const { page: p } = await open({ ...a, init: `if (!localStorage.getItem('lifeRhythm365_sync_v1')) { localStorage.setItem('lifeRhythm365_intervals_key_v1', '{"key":"IV-KEY","athlete":"i12345","since":"2026-12-20"}'); localStorage.setItem('lifeRhythm365_sync_v1', '{"source":"intervals"}'); }${a.init}` }); await wait(p, 200);
    await p.evaluate(([d, day]) => { const r = ensureDayRecord(d); Object.assign(r.run, day); r.workoutDone = true; saveState(); renderAll(); }, [D, { logged: true, type: 'Interval', km: 10, durationSec: 3045, avgHr: 158, watch: { src: 'FIT', parts: [{ s: '2026-12-22T06:10', km: 10, sec: 3045 }], maxHr: 181, asc: 24 } }]); await p.keyboard.press('Escape'); await go25(p, D); const got = await p.evaluate(async d => { await window.lrRepsGet(d); return state.days[d].run.watch.reps?.list.length || (document.querySelector('#p42Modal.is-open') ? '확인 창' : 0); }, D); check('P25-D1', 'Intervals.icu로 연결했어도 같은 방법으로 받음', got === 5 || got === '확인 창', got);
    const { page, ctx } = await open(at25()); await put25(page, '2027-01-05', 'Interval', { k: 'rep', list: Array.from({ length: 16 }, (_, i) => [400, 92 + (i > 11 ? 5 : i % 2), 165 + i % 5, 60]) }); await go25(page, '2027-01-05'); const long = await page.evaluate(() => { const d = document.querySelector('#lrReps details'); return [!!d, d && d.open, d && d.querySelector('summary').textContent, document.querySelectorAll('#lrReps tbody tr').length]; });
    check('P25-D2', '10번이 넘으면 접어 두고 문장만 먼저 (펼치면 모두)', long.join() === 'true,false,16번 모두 보기,16' && /13번째부터 느려졌어요/.test(await reps25(page)), long);
    await page.evaluate(() => { document.querySelector('#lrReps details').open = true; }); await page.setViewportSize({ width: 320, height: 700 }); await wait(page, 80); const box = await page.evaluate(() => { const all = [...document.querySelectorAll('#lrReps *')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length, track: Math.round(document.querySelector('#lrReps .lr-rep').getBoundingClientRect().width) }; }); check('P25-D3', '320px: 넘침 없음 · 11px 미만 글자 없음 · 점 자리도 남음', box.w <= 320 && !box.out && !box.small && box.track >= 40, box);
    const odd = await page.evaluate(() => { const f = reps => { const r = ensureDayRecord('2027-01-05'); r.run.watch = { src: 'FIT', parts: [], reps }; try { renderAll(); return [document.getElementById('lrReps') ? document.querySelectorAll('#lrReps tbody tr').length : 0, LR_REPS.csv('2027-01-05'), /NaN|undefined|Infinity/.test(document.getElementById('tab-workout').innerText)].join('|'); } catch (e) { return String(e); } }; return [f('x'), f({ k: 'rep' }), f({ k: 'rep', list: [['x', 'y'], [1000, -1], null, [1000, 240]] }), f({ k: 'rep', list: [[1000, 240], [1000, '241', null], 'z'] }), f({ k: 'km', list: [[1000, 266, 0, 0], [1000, 267, 0, 0], [0, 5, 0, 0]] })]; });
    check('P25-D4', '깨진 값은 건너뛰고, 두 번이 안 되면 보여 주지 않음 (오류 없음)', odd[0] === '0||false' && odd[1] === '0||false' && odd[2] === '0||false' && odd[3] === '2|1000m 4:00 · 4:01|false' && /^2\|1km마다 4:26 · 4:27\|false$/.test(odd[4]), odd); await ctx.close();
  });
  }
  /* P25-END */

  // ===== P26. SWing 5.6: 책별 독서 — 월간 리포트에 책마다 읽은 쪽 · 위젯에서 책을 바꿔 ±10쪽을 그 책에 =====
  {
  const BK = (id, title, at, all, more = {}) => ({ id, title, author: '', currentPages: at, totalPages: all, done: false, ...more }), at26 = (o = {}) => ({ now: '2027-01-24T20:30:00+09:00', ignore: NOW9.ignore, ...o }), ph26 = (g = {}, o = {}) => app({ widgets: 1, ...g }, { key: false, now: '2027-01-24T20:30:00+09:00', ...o });
  const FOUR = [BK('b_a', '총 균 쇠', 120, 752, { author: '재레드 다이아몬드' }), BK('b_b', '사피엔스', 40, 636), BK('b_c', '데일 카네기 인간관계론', 30, 320, { author: '데일 카네기' }), BK('b_d', '불변의 법칙', 0, 400)];
  const fill26 = (page, books = FOUR) => page.evaluate(books => { state.books = books; state.activeBookId = 'b_a'; const D = n => `2027-01-${String(n).padStart(2, '0')}`; for (let i = 1; i <= 24; i++) if (i % 3) { selectedDate = D(i); addReadPages(i % 2 ? 20 : 10, i % 4 === 0 ? 'b_c' : i % 5 === 0 ? 'b_b' : 'b_a'); if (i % 7 === 0) addReadPages(10, 'b_b'); } selectedDate = TODAY_STR; saveState(); renderAll(); }, books);
  const show26 = async (page, ym = '2027-01') => { await page.evaluate(ym => { switchTab('monthly'); selectedMonth = ym; p4SetOpen('books', true); renderAll(); }, ym); await wait(page, 60); return { sum: await T13(page, '#v6Sum-books'), text: await T13(page, '#lrMonthBooks') }; };

  await scenario('P26-A', async open => {
    const { page } = await open(at26()); await fill26(page); const m = await page.evaluate(() => LR_BOOKS.month('2027-01')), a = await show26(page), own = await page.evaluate(() => { let n = 0; Object.keys(state.days).filter(d => d.startsWith('2027-01')).forEach(d => { n += state.days[d].pagesReadToday; }); return n; });
    check('P26-A1', '월간 리포트: 책마다 이달에 읽은 쪽 · 많이 읽은 순서 · 합이 하루 기록의 합과 같음', m.total === own && m.list.reduce((s, b) => s + b.pages, 0) === own && m.loose === 0 && m.list.map(b => b.title).join() === '총 균 쇠,사피엔스,데일 카네기 인간관계론' && m.list.every((b, i) => !i || b.pages <= m.list[i - 1].pages) && a.sum === `3권 · ${own}쪽`, { m, sum: a.sum, own });
    check('P26-A2', '책마다 저자 · 읽은 날 수 · 마지막으로 읽은 날 · 지금 쪽수 · 아직 펴지 않은 책도 알려 줌', /총 균 쇠 \d+쪽 재레드 다이아몬드 · \d+일 읽음 · 마지막 1\/\d+ · 지금 \d+\/752쪽/.test(a.text) && /이달에 아직 안 편 책 · 『불변의 법칙』/.test(a.text) && /\d+일 읽음 · 읽은 날 평균 \d+쪽/.test(a.text), a.text);
    // 다 읽은 책 · 목록에서 뺀 책 · 뺐다가 다시 넣은 책 · 5.5에서 이미 뺀 책 · 책을 고르지 않고 적은 쪽
    await page.evaluate(() => { const x = state.books.find(b => b.id === 'b_c'); x.done = true; state.readBooks.unshift({ id: 'r1', title: x.title, author: x.author, date: '2027-01-20', category: '자기계발', review: '' }); const e = ensureDayRecord('2027-01-06'); e.pagesReadToday = 15; e.readLog = { b_gone: 12 }; saveState(); switchTab('today'); p4SetOpen('mind', true); renderAll(); }); await wait(page, 60);
    await page.click('#lrBooks [data-book="b_b"] [data-a="edit"]'); await page.click('#lrBooks [data-a="drop"]'); await wait(page, 60); const kept = await page.evaluate(() => JSON.stringify(state.oldBooks)), b = await show26(page);
    check('P26-A3', '목록에서 뺀 책의 이름이 남음 · 다 읽은 책은 완독한 날 · 5.5에서 이미 뺀 책과 책을 고르지 않은 쪽수도 따로 셈', kept === '[{"id":"b_b","title":"사피엔스","author":""}]' && /사피엔스 \d+쪽 \d+일 읽음 · 목록에서 뺀 책/.test(b.text) && /데일 카네기 인간관계론 \d+쪽 데일 카네기 · \d+일 읽음 · 1\/20 완독/.test(b.text) && /이름이 남지 않은 책 12쪽/.test(b.text) && /책을 고르지 않고 적은 쪽수 3쪽/.test(b.text), { kept, text: b.text });
    const again = await page.evaluate(() => { const n = LR_BOOKS.month('2027-01').list.find(x => x.title === '사피엔스').pages; state.books.push({ id: 'b_new', title: ' 사피엔스 ', author: '유발 하라리', currentPages: 100, totalPages: 636, done: false }); addReadPages(10, 'b_new'); const l = LR_BOOKS.month('2027-01').list.filter(x => x.title === '사피엔스'); return [l.length, l[0].pages - n, l[0].author, l[0].info.join(' ')]; }); check('P26-A4', '뺐다가 다시 넣은 같은 책은 하나로 합침', again[0] === 1 && again[1] === 10 && again[2] === '유발 하라리' && /지금 110\/636쪽/.test(again[3]), again);
    const c = await page.evaluate(() => { const x = CSV_EXTRA_COLUMNS.find(q => q.header === '책별 읽은 쪽'); return [x.value('2027-01-14', state.days['2027-01-14']), x.value('2027-01-03', state.days['2027-01-03'])]; }); check('P26-A5', 'CSV: 그날 책마다 읽은 쪽', c[0] === '10쪽 총 균 쇠 · 10쪽 사피엔스' && c[1] === '', c);
    const dec = await show26(page, '2026-12'), nov = await show26(page, '2026-11'); check('P26-A6', '지난달: 기록이 없으면 안내만 (안 편 책은 이번 달에만 알 수 있음)', /기록 없음/.test(nov.sum) && /이달에 적은 쪽수가 없어요/.test(nov.text) && !/안 편 책/.test(nov.text + dec.text), { dec, nov });
    await page.evaluate(() => { state.books[0].title = '<img src=x onerror=alert(1)>'; saveState(); }); const x = await show26(page); check('P26-A7', '책 이름에 든 꺾쇠는 글자로만 보임', /<img src=x/.test(x.text) && !(await page.$('#lrMonthBooks img')), x.text.slice(0, 120));
  });

  await scenario('P26-B', async open => {
    const { page, o } = await open(at26()); await fill26(page); await page.evaluate(async () => { LR_BOOKS.keep(state.books[1]); state.books.splice(1, 1); saveState(); await saveChain; }); const json = await page.evaluate(async () => (await buildJsonBackup()).json); await page.reload(); await ready(page); const a = await show26(page); check('P26-B1', '앱을 다시 열어도, 백업에도 뺀 책의 이름이 남음', /사피엔스 \d+쪽/.test(a.text) && /"oldBooks":\[\{"id":"b_b","title":"사피엔스"/.test(json.replace(/\s+/g, '')) , a.text.slice(0, 200));
    await importFile(page, 'SWing_Backup_2027-01-24.json', JSON.stringify({ ...JSON.parse(json), oldBooks: [{ id: 'b_b' }, 'x', { id: 'b_b', title: '사피엔스', author: 7 }, { id: '<b>', title: 'x' }], days: { ...JSON.parse(json).days, '2027-01-05': { ...JSON.parse(json).days['2027-01-05'], readLog: 'x' }, '2027-01-08': { ...JSON.parse(json).days['2027-01-08'], readLog: { b_a: 'abc', b_b: -3, b_c: 12.4 } } } })); await wait(page, 100); const b = await show26(page), old = await page.evaluate(() => JSON.stringify(state.oldBooks));
    check('P26-B2', '깨진 값이 든 백업을 불러와도 쓸 수 있는 것만으로 그림', old === '[{"id":"b_b","title":"사피엔스","author":"7"}]' && /사피엔스 \d+쪽/.test(b.text) && !/NaN|undefined|null/.test(b.text), { old, text: b.text.slice(0, 260) }); void o;
    const { page: p2, ctx } = await open(at26()); await fill26(p2, [BK('b_a', '아주 긴 제목의 책은 두 줄까지만 보이고 나머지는 줄임표로 줄어드는지 보려고 일부러 길게 지은 제목입니다', 120, 752, { author: '이름이 아주 긴 저자 · 옮긴이도 함께 적어 둔 경우' }), ...FOUR.slice(1)]); await p2.setViewportSize({ width: 320, height: 700 }); await show26(p2);
    const box = await p2.evaluate(() => { const all = [...document.querySelectorAll('#v6Acc-books *')].filter(e => e.getClientRects().length); return { w: document.documentElement.scrollWidth, out: all.filter(e => e.getBoundingClientRect().right > 320.5).length, small: all.filter(e => e.children.length === 0 && e.textContent.trim() && parseFloat(getComputedStyle(e).fontSize) < 11).length, bars: [...document.querySelectorAll('#lrMonthBooks li > div:nth-child(2)')].map(e => Math.round(e.getBoundingClientRect().width)) }; });
    check('P26-B3', '320px: 넘침 없음 · 11px 미만 글자 없음 · 막대는 가장 많이 읽은 책이 가장 긺', box.w <= 320 && !box.out && !box.small && box.bars.length === 3 && box.bars[0] > box.bars[1] && box.bars[1] >= box.bars[2] && box.bars[2] > 5, box); await ctx.close();
  });

  await scenario('P26-C', async open => {
    const { page } = await open(ph26()), snap = async () => { await wait(page, 820); return page.evaluate(async () => { await LR_WIDGET.idle(); return JSON.parse(localStorage.getItem('__wid')).snap; }); }, tap = async list => { await page.evaluate(list => { const w = JSON.parse(localStorage.getItem('__wid')); list.forEach(t => w.taps.push({ i: ++w.n, t: Date.now(), d: TODAY_STR, x: '', f: null, ...t })); localStorage.setItem('__wid', JSON.stringify(w)); window.__g.on.widgetTap?.forEach(f => f({})); }, list); await wait(page, 60); await page.evaluate(async () => { await LR_WIDGET.idle(); await saveChain; }); };
    const at = () => page.evaluate(() => ({ active: state.activeBookId, log: state.days[TODAY_STR]?.readLog || {}, day: state.days[TODAY_STR]?.pagesReadToday || 0, at: Object.fromEntries(state.books.map(b => [b.id, b.currentPages])) }));
    await page.evaluate(books => { state.books = books; state.activeBookId = 'b_b'; saveState(); renderAll(); }, FOUR); const s = await snap(); check('P26-C1', '위젯 요약: 읽는 책 모두와 그중 고른 책', JSON.stringify(s.books) === '[["b_a","총 균 쇠"],["b_b","사피엔스"],["b_c","데일 카네기 인간관계론"],["b_d","불변의 법칙"]]' && s.book === 'b_b', { books: s.books, book: s.book });
    await tap([{ k: 'pages', x: '10', v: 10, f: 0, b: 'b_b' }, { k: 'book', v: 'b_c', f: 'b_b' }, { k: 'pages', x: '10', v: 20, f: 10, b: 'b_c' }, { k: 'pages', x: '10', v: 30, f: 20, b: 'b_c' }]); const a = await at();
    check('P26-C2', '위젯에서 책을 바꾸고 +10쪽 → 바꾸기 전 것은 앞 책에, 뒤의 것은 새 책에 · 앱에서도 그 책이 골라져 있음', a.active === 'b_c' && JSON.stringify(a.log) === '{"b_b":10,"b_c":20}' && a.day === 30 && a.at.b_b === 50 && a.at.b_c === 50 && a.at.b_a === 120, a);
    await tap([{ k: 'pages', x: '-10', v: 20, f: 30, b: 'b_c' }, { k: 'pages', x: '-10', v: 10, f: 20, b: 'b_c' }, { k: 'pages', x: '-10', v: 0, f: 10, b: 'b_c' }]); const b = await at(); check('P26-C3', '−10쪽은 고른 책에서 먼저 빼고, 다 빼면 오늘 읽은 다른 책에서 (하루 합계가 늘 맞음)', b.day === 0 && Object.values(b.log).every(v => !v) && b.at.b_c === 30 && b.at.b_b === 40, b);
    await tap([{ k: 'book', v: '없는책', f: 'b_c' }, { k: 'pages', x: '10', v: 10, f: 0, b: '없는책' }]); const c = await at(); check('P26-C4', '그 사이 목록에서 빠진 책이면 지금 고른 책에 넣음 (쪽수를 잃지 않음)', c.active === 'b_c' && c.log.b_c === 10 && c.day === 10, c);
    const go = await page.evaluate(async () => { window.__g.on.widgetGo.forEach(f => f({ to: 'read' })); await new Promise(r => setTimeout(r, 400)); const e = document.getElementById('lrBooks'), r = e && e.getBoundingClientRect(); return { tab: activeTab, seen: !!r && r.top < innerHeight && r.bottom > 0 && r.height > 0 }; }); check('P26-C5', '책이 한 권뿐일 때 위젯에서 책을 누르면 오늘 탭의 읽는 책으로 감', go.tab === 'today' && go.seen, go);
    await page.evaluate(() => { state.books = state.books.slice(0, 1); state.books[0].title = '총 \n 균\t쇠'; state.activeBookId = 'b_a'; saveState(); renderAll(); }); const one = await snap(); await page.evaluate(() => { state.books[0].done = true; saveState(); renderAll(); }); const none = await snap(); check('P26-C6', '한 권이면 그 책만 (줄바꿈은 빈칸으로) · 읽는 책이 없으면 비움', JSON.stringify([one.books, one.book]) === '[[["b_a","총 균 쇠"]],"b_a"]' && JSON.stringify([none.books, none.book]) === '[[],""]', { one: [one.books, one.book], none: [none.books, none.book] });
    const read = f => readFileSync(join(ROOT, 'mobile/android/app/src/main', f), 'utf8'), body = read('res/layout/widget_body.xml'), views = read('java/app/liferhythm365/WidgetViews.java'); check('P26-C7', '묶음: 위젯의 책 이름 자리를 누를 수 있고, 누르면 책을 바꾸거나(여러 권) 앱의 읽는 책을 엶(한 권)', /android:id="@\+id\/w_book_go"/.test(body) && /w_book_swap/.test(body) && /press\("book", "", "read"\)/.test(views));
  });
  }
  /* P26-END */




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
