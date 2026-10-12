/**
 * 台账表单的纯函数（2026-10 界面改版）：从页面里拆出来，便于单测。
 */

// 「下周重点」原本是项目类型的一个选项（时间和类型混在一起）。表单里改成独立开关；
// 数据层保持不变（type='下周重点'，本周管理、周报、iOS 都按它取数），只换录入控件。
export const NEXT_WEEK_TYPE = '下周重点';
export const PROJECT_TYPES = ['新客拓展', '渠道合作', '产品迭代', '运营优化', '其他'];
// 「阻塞中」后端枚举早就有，此前表单 / 更新弹层 / 视角里都选不到
export const PROJECT_STATUSES = ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'];

/** 表单值 → 提交的 type：开关打开时写 '下周重点'，否则用所选类型 */
export const typeForSubmit = (values) => (values && values.is_next_week ? NEXT_WEEK_TYPE : values && values.type);

/** 已有记录 → 表单里的类型与开关 */
export const typeFieldsOf = (record) => (record && record.type === NEXT_WEEK_TYPE
  ? { type: undefined, is_next_week: true }
  : { type: record ? record.type : undefined, is_next_week: false });

/** 月份（2026-04）→ 季度（Q2）；月度重点表单不再让人选季度 */
export const quarterOfMonth = (month) => {
  const m = Number(String(month || '').slice(5, 7));
  return m >= 1 && m <= 12 ? `Q${Math.floor((m - 1) / 3) + 1}` : undefined;
};
