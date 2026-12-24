const { markScoped } = require('../utils/scopeWhere');
const { WeeklyReport, Department, sequelize } = require('../models');
const { Op } = require('sequelize');
const { writeTx } = require('../utils/writeTx');
// summarizeGmvRollup 是「整体完成率」的唯一口径出处（GMV 聚合铁律），
// 与周报正文/PNG/驾驶舱共用同一份实现，禁止在本文件另写一套模糊匹配（审计 M-2）
const { generateWeeklyReportData, summarizeGmvRollup } = require('../services/weeklyReportService');
const { sendWeeklyReportToFeishu } = require('../services/feishuService');
const { generateReportPng } = require('../services/reportScreenshotService');
const { success, error } = require('../utils/response');
const { clientErrorMessage } = require('../utils/clientError');
const { getQuarterTimeProgress, getProgressStatus } = require('../utils/timeProgress');
const moment = require('moment');

function resolveWeeklyReportRange(body = {}, now = moment()) {
  const { week_start, week_end } = body;
  const defaultStart = moment(now).subtract(1, 'week').startOf('isoWeek');
  const defaultEnd = moment(now).subtract(1, 'week').endOf('isoWeek');
  const start = week_start ? moment(week_start).startOf('day') : defaultStart;
  const end = week_end ? moment(week_end).endOf('day') : defaultEnd;

  if (!start.isValid() || !end.isValid()) {
    throw new Error('周报日期格式错误');
  }
  if (start.isAfter(end)) {
    throw new Error('周报开始日期不能晚于结束日期');
  }

  return { start: start.toDate(), end: end.toDate() };
}

/**
 * 生成周报
 * POST /api/weekly-reports/generate
 */
async function generateReport(req, res) {
  try {
    // 默认生成上一完整自然周，匹配周一部门会复盘上周工作的使用方式。
    // 如需查看其他周期，前端可传入 week_start/week_end 指定日期范围。
    const { start, end } = resolveWeeklyReportRange(req.body);

    // 传入部门过滤：admin 看全部，其他只看本部门
    const deptFilter = req.deptFilter || null;
    const isAdmin = !deptFilter; // admin 无 deptFilter，dept_manager/dept_staff 有
    const permissions = req.access?.permissions || [];
    const reportData = await generateWeeklyReportData(start, end, deptFilter, isAdmin, {
      includeAso: permissions.includes('aso.read'),
      includeCps: deptViewOpts(req).canSeeCps,
      cpsChannelId: req.dataScope?.type === 'cps_channel' ? req.dataScope.value : null,
    });

    // 部门口径(非 admin 全量)：reportData 仅含本部门，绝不能覆盖全公司共享的周报行、
    // 也不能把单部门数据推送到全员飞书群或毒化后续快照差分。只返回经部门过滤的预览数据，不落库、不推送。
    if (deptFilter) {
      const preview = await filterReportContentForDept(reportData, deptFilter, undefined, deptViewOpts(req));
      return success(res, { id: null, preview: true, ...(preview.content || reportData) }, '周报预览生成成功');
    }

    // 保存到数据库：同一周(week_start, week_end)已有报告则「原地更新」，不再每次都 create 新行。
    // 旧实现每次生成都 insert，导致单周堆积几十份重复；原地更新还能保持 report id 稳定，
    // 让 report_assets / png_url / pdf_url 继续绑定到有效的报告，不会指向失效的旧 id。
    let report = await WeeklyReport.findOne({
      where: markScoped({ week_start: reportData.week_start, week_end: reportData.week_end }),
      order: [['generated_at', 'DESC']],
    });
    let savedContent = reportData;
    if (report) {
      // 原地重生成沿用 cron 的合并口径（2026-08-29 审计 8.3 / 审计 R4 P0-1 残留）：
      // 数据面用新生成的，但管理员手工编辑过的顶层键（manual_edited_keys）与 PNG 设置
      // （png_overrides 改写 / png_sections 区块显隐）原样保留——此前只有周五 cron 继承，
      // 手动 POST /generate 会整体覆盖，一次重生成就把编辑内容抹掉。
      const oldContent = report.content_json || {};
      const editedKeys = Array.isArray(oldContent.manual_edited_keys) ? oldContent.manual_edited_keys : [];
      const preserved = {};
      for (const k of [...editedKeys, 'png_overrides', 'png_sections']) {
        if (oldContent[k] !== undefined) preserved[k] = oldContent[k];
      }
      if (editedKeys.length) preserved.manual_edited_keys = editedKeys;
      // 版本号延续递增：正在编辑的人保存时会撞 409 而不是把编辑内容盖回重生成前的底版
      savedContent = {
        ...reportData,
        ...preserved,
        content_rev: (Number(oldContent.content_rev) || 0) + 1,
      };
      await report.update({ content_json: savedContent, generated_at: new Date() });
    } else {
      report = await WeeklyReport.create({
        week_start: reportData.week_start,
        week_end: reportData.week_end,
        content_json: reportData,
        generated_at: new Date()
      });
    }

    // 异步推送飞书（不阻塞响应）
    sendWeeklyReportToFeishu(reportData).catch(err => {
      console.error('飞书推送异常:', err);
    });

    success(res, { id: report.id, ...savedContent }, '周报生成成功');
  } catch (err) {
    console.error('生成周报失败:', err);
    // 检测 SQLITE_READONLY 错误，给出明确提示
    if (err.original && err.original.code === 'SQLITE_READONLY') {
      error(res, '数据库只读，请重启服务（pm2 delete + start）', 1, 500);
    } else {
      // 审计 M-14：原本把 err.message 原样回传，Sequelize 的列名/约束片段与部门数据结构
      // 会直接落到部门用户屏幕上。clientErrorMessage 只放行自家 throw 的中文业务提示，
      // 英文技术串一律收敛成通用文案，细节留在上面那行 console.error 里。
      error(res, clientErrorMessage(err, '生成周报失败，请稍后重试'), 1, 500);
    }
  }
}

/**
 * 获取周报列表
 * GET /api/weekly-reports
 */
const REPORT_LIST_LIMIT = 20;

// 周报是跨部门共享的 JSON 快照，无 dept_id 列。范围校验在读取后由
// deptHasData / filterReportContentForDept 或写入前的管理员检查执行。
function reportById(id, transaction) {
  return WeeklyReport.findOne({ where: markScoped({ id }), transaction });
}

