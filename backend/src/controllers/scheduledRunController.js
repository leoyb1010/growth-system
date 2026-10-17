/**
 * 调度可观测（2026-10-17 §5.5）：GET /api/system/scheduled-runs（管理员只读）
 * 最近 200 条 scheduled_runs + 每个任务最近状态与下次执行时间。只读，不触发任何任务。
 */
const { success, error } = require('../utils/response');
const safeCron = require('../services/safeCron');

async function list(req, res) {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 200);
    return success(res, await safeCron.listScheduledRuns({ limit }));
  } catch (err) {
    console.error('[调度可观测] 读取失败:', err.message);
    return error(res, '读取定时任务记录失败', 500, 500);
  }
}

module.exports = { list };
