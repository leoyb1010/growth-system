/**
 * 周报 PNG 截图服务
 * 使用 puppeteer 渲染专用 HTML 模板，生成高质量 PNG
 */

const puppeteer = require('puppeteer');
const path = require('path');

let browserInstance = null;
let browserLaunchPromise = null;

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
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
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
    await page.close();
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
  if (deptSum && Array.isArray(deptSum.departments) && deptSum.departments.length) {
    const rc = (r) => (r >= 90 ? '#DC2626' : r >= 60 ? '#F59E0B' : '#16A34A'); // 红达标/绿未达标
    const pill = 'display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px';
    const wowTag = (v, unit) => (v == null || v === 0) ? '' : `<span style="color:${v >= 0 ? '#DC2626' : '#16A34A'};font-size:11px">${v >= 0 ? '▲+' : '▼'}${v}${unit || ''}</span>`;
    const t = deptSum.total_gmv || {};
    deptMetricsHtml = `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">`;
    deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">部门 GMV 合计</span><span style="font-weight:700;color:${rc(t.rate)}">${escapeHtml(t.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(t.actual ?? 0)}万</span>${wowTag(t.wow_actual_delta, '万')}</span>`;
    if (deptSum.time_progress != null) deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">时间进度</span><span style="font-weight:700;color:#3B5AFB">${escapeHtml(deptSum.time_progress)}%</span></span>`;
    deptMetricsHtml += `</div>`;
    deptSum.departments.forEach((d) => {
      deptMetricsHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 10px;background:rgba(0,0,0,0.015);border-radius:8px;margin-bottom:6px">`;
      deptMetricsHtml += `<span style="font-weight:700;font-size:13px;min-width:52px">${escapeHtml(d.dept_name || '-')}</span>`;
      if (d.gmv) deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">GMV</span><span style="font-weight:700;color:${rc(d.gmv.rate)}">${escapeHtml(d.gmv.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(d.gmv.actual ?? 0)}万</span>${wowTag(d.gmv.wow_actual_delta, '万')}</span>`;
      (d.others || []).forEach((o) => {
        deptMetricsHtml += `<span style="${pill}"><span style="color:#6B7280">${escapeHtml(o.indicator || '-')}</span><span style="font-weight:700;color:${rc(o.rate)}">${escapeHtml(o.rate ?? 0)}%</span>${wowTag(o.wow_actual_delta, o.unit || '')}</span>`;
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

  // 关键变化 — 紧凑网格
  let changesHtml = '';
  if (key_changes?.length) {
    const colorMap = { risk: '#DC2626', progress: '#16A34A', deviation: '#F59E0B', achieved: '#3B5AFB' };
    const textColorMap = { risk: '#991B1B', progress: '#14532D', deviation: '#92400E', achieved: '#1E3A8A' };
    const items = key_changes.map(c =>
      `<div style="display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:6px;font-size:12px;background:rgba(0,0,0,0.02)">` +
      `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${colorMap[c.type] || '#9CA3AF'};flex-shrink:0"></span>` +
      `<span style="color:${textColorMap[c.type] || '#111827'};font-weight:500">${escapeHtml(c.text || '')}</span>` +
      `</div>`
    ).join('');
    changesHtml = `<div style="margin-bottom:20px">
      <div style="font-weight:700;font-size:15px;margin-bottom:8px">⚡ 关键变化 <span style="font-weight:400;font-size:11px;color:#888">${key_changes.length} 条</span></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px">${items}</div>
    </div>`;
  }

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
      businessHtml += `</div>`;
    }
    businessHtml += `</div></div>`;
  }

  // 上月全月数据回顾（跨月/每月第一份周报时后端补充）：核心结论 + 部门/分组 GMV 本月新增 + ASO/CPS 全月
  const recapPill = 'display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:5px;background:#fff;border:1px solid #E5E7EB;font-size:12px';
  const incMoM = (v) => (v == null) ? '' : `<span style="color:${v >= 0 ? '#DC2626' : '#16A34A'};font-size:11px">${v >= 0 ? '▲+' : '▼'}${v}万</span>`;
  const rcq = (r) => (r >= 90 ? '#DC2626' : r >= 60 ? '#F59E0B' : '#16A34A');
  let monthlyRecapHtml = '';
  const mr = monthly_recap;
  const mrKpiShow = mr?.kpi?.has_data;
  if (mr && (mrKpiShow || (mr.aso?.enabled && mr.aso?.has_data) || (mr.cps?.enabled && mr.cps?.has_data))) {
    const cmpMonth = mr.compare_period?.start ? `${parseInt(mr.compare_period.start.slice(5, 7), 10)}月` : '上月';
    const d = (v, isMoney) => {
      if (v == null || v === 0) return '';
      const up = v >= 0;
      return `<div style="font-size:10px;color:${up ? '#DC2626' : '#16A34A'};margin-top:3px">较${cmpMonth} ${up ? '+' : '-'}${isMoney ? '¥' + fmtMoney(Math.abs(v)) : Math.abs(v)}</div>`;
    };
    monthlyRecapHtml = `<div class="section"><div class="section-title">上月全月数据 · ${escapeHtml(mr.label)}（${escapeHtml(mr.period?.start)} ~ ${escapeHtml(mr.period?.end)} · 环比${cmpMonth}）</div>`;
    if (mr.conclusion?.text) monthlyRecapHtml += `<div class="conclusion-box" style="margin:0 0 12px 0">${escapeHtml(mr.conclusion.text)}</div>`;
    if (mrKpiShow) {
      const mk = mr.kpi;
      monthlyRecapHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px"><span style="font-weight:700;font-size:13px;min-width:92px">部门 GMV 本月新增</span>`;
      monthlyRecapHtml += `<span style="${recapPill}"><span style="color:#6B7280">合计</span><span style="font-weight:700;color:#111827">+${escapeHtml(mk.total_gmv_inc)}万</span>${incMoM(mk.total_gmv_inc_mom)}</span>`;
      (mk.departments || []).forEach(dep => { monthlyRecapHtml += `<span style="${recapPill}"><span style="color:#6B7280">${escapeHtml(dep.dept_name)}</span><span style="font-weight:700;color:#111827">+${escapeHtml(dep.gmv_inc)}万</span>${incMoM(dep.gmv_inc_mom)}</span>`; });
      monthlyRecapHtml += `</div>`;
      if ((mk.groups || []).length) {
        monthlyRecapHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px"><span style="font-weight:700;font-size:13px;min-width:52px">分组</span>`;
        mk.groups.forEach(g => { monthlyRecapHtml += `<span style="${recapPill}"><span style="color:#6B7280">${escapeHtml(g.label)}</span><span style="font-weight:700;color:#111827">+${escapeHtml(g.inc)}万</span>${incMoM(g.inc_mom)}</span>`; });
        monthlyRecapHtml += `</div>`;
      }
      if (mk.approximate) monthlyRecapHtml += `<div style="font-size:10px;color:#9CA3AF;margin-bottom:8px">* 部门/分组 GMV 为周报快照差分近似值</div>`;
    }
    monthlyRecapHtml += `<div class="business-row">`;
    if (mr.aso?.enabled && mr.aso?.has_data) {
      const a = mr.aso;
      monthlyRecapHtml += `<div class="business-card"><div class="business-title">ASO 优化 · 全月</div><div class="mini-grid">
        <div class="mini-metric"><div class="mini-label">优化词</div><div class="mini-value">${escapeHtml(a.current?.optimized_keywords || 0)}</div>${d(a.delta?.optimized_keywords)}</div>
        <div class="mini-metric"><div class="mini-label">T1 到榜</div><div class="mini-value">${escapeHtml(a.current?.t1_keywords || 0)}</div>${d(a.delta?.t1_keywords)}</div>
        <div class="mini-metric"><div class="mini-label">T3 到榜</div><div class="mini-value">${escapeHtml(a.current?.t3_keywords || 0)}</div>${d(a.delta?.t3_keywords)}</div>
        <div class="mini-metric"><div class="mini-label">消耗</div><div class="mini-value">¥${fmtMoney(a.current?.total_cost)}</div>${d(a.delta?.total_cost, true)}</div>
      </div></div>`;
    }
    if (mr.cps?.enabled && mr.cps?.has_data) {
      const c = mr.cps;
      monthlyRecapHtml += `<div class="business-card" style="border-left-color:#16A34A"><div class="business-title">CPS 投流 · 全月</div><div class="mini-grid">
        <div class="mini-metric"><div class="mini-label">实收</div><div class="mini-value">¥${fmtMoney(c.current?.actual_amount)}</div>${d(c.delta?.actual_amount, true)}</div>
        <div class="mini-metric"><div class="mini-label">签约</div><div class="mini-value">${escapeHtml(c.current?.actual_count || 0)}</div>${d(c.delta?.actual_count)}</div>
        <div class="mini-metric"><div class="mini-label">新签</div><div class="mini-value">${escapeHtml(c.current?.new_sign || 0)}</div>${d(c.delta?.new_sign)}</div>
        <div class="mini-metric"><div class="mini-label">续费</div><div class="mini-value">${escapeHtml(c.current?.renewal || 0)}</div>${d(c.delta?.renewal)}</div>
      </div></div>`;
    }
    monthlyRecapHtml += `</div></div>`;
  }

  // 季度全季数据回顾（跨季度/季末月第一份周报时后端补充）：核心结论 + 部门/分组完成率 + QoQ + ASO/CPS 全季
  let quarterlyRecapHtml = '';
  const qr = quarterly_recap;
  if (qr && (qr.kpi?.has_data || (qr.aso?.enabled && qr.aso?.has_data) || (qr.cps?.enabled && qr.cps?.has_data))) {
    const qcmp = qr.compare_quarter?.label || '上季';
    const qd = (v, isMoney) => {
      if (v == null || v === 0) return '';
      const up = v >= 0;
      return `<div style="font-size:10px;color:${up ? '#DC2626' : '#16A34A'};margin-top:3px">较${qcmp} ${up ? '+' : '-'}${isMoney ? '¥' + fmtMoney(Math.abs(v)) : Math.abs(v)}</div>`;
    };
    quarterlyRecapHtml = `<div class="section"><div class="section-title">本季度回顾 · ${escapeHtml(qr.label)}（${escapeHtml(qr.period?.start)} ~ ${escapeHtml(qr.period?.end)} · 环比${qcmp}）</div>`;
    if (qr.conclusion?.text) quarterlyRecapHtml += `<div class="conclusion-box" style="margin:0 0 12px 0;background:#FFF7ED;border-color:#FED7AA;color:#9A3412">${escapeHtml(qr.conclusion.text)}</div>`;
    if (qr.kpi?.has_data) {
      const qk = qr.kpi;
      const tg = qk.total_gmv || {};
      quarterlyRecapHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px"><span style="font-weight:700;font-size:13px;min-width:92px">部门 GMV 合计</span>`;
      quarterlyRecapHtml += `<span style="${recapPill}"><span style="font-weight:700;color:${rcq(tg.rate)}">${escapeHtml(tg.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(tg.actual ?? 0)}万</span>${incMoM(tg.wow_actual_delta)}</span>`;
      (qk.departments || []).forEach(dep => {
        if (!dep.gmv) return;
        quarterlyRecapHtml += `<span style="${recapPill}"><span style="color:#6B7280">${escapeHtml(dep.dept_name)}</span><span style="font-weight:700;color:${rcq(dep.gmv.rate)}">${escapeHtml(dep.gmv.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(dep.gmv.actual ?? 0)}万</span>${incMoM(dep.gmv.wow_actual_delta)}</span>`;
      });
      quarterlyRecapHtml += `</div>`;
      if ((qk.groups || []).length) {
        quarterlyRecapHtml += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px"><span style="font-weight:700;font-size:13px;min-width:52px">分组</span>`;
        qk.groups.forEach(g => { quarterlyRecapHtml += `<span style="${recapPill}"><span style="color:#6B7280">${escapeHtml(g.label)}</span><span style="font-weight:700;color:${rcq(g.rate)}">${escapeHtml(g.rate ?? 0)}%</span><span style="color:#9CA3AF">· ${escapeHtml(g.actual ?? 0)}万</span></span>`; });
        quarterlyRecapHtml += `</div>`;
      }
    }
    quarterlyRecapHtml += `<div class="business-row">`;
    if (qr.aso?.enabled && qr.aso?.has_data) {
      const a = qr.aso;
      quarterlyRecapHtml += `<div class="business-card"><div class="business-title">ASO 优化 · 全季</div><div class="mini-grid">
        <div class="mini-metric"><div class="mini-label">优化词</div><div class="mini-value">${escapeHtml(a.current?.optimized_keywords || 0)}</div>${qd(a.delta?.optimized_keywords)}</div>
        <div class="mini-metric"><div class="mini-label">T3 到榜</div><div class="mini-value">${escapeHtml(a.current?.t3_keywords || 0)}</div>${qd(a.delta?.t3_keywords)}</div>
        <div class="mini-metric"><div class="mini-label">总量</div><div class="mini-value">${escapeHtml(a.current?.total_volume || 0)}</div>${qd(a.delta?.total_volume)}</div>
        <div class="mini-metric"><div class="mini-label">消耗</div><div class="mini-value">¥${fmtMoney(a.current?.total_cost)}</div>${qd(a.delta?.total_cost, true)}</div>
      </div></div>`;
    }
    if (qr.cps?.enabled && qr.cps?.has_data) {
      const c = qr.cps;
      quarterlyRecapHtml += `<div class="business-card" style="border-left-color:#16A34A"><div class="business-title">CPS 投流 · 全季</div><div class="mini-grid">
        <div class="mini-metric"><div class="mini-label">实收</div><div class="mini-value">¥${fmtMoney(c.current?.actual_amount)}</div>${qd(c.delta?.actual_amount, true)}</div>
        <div class="mini-metric"><div class="mini-label">签约</div><div class="mini-value">${escapeHtml(c.current?.actual_count || 0)}</div>${qd(c.delta?.actual_count)}</div>
        <div class="mini-metric"><div class="mini-label">新签</div><div class="mini-value">${escapeHtml(c.current?.new_sign || 0)}</div>${qd(c.delta?.new_sign)}</div>
        <div class="mini-metric"><div class="mini-label">续费</div><div class="mini-value">${escapeHtml(c.current?.renewal || 0)}</div>${qd(c.delta?.renewal)}</div>
      </div></div>`;
    }
    quarterlyRecapHtml += `</div></div>`;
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

  ${changesHtml}

  ${topCardsHtml}
  ${deptMetricsHtml}

  ${businessHtml}

  ${monthlyRecapHtml}

  ${quarterlyRecapHtml}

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