async function getReports(req, res) {
  try {
    // 部门过滤：admin 看全部，其他只看本部门相关内容
    const deptFilter = req.deptFilter || null;
    const reports = await WeeklyReport.findAll({
      where: markScoped({}),
      // 按周排序而非生成时间：重生成历史周报会刷新 generated_at，
      // 按 generated_at 排会把 7 月的周报顶成「最新」（2026-08-29 审计 DT-N2）
      order: [['week_end', 'DESC'], ['generated_at', 'DESC']],
      // 部门视角先过滤再截断（2026-09-04 L3）：先 limit 再按部门过滤，本部门没参与的周多时
      // 列表就只剩几条甚至为空。周报表体量小（一周一行），部门视角全量取回再筛。
      attributes: deptFilter ? ['id', 'week_start', 'week_end', 'generated_at', 'content_json']
        : ['id', 'week_start', 'week_end', 'generated_at', 'png_url', 'pdf_url'],
      limit: deptFilter ? undefined : REPORT_LIST_LIMIT,
    });
    // 部门名请求级只查一次，传给循环内的过滤函数，避免每份报告都 findByPk 同一个部门（N+1）。
    let deptNameHint;
    if (deptFilter) {
      const dept = await Department.findByPk(deptFilter);
      deptNameHint = dept ? dept.name : '';
    }
    const visibleReports = [];
    for (const r of reports) {
      if (deptFilter) {
        // 列表只需判定「本部门是否有数据」，不返回 content——用轻量 deptHasData 判定，
        // 避免对每份 12-23KB JSON 跑 186 行的全量重建过滤(原实现 20 份串行深过滤)。
        if (!deptHasData(r.content_json, deptFilter, deptNameHint)) continue;
      }
      if (visibleReports.length >= REPORT_LIST_LIMIT) break;
      const item = {
        id: r.id,
        week_start: r.week_start,
        week_end: r.week_end,
        generated_at: moment(r.generated_at).format('YYYY-MM-DD HH:mm'),
        png_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(r.png_url),
        pdf_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(r.pdf_url)
      };
      visibleReports.push(item);
    }
    success(res, visibleReports);
  } catch (err) {
    console.error('获取周报列表失败:', err);
    error(res, '获取周报列表失败', 1, 500);
  }
}

// 页面与 POPO 查询共享同一个可见快照，禁止从全量周报直接截取部门摘要。
async function latestVisibleReport(req) {
  const reports = await WeeklyReport.findAll({
    where: markScoped({}),
    // 同 getReports：锚定周本体，防重生成历史周报顶位（DT-N2）
    order: [['week_end', 'DESC'], ['generated_at', 'DESC']],
    limit: req.deptFilter ? 50 : 1,
  });

  if (!reports.length) return null;

  // 部门过滤内容
  const deptFilter = req.deptFilter || null;
  let report = reports[0];
  let visibleContent = report.content_json;

  if (deptFilter) {
    // 部门名只查一次传入，避免循环里对同一部门重复 findByPk（N+1）
    const dept = await Department.findByPk(deptFilter);
    const deptNameHint = dept ? dept.name : '';
    report = null;
    // 先用轻量 deptHasData 找到「本部门有数据」的第一份(最多 50 次廉价判定)，
    // 只对命中的那一份做一次全量过滤取 content——原实现最坏要跑 50 次全量深过滤。
    for (const candidate of reports) {
      if (deptHasData(candidate.content_json, deptFilter, deptNameHint)) {
        report = candidate;
        const filtered = await filterReportContentForDept(candidate.content_json, deptFilter, deptNameHint, deptViewOpts(req));
        visibleContent = filtered.content;
        break;
      }
    }
    if (!report) return { report: null };
  }
  return { report, visibleContent };
}

/**
 * 获取最新周报
 * GET /api/weekly-reports/latest
 */
async function getLatestReport(req, res) {
  try {
    const visible = await latestVisibleReport(req);
    if (!visible) return error(res, '暂无周报数据');
    const { report, visibleContent } = visible;
    if (!report) return error(res, '暂无可见周报数据', 1, 404);
    success(res, {
      id: report.id,
      week_start: report.week_start,
      week_end: report.week_end,
      content: visibleContent,
      generated_at: moment(report.generated_at).format('YYYY-MM-DD HH:mm'),
      png_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(report.png_url),
      pdf_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(report.pdf_url)
    });
  } catch (err) {
    console.error('获取最新周报失败:', err);
    error(res, '获取最新周报失败', 1, 500);
  }
}

/**
 * 获取指定周报详情
 * GET /api/weekly-reports/:id
 */
async function getReportById(req, res) {
  try {
    const { id } = req.params;
    const report = await reportById(id);

    if (!report) {
      return error(res, '周报不存在');
    }

    // 部门过滤内容
    const deptFilter = req.deptFilter || null;
    let content = report.content_json;
    if (deptFilter && report.content_json) {
      const filtered = await filterReportContentForDept(report.content_json, deptFilter, undefined, deptViewOpts(req));
      if (!filtered.hasData) {
        return error(res, '无权查看该周报', 403, 403);
      }
      content = filtered.content;
    }

    success(res, {
      id: report.id,
      week_start: report.week_start,
      week_end: report.week_end,
      content,
      html_content: deptFilter ? null : report.html_content,
      generated_at: moment(report.generated_at).format('YYYY-MM-DD HH:mm'),
      png_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(report.png_url),
      pdf_url: req.deptFilter ? null : sanitizeReportFileUrlForResponse(report.pdf_url)
    });
  } catch (err) {
    console.error('获取周报详情失败:', err);
    error(res, '获取周报详情失败', 1, 500);
  }
}

/**
 * 保存周报内容（编辑后）
 * PUT /api/weekly-reports/:id/content
 */
const ROW_COLUMNS_NOT_CONTENT = ['id', 'content_json', 'html_content', 'png_url', 'pdf_url', 'base_rev'];

// content_rev 在 JSON 内。SQLite 与 PostgreSQL 都按整数比较，旧报告没有版本时视为 0。
const revisionColumn = sequelize.literal(`COALESCE(CAST("content_json" ->> 'content_rev' AS INTEGER), 0)`);

