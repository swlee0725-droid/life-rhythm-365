// index.html 안의 /* build:tailwind */ … /* /build:tailwind */ 자리에 Tailwind CSS를 새로 빌드해서 넣습니다.
// 사용: npm run build:css   (index.html에 새 Tailwind 클래스를 쓴 뒤 한 번 실행)
// Tailwind 실행 파일 위치를 바꾸려면 TAILWIND_BIN 환경 변수를 쓰세요.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = join(root, 'index.html');
const START = '/* build:tailwind */';
const END = '/* /build:tailwind */';

const html = readFileSync(htmlPath, 'utf8');
const a = html.indexOf(START);
const b = html.indexOf(END);
if (a < 0 || b < a) throw new Error('index.html에서 /* build:tailwind */ 표시를 찾지 못했어요.');
const before = html.slice(0, a + START.length);
const after = html.slice(b);

const tmp = mkdtempSync(join(tmpdir(), 'lr365-css-'));
try {
  const content = join(tmp, 'content.html');
  const out = join(tmp, 'out.css');
  writeFileSync(content, before + ' ' + after);   // 이전에 넣은 CSS는 빼고 클래스만 읽게
  const bin = process.env.TAILWIND_BIN || join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tailwindcss.cmd' : 'tailwindcss');
  execFileSync(bin, ['-c', join(root, 'tools', 'tailwind.config.cjs'), '-i', join(root, 'tools', 'input.css'), '-o', out, '--minify'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, TW_CONTENT: content },
    shell: process.platform === 'win32'
  });
  const css = readFileSync(out, 'utf8').trim().replace(/<\/style/gi, '<\\/style');
  writeFileSync(htmlPath, before + '\n' + css + '\n' + after);
  console.log(`Tailwind CSS ${Math.round(css.length / 1024)}KB → index.html`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
