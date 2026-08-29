/**
 * 每日提醒：按当前用户归属聚合"需要关注"的信号,供前端每日首次打开弹一次。
 * v1.38.0 起计算逻辑移入 workReminderService.buildRemindersForUser（与工作日 09:40
 * 的主动推送同源单一实现）,本控制器只做 HTTP 适配。
 */
const { buildRemindersForUser } = require('../services/workReminderService');
const { clientErrorMessage } = require('../utils/clientError');
const { success, error } = require('../utils/response');

async function getDailyReminders(req, res) {
  try {
    const data = await buildRemindersForUser(req.user);
    return success(res, data);
  } catch (err) {
    console.error('getDailyReminders error:', err);
    return error(res, clientErrorMessage(err, '获取每日提醒失败'));
  }
}

module.exports = { getDailyReminders };