async function saveReportContent(req, res) {
  try {
    const { id } = req.params;
    const { content_json } = req.body;
    if (!content_json) return error(res, '缺少 content_json 参数');

    // 事务提交后才回应，校验不通过时尚未执行任何写操作。
    const reject = (message, code = 1, status = 400) => ({ message, code, status });
    const result = await writeTx(async transaction => {
      const report = await reportById(id, transaction);
      if (!report) {
        return reject('周报不存在');
      }

      const deptFilter = req.deptFilter || null;
      let deptName;
      let seen = report.content_json;
      if (deptFilter) {
        const dept = await Department.findByPk(deptFilter, { transaction });
        deptName = dept ? dept.name : '';
        // 检查旧报告是否对当前用户可见
        const visible = await filterReportContentForDept(report.content_json, deptFilter, deptName, deptViewOpts(req));
        seen = visible.content;
        if (!visible.hasData) {
          return reject('无权修改该周报', 403, 403);
        }
        const currentScope = getOutOfScopeDeptData(report.content_json, deptFilter, deptName);
        if (currentScope.length) {
          return reject('无权修改包含其他部门数据的周报', 403, 403);
        }
        // 检查新内容：必须对当前部门可见，防止写入其他部门数据
        const newVisible = await filterReportContentForDept(content_json, deptFilter, deptName, deptViewOpts(req));
        if (!newVisible.hasData && content_json && Object.keys(content_json).length > 0) {
          return reject('无权写入不包含本部门数据的周报内容', 403, 403);
        }
        const incomingScope = getOutOfScopeDeptData(content_json, deptFilter, deptName);
        if (incomingScope.length) {
          return reject('无权写入包含其他部门数据的周报', 403, 403);
        }
        // 2026-09-02 审计（低危）：逐条 dept_id 判不出「整段被本地重算过」的键。
        // 部门视角读到的 week_conclusion / 月度季度回顾结论 / kpi_dept_summary.total_gmv /
        // kpi_summary_grouped.row1 都是 filterReportContentForDept 按本部门就地重算的结果，
        // 原样 PUT 回去等于用部门口径覆盖掉共享行里的公司级汇总。这些键对部门账号一律只读。
        const derivedKeys = getDeptReadOnlyDerivedKeys(content_json);
        if (derivedKeys.length) {
          return reject(`以下内容按部门口径实时重算，不能由部门账号写回：${derivedKeys.join('、')}`, 403, 403);
        }
      }

      // 乐观锁（2026-08-29 审计 M-3）：整份 content_json 是覆盖写，两个会话（或电脑+手机）
      // 先后编辑时，后写方会把先写方静默抹掉且双方都提示成功。前端把读到的 content_rev
      // 原样回传（老内容没有 rev 时按 0），不一致即 409。base_rev 缺省不拒绝——
      // 周报编辑入口多（含移动端），灰度期先兼容旧面板，前端全部带上后再收紧。
      const currentRev = Number(report.content_json?.content_rev) || 0;
      if (req.body.base_rev !== undefined && Number(req.body.base_rev) !== currentRev) {
        return reject('这份周报已被他人修改，请刷新页面后再编辑', 409, 409);
      }

      // 列表改写换成条目稳定键（见 reportDataAdapter.keyListOverrides）：下标按「用户正看着的那一版」解释，
      // 即库里现存内容（部门视角按部门过滤后）的渲染结果；区块全开，避免被关掉的区块取不到条目
      // 前端在 content 缺失时会把整行（含 id、html_content 等列）回传；这些是表字段不是周报内容，
      // 混进 content_json 后部门视角每次都要告警丢弃（#114/#116/#135 已有）
      let incoming = { ...content_json };
      ROW_COLUMNS_NOT_CONTENT.forEach((k) => { delete incoming[k]; });
      if (content_json.png_overrides && typeof content_json.png_overrides === 'object') {
        const { buildReportData, keyListOverrides } = require('../services/reportDataAdapter');
        const view = buildReportData({ ...(seen || {}), png_sections: {} }, { reportId: report.id });
        incoming.png_overrides = keyListOverrides(content_json.png_overrides, view);
      }

      // 合并更新：保留原始数据，用编辑后的字段覆盖
      const merged = { ...report.content_json, ...incoming };
      ROW_COLUMNS_NOT_CONTENT.forEach((k) => { delete merged[k]; });
      merged.content_rev = currentRev + 1;
      // 记下手工编辑过的顶层 key：周五 cron 原地重生成时要保留这些 key，
      // 否则管理员改过的结论/文案会被自动生成整体覆盖（2026-08-29 审计，8.3 遗留）。
      // 只记「与库中现值不同」的键（2026-09-04 M7）：前端是整份 content_json 回写，
      // 旧写法 Object.keys(content_json) 会把全部键都记成手工编辑 → cron 重生成时一个字段都不刷新。
      merged.manual_edited_keys = computeManualEditedKeys(
        report.content_json, incoming, report.content_json?.manual_edited_keys,
      );
      const [updated] = await WeeklyReport.update({ content_json: merged }, {
        where: { id: report.id, [Op.and]: sequelize.where(revisionColumn, currentRev) },
        transaction,
      });
      if (!updated) return reject('这份周报已被他人修改，请刷新页面后再编辑', 409, 409);
      const saved = deptFilter
        ? (await filterReportContentForDept(merged, deptFilter, deptName, deptViewOpts(req))).content
        : merged;
      return { id: report.id, content_json: saved, content_rev: merged.content_rev };
    });
    if (result.status) return error(res, result.message, result.code, result.status);
    return success(res, result, '周报内容保存成功');
  } catch (err) {
    console.error('保存周报内容失败:', err);
    if (err.original && err.original.code === 'SQLITE_READONLY') {
      error(res, '数据库只读，请重启服务（pm2 delete + start）', 1, 500);
    } else {
      error(res, '保存周报内容失败', 1, 500);
    }
  }
}

/**
 * 保存周报 HTML 内容
 * PUT /api/weekly-reports/:id/html
 */
async function saveReportHtml(req, res) {
  try {
    const { id } = req.params;
    const { html_content } = req.body;

    const report = await reportById(id);
    if (!report) {
      return error(res, '周报不存在');
    }

    if (req.deptFilter) {
      return error(res, '仅管理员可保存周报 HTML 内容', 403, 403);
    }

    await report.update({ html_content });
    success(res, null, 'HTML 内容保存成功');
  } catch (err) {
    console.error('保存 HTML 失败:', err);
    error(res, '保存 HTML 失败', 1, 500);
  }
}

/**
 * 保存周报文件 URL
 * PUT /api/weekly-reports/:id/files
 */
async function saveReportFiles(req, res) {
  try {
    const { id } = req.params;
    const { png_url, pdf_url } = req.body;

    const report = await reportById(id);
    if (!report) {
      return error(res, '周报不存在');
    }

    if (req.deptFilter) {
      return error(res, '仅管理员可保存周报文件链接', 403, 403);
    }

    const updateData = {};
    if (png_url !== undefined) {
      if (!isSafeWeeklyReportFileUrl(png_url, '.png')) return error(res, '非法 PNG 文件链接', 1, 400);
      updateData.png_url = png_url || null;
    }
    if (pdf_url !== undefined) {
      if (!isSafeWeeklyReportFileUrl(pdf_url, '.pdf')) return error(res, '非法 PDF 文件链接', 1, 400);
      updateData.pdf_url = pdf_url || null;
    }

    await report.update(updateData);
    success(res, null, '文件链接保存成功');
  } catch (err) {
    console.error('保存文件链接失败:', err);
    error(res, '保存文件链接失败', 1, 500);
  }
}

/**
 * 导出周报 PNG（后端 puppeteer 截图）
 * GET /api/weekly-reports/:id/png
 */
/**
 * 周报预览：返回与导出 PNG 完全相同的渲染结果
 * GET /api/weekly-reports/:id/preview  →  { html, data, baseData, sectionDefs }
 *
 * 页面用它做「所见即所得」预览（前端塞进 iframe srcdoc），PNG 用同一个模板+同一份数据渲染，
 * 因此页面看到的和导出的图永远一致，不存在两套版式各自漂移的问题。
 * 数据范围过滤与导出接口完全一致，不会绕过部门隔离。
 */
