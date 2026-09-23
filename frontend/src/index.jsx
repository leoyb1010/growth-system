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
import { installGlobalErrorHandlers } from './utils/errorReporter';
// 数字字体自托管：三个 woff2 放在 public/fonts（稳定 URL），@font-face 在 index.css，
// index.html 里 preload —— 9/5 版走 fontsource 的 CSS 引入，字体 URL 带哈希、要等主 CSS 解析完才发现，
// 首屏大数字会先用回退字体再换一次（2026-09-06 速度优化）。
import './index.css';
import './styles/refined.css';

dayjs.extend(isoWeek);
dayjs.extend(quarterOfYear);
dayjs.extend(relativeTime);
dayjs.extend(isSameOrAfter);
dayjs.extend(customParseFormat);
dayjs.locale('zh-cn');

// 线上前端错误报到服务日志（每页最多 5 条、去重、只在登录后），见 utils/errorReporter
installGlobalErrorHandlers();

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
