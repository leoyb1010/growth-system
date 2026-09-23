/**
 * 周报附件/插图控制器
 * - 图片以 base64 存 report_assets.data_base64，随 sqlite 备份，受数据范围隔离。
 * - 鉴权：能读该周报（deptFilter 命中）即可管理其附件；上传/列表都按周报访问权约束。
 * - 安全：仅允许图片 MIME；单图大小上限；防滥用的每报数量上限。
 */

const { WeeklyReport, ReportAsset, Project, Department } = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const { buildScopeWhere } = require('../utils/scopeWhere');

const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_BYTES = 5 * 1024 * 1024; // 单图 5MB
const MAX_ASSETS_PER_REPORT = 80;

/**
 * 校验当前用户是否有权访问该周报（与 weeklyReportController 一致的 deptFilter 语义）。
 * 返回 { report, code, message }：report 为 null 时 code 是 404/403。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.forWrite] 写操作（上传/改/删附图）还要过「周报是否含其他部门数据」这道门，
 *   与 weeklyReportController.saveReportContent 同一判定（2026-09-04 M6）：
 *   此前 PUT content 对含他部门数据的共享周报回 403，而 POST assets 却 200 ——
 *   部门经理能往公司周报里塞图，导出 PNG 按项目分组渲染时图就进了别人的章节。
 */
async function loadAccessibleReport(req, reportId, opts = {}) {
  const report = await WeeklyReport.findByPk(reportId);
  if (!report) return { report: null, code: 404, message: '周报不存在' };
  // deptFilter 为 null = admin/全量；否则需周报内含该部门数据才算可见
  const deptFilter = req.deptFilter || null;
  if (deptFilter) {
    // 复用 weeklyReportController 的过滤判定
    const { __private } = require('./weeklyReportController');
    const filtered = await __private.filterReportContentForDept(report.content_json, deptFilter);
    if (!filtered.hasData) return { report: null, code: 403, message: '无权访问该周报' };
    if (opts.forWrite) {
      const dept = await Department.findByPk(deptFilter);
      const outOfScope = __private.getOutOfScopeDeptData(report.content_json, deptFilter, dept ? dept.name : '');
      if (outOfScope.length) return { report: null, code: 403, message: '无权修改包含其他部门数据的周报' };
    }
  }
  return { report, code: 0, message: '' };
}

/**
 * 单张附图的归属校验。
 *
 * loadAccessibleReport 只判「这份周报里本部门有没有数据」——通过之后，
 * 按 report_id 取到的是**全公司**的插图。导出路径（weeklyReportController 的 PNG 导出）
 * 确实按 dept_id 过滤过，但那是最不常走的一条；列表 / 取原图 / 改 / 删四条都没有。
 * 这里把判定下沉到单条：附图自带 dept_id 就直接比，只有 project_id 就回溯项目的部门。
 * 两者都没有时按失败关闭处理（宁可看不到，也不要让别的部门的图漏出去）。
 */
async function assetBelongsToDept(asset, deptFilter) {
  if (!deptFilter) return true;                 // 全量视角
  if (asset.dept_id != null) return Number(asset.dept_id) === Number(deptFilter);
  if (asset.project_id != null) {
    const project = await Project.findByPk(asset.project_id, { attributes: ['dept_id'] });
    return !!project && Number(project.dept_id) === Number(deptFilter);
  }
  // 封面这类不挂部门也不挂项目的图：只有全量视角能看
  return false;
}

/**
 * 附图挂载的 project_id 必须落在调用方自己的数据范围内（2026-09-02 审计 M-12）。
 *
 * loadAccessibleReport 只回答「这份周报里本部门有没有数据」，通过之后 project_id 是完全自由的
 * 外部输入：部门经理可以把图挂到别部门的项目 id 上。而公司周报 PNG 导出正是按 project_id 分组
 * 渲染（getExportableAssetsGrouped → weeklyReportController），于是这张图就注入进了别人的章节。
 *
 * 范围 where 一律走 utils/scopeWhere 这个单一事实源，不自己拼：自写 where 一旦漏条件是**敞开**的，
 * 而 buildScopeWhere 对未知范围直接抛错（失败关闭）。
 *
 * @returns {Promise<object|null>} 命中的项目；null = 不存在或越权（两者对调用方一视同仁，不做存在性区分）
 */
async function findProjectInScope(req, projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const scope = req.dataScope || {};
  const where = buildScopeWhere('project', {
    // 路由挂的是 applyDataScope('weekly_report')，type/value/deptId/userId 与资源无关可直接复用；
    // 缺失时按 self 兜底（最窄），绝不退回 all。
    type: scope.type || 'self',
    value: scope.value,
    deptId: scope.deptId ?? req.user?.dept_id,
    userId: scope.userId ?? req.user?.id,
    userName: req.user?.name,
  });
  return Project.findOne({ where: { ...where, id }, attributes: ['id', 'dept_id'] });
}