async function previewReport(req, res) {
  try {
    const { id } = req.params;
    const report = await reportById(id);
    if (!report) return error(res, '周报不存在');

    let content = report.content_json;
    if (!content) return error(res, '周报内容为空');

    const deptFilter = req.deptFilter || null;
    if (deptFilter) {
      const filtered = await filterReportContentForDept(content, deptFilter, undefined, deptViewOpts(req));
      if (!filtered.hasData) return error(res, '无权查看该周报', 403, 403);
      content = filtered.content;
    }

    const { renderTemplateStatic } = require('../services/reportScreenshotService');
    const { buildReportData, keyListOverrides, SECTION_KEYS, SECTION_LABELS } = require('../services/reportDataAdapter');
    const opts = { reportId: report.id };
    const render = source => ({
      html: renderTemplateStatic(source, opts),
      data: buildReportData(source, opts),
      baseData: buildReportData({ ...source, png_overrides: undefined }, opts),
    });
    const preview = render(content);
    // 已隐藏的栏和行不在印刷 DOM 中。仅公司管理员需要在保存前恢复、改写、试投屏。
    // 旧下标先按隐藏前的可见列表转成稳定键，避免恢复首行后改写串到另一项目。
    if (!deptFilter && req.user?.roleLevel === 0) {
      const source = { ...content, png_sections: {} };
      let expanded = SECTION_KEYS.some(key => content.png_sections?.[key] === false);
      const restore = list => {
        if (!Array.isArray(list) || !list.some(row => row?._hidden)) return list;
        expanded = true;
        return list.map(row => row?._hidden ? { ...row, _hidden: false } : row);
      };
      for (const key of ['project_progress', 'key_changes', 'new_achievements', 'week_attention', 'next_week_key_work']) {
        source[key] = restore(content[key]);
      }
      const risk = content.risk_and_warnings;
      if (risk) source.risk_and_warnings = { ...risk, risk_projects: restore(risk.risk_projects), severe_warnings: restore(risk.severe_warnings) };
      if (expanded) {
        const view = buildReportData({ ...content, png_sections: {} }, opts);
        source.png_overrides = keyListOverrides(content.png_overrides, view);
        preview.editSource = { ...render(source), overrides: source.png_overrides };
      }
    }
    return success(res, {
      ...preview,
      sectionDefs: SECTION_KEYS.map(key => ({ key, label: SECTION_LABELS[key] })),
    });
  } catch (err) {
    console.error('周报预览失败:', err);
    return error(res, '周报预览失败', 1, 500);
  }
}

async function exportReportPng(req, res) {
  try {
    const { id } = req.params;
    const report = await reportById(id);

    if (!report) {
      return error(res, '周报不存在');
    }

    let content = report.content_json;
    if (!content) {
      return error(res, '周报内容为空');
    }

    const deptFilter = req.deptFilter || null;
    if (deptFilter) {
      const filtered = await filterReportContentForDept(content, deptFilter, undefined, deptViewOpts(req));
      if (!filtered.hasData) {
        return error(res, '无权导出该周报', 403, 403);
      }
      content = filtered.content;
    }

    // 取该周报「要进导出」的插图，按项目分组注入渲染
    let assets = null;
    try {
      const { getExportableAssetsGrouped } = require('./reportAssetController');
      assets = await getExportableAssetsGrouped(report.id);
      if (deptFilter && assets && assets.cover && assets.cover.length) {
        assets.cover = assets.cover.filter(c => c.dept_id === deptFilter);
      }
    } catch (assetErr) {
      console.warn('加载周报插图失败（降级为无图导出）:', assetErr.message);
    }

    // reportId 用于新模板的期号与页脚署名；content 与取数逻辑均不变
    const pngBuffer = await generateReportPng(content, assets, { reportId: report.id });


    // 质检：空图检测
    if (!pngBuffer || pngBuffer.length < 5000) {
      return error(res, 'PNG 生成异常（空白图），请稍后重试', 1, 500);
    }

    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': `inline; filename="weekly_report_${report.week_start}_${report.week_end}.png"`,
      'Content-Length': pngBuffer.length,
      'Cache-Control': 'no-cache',
    });
    res.send(pngBuffer);
  } catch (err) {
    console.error('导出周报 PNG 失败:', err);
    // 审计 M-14：puppeteer 的报错原文含临时目录绝对路径、Chromium 版本与 target id，
    // 对使用者毫无意义、对攻击者是环境指纹。只回中文通用提示，原文留服务端日志。
    error(res, clientErrorMessage(err, '导出 PNG 失败，请稍后重试'), 1, 500);
  }
}

module.exports = {
  previewReport,
  generateReport,
  getReports,
  getLatestReport, latestVisibleReport,
  getReportById,
  saveReportContent,
  saveReportHtml,
  saveReportFiles,
  exportReportPng,
  __private: {
    filterReportContentForDept,
    getOutOfScopeDeptData,
    getDeptReadOnlyDerivedKeys,
    regenerateConclusion,
    isSafeWeeklyReportFileUrl,
    resolveWeeklyReportRange,
    computeManualEditedKeys,
    pruneOverridesForDept,
  }
};

// ===== 手工编辑 key 清单（2026-09-04 M7）=====
// 永不进清单的键：元数据（版本号/清单本身/乐观锁基线）、周期与生成时间、kpi_* 派生段
// （kpi_summary / kpi_summary_grouped / kpi_dept_summary 全部由 KPI 表派生，改了也该让 cron 刷新）。
const NEVER_MANUAL_KEYS = new Set(['content_rev', 'manual_edited_keys', 'base_rev', 'week_start', 'week_end', 'generated_at']);
function isNeverManualKey(key) {
  return NEVER_MANUAL_KEYS.has(key) || String(key).startsWith('kpi_');
}
// JSON 往返后再深比较：库里读出来与前端回写的同一份内容，只差 undefined / Date 这类序列化差异
function jsonEqual(a, b) {
  const norm = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  try { return require('node:util').isDeepStrictEqual(norm(a), norm(b)); } catch (e) { return false; }
}
/**
 * @param {object} existing   库中现有 content_json
 * @param {object} incoming   本次 PUT 的 content_json（可能是整份回写）
 * @param {string[]} previous 库中已有的 manual_edited_keys
 * @returns {string[]} 去重后的清单：历史清单 ∪ 本次真正改动的顶层键
 */
function computeManualEditedKeys(existing, incoming, previous) {
  const before = existing && typeof existing === 'object' ? existing : {};
  const after = incoming && typeof incoming === 'object' ? incoming : {};
  const changed = Object.keys(after).filter((k) => !isNeverManualKey(k) && !jsonEqual(before[k], after[k]));
  const kept = (Array.isArray(previous) ? previous : []).filter((k) => typeof k === 'string' && !isNeverManualKey(k));
  return [...new Set([...kept, ...changed])];
}

function sanitizeReportFileUrlForResponse(value) {
  if (!value) return null;
  if (isSafeWeeklyReportFileUrl(value, '.png') || isSafeWeeklyReportFileUrl(value, '.pdf')) return value;
  return null;
}

function isSafeWeeklyReportFileUrl(value, expectedExt) {
  if (value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  if (!value.startsWith('/api/files/weekly-reports/')) return false;
  const filename = value.slice('/api/files/weekly-reports/'.length);
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) return false;
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) return false;
  return filename.toLowerCase().endsWith(expectedExt);
}

