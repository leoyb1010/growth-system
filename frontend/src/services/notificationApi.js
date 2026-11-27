import { api } from '../hooks/useAuth';

/**
 * 站内通知 API（2026-10 通知改造 §5.1）
 * 列表项字段：reason / critical / snoozed_until / archived_at / digest_count 与 iOS 同一契约。
 */
export const notificationApi = {
  list: (params) => api.get('/notifications', { params }),
  unreadCount: () => api.get('/notifications/unread-count'),
  markRead: (id) => api.post(`/notifications/${id}/read`),
  readAll: () => api.post('/notifications/read-all'),
  readByType: (type) => api.post('/notifications/read-all', { type }),
  feedback: (id, kind) => api.post(`/notifications/${id}/feedback`, { kind }),
  /** body: { minutes } 或 { until: ISO }，上限 7 天 */
  snooze: (id, body) => api.post(`/notifications/${id}/snooze`, body),
  archive: (id) => api.post(`/notifications/${id}/archive`),
  unarchive: (id) => api.post(`/notifications/${id}/unarchive`),
  /** 管理员：各类型阅读率 / 反馈 / 连续低阅读率建议名单 */
  effectiveness: (days = 30) => api.get('/notifications/effectiveness', { params: { days } }),
  getPreference: () => api.get('/me/notification-preference'),
  updatePreference: (values) => api.put('/me/notification-preference', values),
};

/** 「明天 9:00」（本地时区，即业务时区）；跨不过 7 天上限 */
export function tomorrowNineISO(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  return d.toISOString();
}

export default notificationApi;
