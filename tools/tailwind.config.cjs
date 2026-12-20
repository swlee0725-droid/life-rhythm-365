/**
 * Tailwind CSS v3 설정 — 예전 index.html 안에 있던 tailwind.config 값과 같습니다.
 * (+ shadow-xs / shadow-2xs: 원래 코드가 쓰던 이름인데 v3 기본값에는 없어 여기서 정의)
 * content 경로는 tools/build-css.mjs 가 임시 파일 경로로 넘겨줍니다.
 */
module.exports = {
  content: [process.env.TW_CONTENT || './index.html'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Pretendard Variable"', 'Pretendard', '"Malgun Gothic"', '-apple-system', 'BlinkMacSystemFont', 'sans-serif']
      },
      colors: {
        navy: { DEFAULT: '#1B2A4A', light: '#243761', dark: '#0F172A' },
        royal: { DEFAULT: '#2563EB', dark: '#1D4ED8', soft: '#EFF6FF' },
        slatecustom: { DEFAULT: '#334155' },
        indigoaccent: { DEFAULT: '#4F46E5', dark: '#4338CA', soft: '#EEF2FF' },
        amberaccent: { DEFAULT: '#D97706', dark: '#B45309', soft: '#FEF3C7' },
        coral: { DEFAULT: '#DC2626', dark: '#B91C1C', soft: '#FEE2E2' }
      },
      boxShadow: {
        xs: '0 1px 2px 0 rgb(0 0 0 / 0.05)',
        '2xs': '0 1px rgb(0 0 0 / 0.05)'
      }
    }
  }
};
