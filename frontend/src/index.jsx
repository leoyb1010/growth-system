import React from 'react';
import ReactDOM from 'react-dom/client';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import isoWeek from 'dayjs/plugin/isoWeek';
import quarterOfYear from 'dayjs/plugin/quarterOfYear';
import relativeTime from 'dayjs/plugin/relativeTime';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import App from './App';
import ThemeProvider from './theme/ThemeProvider';
// 数字字体自托管（2026-09-05）：--font-mono 早就声明了 IBM Plex Mono，但全站从没加载过它，
// 实际一直在用 SFMono/Menlo 兜底；驾驶舱 40px 大数字完全依赖这套字。走 Google Fonts 外链在国内
// 不可用（会先闪回退字体再换字），所以只带 latin 子集 400/500/600 三个 woff2（合计约 90KB），
// 同源加载满足 CSP script/font-src 'self'，font-display: swap 由 fontsource 自带。
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import './index.css';
import './styles/refined.css';

dayjs.extend(isoWeek);
dayjs.extend(quarterOfYear);
dayjs.extend(relativeTime);
dayjs.extend(isSameOrAfter);
dayjs.extend(customParseFormat);
dayjs.locale('zh-cn');

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <ThemeProvider>
    <App />
  </ThemeProvider>
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
