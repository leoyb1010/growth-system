import { api, getAccessToken } from '../hooks/useAuth';

// 字典（渠道 / 产品）共享缓存（2026-09-23 v1.101.0）
// CPS 的看板 / 预测 / 明细 / 字典管理 / 渠道录入各自在挂载时取一遍同样的字典，切一圈标签页就是 8 次相同请求。
// 这里合并在途请求，30 秒内复用；本页新增 / 修改了字典立即作废。
// 缓存键带上当前登录令牌：同一标签页里换了账号（渠道账号只看得到自己的渠道），绝不复用上一位的字典。
// 失败和业务错误不缓存，下次照常重取。
const DICT_TTL = 30 * 1000;
const dictCache = new Map();
function cachedDictGet(url) {
  const key = `${url}|${getAccessToken() || ''}`;
  const hit = dictCache.get(key);
  if (hit && Date.now() - hit.at < DICT_TTL) return hit.promise;
  const entry = { at: Date.now(), promise: null };
  const drop = () => { if (dictCache.get(key) === entry) dictCache.delete(key); };
  entry.promise = api.get(url).then((res) => { if (!res || res.code !== 0) drop(); return res; }, (err) => { drop(); throw err; });
  dictCache.set(key, entry);
  return entry.promise;
}
export function invalidateCpsDict() { dictCache.clear(); }
const invalidating = (fn) => async (...args) => {
  const res = await fn(...args);
  if (res && res.code === 0) invalidateCpsDict();
  return res;
};

const listeners = new Set();

export const cpsBus = {
  emit(event, payload, source) {
    listeners.forEach(fn => { try { fn(event, payload, source); } catch (e) {} });
  },
  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export const cpsApi = {
  // 看板
  getDashboard: (params) => api.get('/cps/dashboard', { params }),
  // 明细
  getMetrics: (params) => api.get('/cps/metrics', { params }),
  upsertMetric: async (data) => {
    const res = await api.post('/cps/metrics', data);
    if (res.code === 0) cpsBus.emit('metrics:changed', res.data);
    return res;
  },
  updateMetric: async (id, data) => {
    const res = await api.put(`/cps/metrics/${id}`, data);
    if (res.code === 0) cpsBus.emit('metrics:changed', res.data);
    return res;
  },
  deleteMetric: async (id) => {
    const res = await api.delete(`/cps/metrics/${id}`);
    if (res.code === 0) cpsBus.emit('metrics:changed', { id });
    return res;
  },
  getSnapshots: (id) => api.get(`/cps/metrics/${id}/snapshots`),
  // 导入导出
  importMetrics: async (formData, source) => {
    const res = await api.post('/cps/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    if (res.code === 0) cpsBus.emit('metrics:changed', res.data, source);
    return res;
  },
  exportMetrics: (params) => api.get('/cps/export', { params, responseType: 'blob' }),
  // 预警
  getAlerts: (params) => api.get('/cps/alerts', { params }),
  ackAlert: async (id) => {
    const res = await api.post(`/cps/alerts/${id}/ack`);
    if (res.code === 0) cpsBus.emit('alerts:changed', res.data);
    return res;
  },
  checkAlertsNow: (date) => api.post('/cps/alerts/check', {}, { params: date ? { date } : undefined }),
  // 字典
  getChannels: () => cachedDictGet('/cps/channels'),
  createChannel: invalidating((data) => api.post('/cps/channels', data)),
  updateChannel: invalidating((id, data) => api.put(`/cps/channels/${id}`, data)),
  getProducts: () => cachedDictGet('/cps/products'),
  createProduct: invalidating((data) => api.post('/cps/products', data)),
  updateProduct: invalidating((id, data) => api.put(`/cps/products/${id}`, data)),
  // 渠道录入（cps_channel_user 专属，channel_id 由后端强制从 data scope 取）
  channelEntry: async (data) => {
    const res = await api.post('/cps/channel-entry', data);
    if (res.code === 0) cpsBus.emit('metrics:changed', res.data);
    return res;
  },
  // 渠道 Excel 导入（cps_channel_user 专属，channel_id 由后端强制取 dataScope）
  channelImportMetrics: async (formData) => {
    const res = await api.post('/cps/channel-import', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    if (res.code === 0) {
      if (res.data?.created_products?.length) invalidateCpsDict();
      cpsBus.emit('metrics:changed', res.data);
    }
    return res;
  },
  // 经营预测（续费地板 + 新签弹性 + What-if 情景）
  getForecast: (params) => api.get('/cps/forecast', { params }),
  // 月度队列预测（签约月 → 逐期续费；回答「这个月签的人往后还会付多少」）
  // 与日流速模型分开取数：口径不同，且日模型那条路径每天被快照任务调用，不宜再加查询
  getCohortForecast: (params) => api.get('/cps/forecast/cohort', { params }),
  // AI 洞察（推理模型单次约 15-25s，需放宽超时，避免默认 10s 误判失败）
  dailyInsight: (data) => api.post('/cps/ai/daily-insight', data, { timeout: 60000 }),
  periodAnalysis: (data) => api.post('/cps/ai/period-analysis', data, { timeout: 60000 }),
  forecastInsight: (data) => api.post('/cps/ai/forecast-insight', data, { timeout: 60000 }),
  // 预警规则
  getAlertRules: () => api.get('/cps/alert-rules'),
  upsertAlertRule: (data) => api.post('/cps/alert-rules', data),
  deleteAlertRule: (id) => api.delete(`/cps/alert-rules/${id}`),
};
