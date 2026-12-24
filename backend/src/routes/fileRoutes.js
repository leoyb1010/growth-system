const express = require('express');
const path = require('path');
const fs = require('fs');
const { authenticate, injectAccessContext, requirePermission } = require('../middleware/auth');
const { error } = require('../utils/response');

const router = express.Router();

// 所有文件下载需要认证
const auth = [authenticate, injectAccessContext];

// 导出文件名格式：<模块>__u<导出人id>__<32位随机>.xlsx（见 exportController）。
// 随机串不可枚举，用户段用于「谁导的谁才能下」的归属校验。
const EXPORT_FILE_PATTERN = /^[a-z0-9-]+__u(\d+)__[0-9a-f]{32}\.xlsx$/;

/**
 * 导出文件下载（需要 export.data 权限 + 归属校验）
 * GET /api/files/exports/:filename
 */
router.get('/exports/:filename', ...auth, requirePermission('export.data'), (req, res) => {
  const filename = req.params.filename;

  // 安全校验：防止路径遍历
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return error(res, '非法文件名', 1, 400);
  }

  // 归属校验：文件名不符合上述格式的（旧的 <模块>_<时间戳>.xlsx 历史文件）无从判断是谁导的，
  // 一律失败关闭；导出是整表数据，判不了归属时不能只凭 export.data 权限放行。
  const matched = EXPORT_FILE_PATTERN.exec(filename);
  if (!matched) {
    return error(res, '文件不存在或已过期', 1, 404);
  }
  const requesterId = req.access?.userId || req.user?.id;
  if (!requesterId || Number(matched[1]) !== Number(requesterId)) {
    return error(res, '无权下载该导出文件', 1, 403);
  }

  const filePath = path.join(__dirname, '../../uploads/exports', filename);

  if (!fs.existsSync(filePath)) {
    return error(res, '文件不存在或已过期', 1, 404);
  }

  res.download(filePath, filename, (err) => {
    if (err) {
      console.error('文件下载失败:', err.message);
    }
  });
});

/**
 * 周报文件下载（需要 weekly_report.read 权限）
 * GET /api/files/weekly-reports/:filename
 */
router.get('/weekly-reports/:filename', ...auth, requirePermission('weekly_report.read'), (req, res) => {
  // Legacy files are company-wide, pre-rendered artifacts with no enforceable department scope.
  // Scoped readers must use /weekly-reports/:id/png, which filters the report before rendering.
  if (req.access?.dataScopeType !== 'all' || req.access.cpsDataScopeType === 'cps_channel') {
    return error(res, '请从周报页面导出本部门周报', 1, 403);
  }
  const filename = req.params.filename;

  // 安全校验：防止路径遍历
  if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return error(res, '非法文件名', 1, 400);
  }

  const filePath = path.join(__dirname, '../../weekly-reports', filename);

  if (!fs.existsSync(filePath)) {
    return error(res, '文件不存在或已过期', 1, 404);
  }

  res.download(filePath, filename, (err) => {
    if (err) {
      console.error('周报文件下载失败:', err.message);
    }
  });
});

module.exports = router;