function itemHasDeptMarker(item) {
  return item && typeof item === 'object' && (
    item.dept_id !== undefined ||
    item.deptId !== undefined ||
    item.dept_name !== undefined ||
    item.department_name !== undefined
  );
}

function itemBelongsToDept(item, deptId, deptName) {
  if (!itemHasDeptMarker(item)) return true;
  const itemDeptId = item.dept_id ?? item.deptId;
  const itemDeptName = item.dept_name ?? item.department_name;
  if (itemDeptId !== undefined && itemDeptId !== null && Number(itemDeptId) === Number(deptId)) return true;
  // TODO: 部门名称字符串匹配是已知局限性，依赖 dept_name 文本相等。
  // 当部门重命名时可能失效，应迁移到 dept_id 整数匹配（需要清洗历史数据）。
  if (itemDeptName && deptName && String(itemDeptName) === String(deptName)) return true;
  return false;
}

// 轻量判定：某份周报的 content 里本部门是否有任何数据（口径与 filterReportContentForDept 的 hasData 完全一致：
// kpi_summary / project_progress / risk_projects / next_week_key_work / new_achievements 五数组任一含本部门行）。
// 用于列表/latest 接口快速筛选，避免对每份大 JSON 做全量重建过滤。
function deptHasData(content, deptId, deptName) {
  if (!content) return false;
  const has = (arr) => Array.isArray(arr) && arr.some((it) => itemBelongsToDept(it, deptId, deptName));
  return has(content.kpi_summary)
    || has(content.project_progress)
    || has(content.risk_and_warnings && content.risk_and_warnings.risk_projects)
    || has(content.next_week_key_work)
    || has(content.new_achievements);
}

function collectOutOfScopeItems(items, deptId, deptName, pathLabel, out) {
  if (!Array.isArray(items)) return;
  items.forEach((item, index) => {
    if (!itemBelongsToDept(item, deptId, deptName)) {
      out.push({ path: `${pathLabel}[${index}]`, dept_id: item.dept_id ?? item.deptId, dept_name: item.dept_name ?? item.department_name });
    }
  });
}

/**
 * 部门账号只读的「就地重算」键（2026-09-02 审计，低危项）。
 * 这些值部门视角看到的从来不是库里那一份：
 *   · week_conclusion —— regenerateConclusion 按本部门 GMV 重算；
 *   · monthly_recap / quarterly_recap 的 conclusion.text 与 kpi 合计 —— 按本部门重算；
 *   · kpi_dept_summary.total_gmv、kpi_summary_grouped.row1 —— 按本部门 GMV 行重算。
 * 所以「保存我看到的内容」对部门账号必然是拿部门口径覆盖公司口径。返回被触碰的键名（中文，直接进提示）。
 */
function getDeptReadOnlyDerivedKeys(content) {
  if (!content || typeof content !== 'object') return [];
  const hit = [];
  if (content.week_conclusion !== undefined) hit.push('本周结论');
  if (content.monthly_recap?.conclusion !== undefined || content.monthly_recap?.kpi !== undefined) hit.push('月度回顾结论');
  if (content.quarterly_recap?.conclusion !== undefined || content.quarterly_recap?.kpi !== undefined) hit.push('季度回顾结论');
  if (content.kpi_dept_summary?.total_gmv !== undefined) hit.push('部门 GMV 合计');
  if (content.kpi_summary_grouped?.row1 !== undefined) hit.push('部门 GMV 汇总卡');
  return hit;
}

function getOutOfScopeDeptData(content, deptId, deptName = '') {
  if (!content || !deptId) return [];
  const out = [];
  collectOutOfScopeItems(content.kpi_summary, deptId, deptName, 'kpi_summary', out);
  collectOutOfScopeItems(content.project_progress, deptId, deptName, 'project_progress', out);
  collectOutOfScopeItems(content.next_week_key_work, deptId, deptName, 'next_week_key_work', out);
  collectOutOfScopeItems(content.new_achievements, deptId, deptName, 'new_achievements', out);
  collectOutOfScopeItems(content.risk_and_warnings?.risk_projects, deptId, deptName, 'risk_and_warnings.risk_projects', out);
  collectOutOfScopeItems(content.risk_and_warnings?.severe_warnings, deptId, deptName, 'risk_and_warnings.severe_warnings', out);
  collectOutOfScopeItems(content.next_week_focus?.upcoming_projects, deptId, deptName, 'next_week_focus.upcoming_projects', out);
  collectOutOfScopeItems(content.next_week_focus?.follow_up_items, deptId, deptName, 'next_week_focus.follow_up_items', out);
  collectOutOfScopeItems(content.kpi_summary_grouped?.row2, deptId, deptName, 'kpi_summary_grouped.row2', out);
  collectOutOfScopeItems(content.kpi_summary_grouped?.row3, deptId, deptName, 'kpi_summary_grouped.row3', out);
  // 2026-09-02 审计（低危）：下面这几个键此前不在越界检查里，于是「单部门周报」这条路径下
  // 部门经理仍能把别的部门的行、乃至公司级汇总（kpi_dept_summary.total_gmv / 月度季度回顾的
  // departments+groups）原样 PUT 回共享的 content_json —— 读侧收窄了，写侧没收。
  // 这几段都带 dept_id / dept_name 标记，与项目进展同口径逐条判。
  collectOutOfScopeItems(content.kpi_dept_summary?.departments, deptId, deptName, 'kpi_dept_summary.departments', out);
  collectOutOfScopeItems(content.monthly_recap?.kpi?.departments, deptId, deptName, 'monthly_recap.kpi.departments', out);
  collectOutOfScopeItems(content.quarterly_recap?.kpi?.departments, deptId, deptName, 'quarterly_recap.kpi.departments', out);
  collectOutOfScopeItems(content.week_attention, deptId, deptName, 'week_attention', out);
  return out;
}

// 部门口径下按已过滤的月度回顾 kpi 重算结论文本（仅本部门 GMV，去掉其它部门明细）。
function rebuildMonthlyConclusionForDept(label, kpiRecap) {
  const parts = [];
  if (kpiRecap && kpiRecap.has_data) {
    let s = `${label}部门 GMV 合计新增 ${kpiRecap.total_gmv_inc} 万`;
    const deptSeg = (kpiRecap.departments || []).filter(d => d.gmv_inc).map(d => `${d.dept_name} +${d.gmv_inc} 万`);
    if (deptSeg.length) s += `（${deptSeg.join('、')}）`;
    parts.push(s + '。');
  }
  if (!parts.length) parts.push(`${label}暂无可对比的完整月度业务数据。`);
  if (kpiRecap && kpiRecap.approximate) parts.push('（部门/分组 GMV 为周报快照差分近似值）');
  return parts.join('');
}