function publicAsset(a) {
  // 列表默认不带 data_base64（体积大），只带元信息 + 缩略访问 URL
  return {
    id: a.id,
    report_id: a.report_id,
    project_id: a.project_id,
    section: a.section,
    filename: a.filename,
    mime_type: a.mime_type,
    byte_size: a.byte_size,
    width: a.width,
    height: a.height,
    caption: a.caption,
    sort_order: a.sort_order,
    include_in_export: a.include_in_export,
    created_at: a.created_at,
    url: `/api/weekly-reports/${a.report_id}/assets/${a.id}/raw`,
  };
}

/** GET /api/weekly-reports/:id/assets  列出该周报全部附图元信息 */
async function listAssets(req, res) {
  try {
    const { report, code } = await loadAccessibleReport(req, req.params.id);
    if (!report) return error(res, code === 404 ? '周报不存在' : '无权访问该周报', code, code);
    // 列表只回元信息：不取 data_base64（单图最大 5MB × 每报 80 张，此前每次打开周报都整列读进内存）
    const assets = await ReportAsset.findAll({
      where: { report_id: report.id },
      attributes: { exclude: ['data_base64'] },
      order: [['project_id', 'ASC'], ['sort_order', 'ASC'], ['id', 'ASC']],
    });
    const deptFilter = req.deptFilter || null;
    const visible = [];
    for (const a of assets) {
      if (await assetBelongsToDept(a, deptFilter)) visible.push(a);
    }
    success(res, visible.map(publicAsset), '获取附件成功');
  } catch (err) {
    console.error('列出周报附件失败:', err);
    error(res, '获取附件失败', 1, 500);
  }
}

/** GET /api/weekly-reports/:id/assets/:assetId/raw  返回图片字节（鉴权后） */
async function getAssetRaw(req, res) {
  try {
    const { report, code } = await loadAccessibleReport(req, req.params.id);
    if (!report) return error(res, code === 404 ? '周报不存在' : '无权访问该周报', code, code);
    const asset = await ReportAsset.findOne({ where: { id: req.params.assetId, report_id: report.id } });
    if (!asset) return error(res, '附件不存在', 404, 404);
    if (!(await assetBelongsToDept(asset, req.deptFilter || null))) return error(res, '无权访问该附件', 403, 403);
    const buf = Buffer.from(asset.data_base64, 'base64');
    // mime 已在上传时白名单校验（仅 png/jpeg/webp/gif，无 svg/html），
    // 这里再加 nosniff + 强制图片类型，杜绝浏览器把附件当 HTML 嗅探执行（XSS 防御）。
    const safeMime = ALLOWED_MIME.has(asset.mime_type) ? asset.mime_type : 'image/png';
    res.set({
      'Content-Type': safeMime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Content-Length': buf.length,
      'Cache-Control': 'private, max-age=86400',
    });
    res.send(buf);
  } catch (err) {
    console.error('读取周报附件失败:', err);
    error(res, '读取附件失败', 1, 500);
  }
}

/**
 * POST /api/weekly-reports/:id/assets  上传一张附图
 * body: { project_id?, section?, caption?, filename?, mime_type, data_base64 }
 * 走 JSON（前端 FileReader → base64），避免再引入 multipart 复杂度。
 */
async function uploadAsset(req, res) {
  try {
    const { report, code, message } = await loadAccessibleReport(req, req.params.id, { forWrite: true });
    if (!report) return error(res, message || '无权访问该周报', code, code);

    let { project_id, section, caption, filename, mime_type, data_base64, width, height } = req.body || {};

    if (!data_base64 || typeof data_base64 !== 'string') {
      return error(res, '缺少图片数据', 1, 400);
    }
    // 去掉可能的 data:url 前缀
    const m = data_base64.match(/^data:([\w/+.-]+);base64,(.*)$/s);
    if (m) {
      mime_type = mime_type || m[1];
      data_base64 = m[2];
    }
    mime_type = (mime_type || 'image/png').toLowerCase();
    if (!ALLOWED_MIME.has(mime_type)) {
      return error(res, '仅支持 PNG/JPEG/WebP/GIF 图片', 1, 400);
    }

    let buf;
    try {
      buf = Buffer.from(data_base64, 'base64');
    } catch {
      return error(res, '图片数据格式错误', 1, 400);
    }
    if (!buf || buf.length === 0) return error(res, '图片为空', 1, 400);
    if (buf.length > MAX_BYTES) return error(res, '单张图片不能超过 5MB', 1, 400);

    // 关联项目必须在自己的数据范围内（见 findProjectInScope）
    if (project_id != null && project_id !== '') {
      const project = await findProjectInScope(req, project_id);
      if (!project) return error(res, '关联项目不存在或无权访问', 403, 403);
    }
    // 归一化 base64：以解码后的字节重新编码，剔除非法字符，避免导出时被内插进 img src 造成属性注入
    data_base64 = buf.toString('base64');

    const count = await ReportAsset.count({ where: { report_id: report.id } });
    if (count >= MAX_ASSETS_PER_REPORT) {
      return error(res, `单份周报附图数量已达上限（${MAX_ASSETS_PER_REPORT}）`, 1, 400);
    }

    // 排序：同一项目下追加到末尾
    const maxSort = await ReportAsset.max('sort_order', {
      where: { report_id: report.id, project_id: project_id || null },
    });

    const asset = await ReportAsset.create({
      report_id: report.id,
      project_id: project_id != null ? Number(project_id) : null,
      section: section || 'project',
      filename: filename ? String(filename).slice(0, 255) : null,
      mime_type,
      byte_size: buf.length,
      width: width != null ? Number(width) : null,
      height: height != null ? Number(height) : null,
      caption: caption ? String(caption).slice(0, 200) : null,
      sort_order: (Number.isFinite(maxSort) ? maxSort : 0) + 1,
      include_in_export: true,
      data_base64,
      created_by: req.user?.id || null,
      dept_id: req.user?.dept_id || null,
    });

    // logAudit 的签名是 (tableName, recordId, action, operator, oldValues, newValues)。
    // 这里原先按对象传，实参错位成 tableName=req 对象、action=undefined ——
    // 审计流水里这两条要么写歪要么直接落不下去，而 .catch(() => {}) 又把错吞了。
    await logAudit('report_assets', asset.id, 'create',
      { id: req.user?.id, name: req.user?.name || req.user?.username },
      null,
      { report_id: report.id, project_id: asset.project_id || null, byte_size: buf.length, filename: asset.filename });

    success(res, publicAsset(asset), '上传成功');
  } catch (err) {
    console.error('上传周报附件失败:', err);
    error(res, '上传失败', 1, 500);
  }
}

