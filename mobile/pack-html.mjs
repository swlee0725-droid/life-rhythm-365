// 웹 화면(index.html)을 폰 앱에 담을 화면으로 바꿈. build-www.mjs와 tests/run.mjs가 함께 씁니다.
// 바꾸는 것은 세 가지뿐: 글꼴을 앱 안의 파일로, 웹 설치 정보(매니페스트) 빼기, 밖으로 연결할 수 있는 주소 제한(CSP)
const CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'",
  "connect-src 'self' data: blob: https://generativelanguage.googleapis.com", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'"
].join('; ');

export function packHtml(html) {
  // 정확히 한 번 나오는 부분만 바꿈. 웹 화면이 바뀌어 못 찾으면 조용히 넘어가지 않고 멈춤
  const swap = (what, pattern, to) => {
    const n = (html.match(new RegExp(pattern.source, 'g')) || []).length;
    if (n !== 1) throw new Error(`${what}: 1곳이어야 하는데 ${n}곳이에요. mobile/pack-html.mjs를 확인하세요.`);
    html = html.replace(pattern, () => to);
  };
  swap('문자 형식 표시', /<meta charset="UTF-8" \/>/, `<meta charset="UTF-8" />\n  <meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
  swap('매니페스트', /\n  <link rel="manifest"[^>]*>/, '');
  swap('글꼴 미리 연결', /\n  <link rel="preconnect" href="https:\/\/cdn\.jsdelivr\.net"[^>]*>/, '');
  swap('글꼴(스크립트 없을 때)', /\n  <noscript><link rel="stylesheet"[^>]*><\/noscript>/, '');
  swap('글꼴', /<link rel="stylesheet" href="https:\/\/cdn\.jsdelivr\.net\/[^>]*>/, '<link rel="stylesheet" href="fonts/pretendard.css" />');
  return html;
}