// 部门口径下按已过滤的季度回顾 kpi 重算结论文本（仅本部门 GMV，去掉其它部门明细）。
function rebuildQuarterlyConclusionForDept(label, kpi) {
  const parts = [];
  if (kpi && kpi.has_data && kpi.total_gmv && (kpi.total_gmv.actual || kpi.total_gmv.target)) {
    const tg = kpi.total_gmv;
    let s = `${label} 部门 GMV 合计 ${tg.actual} 万（完成率 ${tg.rate}%）`;
    const deptSeg = (kpi.departments || []).filter(d => d.gmv).map(d => `${d.dept_name} ${d.gmv.actual}万/${d.gmv.rate}%`);
    if (deptSeg.length) s += `。${deptSeg.join('、')}`;
    parts.push(s + '。');
    const behind = (kpi.departments || []).filter(d => d.gmv && d.gmv.status === 'behind').map(d => d.dept_name);
    if (behind.length) parts.push(`未达季度目标：${behind.join('、')}。`);
  }
  if (!parts.length) parts.push(`${label} 暂无可对比的完整季度业务数据。`);
  return parts.join('');
}

/**
 * 根据部门过滤周报内容
 * 优先按 dept_id 过滤（新数据），fallback dept_name（老数据兼容）
 * 过滤 kpi_summary, project_progress, risk_and_warnings, next_week_key_work, new_achievements 中的部门数据
 */
// 部门视角下能否看到 CPS / ASO 段：这两个是独立叠加权限，与部门无关。
// 取不到 req.access 时返回全 false（失败关闭）。
function deptViewOpts(req) {
  const perms = req?.access?.permissions || [];
  return { canSeeCps: perms.includes('cps.read') && req.access.cpsDataScopeType === 'all', canSeeAso: perms.includes('aso.read') };
}

// 部门视角允许透出的顶层字段白名单。
// 这个函数原本是 { ...content } 全量透传再逐个过滤已知 key ——
// 于是任何**新增**的顶层字段默认是泄漏的，而不是默认收窄。实测 content_json 有 20 个顶层 key，
// 而过滤逻辑只覆盖 13 个：week_attention（含别的部门的 risk_desc 原文）、
// cps_summary（全公司 CPS 实收金额与单量）、aso_summary、business_summary 四段原样透传，
// 生产唯一在职部门经理的权限集里并没有 cps.read。
// 改成白名单：不在表里的字段一律丢弃并留一行日志，新增字段要显式决定怎么收窄。
const DEPT_VISIBLE_TOP_KEYS = new Set([
  'week_start', 'week_end', 'generated_at',
  'kpi_summary', 'kpi_summary_grouped', 'kpi_dept_summary',
  'monthly_recap', 'quarterly_recap',
  'project_progress', 'risk_and_warnings', 'week_attention',
  'next_week_key_work', 'next_week_focus', 'new_achievements',
  'summary', 'week_conclusion', 'week_conclusion_source', 'key_changes',
  // 管理员在周报页改的文案与勾掉的区块（reportDataAdapter 会消费它们做渲染修订）。
  // png_sections 是纯显隐配置，可整体透出；png_overrides 是管理员写的**公司口径文案**
  // （摘要/结论/条目改写），部门视角只保留其中的显隐标记（_hidden），文案一律丢弃
  // （2026-09-04 M5）——否则公司级文案会原样叠加到部门预览与 PNG 上。
  'png_overrides', 'png_sections',
  // 内容版本号（并发编辑乐观锁的基线）与手工编辑 key 清单：纯元数据，必须透出——
  // 部门经理也能编辑，滤掉它等于把部门侧的锁关掉。
  'content_rev', 'manual_edited_keys',
  // 下面两个按调用方权限决定去留，见函数末尾
  'cps_summary', 'aso_summary', 'business_summary',
]);

/**
 * 部门视角的 png_overrides 收窄（2026-09-04 M5）：只保留显隐类标记（_hidden / hidden 的布尔值），
 * 文案与数值类改写全部丢弃；空枝剪掉。数组按下标保位（null 占位），reportDataAdapter.applyOverrides
 * 对 null 视为「未改写」，因此不会错位。
 * @returns {object|undefined} 剪枝后的 overrides；没有任何显隐标记时返回 undefined（调用方删键）
 */
function pruneOverridesForDept(ov) {
  const walk = (node) => {
    if (Array.isArray(node)) {
      const arr = node.map(walk);
      return arr.some((x) => x !== undefined) ? arr.map((x) => (x === undefined ? null : x)) : undefined;
    }
    if (node && typeof node === 'object') {
      const out = {};
      let any = false;
      for (const [k, v] of Object.entries(node)) {
        if (k === '_hidden' || k === 'hidden') {
          if (typeof v === 'boolean') { out[k] = v; any = true; }
          continue;
        }
        const w = walk(v);
        if (w !== undefined) { out[k] = w; any = true; }
      }
      return any ? out : undefined;
    }
    return undefined; // 文案 / 数值叶子：一律不透给部门视角
  };
  if (!ov || typeof ov !== 'object') return undefined;
  return walk(ov);
}