/** PUT /api/weekly-reports/:id/assets/:assetId  更新图注/排序/是否导出 */
async function updateAsset(req, res) {
  try {
    const { report, code, message } = await loadAccessibleReport(req, req.params.id, { forWrite: true });
    if (!report) return error(res, message || '无权访问该周报', code, code);
    const asset = await ReportAsset.findOne({ where: { id: req.params.assetId, report_id: report.id } });
    if (!asset) return error(res, '附件不存在', 404, 404);
    if (!(await assetBelongsToDept(asset, req.deptFilter || null))) return error(res, '无权访问该附件', 403, 403);

    const patch = {};
    if (req.body.caption !== undefined) patch.caption = req.body.caption ? String(req.body.caption).slice(0, 200) : null;
    if (req.body.sort_order !== undefined) patch.sort_order = Number(req.body.sort_order) || 0;
    if (req.body.include_in_export !== undefined) patch.include_in_export = !!req.body.include_in_export;
    if (req.body.project_id !== undefined) {
      // 改挂载点和首次挂载是同一个洞：不校验就能把已有图迁到别部门的项目下（审计 M-12）
      if (req.body.project_id == null || req.body.project_id === '') {
        patch.project_id = null;
      } else {
        const project = await findProjectInScope(req, req.body.project_id);
        if (!project) return error(res, '关联项目不存在或无权访问', 403, 403);
        patch.project_id = project.id;
      }
    }

    await asset.update(patch);
    success(res, publicAsset(asset), '更新成功');
  } catch (err) {
    console.error('更新周报附件失败:', err);
    error(res, '更新失败', 1, 500);
  }
}

/** DELETE /api/weekly-reports/:id/assets/:assetId */
async function deleteAsset(req, res) {
  try {
    const { report, code, message } = await loadAccessibleReport(req, req.params.id, { forWrite: true });
    if (!report) return error(res, message || '无权访问该周报', code, code);
    const asset = await ReportAsset.findOne({ where: { id: req.params.assetId, report_id: report.id } });
    if (!asset) return error(res, '附件不存在', 404, 404);
    if (!(await assetBelongsToDept(asset, req.deptFilter || null))) return error(res, '无权访问该附件', 403, 403);
    await asset.destroy();
    await logAudit('report_assets', Number(req.params.assetId), 'delete',
      { id: req.user?.id, name: req.user?.name || req.user?.username },
      { report_id: report.id },
      null);
    success(res, { id: Number(req.params.assetId) }, '删除成功');
  } catch (err) {
    console.error('删除周报附件失败:', err);
    error(res, '删除失败', 1, 500);
  }
}

/**
 * 供导出渲染使用：取某周报「要进导出」的附图，按 project_id 分组返回 base64 data URL。
 * @returns {Promise<{ byProject: Record<string, Array>, cover: Array }>}
 */
async function getExportableAssetsGrouped(reportId) {
  const assets = await ReportAsset.findAll({
    where: { report_id: reportId, include_in_export: true },
    order: [['sort_order', 'ASC'], ['id', 'ASC']],
  });
  const byProject = {};
  const cover = [];
  for (const a of assets) {
    const item = {
      dataUrl: `data:${a.mime_type};base64,${a.data_base64}`,
      caption: a.caption || '',
      dept_id: a.dept_id,
    };
    if (a.section === 'cover' || a.project_id == null) {
      cover.push(item);
    } else {
      const key = String(a.project_id);
      (byProject[key] = byProject[key] || []).push(item);
    }
  }
  return { byProject, cover };
}

module.exports = {
  listAssets,
  getAssetRaw,
  uploadAsset,
  updateAsset,
  deleteAsset,
  getExportableAssetsGrouped,
  __private: { findProjectInScope, assetBelongsToDept, loadAccessibleReport },
};
