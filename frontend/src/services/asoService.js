import { api } from '../hooks/useAuth';

const listeners = new Set();

export const asoBus = {
  emit(event, payload) {
    listeners.forEach(fn => { try { fn(event, payload); } catch (e) {} });
  },
  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export const asoApi = {
  // 看板
  getDashboard: (params, signal) => api.get('/aso/dashboard', { params, signal }),
  // 日报明细
  getDailyMetrics: (params) => api.get('/aso/daily-metrics', { params }),
  upsertDailyMetric: async (data) => {
    const res = await api.post('/aso/daily-metrics', data);
    if (res.code === 0) asoBus.emit('daily-metrics:changed', res.data);
    return res;
  },
  updateDailyMetric: async (id, data) => {
    const res = await api.put(`/aso/daily-metrics/${id}`, data);
    if (res.code === 0) asoBus.emit('daily-metrics:changed', res.data);
    return res;
  },
  deleteDailyMetric: async (id) => {
    const res = await api.delete(`/aso/daily-metrics/${id}`);
    if (res.code === 0) asoBus.emit('daily-metrics:changed', { id });
    return res;
  },
  getSnapshots: (id) => api.get(`/aso/daily-metrics/${id}/snapshots`),
  // 批量删除日报明细（2026-09-02 需求：明细页支持多选后批量删）
  batchDeleteDailyMetrics: async (ids) => {
    const res = await api.post('/aso/daily-metrics/batch-delete', { ids });
    if (res.code === 0) asoBus.emit('daily-metrics:changed', { ids });
    return res;
  },
  // 关键词优化分析：选产品 + 选对比日期区间 → 关键词排名/变动/指数/流行度
  getKeywordAnalysis: (params) => api.get('/aso/analysis/keywords', { params }),
  // 单个关键词在区间内的排名历史（按天），供折线图
  getKeywordRankHistory: (params) => api.get('/aso/analysis/keyword-history', { params }),
  // 关键词覆盖分析：选产品 + 区间 → 覆盖变动明细 + 覆盖趋势
  getCoverageAnalysis: (params) => api.get('/aso/analysis/coverage', { params }),
  // 导入导出
  previewDailyMetricsImport: (formData) => api.post('/aso/import/daily-metrics/preview', formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
  importDailyMetrics: async (formData) => {
    const res = await api.post('/aso/import/daily-metrics', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    if (res.code === 0) {
      asoBus.emit('daily-metrics:changed', res.data);
      asoBus.emit('products:changed', res.data);
    }
    return res;
  },
  exportDailyMetrics: (params) => api.get('/aso/export/daily-metrics', { params, responseType: 'blob' }),
  importKeywords: async (formData) => {
    const res = await api.post('/aso/admin/keywords/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    if (res.code === 0) asoBus.emit('products:changed', res.data);
    return res;
  },
  importBaselineMetrics: async (formData) => {
    const res = await api.post('/aso/baseline-metrics/import', formData, { headers: { 'Content-Type': 'multipart/form-data' } });
    if (res.code === 0) asoBus.emit('products:changed', res.data);
    return res;
  },
  // 产品字典
  getProducts: () => api.get('/aso/products'),
  createProduct: async (data) => {
    const res = await api.post('/aso/products', data);
    if (res.code === 0) asoBus.emit('products:changed', res.data);
    return res;
  },
  updateProduct: async (id, data) => {
    const res = await api.put(`/aso/products/${id}`, data);
    if (res.code === 0) asoBus.emit('products:changed', res.data);
    return res;
  },
  // 关键词字典
  getKeywords: (params) => api.get('/aso/keywords', { params }),
  createKeyword: (data) => api.post('/aso/keywords', data),
  updateKeyword: (id, data) => api.put(`/aso/keywords/${id}`, data),
  // 计划
  getCampaigns: (params) => api.get('/aso/campaigns', { params }),
  createCampaign: (data) => api.post('/aso/campaigns', data),
  updateCampaign: (id, data) => api.put(`/aso/campaigns/${id}`, data),
  deleteCampaign: (id) => api.delete(`/aso/campaigns/${id}`),
  // 模板下载
  downloadDailyTemplate: () => api.get('/aso/template/daily-import', { responseType: 'blob' }),
  // 元数据版本
  getMetadataVersions: (params) => api.get('/aso/metadata-versions', { params }),
  createMetadataVersion: (data) => api.post('/aso/metadata-versions', data),
  updateMetadataVersion: (id, data) => api.put(`/aso/metadata-versions/${id}`, data),
  // AI 洞察（推理模型单次约 15-25s，需放宽超时，避免默认 10s 误判失败）
  dailyInsight: (data) => api.post('/aso/ai/daily-insight', data, { timeout: 60000 }),
  // 产品基础指标
  getBaselineMetrics: (params) => api.get('/aso/baseline-metrics', { params }),
  upsertBaselineMetric: (data) => api.post('/aso/baseline-metrics', data),
};
