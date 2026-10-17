const { DataTypes } = require('sequelize');
const sequelize = require('../../config/database');
// 运维去重与发送回执；不保存业务消息正文或明文邮箱。
// status: running / done / failed（可在 5 分钟后被重抢或按 5/10/20 分钟自动重试）/ dead（重试用尽，不再执行）。
// attempts 等可观测列由迁移 024a 补到存量表上（ALTER TABLE ADD COLUMN），全新库由 sync 直接建出。
const ScheduledRun = sequelize.define('ScheduledRun', {
  key: { type: DataTypes.STRING(160), primaryKey: true },
  status: { type: DataTypes.STRING(16), allowNull: false },
  attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  last_error: { type: DataTypes.TEXT, allowNull: true },
  started_at: { type: DataTypes.DATE, allowNull: true },
  finished_at: { type: DataTypes.DATE, allowNull: true },
  duration_ms: { type: DataTypes.INTEGER, allowNull: true },
}, { tableName: 'scheduled_runs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
const NotificationDelivery = sequelize.define('NotificationDelivery', {
  key: { type: DataTypes.STRING(64), primaryKey: true },
  receiver_hash: { type: DataTypes.STRING(64), allowNull: false },
  category: { type: DataTypes.STRING(32), allowNull: false },
  status: { type: DataTypes.STRING(16), allowNull: false },
  message_id: { type: DataTypes.STRING(255), allowNull: true },
  error_code: { type: DataTypes.STRING(100), allowNull: true },
  // 迁移 026b：节流落库（category=throttle:*）与摘要窗口记账；window_until=窗口截止时刻
  digest_key: { type: DataTypes.STRING(80), allowNull: true },
  window_until: { type: DataTypes.DATE, allowNull: true },
}, { tableName: 'notification_deliveries', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
module.exports = { ScheduledRun, NotificationDelivery };
