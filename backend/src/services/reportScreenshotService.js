/**
 * 周报 PNG 截图服务
 * 使用 puppeteer 渲染专用 HTML 模板，生成高质量 PNG
 */

const puppeteer = require('puppeteer');
const path = require('path');

let browserInstance = null;
let browserLaunchPromise = null;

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

/**
 * 获取或启动浏览器实例（复用，避免每次截图都启动）
 * macOS 优先使用本机 Chrome，fallback 到 puppeteer 自带 Chromium
 * 单飞锁：并发调用共享同一个 launch promise，避免各自 launch 一个 Chrome 导致先启动的实例泄漏。
 */
async function getBrowser() {
  if (browserInstance && browserInstance.isConnected()) return browserInstance;
  if (browserLaunchPromise) return browserLaunchPromise;

  browserLaunchPromise = (async () => {
    const needsNoSandbox = process.env.PUPPETEER_NO_SANDBOX === 'true' || (typeof process.getuid === 'function' && process.getuid() === 0);
    const launchOptions = {
      headless: 'new',
      args: [
        ...(needsNoSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    };

    // macOS 优先使用本机 Chrome
    const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const fs = require('fs');
    if (fs.existsSync(chromePath)) {
      launchOptions.executablePath = chromePath;
    }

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

/**
 * 生成周报 PNG
 * @param {Object} content - 周报 content_json 数据
 * @returns {Promise<Buffer>} PNG 图片 Buffer
 */
async function generateReportPng(content, assets = null) {
  await acquireRenderSlot();
  let page = null;
  try {
    const browser = await getBrowser();
    page = await browser.newPage();
    const html = buildReportHtml(content, assets);
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', request => {
      // 只放行主文档；插图走 data:base64（内联，非网络请求），不受此影响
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
      `<img src="${a.dataUrl}" style="max-width:240px;max-height:180px;border:1px solid #E5E7EB;border-radius:6px;display:block"/>` +
      (a.caption ? `<figcaption style="font-size:11px;color:#6B7280;margin-top:3px;max-width:240px">${escapeHtml(a.caption)}</figcaption>` : '') +
      `</figure>`
    ).join('');
    return `<div style="margin-top:8px">${cells}</div>`;
  }
  function buildMergedRows(items, textFn, withImages = false) {
    const rows = addRowSpanInfo(items);
    return rows.map(p => {
      const rowStyle = p.status === '风险' ? ' style="background:#FEF2F2"' : '';
      const deptCell = p.deptRowSpan > 0 ? `<td rowspan="${p.deptRowSpan}" style="width:80px;white-space:nowrap">${escapeHtml(p.dept_name || '-')}</td>` : '';
      const statusHtml = p.status === '风险' ? '<span class="risk-tag">风险</span>' : escapeHtml(p.status || '-');
      const imgsHtml = withImages ? projectImagesHtml(p.id) : '';
      return `<tr${rowStyle}>${deptCell}<td style="width:180px">${escapeHtml(p.name || '-')}</td><td class="text-cell">${textFn(p)}${imgsHtml}</td><td style="width:60px;text-align:center">${escapeHtml(p.progress_pct ?? 0)}%</td><td style="width:70px;text-align:center">${statusHtml}</td></tr>`;
    }).join('');
  }

  // 通用样式
  const baseStyle = `
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif;
      color: #111827; background: #fff; padding: 48px 56px;
      line-height: 1.6; width: 1200px;
    }
    h1 { text-align: center; font-size: 26px; border-bottom: 3px solid #3B5AFB; padding-bottom: 12px; margin-bottom: 8px; }
    .date { text-align: center; color: #6B7280; font-size: 14px; margin-bottom: 24px; }
    .section { margin-bottom: 28px; }
    .section-title { font-size: 17px; font-weight: 700; border-left: 4px solid #3B5AFB; padding-left: 12px; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 8px; table-layout: fixed; }
    th, td { border: 1px solid #E5E7EB; padding: 10px 12px; text-align: left; word-break: break-word; overflow-wrap: break-word; }
    th { background: #F3F4F6; font-weight: 600; color: #374151; }
    .risk-row { background: #FEF2F2; }
    .risk-tag { background: #DC2626; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 11px; }
    .text-cell { max-width: 300px; white-space: pre-wrap; }
    .card-row { display: flex; gap: 16px; margin-bottom: 24px; }
    .metric-card { flex: 1; background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 10px; padding: 18px; text-align: center; }
    .metric-label { font-size: 12px; color: #6B7280; margin-bottom: 4px; }
    .metric-value { font-size: 30px; font-weight: 700; }
    .metric-sub { font-size: 11px; color: #9CA3AF; margin-top: 4px; }
    .conclusion-box { background: linear-gradient(135deg,#FFFFFF 0%,#F0F4FF 100%); border: 1px solid #E5E7EB; border-left: 4px solid #3B5AFB; border-radius: 14px; padding: 20px 24px; margin-bottom: 22px; font-size: 16px; color: #111827; line-height: 1.8; box-shadow: 0 4px 12px rgba(15,23,42,0.06); }
    .conclusion-title { font-weight: 700; margin-bottom: 8px; display: flex; align-items: center; gap: 8px; color:#6B7280; font-size:13px; letter-spacing:.5px; }
    .auto-tag { background: #DBEAFE; color: #1E40AF; font-size: 10px; padding: 1px 6px; border-radius: 3px; }
    .change-item { display: flex; align-items: center; gap: 8px; padding: 5px 0; font-size: 13px; }
    .business-row { display: flex; gap: 16px; margin-bottom: 28px; }
    .business-card { flex: 1; background: #fff; border: 1px solid #E5E7EB; border-left: 4px solid #3B5AFB; border-radius: 12px; padding: 16px 18px; }
    .business-title { font-size: 15px; font-weight: 700; margin-bottom: 10px; color: #111827; }
    .mini-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .mini-metric { background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 8px; padding: 9px 10px; }
    .mini-label { font-size: 11px; color: #6B7280; margin-bottom: 4px; }
    .mini-value { font-size: 17px; font-weight: 700; color: #111827; }
    .alert-box { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: #FEF2F2; color: #991B1B; font-size: 12px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .kpi-card { background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 8px; padding: 14px; }
    .kpi-dept { font-size: 12px; color: #6B7280; }
    .kpi-rate { font-size: 26px; font-weight: 700; margin: 4px 0; }
    .kpi-detail { font-size: 11px; color: #9CA3AF; }
    .footer { margin-top: 28px; border-top: 1px solid #E5E7EB; padding-top: 12px; display: flex; justify-content: space-between; font-size: 12px; color: #9CA3AF; }
    .no-data { color: #9CA3AF; font-size: 13px; }
  `;

  // 顶部核心卡片 + 部门指标行（合并原"核心指标速读"）
  let topCardsHtml = '';
  const grouped = kpi_summary && content.kpi_summary_grouped;

  // 3 个核心卡片
  topCardsHtml += `<div class="card-row">`;
  topCardsHtml += `<div class="metric-card"><div class="metric-label">关键成果</div><div class="metric-value">${achievementCount}</div><div class="metric-sub">本周新增</div></div>`;
  topCardsHtml += `<div class="metric-card"><div class="metric-label">风险事项</div><div class="metric-value" style="color:${riskCount > 0 ? '#DC2626' : '#16A34A'}">${riskCount}</div><div class="metric-sub">${riskCount > 0 ? '需要关注' : '一切正常'}</div></div>`;
  topCardsHtml += `<div class="metric-card"><div class="metric-label">下周重点</div><div class="metric-value">${keyWorkItems.length}</div><div class="metric-sub">已填写重点工作</div></div>`;
  topCardsHtml += `</div>`;

  // 部门级 KPI 汇总（新报告口径：去净利润、合并分组、带较上周）
  let deptMetricsHtml = '';
  const deptSum = content.kpi_dept_summary;
  // 周报所属季度标签（按周起始日）
  const qMonth = parseInt(String(week_start || '').slice(5, 7), 10);
  const qLabel = qMonth ? `Q${Math.ceil(qMonth / 3)}` : '';
  if (deptSum && Array.isArray(deptSum.departments) && deptSum.departments.length) {
    const rc = (r) => (r >= 90 ? '#DC2626' : r >= 60 ? '#F59E0B' : '#16A34A'); // 红达标/绿未达标
    const pill = 'display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px';
    const wowTag = (v, unit) => (v == null || v === 0) ? '' : `<span style="color:${v >= 0 ? '#DC2626' : '#16A34A'};font-size:11px">${v >= 0 ? '▲+' : '▼'}${v}${escapeHtml(unit || '')}</span>`;
    const t = deptSum.total_gmv || {};
    const quarterEnded = deptSum.time_progress === 100;
    // 跨月周：上月部门/分组新增（内嵌小标识）
    const mrk = (monthly_recap && monthly_recap.kpi && monthly_recap.kpi.has_data) ? monthly_recap.kpi : null;
    const mLabel = (monthly_recap && monthly_recap.label) || '上月';
    const monthChip = (inc) => (!inc) ? '' : `<span style="font-size:10px;color:#9A3412;background:#FFF7ED;border:1px solid #FED7AA;border-radius:4px;padding:1px 6px">${escapeHtml(mLabel)} ${inc >= 0 ? '+' : ''}${escapeHtml(inc)}万</span>`;
    // 预估利润（推算，季度累计）
    const profitRows = (kpi_summary || []).filter(k => String(k.indicator || '').includes('利润'));
    const pTarget = profitRows.reduce((s, k) => s + (Number(k.target) || 0), 0);
    const pActual = Math.round(profitRows.reduce((s, k) => s + (Number(k.actual) || 0), 0));
    const pRate = pTarget > 0 ? Math.round((pActual / pTarget) * 100) : 0;
    // 三张大卡（与页面头部一致）：部门 GMV / 预估利润 / 时间进度，全部标注季度累计口径
    const finChip = quarterEnded ? `<span style="font-size:11px;color:#9A3412;background:#FFF7ED;border:1px solid #FED7AA;border-radius:4px;padding:1px 6px;vertical-align:middle">${escapeHtml(qLabel)} 收官</span>` : '';
    deptMetricsHtml = `<div class="card-row" style="margin-bottom:12px">`;
    deptMetricsHtml += `<div class="metric-card" style="text-align:left;border-top:3px solid ${rc(t.rate)}"><div class="metric-label">部门 GMV 合计 · ${escapeHtml(qLabel)} 季度累计</div><div class="metric-value" style="color:${rc(t.rate)}">${escapeHtml(t.rate ?? 0)}% ${finChip}</div><div class="metric-sub">实际 ${escapeHtml(t.actual ?? 0)}万 / 目标 ${escapeHtml(t.target ?? 0)}万 ${wowTag(t.wow_actual_delta, '万')} ${mrk ? monthChip(mrk.total_gmv_inc) : ''}</div></div>`;
    if (profitRows.length) deptMetricsHtml += `<div class="metric-card" style="text-align:left;border-top:3px solid ${rc(pRate)}"><div class="metric-label">预估利润 · ${escapeHtml(qLabel)} 季度累计 · 推算</div><div class="metric-value" style="color:${rc(pRate)}">${escapeHtml(pRate)}%</div><div class="metric-sub">实际 ${escapeHtml(pActual)}万 / 目标 ${escapeHtml(Math.round(pTarget))}万</div></div>`;
    if (deptSum.time_progress != null) deptMetricsHtml += `<div class="metric-card" style="text-align:left;border-top:3px solid #3B5AFB"><div class="metric-label">${escapeHtml(qLabel)} 时间进度</div><div class="metric-value" style="color:#3B5AFB">${escapeHtml(deptSum.time_progress)}%${quarterEnded ? ' <span style="font-size:12px;color:#9CA3AF;font-weight:400">已收官</span>' : ''}</div><div class="metric-sub">报告周 ${escapeHtml(week_start || '')} ~ ${escapeHtml(week_end || '')}</div></div>`;
    deptMetricsHtml += `</div>`;
    deptSum.departments.forEach((d) => {
      deptMetricsHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 10px;background:rgba(0,0,0,0.015);border-radius:8px;margin-bottom:6px">`;
      deptMetricsHtml += `<span style="font-weight:700;font-size:13px;min-width:52px">${escapeHtml(d.dept_name || '-')}</span>`;
      const dInc = mrk ? ((mrk.departments || []).find(x => x.dept_id === d.dept_id) || {}).gmv_inc : null;
      if (d.gmv) deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">GMV·${escapeHtml(qLabel)}累计</span><span style="font-weight:700;color:${rc(d.gmv.rate)}">${escapeHtml(d.gmv.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(d.gmv.actual ?? 0)}万</span>${wowTag(d.gmv.wow_actual_delta, '万')}${monthChip(dInc)}</span>`;
      (d.others || []).forEach((o) => {
        deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">${escapeHtml(o.indicator || '-')}</span><span style="font-weight:700;color:${rc(o.rate)}">${escapeHtml(o.rate ?? 0)}%</span>${wowTag(o.wow_actual_delta, o.unit || '')}</span>`;
      });
      // 跨月周：本部门分组的上月新增
      if (mrk) (mrk.groups || []).filter(g => String(g.label || '').startsWith(d.dept_name + ' · ')).forEach(g => {
        deptMetricsHtml += `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:5px;background:#FFF7ED;border:1px solid #FED7AA;font-size:11px;color:#9A3412">${escapeHtml(String(g.label).split('·').pop().trim())} ${escapeHtml(mLabel)} ${g.inc >= 0 ? '+' : ''}${escapeHtml(g.inc)}万</span>`;
      });
      deptMetricsHtml += `</div>`;
    });
  } else if (grouped && (grouped.row2?.length || grouped.row3?.length)) {
    deptMetricsHtml = `<div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;background:rgba(0,0,0,0.02);border-radius:8px;margin-bottom:16px">`;
    (grouped.row2 || []).forEach(k => {
      const color = k.completion_rate >= 90 ? '#DC2626' : k.completion_rate >= 60 ? '#F59E0B' : '#16A34A';
      const shortLabel = (k.label || '').replace(' GMV', '');
      deptMetricsHtml += `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px"><span style="color:#6B7280">${escapeHtml(shortLabel)}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    (grouped.row3 || []).forEach(k => {
      const color = k.completion_rate >= 90 ? '#DC2626' : k.completion_rate >= 60 ? '#F59E0B' : '#16A34A';
      deptMetricsHtml += `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px"><span style="color:#6B7280">${escapeHtml(k.label || '-')}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    deptMetricsHtml += `</div>`;
  } else if (kpi_summary?.length) {
    // 兜底：旧数据
    deptMetricsHtml = `<div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;background:rgba(0,0,0,0.02);border-radius:8px;margin-bottom:16px">`;
    kpi_summary.forEach(k => {
      const color = k.completion_rate >= 90 ? '#DC2626' : k.completion_rate >= 60 ? '#F59E0B' : '#16A34A';
      deptMetricsHtml += `<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px"><span style="color:#6B7280">${escapeHtml(k.dept_name || '-')}·${escapeHtml(k.indicator || '-')}</span><span style="font-weight:700;color:${color}">${escapeHtml(k.completion_rate ?? 0)}%</span></span>`;
    });
    deptMetricsHtml += `</div>`;
  }

  // 项目进展表格（同组合并，过滤隐藏项）
  let progressHtml = '';
  const visibleProjects = (project_progress || []).filter(p => !p._hidden);
  if (visibleProjects.length) {
    progressHtml = `<table>
      <colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:60px"/><col style="width:70px"/></colgroup>
      <thead><tr><th>部门</th><th>项目名称</th><th>本周进展</th><th>进度</th><th>状态</th></tr></thead>
      <tbody>${buildMergedRows(visibleProjects, p => textToHtml(p.weekly_progress), true)}</tbody></table>`;
  } else {
    progressHtml = `<p class="no-data">本周无更新项目</p>`;
  }

  // 风险表格
  let riskHtml = '';
  if (riskProjects.length) {
    riskHtml += `<h4 style="color:#DC2626;font-size:14px;margin-bottom:8px">风险项目（${riskProjects.length} 项）</h4>
      <table><colgroup><col style="width:80px"/><col style="width:180px"/><col/></colgroup>
      <thead><tr><th>部门</th><th>项目名称</th><th>风险描述</th></tr></thead>
      <tbody>${riskProjects.map(p =>
        `<tr class="risk-row"><td>${escapeHtml(p.dept_name || '-')}</td><td>${escapeHtml(p.name || '-')}</td><td class="text-cell">${textToHtml(p.risk_desc)}</td></tr>`
      ).join('')}</tbody></table>`;
  }
  if (severeWarnings.length) {
    riskHtml += `<h4 style="color:#F59E0B;font-size:14px;margin:14px 0 8px">严重预警指标（${severeWarnings.length} 项）</h4>
      <table><thead><tr><th>部门</th><th>业务类型</th><th>指标</th><th>完成率</th><th>差额</th></tr></thead>
      <tbody>${severeWarnings.map(w =>
        `<tr><td>${escapeHtml(w.dept_name || '-')}</td><td>${escapeHtml(w.business_type || '-')}</td><td>${escapeHtml(w.indicator || '-')}</td><td style="color:#DC2626;font-weight:600">${escapeHtml(w.completion_rate ?? 0)}%</td><td>${escapeHtml(w.gap ?? 0)}</td></tr>`
      ).join('')}</tbody></table>`;
  }
  if (riskProjects.length === 0 && severeWarnings.length === 0) {
    riskHtml = `<p style="color:#16A34A">✅ 本周无风险项目或严重预警指标</p>`;
  }

  // 下周重点工作（同组合并，过滤隐藏项）
  let nextWeekHtml = '';
  const visibleNextWeek = keyWorkItems.filter(p => !p._hidden);
  if (visibleNextWeek.length) {
    nextWeekHtml = `<table>
      <colgroup><col style="width:80px"/><col style="width:180px"/><col/><col style="width:60px"/><col style="width:70px"/></colgroup>
      <thead><tr><th>部门</th><th>项目名称</th><th>下周重点工作</th><th>进度</th><th>状态</th></tr></thead>
      <tbody>${buildMergedRows(visibleNextWeek, p => textToHtml(p.next_week_focus || p.due_date))}</tbody></table>`;
  } else {
    nextWeekHtml = `<p class="no-data">暂无项目填写下周重点工作</p>`;
  }

  // 新增成果
  let achieveHtml = '';
  if (new_achievements?.length) {
    achieveHtml = `<table>
      <colgroup><col style="width:70px"/><col style="width:160px"/><col style="width:80px"/><col/><col style="width:60px"/></colgroup>
      <thead><tr><th>部门</th><th>项目/工作</th><th>成果类型</th><th>量化结果</th><th>优先级</th></tr></thead>
      <tbody>${new_achievements.map(a => {
        const priColor = a.priority === '高' ? '#DC2626' : a.priority === '中' ? '#F59E0B' : '#6B7280';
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
    businessHtml = `<div class="section"><div class="section-title">重点业务速览</div><div class="business-row">`;
    if (aso?.enabled) {
      businessHtml += `<div class="business-card"><div class="business-title">ASO 优化</div>`;
      if (aso.has_data) {
        businessHtml += `<div class="mini-grid">
          <div class="mini-metric"><div class="mini-label">优化词</div><div class="mini-value">${escapeHtml(aso.current?.optimized_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">T1 到榜</div><div class="mini-value">${escapeHtml(aso.current?.t1_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">T3 到榜</div><div class="mini-value">${escapeHtml(aso.current?.t3_keywords || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">消耗</div><div class="mini-value">¥${fmtMoney(aso.current?.total_cost)}</div></div>
        </div>`;
      } else {
        businessHtml += `<div class="no-data">本周暂无 ASO 日报数据</div>`;
      }
      businessHtml += asoRecapLines;
      businessHtml += `</div>`;
    }
    if (cps?.enabled) {
      businessHtml += `<div class="business-card" style="border-left-color:#16A34A"><div class="business-title">CPS 投流</div>`;
      if (cps.has_data) {
        businessHtml += `<div class="mini-grid">
          <div class="mini-metric"><div class="mini-label">实收</div><div class="mini-value">¥${fmtMoney(cps.current?.actual_amount)}</div></div>
          <div class="mini-metric"><div class="mini-label">签约</div><div class="mini-value">${escapeHtml(cps.current?.actual_count || 0)}</div></div>
          <div class="mini-metric"><div class="mini-label">较前一日</div><div class="mini-value">${escapeHtml(fmtSignedMoney(cps.day_over_day?.actual_amount_delta))}</div><div style="font-size:10px;color:#666;margin-top:3px">${escapeHtml(fmtDayOverDayPct(cps.day_over_day?.actual_amount_delta_pct))}</div></div>
          <div class="mini-metric"><div class="mini-label">预警</div><div class="mini-value">${escapeHtml(cps.current?.alert_count || 0)}</div></div>
        </div>`;
        if (cps.day_over_day?.current_date) {
          businessHtml += `<div style="font-size:11px;color:#666;margin-top:8px">${escapeHtml(cps.day_over_day.current_date)} 对比 ${escapeHtml(cps.day_over_day.compare_date)}：签约 ${escapeHtml(fmtSignedCount(cps.day_over_day.actual_count_delta))} 单，退款 ${escapeHtml(fmtSignedCount(cps.day_over_day.refund_count_delta))} 笔。</div>`;
        }
      } else {
        businessHtml += `<div class="no-data">本周暂无 CPS 投流数据</div>`;
      }
      businessHtml += cpsRecapLines;
      businessHtml += `</div>`;
    }
    businessHtml += `</div></div>`;
  }

  // 封面/整报级配图画廊
  let coverHtml = '';
  if (coverAssets.length) {
    const cells = coverAssets.map(a =>
      `<figure style="margin:0;display:inline-block;vertical-align:top">` +
      `<img src="${a.dataUrl}" style="max-width:340px;max-height:240px;border:1px solid #E5E7EB;border-radius:8px;display:block"/>` +
      (a.caption ? `<figcaption style="font-size:12px;color:#6B7280;margin-top:4px;max-width:340px">${escapeHtml(a.caption)}</figcaption>` : '') +
      `</figure>`
    ).join('');
    coverHtml = `<div style="display:flex;flex-wrap:wrap;gap:14px;margin-bottom:22px">${cells}</div>`;
  }

  return `<!DOCTYPE html>
  <html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self' data:"><title>增长组业务周报</title><style>${baseStyle}</style></head>
  <body>
  <h1>增长组业务周报</h1>
  <div class="date">📅 ${escapeHtml(week_start || '')} 至 ${escapeHtml(week_end || '')}</div>

  ${fullConclusion ? `<div class="conclusion-box">
    <div class="conclusion-title">本周核心结论 · KEY TAKEAWAYS <span class="auto-tag">自动生成+可补充</span></div>
    ${textToHtml(fullConclusion)}
  </div>` : ''}

  ${coverHtml}

  ${topCardsHtml}
  ${deptMetricsHtml}

  ${businessHtml}

  <div class="section">
    <div class="section-title">一、重点工作进展（更新 ${visibleProjects.length} 项）</div>
    ${progressHtml}
  </div>

  <div class="section">
    <div class="section-title">二、风险与预警</div>
    ${riskHtml}
  </div>

  <div class="section">
    <div class="section-title">三、下周重点工作</div>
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
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}

module.exports = { generateReportPng, closeBrowser, buildReportHtml };
