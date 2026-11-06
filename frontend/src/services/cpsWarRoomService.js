import { api } from '../hooks/useAuth';

// CPS 活系统一期 · 今日作战室（2026-11-06）
// 与 cpsService 分开放：作战室是可整体摘掉的增量模块，删掉这个文件 + CpsWarRoomTab 不影响其它页签。
export const warRoomApi = {
  get: (params) => api.get('/cps/war-room', { params }),
  scenario: (params) => api.get('/cps/war-room/scenario', { params }),
  updateInsight: (id, data) => api.patch(`/cps/war-room/insights/${id}`, data),
  convertInsight: (id, data) => api.post(`/cps/war-room/insights/${id}/convert`, data),
  listActions: (params) => api.get('/cps/war-room/actions', { params }),
  createAction: (data) => api.post('/cps/war-room/actions', data),
  updateAction: (id, data) => api.put(`/cps/war-room/actions/${id}`, data),
  // 解析要过 LLM（单次 10–30s）与可能的网页抓取，放宽超时
  parseFeed: (data) => api.post('/cps/war-room/feed/parse', data, { timeout: 60000 }),
  confirmFeed: (draft) => api.post('/cps/war-room/feed/confirm', { draft }),
  runNow: (date) => api.post('/cps/war-room/run', date ? { date } : {}, { timeout: 180000 }),
  meta: () => api.get('/cps/research/meta'),
};

export default warRoomApi;
