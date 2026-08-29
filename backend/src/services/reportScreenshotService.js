/**
 * 周报 PNG 截图服务
 * 使用 puppeteer 渲染专用 HTML 模板，生成高质量 PNG
 */

const puppeteer = require('puppeteer');
const path = require('path');
const { automationLaunchOptions } = require('../utils/puppeteerRuntime');
const { isProfitIndicator } = require('../utils/gmvComposition');

let browserInstance = null;
let browserLaunchPromise = null;
let browserIdleTimer = null;
const BROWSER_IDLE_TIMEOUT_MS = Math.max(1000, Number(process.env.PUPPETEER_IDLE_TIMEOUT_MS) || 5 * 60 * 1000);

// 轻量并发信号量：限制同时渲染的 page 数量，避免晨会多人同点导致内存尖峰
const MAX_CONCURRENT_RENDERS = 2;
let activeRenders = 0;
const renderWaitQueue = [];
function acquireRenderSlot() {
  if (activeRenders < MAX_CONCURRENT_RENDERS) {
    activeRenders++;
    return Promise.resolve();
  }
  return new Promise(resolve => renderWaitQueue.push(resolve));
}
function releaseRenderSlot() {
  const next = renderWaitQueue.shift();
  if (next) {
    next();
  } else {
    activeRenders--;
  }
}

function clearBrowserIdleTimer() {
  if (!browserIdleTimer) return;
  clearTimeout(browserIdleTimer);
  browserIdleTimer = null;
}

function scheduleBrowserIdleClose() {
  clearBrowserIdleTimer();
  if (!browserInstance) return;
  browserIdleTimer = setTimeout(async () => {
    browserIdleTimer = null;
    if (activeRenders > 0) {
      scheduleBrowserIdleClose();
      return;
    }
    try {
      await closeBrowser();
    } catch (err) {
      console.warn('[report-screenshot] 空闲浏览器关闭失败:', err.message);
    }
  }, BROWSER_IDLE_TIMEOUT_MS);
  browserIdleTimer.unref?.();
}

/**
 * 获取或启动浏览器实例（复用，避免每次截图都启动）
 * 始终使用 Puppeteer 专用 Chrome for Testing，避免无头进程污染日用 Chrome 的链接分发。
 * 单飞锁：并发调用共享同一个 launch promise，避免各自 launch 一个 Chrome 导致先启动的实例泄漏。
 */
