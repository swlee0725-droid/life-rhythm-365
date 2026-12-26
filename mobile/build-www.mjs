// 폰 앱에 담을 www/ 폴더를 만듭니다. 사용: npm run www
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packHtml } from './pack-html.mjs';

const here = dirname(fileURLToPath(import.meta.url)), web = join(here, '..'), out = join(here, 'www');
const font = join(here, 'node_modules', 'pretendard', 'dist');
const html = packHtml(readFileSync(join(web, 'index.html'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });
writeFileSync(join(out, 'index.html'), html);
cpSync(join(web, 'icons'), join(out, 'icons'), { recursive: true });
cpSync(join(font, 'web', 'variable', 'woff2-dynamic-subset'), join(out, 'fonts', 'woff2-dynamic-subset'), { recursive: true });
cpSync(join(font, 'web', 'variable', 'pretendardvariable-dynamic-subset.css'), join(out, 'fonts', 'pretendard.css'));
cpSync(join(font, 'LICENSE.txt'), join(out, 'fonts', 'LICENSE.txt'));      // 글꼴(OFL)은 사용 조건 글을 함께 담아야 함
console.log(`www/ 완성 · 화면 ${Math.round(html.length / 1024)}KB`);