async function filterReportContentForDept(content, deptId, deptNameHint, opts = {}) {
  // 默认失败关闭：调用方不显式说"这个人能看 CPS/ASO"，就一律不给
  const canSeeCps = opts.canSeeCps === true;
  const canSeeAso = opts.canSeeAso === true;
  if (!content) return { content: null, hasData: false };

  // 部门名可由调用方传入(deptNameHint)，避免在报告列表循环里对同一部门重复 findByPk（N+1）。
  let deptName = deptNameHint;
  if (deptName === undefined) {
    const dept = await Department.findByPk(deptId);
    deptName = dept ? dept.name : '';
  }

  const filtered = { ...content };

  // 过滤 KPI 摘要：优先 dept_id，fallback dept_name
  if (filtered.kpi_summary) {
    filtered.kpi_summary = filtered.kpi_summary.filter(k =>
      itemBelongsToDept(k, deptId, deptName)
    );
  }

  if (filtered.kpi_summary_grouped) {
    const row2 = (filtered.kpi_summary_grouped.row2 || []).filter(k => itemBelongsToDept(k, deptId, deptName));
    const row3 = (filtered.kpi_summary_grouped.row3 || []).filter(k => itemBelongsToDept(k, deptId, deptName));
    // row1「部门 GMV」是全部门 GMV 合计(target/actual)，会向部门用户泄漏全公司口径；按已过滤 row2(本部门 GMV 汇总行)重算。
    const gmvTarget = row2.reduce((s, k) => s + (parseFloat(k.target) || 0), 0);
    const gmvActual = row2.reduce((s, k) => s + (parseFloat(k.actual) || 0), 0);
    const row1 = [
      { label: '部门 GMV', rate: gmvTarget > 0 ? Math.round((gmvActual / gmvTarget) * 100) : 0, target: gmvTarget, actual: gmvActual, unit: '万元', indicator: 'GMV' },
    ].filter(item => item.target > 0 || item.actual > 0);
    filtered.kpi_summary_grouped = {
      ...filtered.kpi_summary_grouped,
      row1,
      row2,
      row3,
    };
  }

  // 过滤部门级 KPI 汇总(kpi_dept_summary)：只保留当前部门，并按其重算 GMV 合计（避免向部门用户泄漏其它部门数据）
  if (filtered.kpi_dept_summary && Array.isArray(filtered.kpi_dept_summary.departments)) {
    const depts = filtered.kpi_dept_summary.departments.filter(d => d.dept_id === deptId || d.dept_name === deptName);
    const ta = depts.reduce((s, d) => s + (d.gmv ? (d.gmv.actual || 0) : 0), 0);
    const tt = depts.reduce((s, d) => s + (d.gmv ? (d.gmv.target || 0) : 0), 0);
    filtered.kpi_dept_summary = {
      ...filtered.kpi_dept_summary,
      departments: depts,
      total_gmv: { actual: ta, target: tt, rate: tt > 0 ? Math.round((ta / tt) * 100) : 0, wow_actual_delta: null },
    };
  }

  // 过滤月度回顾 KPI（部门/分组 GMV 增量）：仅保留本部门，重算合计，避免向部门用户泄漏其它部门数据
  if (filtered.monthly_recap && filtered.monthly_recap.kpi && filtered.monthly_recap.kpi.has_data) {
    const mk = filtered.monthly_recap.kpi;
    const depts = (mk.departments || []).filter(d => d.dept_id === deptId || d.dept_name === deptName);
    const groups = (mk.groups || []).filter(g => deptName && g.label && g.label.startsWith(deptName + ' · '));
    const ti = depts.reduce((s, d) => s + (d.gmv_inc || 0), 0);
    const filteredKpi = { ...mk, departments: depts, groups, total_gmv_inc: Math.round(ti * 10) / 10, total_gmv_inc_mom: null };
    filtered.monthly_recap = {
      ...filtered.monthly_recap,
      kpi: filteredKpi,
    };
    // conclusion 文本由全量口径生成(含各部门 GMV 明细)，按已过滤 kpi 重算，避免向部门用户泄漏其它部门数字
    if (filtered.monthly_recap.conclusion) {
      filtered.monthly_recap.conclusion = {
        ...filtered.monthly_recap.conclusion,
        text: rebuildMonthlyConclusionForDept(filtered.monthly_recap.label, filteredKpi),
      };
    }
  } else if (filtered.monthly_recap && filtered.monthly_recap.conclusion && filtered.monthly_recap.conclusion.text) {
    // has_data 为 false 无法安全重算，但仍存在全量口径结论文本：直接清空，避免向部门用户泄漏其它部门数字
    filtered.monthly_recap = {
      ...filtered.monthly_recap,
      conclusion: { ...filtered.monthly_recap.conclusion, text: '' },
    };
  }

  // 过滤季度回顾 KPI：仅保留本部门，重算 GMV 合计
  if (filtered.quarterly_recap && filtered.quarterly_recap.kpi && filtered.quarterly_recap.kpi.has_data) {
    const qk = filtered.quarterly_recap.kpi;
    const depts = (qk.departments || []).filter(d => d.dept_id === deptId || d.dept_name === deptName);
    const groups = (qk.groups || []).filter(g => deptName && g.label && g.label.startsWith(deptName + ' · '));
    const ta = depts.reduce((s, d) => s + (d.gmv ? (d.gmv.actual || 0) : 0), 0);
    const tt = depts.reduce((s, d) => s + (d.gmv ? (d.gmv.target || 0) : 0), 0);
    const filteredKpi = {
      ...qk, departments: depts, groups,
      total_gmv: { actual: Math.round(ta), target: Math.round(tt), rate: tt > 0 ? Math.round((ta / tt) * 100) : 0, wow_actual_delta: null },
    };
    filtered.quarterly_recap = {
      ...filtered.quarterly_recap,
      kpi: filteredKpi,
    };
    // conclusion 文本由全量口径生成(含各部门 GMV 明细)，按已过滤 kpi 重算，避免向部门用户泄漏其它部门数字
    if (filtered.quarterly_recap.conclusion) {
      filtered.quarterly_recap.conclusion = {
        ...filtered.quarterly_recap.conclusion,
        text: rebuildQuarterlyConclusionForDept(filtered.quarterly_recap.label, filteredKpi),
      };
    }
  } else if (filtered.quarterly_recap && filtered.quarterly_recap.conclusion && filtered.quarterly_recap.conclusion.text) {
    // has_data 为 false 无法安全重算，但仍存在全量口径结论文本：直接清空，避免向部门用户泄漏其它部门数字
    filtered.quarterly_recap = {
      ...filtered.quarterly_recap,
      conclusion: { ...filtered.quarterly_recap.conclusion, text: '' },
    };
  }

  // 过滤项目进展
  if (filtered.project_progress) {
    filtered.project_progress = filtered.project_progress.filter(p =>
      itemBelongsToDept(p, deptId, deptName)
    );
  }

  // 过滤风险与预警
  if (filtered.risk_and_warnings) {
    const raw = filtered.risk_and_warnings;
    filtered.risk_and_warnings = {
      risk_projects: (raw.risk_projects || []).filter(p =>
        itemBelongsToDept(p, deptId, deptName)
      ),
      severe_warnings: (raw.severe_warnings || []).filter(w =>
        itemBelongsToDept(w, deptId, deptName)
      ),
    };
  }

  // 过滤下周重点工作
  if (filtered.next_week_key_work) {
    filtered.next_week_key_work = (filtered.next_week_key_work || []).filter(p =>
      itemBelongsToDept(p, deptId, deptName)
    );
  }

  // 兼容旧周报数据：如果有 next_week_focus 字段（旧格式），也做过滤
  if (filtered.next_week_focus) {
    const raw = filtered.next_week_focus;
    filtered.next_week_focus = {
      upcoming_projects: (raw.upcoming_projects || []).filter(p =>
        itemBelongsToDept(p, deptId, deptName)
      ),
      follow_up_items: (raw.follow_up_items || []).filter(t =>
        itemBelongsToDept(t, deptId, deptName)
      ),
    };
  }

  // 过滤新增成果
  if (filtered.new_achievements) {
    filtered.new_achievements = filtered.new_achievements.filter(a =>
      itemBelongsToDept(a, deptId, deptName)
    );
  }

  // 更新摘要
  if (filtered.summary) {
    filtered.summary = {
      ...filtered.summary,
      // summary.kpi_summary 是全量 KPI 行完整拷贝，...filtered.summary 会原样带出全部门明细；替换为已过滤的 kpi_summary。
      kpi_summary: filtered.summary.kpi_summary !== undefined ? (filtered.kpi_summary || []) : filtered.summary.kpi_summary,
      total_updated_projects: (filtered.project_progress || []).length,
      total_risk_projects: (filtered.risk_and_warnings?.risk_projects || []).length,
      total_severe_warnings: (filtered.risk_and_warnings?.severe_warnings || []).length,
      total_next_week_key_work: (filtered.next_week_key_work || []).length,
      total_new_achievements: (filtered.new_achievements || []).length,
    };
    // 兼容旧周报
    if (filtered.summary.total_upcoming !== undefined) {
      filtered.summary.total_upcoming = (filtered.next_week_focus?.upcoming_projects || []).length;
    }
  }

  // 重新生成本周结论和关键变化
  if (filtered.week_conclusion) {
    filtered.week_conclusion = regenerateConclusion(filtered);
  }
  // 关键变化按结构化归属过滤：公司级条目不进部门视角；带 dept_id 的只留本部门；
  // 旧周报没有该字段时才沿用文本匹配兜底（部门名取不到时不给，避免空串匹配放行全部）
  if (filtered.key_changes) {
    filtered.key_changes = (filtered.key_changes || []).filter((c) => {
      if (!c || typeof c !== 'object') return false;
      if (c.scope === 'company') return false;
      if (c.dept_id !== undefined && c.dept_id !== null) return Number(c.dept_id) === Number(deptId);
      const text = String(c.text || '');
      // 只认历史生成器的「部门名·项目」和「部门名 指标」，项目名里也可能出现其他部门。
      return [deptName, deptId && `部门${deptId}`].some(name => name &&
        (text.startsWith(name + '·') || text.startsWith(name + ' ')));
    });
  }

  // 本周关注：条目自带 dept_id / dept_name，与项目进展同口径收窄。
  // 不过滤的话，部门用户会读到别的部门的 risk_desc 原文与负责人。
  if (filtered.week_attention) {
    filtered.week_attention = (filtered.week_attention || []).filter(p =>
      itemBelongsToDept(p, deptId, deptName)
    );
  }

  // CPS / ASO 是独立叠加权限，与"属于哪个部门"无关：没有对应读权限就整段拿掉。
  if (!canSeeCps) delete filtered.cps_summary;
  if (!canSeeAso) delete filtered.aso_summary;
  if (filtered.business_summary) {
    const bs = { ...filtered.business_summary };
    if (!canSeeCps) delete bs.cps;
    if (!canSeeAso) delete bs.aso;
    if (Object.keys(bs).length) filtered.business_summary = bs;
    else delete filtered.business_summary;
  }
  // 月度 / 季度回顾里的 cps / aso 子段是公司级整月、整季数据，与 business_summary 同一条规则
  // （2026-09-04 M4：此前只处理了 kpi 与 conclusion，两个回顾的 cps/aso 原样透给部门用户）。
  for (const recapKey of ['monthly_recap', 'quarterly_recap']) {
    const recap = filtered[recapKey];
    if (!recap || typeof recap !== 'object') continue;
    const next = { ...recap };
    if (!canSeeCps) delete next.cps;
    if (!canSeeAso) delete next.aso;
    filtered[recapKey] = next;
  }
  // png_overrides：只留显隐标记，公司口径文案不下发（见 pruneOverridesForDept）
  if (filtered.png_overrides !== undefined) {
    const pruned = pruneOverridesForDept(filtered.png_overrides);
    if (pruned === undefined) delete filtered.png_overrides;
    else filtered.png_overrides = pruned;
  }

  // 管理员视角专属段（2026-10）：公司口径的承诺→兑现与提醒效果脚注，部门视角显式不给（不记告警日志）
  delete filtered.commitment_review;
  delete filtered.reminder_effectiveness;

  // 白名单兜底：任何没被显式认领的顶层字段一律丢弃。
  // 新增字段时宁可在部门视角里"少一块"，也不要默认全量透出。
  for (const key of Object.keys(filtered)) {
    if (!DEPT_VISIBLE_TOP_KEYS.has(key)) {
      console.warn(`[周报部门视角] 丢弃未认领的顶层字段 ${key}（如需透出请加进 DEPT_VISIBLE_TOP_KEYS 并写清收窄方式）`);
      delete filtered[key];
    }
  }

  const hasData = (filtered.kpi_summary?.length > 0) ||
    (filtered.project_progress?.length > 0) ||
    (filtered.risk_and_warnings?.risk_projects?.length > 0) ||
    (filtered.next_week_key_work?.length > 0) ||
    (filtered.new_achievements?.length > 0);

  return { content: filtered, hasData };
}