async function getBrowser() {
  if (browserInstance && browserInstance.isConnected()) return browserInstance;
  if (browserLaunchPromise) return browserLaunchPromise;

  browserLaunchPromise = (async () => {
    const needsNoSandbox = process.env.PUPPETEER_NO_SANDBOX === 'true' || (typeof process.getuid === 'function' && process.getuid() === 0);
    const launchOptions = automationLaunchOptions(puppeteer, {
      headless: 'new',
      args: [
        ...(needsNoSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });

    browserInstance = await puppeteer.launch(launchOptions);
    return browserInstance;
  })();

  try {
    return await browserLaunchPromise;
  } finally {
    // 无论成功失败都清掉 promise 引用：成功后由上面的 isConnected 分支复用实例；
    // 失败则下次调用重新 launch。
    browserLaunchPromise = null;
  }
}

// ==================== 新版模板（单文件 HTML + 内联 JS 渲染）====================
const fsSync = require('fs');
const { buildReportData } = require('./reportDataAdapter');

const TEMPLATE_PATH = path.join(__dirname, '../templates/weekly-report.html');
let templateCache = null;

function templateExists() {
  try { return fsSync.existsSync(TEMPLATE_PATH); } catch (e) { return false; }
}

function loadTemplate() {
  // 生产模板随部署更新，进程内缓存即可；开发期改模板需重启（与前端构建一致）
  if (templateCache) return templateCache;
  templateCache = fsSync.readFileSync(TEMPLATE_PATH, 'utf8');
  return templateCache;
}

/**
 * 把周报数据注入模板：在 </head> 前插入 window.__REPORT_DATA__。
 * JSON 中的 `<` 需转义，避免出现 </script> 提前闭合脚本标签（注入型渲染事故）。
 */
/**
 * 服务端静态渲染模板（不依赖浏览器执行脚本）
 * ------------------------------------------------------------------
 * 模板本体是「内联数据 + 内联脚本拼字符串」。若把它原样塞进页面 iframe，会被站点的
 * CSP(script-src 'self') 拦掉内联脚本 → #report 永远是空的 → 页面一片空白。
 *
 * 因此这里用 Node 的 vm 执行模板自带的那段渲染脚本（同一份代码，不复制逻辑），
 * 取出它生成的 HTML，回填进 #report 并移除脚本块，产出一份纯静态 HTML。
 * 页面预览与 Puppeteer 截图都用它 —— 既避开 CSP，又保证两边逐字节同源。
 */
function renderTemplateStatic(content, opts = {}) {
  const vm = require('vm');
  const data = buildReportData(content, opts);
  const tpl = loadTemplate();

  const m = tpl.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('周报模板缺少渲染脚本');

  // 最小 DOM 垫片：模板只用到 getElementById('report').innerHTML 与 body.dataset.ready
  let rendered = '';
  const reportEl = { set innerHTML(v) { rendered = v; }, get innerHTML() { return rendered; } };
  const sandbox = {
    window: { __REPORT_DATA__: data },
    document: {
      getElementById: (id) => (id === 'report' ? reportEl : null),
      body: { dataset: {} },
    },
    console: { log() {}, warn() {}, error() {} },
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  // 1 秒足够（纯字符串拼接），超时即抛错走兜底，避免模板写坏拖垮导出
  vm.runInContext(m[1], sandbox, { timeout: 1000 });

  if (!rendered) throw new Error('周报模板渲染结果为空');

  return tpl
    .replace(/<script>[\s\S]*?<\/script>/, '')            // 去掉脚本块，静态 HTML 不需要
    .replace('<div id="report"></div>', `<div id="report">${rendered}</div>`)
    .replace('</head>', '</head>');
}

function buildTemplateHtml(content, opts = {}) {
  const data = buildReportData(content, opts);
  // `<` 必须转义，否则数据里出现 </script> 会提前闭合脚本标签；
  // U+2028/U+2029 在 JSON 中合法，但在 JS 源码里是换行符，直接内联会造成语法错误。
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const inject = `<script>window.__REPORT_DATA__ = ${json};</script>\n</head>`;
  const html = loadTemplate();
  if (!html.includes('</head>')) throw new Error('周报模板缺少 </head>，无法注入数据');
  return html.replace('</head>', inject);
}

/**
 * 生成周报 PNG
 * @param {Object} content - 周报 content_json 数据
 * @param {Object} assets  - 插图（旧模板专用；新模板无插图位）
 * @param {Object} opts    - { reportId, title, useTemplate }
 * @returns {Promise<Buffer>} PNG 图片 Buffer
 */
async function generateReportPng(content, assets = null, opts = {}) {
  await acquireRenderSlot();
  let page = null;
  try {
    const browser = await getBrowser();
    page = await browser.newPage();

    // 新版模板：单文件 HTML + 内联 JS 渲染，数据经 window.__REPORT_DATA__ 注入。
    // 旧版 buildReportHtml（服务端拼串、无 JS）保留作兜底：模板文件缺失或渲染异常时不至于出不了图。
    const useTemplate = opts.useTemplate !== false && templateExists();
    // 静态渲染：HTML 已含完整内容，浏览器无需执行任何脚本
    const html = useTemplate ? renderTemplateStatic(content, opts) : buildReportHtml(content, assets);

    // 两条路径的 HTML 都是服务端渲染好的静态串，一律禁用 JS（更快，也杜绝模板脚本出错导致空图）
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', request => {
      // 只放行主文档；插图走 data:base64（内联，非网络请求），不受此影响。
      // 模板与脚本全部内联，因此不存在需要放行的外部资源。
      if (request.resourceType() === 'document') return request.continue();
      return request.abort();
    });
    // 先设视口（含 2x 高清），再 setContent，避免布局基于默认 800x600 计算后再变化
    await page.setViewport({ width: 1200, height: 800, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 15000 });

    // 等待字体渲染完成
    await page.evaluate(() => document.fonts.ready);
    // 等待内联图片解码完成，避免截图时图片半渲染
    await page.evaluate(async () => {
      const imgs = Array.from(document.images || []);
      await Promise.all(imgs.map(img => (img.complete ? Promise.resolve() : new Promise(r => { img.onload = img.onerror = r; }))));
    });
    // 额外等 200ms 确保布局稳定
    await new Promise(r => setTimeout(r, 200));

    // 截图参数（fullPage 高度自适应；deviceScaleFactor=2 → 输出 2400px 宽高清图，贴 PPT/文档更清晰）
    const screenshot = await page.screenshot({
      type: 'png',
      fullPage: true,
    });

    return screenshot;
  } finally {
    try {
      if (page) await page.close();
    } finally {
      releaseRenderSlot();
      scheduleBrowserIdleClose();
    }
  }
}

/**
 * 构建周报专用 HTML（纯内联 CSS，排版完全可控）
 */
function buildReportHtml(content, assets = null) {
  const {
    kpi_summary, project_progress, risk_and_warnings,
    next_week_key_work, next_week_focus, new_achievements,
    week_conclusion, key_changes, management_comment,
    week_start, week_end, generated_at,
    business_summary, aso_summary, cps_summary, monthly_recap, quarterly_recap
  } = content;

  // 插图：{ byProject: { [projectId]: [{dataUrl, caption}] }, cover: [...] }
  const assetByProject = (assets && assets.byProject) || {};
  const coverAssets = (assets && assets.cover) || [];

  const keyWorkItems = Array.isArray(next_week_key_work) ? next_week_key_work : (Array.isArray(next_week_focus?.upcoming_projects) ? next_week_focus.upcoming_projects : []);
  const riskCount = (Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects.length : 0) + (Array.isArray(risk_and_warnings?.severe_warnings) ? risk_and_warnings.severe_warnings.length : 0);
  const achievementCount = Array.isArray(new_achievements) ? new_achievements.length : 0;
  const riskProjects = Array.isArray(risk_and_warnings?.risk_projects) ? risk_and_warnings.risk_projects : [];
  const severeWarnings = Array.isArray(risk_and_warnings?.severe_warnings) ? risk_and_warnings.severe_warnings : [];

  // 兼容旧周报：management_comment 合并到 week_conclusion
  const fullConclusion = [week_conclusion, management_comment ? '✍️ ' + management_comment : ''].filter(Boolean).join('\n\n');

  const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const textToHtml = (t) => escapeHtml(t || '-').replace(/\n/g, '<br/>');
  const businessSummary = business_summary || { aso: aso_summary, cps: cps_summary };
  const fmtMoney = (value) => {
    const n = Number(value || 0);
    if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)}万`;
    return n.toFixed(0);
  };
  const fmtSignedMoney = (value) => {
    const n = Number(value || 0);
    const sign = n > 0 ? '+' : n < 0 ? '-' : '';
    return `${sign}¥${fmtMoney(Math.abs(n))}`;
  };
  const fmtSignedCount = (value) => {
    const n = Number(value || 0);
    const sign = n > 0 ? '+' : '';
    return `${sign}${n}`;
  };
  const fmtDayOverDayPct = (value) => {
    if (value == null) return '前日为0';
    const n = Number(value) || 0;
    return `${n.toFixed(Math.abs(n) >= 10 ? 1 : 2)}%`;
  };

  // 同组合并 HTML 行辅助
  function addRowSpanInfo(items) {
    if (!items || items.length === 0) return [];
    const result = items.map(item => ({ ...item, deptRowSpan: 0 }));
    let i = 0;
    while (i < result.length) {
      const dept = result[i].dept_name;
      let j = i;
      while (j < result.length && result[j].dept_name === dept) j++;
      result[i].deptRowSpan = j - i;
      i = j;
    }
    return result;
  }
  // 渲染某项目的插图（追加在「本周进展」单元格内，紧跟该项目，排版稳定不破坏表格）
  function projectImagesHtml(projectId) {
    const imgs = (projectId != null && assetByProject[String(projectId)]) || [];
    if (!imgs.length) return '';
    const cells = imgs.map(a =>
      `<figure style="margin:8px 6px 0 0;display:inline-block;vertical-align:top">` +
      `<img src="${a.dataUrl}" style="max-width:240px;max-height:180px;border:1px solid #E1E3E6;border-radius:6px;display:block"/>` +
      (a.caption ? `<figcaption style="font-size:11px;color:#64696F;margin-top:3px;max-width:240px">${escapeHtml(a.caption)}</figcaption>` : '') +
      `</figure>`
    ).join('');
    return `<div style="margin-top:8px">${cells}</div>`;
  }
  // —— 图形辅助（纯内联 SVG/CSS，渲染环境禁 JS）——
  // 状态色 → 同色系浅轨道（meter 规范：未填充轨道用同 ramp 的浅一档，而非中性灰）
  // 2026-08-23 对齐主品牌：此前是 Tailwind 红/橙/绿 + 蓝 —— 周报 PNG 的环形图、
  // 迷你趋势、状态条整套停在两代前的配色。现在与产品令牌同值：
  // 达成红 #B32619 / 接近浅红 #A25146（不用橙）/ 风险绿 #1B6F49 / 墨 #2A2E35。
  const STATUS_TRACK = { '#B32619': '#F6E1DD', '#A25146': '#F2E2DE', '#1B6F49': '#DDEEE5', '#2A2E35': '#E7E9EB' };
  // 完成率配色（红达标/绿落后）。有时间进度时按相对口径：超前 5 点=红(达标)、±5 点=橙、落后=绿——
  // 否则季度初完成率必然很低，硬阈值会满屏绿色"落后"造成误读；无时间进度时退回硬阈值。
  const rcHard = (r) => (r >= 90 ? '#B32619' : r >= 60 ? '#A25146' : '#1B6F49');
  const rcVs = (r, tp) => {
    const rate = Number(r) || 0;
    if (tp == null || !Number.isFinite(Number(tp))) return rcHard(rate);
    const t = Number(tp);
    if (rate >= t + 5) return '#B32619';
    if (rate >= t - 5) return '#A25146';
    return '#1B6F49';
  };
  const rc = rcHard;
  // 项目进度配色（与前端 getProgressColor 同阈值）
  const pc = (p) => (p >= 80 ? '#B32619' : p >= 60 ? '#A25146' : '#1B6F49');

  // 进度环：填充按 min(rate,100)，中心数字由外部排版；tickPct(时间进度)画一根刻度短线
  function ringSvg(rate, color, tickPct, size = 84) {
    const r = (size - 13) / 2, c = 2 * Math.PI * r, cx = size / 2;
    const filled = Math.max(0, Math.min(100, Number(rate) || 0));
    const dash = (filled / 100) * c;
    const track = STATUS_TRACK[color] || '#E1E3E6';
    let tick = '';
    if (tickPct != null && tickPct > 0 && tickPct < 100) {
      const ang = (Number(tickPct) / 100) * 360;
      tick = `<line x1="${cx}" y1="2.5" x2="${cx}" y2="14" stroke="#1D2024" stroke-width="2.5" opacity="0.5" transform="rotate(${ang.toFixed(1)} ${cx} ${cx})"/>`;
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="display:block">`
      + `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${track}" stroke-width="9"/>`
      + (filled > 0 ? `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${cx} ${cx})"/>` : '')
      + tick
      + `</svg>`;
  }

  // 迷你趋势线：7 日数据，2px 线 + 末点强调（带白色描边环），不逐点标数
  function sparklineSvg(values, opts = {}) {
    const vs = (values || []).map(Number).filter(v => Number.isFinite(v));
    if (vs.length < 2) return '';
    const w = opts.width || 220, h = opts.height || 44, pad = 7;
    const min = Math.min(...vs), max = Math.max(...vs);
    const span = (max - min) || 1;
    const step = (w - pad * 2) / (vs.length - 1);
    const pts = vs.map((v, i) => [pad + i * step, h - pad - ((v - min) / span) * (h - pad * 2)]);
    const line = pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ');
    const [lx, ly] = pts[pts.length - 1];
    const accent = opts.accent || '#2A2E35';
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">`
      + `<polyline points="${line}" fill="none" stroke="#C3C7CB" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
      + `<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="4.5" fill="${accent}" stroke="#fff" stroke-width="2"/>`
      + `</svg>`;
  }

  // 横向进度条(div)：目标=100% 轨道，超额画箭头溢出标；tickPct 画时间进度刻度
  function barHtml(rate, color, tickPct, h = 12) {
    const n = Number(rate) || 0;
    const fill = Math.max(0, Math.min(100, n));
    const track = STATUS_TRACK[color] || '#E1E3E6';
    const tick = (tickPct != null && tickPct > 0 && tickPct < 100)
      ? `<div style="position:absolute;left:${Number(tickPct).toFixed(1)}%;top:-3px;bottom:-3px;width:2px;background:#1D2024;opacity:.45;border-radius:1px"></div>` : '';
    const over = n > 100
      ? `<div style="position:absolute;right:-8px;top:50%;margin-top:-5px;width:0;height:0;border-top:5px solid transparent;border-bottom:5px solid transparent;border-left:7px solid ${color}"></div>` : '';
    return `<div style="position:relative;height:${h}px;background:${track};border-radius:6px">`
      + (fill > 0 ? `<div style="position:absolute;left:0;top:0;bottom:0;width:${fill}%;background:${color};border-radius:${fill >= 100 ? '6px' : '6px 4px 4px 6px'}"></div>` : '')
      + tick + over + `</div>`;
  }

  // 表格内小 meter：进度列用，56px 宽
  function meterHtml(pct) {
    const n = Math.max(0, Math.min(100, Number(pct) || 0));
    const color = pc(n);
    const track = STATUS_TRACK[color] || '#E1E3E6';
    return `<div style="display:flex;align-items:center;gap:6px;justify-content:center;white-space:nowrap">`
      + `<div style="position:relative;width:52px;height:7px;background:${track};border-radius:4px;flex:none">`
      + (n > 0 ? `<div style="position:absolute;left:0;top:0;bottom:0;width:${n}%;background:${color};border-radius:${n >= 100 ? '4px' : '4px 3px 3px 4px'}"></div>` : '')
      + `</div><span style="font-size:12px;color:#374151">${escapeHtml(Number(pct) || 0)}%</span></div>`;
  }

  function buildMergedRows(items, textFn, withImages = false) {
    const rows = addRowSpanInfo(items);
    return rows.map(p => {
      const rowStyle = p.status === '风险' ? ' style="background:#FEF2F2"' : '';
      const deptCell = p.deptRowSpan > 0 ? `<td rowspan="${p.deptRowSpan}" style="width:80px;white-space:nowrap">${escapeHtml(p.dept_name || '-')}</td>` : '';
      const statusHtml = p.status === '风险' ? '<span class="risk-tag">风险</span>' : escapeHtml(p.status || '-');
      const imgsHtml = withImages ? projectImagesHtml(p.id) : '';
      return `<tr${rowStyle}>${deptCell}<td style="width:180px">${escapeHtml(p.name || '-')}</td><td class="text-cell">${textFn(p)}${imgsHtml}</td><td style="width:112px">${meterHtml(p.progress_pct)}</td><td style="width:70px;text-align:center">${statusHtml}</td></tr>`;
    }).join('');
  }

  // 通用样式（v2 视觉：报头带 + 经营看板图形化 + 双列卡片，保持红达标/绿落后与部门级口径）
  const baseStyle = `
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif;
      color: #1D2024; background: #fff; padding: 40px 52px 36px;
      line-height: 1.6; width: 1200px;
    }
    /* —— 报头带 —— */
    .masthead { display: flex; justify-content: space-between; align-items: center; padding: 18px 24px; background: linear-gradient(120deg,#0F1E64 0%,#28348F 55%,#2A2E35 130%); border-radius: 16px; margin-bottom: 18px; color: #fff; }
    .mast-title { font-size: 24px; font-weight: 800; letter-spacing: 1px; display: flex; align-items: center; gap: 10px; }
    .q-chip { font-size: 12px; font-weight: 600; background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.35); padding: 2px 10px; border-radius: 999px; }
    .mast-date { font-size: 13px; color: rgba(255,255,255,.75); margin-top: 5px; }
    .mast-stats { display: flex; gap: 26px; }
    .mast-stat { text-align: center; min-width: 58px; }
    .mast-num { font-size: 26px; font-weight: 700; line-height: 1.15; }
    .mast-lab { font-size: 11px; color: rgba(255,255,255,.75); }
    /* —— 结论 —— */
    .conclusion-box { background: linear-gradient(135deg,#FFFFFF 0%,#F0F4FF 100%); border: 1px solid #E1E3E6; border-left: 4px solid #2A2E35; border-radius: 14px; padding: 18px 22px; margin-bottom: 18px; font-size: 15px; color: #1D2024; line-height: 1.75; }
    .conclusion-title { font-weight: 700; margin-bottom: 7px; display: flex; align-items: center; gap: 8px; color:#64696F; font-size:12.5px; letter-spacing:.5px; }
    .auto-tag { background: #E7E9EB; color: #1E40AF; font-size: 10px; padding: 1px 6px; border-radius: 3px; }
    /* —— 经营看板 —— */
    .board { border: 1px solid #E1E3E6; border-radius: 16px; padding: 18px 20px 14px; margin-bottom: 18px; background: #fff; }
    .board-title { font-size: 13px; font-weight: 700; color: #64696F; letter-spacing: 2px; margin-bottom: 12px; }
    .hero-row { display: flex; gap: 14px; margin-bottom: 14px; }
    .hero-card { flex: 1; display: flex; align-items: center; gap: 14px; background: #F9FAFB; border: 1px solid #E1E3E6; border-radius: 12px; padding: 14px 16px; }
    .hero-label { font-size: 12px; color: #64696F; }
    .hero-value { font-size: 34px; font-weight: 700; line-height: 1.15; }
    .hero-sub { font-size: 11.5px; color: #9CA3AF; margin-top: 2px; }
    .dept-row { display: flex; align-items: center; gap: 12px; padding: 8px 4px; border-top: 1px solid #F3F4F6; }
    .dept-name { width: 58px; font-weight: 700; font-size: 13px; flex: none; }
    .dept-bar { flex: 1; min-width: 220px; }
    .dept-rate { width: 62px; text-align: right; font-weight: 700; font-size: 16px; flex: none; }
    .dept-nums { width: 168px; font-size: 11.5px; color: #64696F; flex: none; }
    .dept-extra { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
    .pill { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 5px; background: #fff; border: 1px solid #E1E3E6; font-size: 11.5px; }
    .chip-month { font-size: 10px; color: #9A3412; background: #FFF7ED; border: 1px solid #FED7AA; border-radius: 4px; padding: 1px 6px; }
    /* —— 通用区块 —— */
    .section { margin-bottom: 24px; }
    .section-title { font-size: 16px; font-weight: 700; border-left: 4px solid #2A2E35; padding-left: 12px; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 8px; table-layout: fixed; }
    th, td { border: 1px solid #E1E3E6; padding: 9px 12px; text-align: left; word-break: break-word; overflow-wrap: break-word; }
    th { background: #F3F4F6; font-weight: 600; color: #374151; }
    tbody tr:nth-child(even) { background: #FAFBFC; }
    .risk-row { background: #FEF2F2 !important; }
    .risk-tag { background: #B32619; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 11px; }
    .text-cell { max-width: 300px; white-space: pre-wrap; }
    /* —— 业务速览 —— */
    .business-row { display: flex; gap: 14px; }
    .business-card { flex: 1; background: #fff; border: 1px solid #E1E3E6; border-left: 4px solid #2A2E35; border-radius: 12px; padding: 14px 16px; }
    .business-title { font-size: 14.5px; font-weight: 700; margin-bottom: 10px; color: #1D2024; display: flex; justify-content: space-between; align-items: baseline; }
    .mini-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .mini-metric { background: #F9FAFB; border: 1px solid #E1E3E6; border-radius: 8px; padding: 8px 10px; }
    .mini-label { font-size: 11px; color: #64696F; margin-bottom: 3px; }
    .mini-value { font-size: 16.5px; font-weight: 700; color: #1D2024; }
    .trend-row { display: flex; align-items: center; gap: 12px; margin-top: 10px; }
    .trend-cap { font-size: 11px; color: #9CA3AF; width: 84px; flex: none; line-height: 1.45; }
    .chan-row { display: flex; align-items: center; gap: 8px; font-size: 11.5px; margin-top: 5px; }
    .chan-name { width: 96px; color: #64696F; flex: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .chan-bar { flex: 1; position: relative; height: 8px; background: #F1F5F9; border-radius: 4px; }
    .chan-amt { width: 74px; text-align: right; color: #374151; flex: none; }
    /* —— 本周关注 —— */
    .attn-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .attn-card { border: 1px solid #E1E3E6; border-radius: 10px; padding: 10px 13px; background: #fff; }
    .attn-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .attn-name { font-weight: 700; font-size: 13px; }
    .attn-meta { font-size: 11px; color: #9CA3AF; margin-top: 2px; }
    .attn-text { font-size: 12px; color: #374151; margin-top: 5px; white-space: pre-wrap; }
    .badge { display: inline-block; font-size: 10px; padding: 1px 7px; border-radius: 999px; font-weight: 600; }
    /* —— 下周重点(双列卡片) —— */
    .nw-grid { column-count: 2; column-gap: 10px; }
    .nw-card { border: 1px solid #E1E3E6; border-radius: 10px; padding: 10px 13px; background: #fff; break-inside: avoid; margin-bottom: 10px; display: inline-block; width: 100%; }
    .nw-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 2px; }
    .nw-name { font-weight: 700; font-size: 13px; }
    .nw-meta { font-size: 11px; color: #9CA3AF; margin-bottom: 5px; }
    .nw-text { font-size: 12px; color: #374151; white-space: pre-wrap; line-height: 1.6; }
    .status-chip { display: inline-block; font-size: 10.5px; padding: 1px 8px; border-radius: 999px; background: #F3F4F6; color: #374151; white-space: nowrap; }
    .footer { margin-top: 24px; border-top: 1px solid #E1E3E6; padding-top: 12px; display: flex; justify-content: space-between; font-size: 12px; color: #9CA3AF; }
    .no-data { color: #9CA3AF; font-size: 13px; }
    .recap-chip { margin-top: 8px; font-size: 11px; color: #9A3412; background: #FFF7ED; border: 1px solid #FED7AA; border-radius: 6px; padding: 3px 8px; display: inline-block; }
  `;

  // 报头带右侧 3 个摘要数字（替代原三小卡整行，省一屏高度）
  const grouped = kpi_summary && content.kpi_summary_grouped;
  const mastStatsHtml = `<div class="mast-stats">
    <div class="mast-stat"><div class="mast-num">${achievementCount}</div><div class="mast-lab">关键成果</div></div>
    <div class="mast-stat"><div class="mast-num" style="color:${riskCount > 0 ? '#FCA5A5' : '#86EFAC'}">${riskCount}</div><div class="mast-lab">风险事项</div></div>
    <div class="mast-stat"><div class="mast-num">${keyWorkItems.length}</div><div class="mast-lab">下周重点</div></div>
  </div>`;

  // —— 经营看板：三大卡(进度环) + 部门横向目标条 ——（部门级口径，红达标/绿落后）
  let boardHtml = '';
  const deptSum = content.kpi_dept_summary;
  // 周报所属季度标签（按周结束日：跨季周属于新季度，与后端生成锚定一致）
  const qMonth = parseInt(String(week_end || '').slice(5, 7), 10);
  const qLabel = qMonth ? `Q${Math.ceil(qMonth / 3)}` : '';
  if (deptSum && Array.isArray(deptSum.departments) && deptSum.departments.length) {
    const tp = deptSum.time_progress;
    const quarterEnded = tp === 100;
    const wowTag = (v, unit) => (v == null || v === 0) ? '' : `<span style="color:${v >= 0 ? '#B32619' : '#1B6F49'};font-size:11px;font-weight:600">${v >= 0 ? '▲+' : '▼'}${escapeHtml(v)}${escapeHtml(unit || '')}</span>`;
    // 跨月周：上月部门/分组新增（内嵌小标识）
    const mrk = (monthly_recap && monthly_recap.kpi && monthly_recap.kpi.has_data) ? monthly_recap.kpi : null;
    const mLabel = (monthly_recap && monthly_recap.label) || '上月';
    const monthChip = (inc) => (!inc) ? '' : `<span class="chip-month">${escapeHtml(mLabel)} ${inc >= 0 ? '+' : ''}${escapeHtml(inc)}万</span>`;
    const t = deptSum.total_gmv || {};
    // 预估利润（推算，季度累计）
    const profitRows = (kpi_summary || []).filter(k => isProfitIndicator(k.indicator));
    const pTarget = profitRows.reduce((s, k) => s + (Number(k.target) || 0), 0);
    const pActual = Math.round(profitRows.reduce((s, k) => s + (Number(k.actual) || 0), 0));
    const pRate = pTarget > 0 ? Math.round((pActual / pTarget) * 100) : 0;
    const finChip = quarterEnded ? `<span class="chip-month" style="vertical-align:middle">${escapeHtml(qLabel)} 收官</span>` : '';

    const gmvColor = rcVs(t.rate ?? 0, tp);
    const profitColor = rcVs(pRate, tp);
    let hero = `<div class="hero-row">`;
    hero += `<div class="hero-card">${ringSvg(t.rate, gmvColor, tp)}<div><div class="hero-label">部门 GMV 合计 · ${escapeHtml(qLabel)} 季度累计</div><div class="hero-value" style="color:${gmvColor}">${escapeHtml(t.rate ?? 0)}%${finChip ? ' ' + finChip : ''}</div><div class="hero-sub">实际 ${escapeHtml(t.actual ?? 0)}万 / 目标 ${escapeHtml(t.target ?? 0)}万 ${wowTag(t.wow_actual_delta, '万')} ${mrk ? monthChip(mrk.total_gmv_inc) : ''}</div></div></div>`;
    if (profitRows.length) hero += `<div class="hero-card">${ringSvg(pRate, profitColor, tp)}<div><div class="hero-label">预估利润 · ${escapeHtml(qLabel)} 季度累计 · 推算</div><div class="hero-value" style="color:${profitColor}">${escapeHtml(pRate)}%</div><div class="hero-sub">实际 ${escapeHtml(pActual)}万 / 目标 ${escapeHtml(Math.round(pTarget))}万</div></div></div>`;
    if (tp != null) hero += `<div class="hero-card">${ringSvg(tp, '#2A2E35', null)}<div><div class="hero-label">${escapeHtml(qLabel)} 时间进度</div><div class="hero-value" style="color:#2A2E35">${escapeHtml(tp)}%</div><div class="hero-sub">${quarterEnded ? '已收官 · ' : ''}报告周 ${escapeHtml(week_start || '')} ~ ${escapeHtml(week_end || '')}</div></div></div>`;
    hero += `</div>`;

    let deptRows = '';
    deptSum.departments.forEach((d) => {
      const g = d.gmv;
      const dInc = mrk ? ((mrk.departments || []).find(x => x.dept_id === d.dept_id) || {}).gmv_inc : null;
      let extras = '';
      (d.others || []).forEach((o) => {
        extras += `<span class="pill"><span style="color:#64696F">${escapeHtml(o.indicator || '-')}</span><span style="font-weight:700;color:${rcVs(o.rate, tp)}">${escapeHtml(o.rate ?? 0)}%</span>${wowTag(o.wow_actual_delta, o.unit || '')}</span>`;
      });
      if (mrk) (mrk.groups || []).filter(gp => String(gp.label || '').startsWith(d.dept_name + ' · ')).forEach(gp => {
        extras += `<span class="chip-month">${escapeHtml(String(gp.label).split('·').pop().trim())} ${escapeHtml(mLabel)} ${gp.inc >= 0 ? '+' : ''}${escapeHtml(gp.inc)}万</span>`;
      });
      if (g) {
        const color = rcVs(g.rate ?? 0, tp);
        deptRows += `<div class="dept-row">`
          + `<span class="dept-name">${escapeHtml(d.dept_name || '-')}</span>`
          + `<div class="dept-bar">${barHtml(g.rate, color, tp)}</div>`
          + `<span class="dept-rate" style="color:${color}">${escapeHtml(g.rate ?? 0)}%</span>`
          + `<span class="dept-nums">GMV ${escapeHtml(g.actual ?? 0)}/${escapeHtml(g.target ?? 0)}万 ${wowTag(g.wow_actual_delta, '万')} ${monthChip(dInc)}</span>`
          + (extras ? `<div class="dept-extra">${extras}</div>` : '')
          + `</div>`;
      } else if (extras) {
        deptRows += `<div class="dept-row"><span class="dept-name">${escapeHtml(d.dept_name || '-')}</span><div class="dept-extra">${extras}</div></div>`;
      }
    });
    // 口径说明必须与 utils/gmvComposition.js 的现行口径一致，并与主路径
    // services/reportDataAdapter.js 的 meta.footnoteRight 保持同文：
    // 部门 GMV 总计 = 拓展组 GMV + 私域组 GMV，学习会员 / CPS GMV 等为独立指标不计入。
    // （旧文案「目标不含学习会员、CPS 计入拓展组」是 v1.29~v1.35 已退役口径，勿回退。）
    const gmvNote = `<div style="margin-top:8px;font-size:10.5px;color:#9CA3AF">口径：部门 GMV 总计 = 拓展组 GMV + 私域组 GMV；学习会员 / CPS GMV 等为独立指标，不计入总计。</div>`;
    boardHtml = `<div class="board"><div class="board-title">经营看板 · ${escapeHtml(qLabel)} 季度累计</div>${hero}${deptRows}${gmvNote}</div>`;
  } else if (grouped && (grouped.row2?.length || grouped.row3?.length)) {
    boardHtml = `<div class="board"><div style="display:flex;flex-wrap:wrap;gap:6px">`;
    (grouped.row2 || []).forEach(k => {
      const color = rc(k.completion_rate ?? 0);
      const shortLabel = (k.label || '').replace(' GMV', '');
      boardHtml += `<span class="pill"><span style="color:#64696F">${escapeHtml(shortLabel)}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    (grouped.row3 || []).forEach(k => {
      const color = rc(k.completion_rate ?? 0);
      boardHtml += `<span class="pill"><span style="color:#64696F">${escapeHtml(k.label || '-')}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    boardHtml += `</div></div>`;
  } else if (kpi_summary?.length) {
    // 兜底：旧数据
    boardHtml = `<div class="board"><div style="display:flex;flex-wrap:wrap;gap:6px">`;
    kpi_summary.forEach(k => {
      const color = rc(k.completion_rate ?? 0);
      boardHtml += `<span class="pill"><span style="color:#64696F">${escapeHtml(k.dept_name || '-')}·${escapeHtml(k.indicator || '-')}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    boardHtml += `</div></div>`;
  }

  // 项目进展表格（同组合并，过滤隐藏项）
  let progressHtml = '';
  const visibleProjects = (project_progress || []).filter(p => !p._hidden);
  if (visibleProjects.length) {
    progressHtml = `<table>
      <colgroup><col style="width:80px"/><col style="width:172px"/><col/><col style="width:112px"/><col style="width:70px"/></colgroup>
      <thead><tr><th>部门</th><th>项目名称</th><th>本周进展</th><th>进度</th><th>状态</th></tr></thead>
      <tbody>${buildMergedRows(visibleProjects, p => textToHtml(p.weekly_progress), true)}</tbody></table>`;
  } else {
    progressHtml = `<p class="no-data">本周无更新项目</p>`;
  }

  // 风险表格
  let riskHtml = '';
  if (riskProjects.length) {
    riskHtml += `<h4 style="color:#B32619;font-size:14px;margin-bottom:8px">风险项目（${riskProjects.length} 项）</h4>
      <table><colgroup><col style="width:80px"/><col style="width:180px"/><col/></colgroup>
      <thead><tr><th>部门</th><th>项目名称</th><th>风险描述</th></tr></thead>
      <tbody>${riskProjects.map(p =>
        `<tr class="risk-row"><td>${escapeHtml(p.dept_name || '-')}</td><td>${escapeHtml(p.name || '-')}</td><td class="text-cell">${textToHtml(p.risk_desc)}</td></tr>`
      ).join('')}</tbody></table>`;
  }
  if (severeWarnings.length) {
    riskHtml += `<h4 style="color:#A25146;font-size:14px;margin:14px 0 8px">严重预警指标（${severeWarnings.length} 项）</h4>
      <table><thead><tr><th>部门</th><th>业务类型</th><th>指标</th><th>完成率</th><th>差额</th></tr></thead>
      <tbody>${severeWarnings.map(w =>
        `<tr><td>${escapeHtml(w.dept_name || '-')}</td><td>${escapeHtml(w.business_type || '-')}</td><td>${escapeHtml(w.indicator || '-')}</td><td style="color:#B32619;font-weight:600">${escapeHtml(w.completion_rate ?? 0)}%</td><td>${escapeHtml(w.gap ?? 0)}</td></tr>`
      ).join('')}</tbody></table>`;
  }
  if (riskProjects.length === 0 && severeWarnings.length === 0) {
    riskHtml = `<p style="color:#1B6F49">✅ 本周无风险项目或严重预警指标</p>`;
  }

  // 下周重点工作：双列卡片（原 5 列大表 17 行纵向占半张图，双列直接砍一半高度）
  let nextWeekHtml = '';
  const visibleNextWeek = keyWorkItems.filter(p => !p._hidden);
  if (visibleNextWeek.length) {
    const nwCards = visibleNextWeek.map(p => {
      const n = Math.max(0, Math.min(100, Number(p.progress_pct) || 0));
      const color = pc(n);
      const track = STATUS_TRACK[color] || '#E1E3E6';
      const chipStyle = p.status === '风险' ? 'background:#F6E1DD;color:#B91C1C' : p.status === '完成' ? 'background:#F3F4F6;color:#64696F' : 'background:#EFF3FF;color:#2A2E35';
      return `<div class="nw-card">
        <div class="nw-head"><span class="nw-name">${escapeHtml(p.name || '-')}</span><span class="status-chip" style="${chipStyle}">${escapeHtml(p.status || '-')}</span></div>
        <div class="nw-meta">${escapeHtml(p.dept_name || '-')}${p.owner_name ? ' · ' + escapeHtml(p.owner_name) : ''}</div>
        <div class="nw-text">${textToHtml(p.next_week_focus || p.due_date)}</div>
        <div style="display:flex;align-items:center;gap:6px;margin-top:8px">
          <div style="position:relative;width:64px;height:7px;background:${track};border-radius:4px;flex:none">${n > 0 ? `<div style="position:absolute;left:0;top:0;bottom:0;width:${n}%;background:${color};border-radius:${n >= 100 ? '4px' : '4px 3px 3px 4px'}"></div>` : ''}</div>
          <span style="font-size:11px;color:#64696F">当前进度 ${escapeHtml(Number(p.progress_pct) || 0)}%</span>
        </div>
      </div>`;
    }).join('');
    nextWeekHtml = `<div class="nw-grid">${nwCards}</div>`;
  } else {
    nextWeekHtml = `<p class="no-data">暂无项目填写下周重点工作</p>`;
  }

  // 本周关注（week_attention）：高优先/需决策事项，此前 PNG 完全没有这个板块
  let attentionHtml = '';
  const attnItems = (Array.isArray(content.week_attention) ? content.week_attention : [])
    .filter(a => !a._hidden)
    // 已完成且既无风险描述/下一步、也不需决策的项对会议无信息量，过滤掉避免空卡
    .filter(a => a.decision_needed || a.risk_desc || a.next_action || a.status !== '完成');
  if (attnItems.length) {
    const cards = attnItems.map(a => {
      const priStyle = a.priority === '高' ? 'background:#F6E1DD;color:#B91C1C' : a.priority === '中' ? 'background:#F2E2DE;color:#92400E' : 'background:#F3F4F6;color:#64696F';
      const body = [a.risk_desc, a.next_action].filter(Boolean).join('\n');
      return `<div class="attn-card">
        <div class="attn-head"><span class="attn-name">${escapeHtml(a.name || '-')}</span><span style="display:flex;gap:5px;flex:none">${a.decision_needed ? '<span class="badge" style="background:#F6E1DD;color:#B91C1C">需决策</span>' : ''}${a.priority ? `<span class="badge" style="${priStyle}">${escapeHtml(a.priority)}优先</span>` : ''}</span></div>
        <div class="attn-meta">${escapeHtml(a.dept_name || '-')}${a.owner_name ? ' · ' + escapeHtml(a.owner_name) : ''} · 进度 ${escapeHtml(Number(a.progress_pct) || 0)}% · ${escapeHtml(a.status || '-')}</div>
        ${body ? `<div class="attn-text">${textToHtml(body)}</div>` : ''}
      </div>`;
    }).join('');
    attentionHtml = `<div class="section"><div class="section-title">本周关注（${attnItems.length} 项）</div><div class="attn-grid">${cards}</div></div>`;
  }

  // 新增成果
  let achieveHtml = '';
  if (new_achievements?.length) {
    achieveHtml = `<table>
      <colgroup><col style="width:70px"/><col style="width:160px"/><col style="width:80px"/><col/><col style="width:60px"/></colgroup>
      <thead><tr><th>部门</th><th>项目/工作</th><th>成果类型</th><th>量化结果</th><th>优先级</th></tr></thead>
      <tbody>${new_achievements.map(a => {
        const priColor = a.priority === '高' ? '#B32619' : a.priority === '中' ? '#A25146' : '#64696F';
        return `<tr><td>${escapeHtml(a.dept_name || '-')}</td><td>${escapeHtml(a.project_name || '-')}</td><td>${escapeHtml(a.achievement_type || '-')}</td><td class="text-cell">${textToHtml(a.quantified_result)}</td><td style="color:${priColor};font-weight:600">${escapeHtml(a.priority || '-')}</td></tr>`;
      }).join('')}</tbody></table>`;
  } else {
    achieveHtml = `<p class="no-data">本周无新增成果</p>`;
  }

  // 跨月/跨季周：全月/全季数据以单行小字内嵌 ASO/CPS 卡片，不新开区域；数据一致时合并只显一条
  const mA = (monthly_recap && monthly_recap.aso && monthly_recap.aso.has_data) ? monthly_recap.aso : null;
  const qA = (quarterly_recap && quarterly_recap.aso && quarterly_recap.aso.has_data) ? quarterly_recap.aso : null;
  const mC = (monthly_recap && monthly_recap.cps && monthly_recap.cps.has_data) ? monthly_recap.cps : null;
  const qC = (quarterly_recap && quarterly_recap.cps && quarterly_recap.cps.has_data) ? quarterly_recap.cps : null;
  const mRecapLabel = (monthly_recap && monthly_recap.label) || '上月';
  const qRecapLabel = (quarterly_recap && quarterly_recap.label) || '上季';
  const recapLineHtml = (label, text) => `<div style="margin-top:6px;font-size:11px;color:#9A3412;background:#FFF7ED;border:1px solid #FED7AA;border-radius:6px;padding:3px 8px;display:inline-block"><b>${escapeHtml(label)}</b>　${escapeHtml(text)}</div>`;
  const asoRecapText = (a) => `优化词 ${a.current?.optimized_keywords || 0} · T3 ${a.current?.t3_keywords || 0} · 消耗 ¥${fmtMoney(a.current?.total_cost)}${a.delta?.t3_keywords ? `（T3 环比 ${a.delta.t3_keywords >= 0 ? '+' : ''}${a.delta.t3_keywords}）` : ''}`;
  const cpsRecapText = (c) => `实收 ¥${fmtMoney(c.current?.actual_amount)} · 签约 ${c.current?.actual_count || 0} 单 · 新签 ${c.current?.new_sign || 0} · 续费 ${c.current?.renewal || 0}${c.delta?.actual_amount ? `（实收环比 ${c.delta.actual_amount >= 0 ? '+' : '-'}¥${fmtMoney(Math.abs(c.delta.actual_amount))}）` : ''}`;
  const asoSame = mA && qA && qA.current?.optimized_keywords === mA.current?.optimized_keywords && qA.current?.t3_keywords === mA.current?.t3_keywords && qA.current?.total_cost === mA.current?.total_cost;
  const cpsSame = mC && qC && qC.current?.actual_amount === mC.current?.actual_amount && qC.current?.actual_count === mC.current?.actual_count;
  const asoRecapLines = asoSame
    ? recapLineHtml(`${mRecapLabel}全月/${qRecapLabel}全季`, asoRecapText(mA))
    : `${mA ? recapLineHtml(`${mRecapLabel}全月`, asoRecapText(mA)) : ''}${qA ? recapLineHtml(`${qRecapLabel}全季`, asoRecapText(qA)) : ''}`;
  const cpsRecapLines = cpsSame
    ? recapLineHtml(`${mRecapLabel}全月/${qRecapLabel}全季`, cpsRecapText(mC))
    : `${mC ? recapLineHtml(`${mRecapLabel}全月`, cpsRecapText(mC)) : ''}${qC ? recapLineHtml(`${qRecapLabel}全季`, cpsRecapText(qC)) : ''}`;

  let businessHtml = '';
  const aso = businessSummary?.aso;
  const cps = businessSummary?.cps;
  if (aso?.enabled || cps?.enabled) {
    businessHtml = `<div class="business-row">`;
    if (aso?.enabled) {
      businessHtml += `<div class="business-card"><div class="business-title"><span>ASO 优化</span><span style="font-size:11px;font-weight:400;color:#9CA3AF">周期 ${escapeHtml(aso.period?.start || '')}~${escapeHtml(aso.period?.end || '')}</span></div>`;
      if (aso.has_data) {
        businessHtml += `<div class="mini-grid">
          <div class="mini-metric"><div class="mini-label">优化词</div><div class="mini-value">${escapeHtml(aso.current?.optimized_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">T1 到榜</div><div class="mini-value">${escapeHtml(aso.current?.t1_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">T3 到榜</div><div class="mini-value">${escapeHtml(aso.current?.t3_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">消耗</div><div class="mini-value">¥${fmtMoney(aso.current?.total_cost)}</div></div>
        </div>`;
        // 7 日 T3 到榜趋势（数据一直在 trend_7d，此前未可视化）
        const asoTrend = (aso.trend_7d || []).map(x => x && x.t3_keywords);
        const asoSpark = sparklineSvg(asoTrend);
        if (asoSpark) {
          const tv = asoTrend.filter(v => Number.isFinite(Number(v)));
          businessHtml += `<div class="trend-row"><div class="trend-cap">近 7 日<br/>T3 到榜趋势</div>${asoSpark}<div style="font-size:11px;color:#64696F">${escapeHtml(tv[0])} → <b style="color:#1D2024">${escapeHtml(tv[tv.length - 1])}</b></div></div>`;
        }
      } else {
        businessHtml += `<div class="no-data">本周暂无 ASO 日报数据</div>`;
      }
      businessHtml += asoRecapLines;
      businessHtml += `</div>`;
    }
    if (cps?.enabled) {
      businessHtml += `<div class="business-card" style="border-left-color:#1B6F49"><div class="business-title"><span>CPS 投流</span><span style="font-size:11px;font-weight:400;color:#9CA3AF">周期 ${escapeHtml(cps.period?.start || '')}~${escapeHtml(cps.period?.end || '')}</span></div>`;
      if (cps.has_data) {
        businessHtml += `<div class="mini-grid">
          <div class="mini-metric"><div class="mini-label">实收</div><div class="mini-value">¥${fmtMoney(cps.current?.actual_amount)}</div></div>
          <div class="mini-metric"><div class="mini-label">签约</div><div class="mini-value">${escapeHtml(cps.current?.actual_count || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">较前一日</div><div class="mini-value">${escapeHtml(fmtSignedMoney(cps.day_over_day?.actual_amount_delta))}</div><div style="font-size:10px;color:#666;margin-top:3px">${escapeHtml(fmtDayOverDayPct(cps.day_over_day?.actual_amount_delta_pct))}</div></div>
          <div class="mini-metric"><div class="mini-label">预警</div><div class="mini-value">${escapeHtml(cps.current?.alert_count || 0)}</div></div>
        </div>`;
        // 7 日实收趋势（数据一直在 trend_7d，此前未可视化）
        const cpsTrend = (cps.trend_7d || []).map(x => x && x.amount);
        const cpsSpark = sparklineSvg(cpsTrend, { accent: '#1B6F49' });
        if (cpsSpark) {
          const tv = cpsTrend.filter(v => Number.isFinite(Number(v)));
          businessHtml += `<div class="trend-row"><div class="trend-cap">近 7 日<br/>实收趋势</div>${cpsSpark}<div style="font-size:11px;color:#64696F">¥${fmtMoney(tv[0])} → <b style="color:#1D2024">¥${fmtMoney(tv[tv.length - 1])}</b></div></div>`;
        }
        // Top 渠道贡献（数据一直在 top_channels，此前未展示）
        const topCh = (cps.top_channels || []).slice(0, 3);
        if (topCh.length) {
          const maxAmt = Math.max(...topCh.map(c => Number(c.amount) || 0), 1);
          businessHtml += `<div style="margin-top:10px"><div style="font-size:11px;color:#9CA3AF;margin-bottom:3px">本周 Top 渠道（实收）</div>`;
          topCh.forEach(c => {
            const w = Math.max(3, Math.round(((Number(c.amount) || 0) / maxAmt) * 100));
            businessHtml += `<div class="chan-row"><span class="chan-name">${escapeHtml(c.channel_name || c.channel_code || '-')}</span><div class="chan-bar"><div style="position:absolute;left:0;top:0;bottom:0;width:${w}%;background:#1B6F49;border-radius:4px 3px 3px 4px;opacity:.85"></div></div><span class="chan-amt">¥${fmtMoney(c.amount)}</span></div>`;
          });
          businessHtml += `</div>`;
        }
        if (cps.day_over_day?.current_date) {
          businessHtml += `<div style="font-size:11px;color:#666;margin-top:8px">${escapeHtml(cps.day_over_day.current_date)} 对比 ${escapeHtml(cps.day_over_day.compare_date)}：签约 ${escapeHtml(fmtSignedCount(cps.day_over_day.actual_count_delta))} 单，退款 ${escapeHtml(fmtSignedCount(cps.day_over_day.refund_count_delta))} 笔。</div>`;
        }
      } else {
        businessHtml += `<div class="no-data">本周暂无 CPS 投流数据</div>`;
      }
      businessHtml += cpsRecapLines;
      businessHtml += `</div>`;
    }
    businessHtml += `</div>`;
  }

  // 封面/整报级配图画廊
  let coverHtml = '';
  if (coverAssets.length) {
    const cells = coverAssets.map(a =>
      `<figure style="margin:0;display:inline-block;vertical-align:top">` +
      `<img src="${a.dataUrl}" style="max-width:340px;max-height:240px;border:1px solid #E1E3E6;border-radius:8px;display:block"/>` +
      (a.caption ? `<figcaption style="font-size:12px;color:#64696F;margin-top:4px;max-width:340px">${escapeHtml(a.caption)}</figcaption>` : '') +
      `</figure>`
    ).join('');
    coverHtml = `<div style="display:flex;flex-wrap:wrap;gap:14px;margin-bottom:22px">${cells}</div>`;
  }

  return `<!DOCTYPE html>
  <html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self' data:"><title>增长组业务周报</title><style>${baseStyle}</style></head>
  <body>
  <div class="masthead">
    <div>
      <div class="mast-title">增长组业务周报${qLabel ? ` <span class="q-chip">${escapeHtml(qLabel)}</span>` : ''}</div>
      <div class="mast-date">${escapeHtml(week_start || '')} ~ ${escapeHtml(week_end || '')}</div>
    </div>
    ${mastStatsHtml}
  </div>

  ${fullConclusion ? `<div class="conclusion-box">
    <div class="conclusion-title">本周核心结论 · KEY TAKEAWAYS <span class="auto-tag">自动生成+可补充</span></div>
    ${textToHtml(fullConclusion)}
  </div>` : ''}

  ${coverHtml}

  ${boardHtml}

  ${businessHtml ? `<div class="section"><div class="section-title">重点业务速览</div>${businessHtml}</div>` : ''}

  ${attentionHtml}

  <div class="section">
    <div class="section-title">一、重点工作进展（更新 ${visibleProjects.length} 项）</div>
    ${progressHtml}
  </div>

  <div class="section">
    <div class="section-title">二、风险与预警</div>
    ${riskHtml}
  </div>

  <div class="section">
    <div class="section-title">三、下周重点工作（${visibleNextWeek.length} 项）</div>
    ${nextWeekHtml}
  </div>

  <div class="section">
    <div class="section-title">四、新增成果（${achievementCount} 项）</div>
    ${achieveHtml}
  </div>

  <div class="footer">
    <span>🤖 本周报基础数据由系统自动汇总生成于 ${escapeHtml(generated_at || '')}</span>
    <span>结论与复盘可手动补充编辑</span>
  </div>
</body></html>`;
}

/**
 * 关闭浏览器实例
 */
async function closeBrowser() {
  clearBrowserIdleTimer();
  if (browserLaunchPromise) {
    try { await browserLaunchPromise; } catch (e) { /* launch failure has no browser to close */ }
  }
  const browser = browserInstance;
  browserInstance = null;
  if (browser && browser.isConnected()) await browser.close();
}

module.exports = { generateReportPng, closeBrowser, buildReportHtml, buildTemplateHtml, renderTemplateStatic };