/**
 * 部门视角下重算 week_conclusion（filterReportContentForDept 每次都会调它）。
 *
 * 2026-09-02 审计 M-2：这里原来用的是
 *   `unit === '万元' && !indicator.includes('利润') && !（含 GMV 且不等于 GMV）`
 * ——两条 GMV 聚合铁律同时违反：
 *   ① includes('利润') 挡不住「净利润率」之外的任何新利润指标，也误伤名字里带「利润」的非利润行；
 *   ② 「所有万元行求和」把「高意向客户金额」「B端兜底价GMV」等独立指标一起塞进同一个分母，
 *      分母虚高 → 整体完成率被系统性算低 → 部门经理每周都收到一句假的「低于时间进度，需加速追赶」。
 * 现在统一走 weeklyReportService.summarizeGmvRollup（与周报正文、PNG、驾驶舱同一口径）：
 * 只认 exact indicator === 'GMV' 的部门汇总行。
 *
 * companyView=false 的理由：进到这里的 data.kpi_summary 已被上游按部门过滤过，
 * 再套「拓展组+私域组」白名单会让白名单外的部门恒得 0%（真·0 分母），
 * 所以部门视角用当前范围内的 GMV 汇总行，公司视角的白名单口径由周报正文那条链负责。
 */
function regenerateConclusion(data) {
  const parts = [];
  const rollup = summarizeGmvRollup(data.kpi_summary || [], { companyView: false });

  // 时间进度锚定周报自身的 week_end（与 weeklyReportService 的季度锚定一致）：
  // 用「今天」评历史周报会把当时正常的进度判成严重落后
  // （9 月底预览 7 月初周报 → 完成率 15% vs 时间进度 97%）。week_end 缺失才退回当前时刻。
  const anchor = data.week_end && moment(data.week_end).isValid() ? moment(data.week_end) : moment();
  const currentQuarter = `Q${anchor.quarter()}`;
  const timeProgress = getQuarterTimeProgress(currentQuarter, anchor.year(), moment(anchor).endOf('day').toDate());

  if (!rollup.has_data || !(rollup.target > 0)) {
    // 没有可用的 GMV 汇总行时宁可不报：报 0% 会被读成「一分没做」，
    // 而真实含义是「本部门这季没有 GMV 汇总行/没定目标」。
    parts.push('本部门本季暂无可用的 GMV 汇总数据，整体完成率不作判断。');
  } else {
    const totalRate = rollup.rate;
    const status = getProgressStatus(totalRate, timeProgress);
    if (status === 'ahead') {
      parts.push(`GMV 完成率${totalRate.toFixed(0)}%，超过时间进度（${timeProgress.toFixed(0)}%），进度良好。`);
    } else if (status === 'on_track') {
      parts.push(`GMV 完成率${totalRate.toFixed(0)}%，与时间进度（${timeProgress.toFixed(0)}%）基本持平，需持续保持。`);
    } else {
      parts.push(`GMV 完成率${totalRate.toFixed(0)}%，低于时间进度（${timeProgress.toFixed(0)}%），需重点关注和加速追赶。`);
    }
  }

  const riskCount = (data.risk_and_warnings?.risk_projects || []).length;
  if (riskCount > 0) parts.push(`当前有${riskCount}个风险项目需关注。`);

  return parts.join('；');
}
