/**
 * AI 工具注册表
 * ------------------------------------------------------------------
 * 每个工具声明：名称、中文标签（SSE 进度条显示）、说明、JSON Schema、所需权限、数据范围资源类型。
 * OpenAI tools 格式由 listOpenAiTools() 生成；handler 由 toolRunner 调用。
 */
const { HANDLERS } = require('./builtinTools');

const TOOL_DEFS = [
  {
    name: 'get_kpi_overview',
    label: '查询 KPI',
    description: '查询指定年份与季度的 KPI 指标（目标、实际、完成率、时间进度）。可按指标名模糊过滤，默认当前季度。',
    requiredPerm: 'kpi.read',
    scopeResource: 'kpi',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer', description: '年份，如 2026' },
        quarter: { type: 'string', enum: ['Q1', 'Q2', 'Q3', 'Q4'], description: '季度' },
        indicator: { type: 'string', description: '指标名称关键词，如 GMV、净利润' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_projects',
    label: '检索项目',
    description: '按年份/季度/状态/负责人/关键词检索项目台账，可按风险筛选（风险或阻塞中、3 天以上未更新）。',
    requiredPerm: 'project.read',
    scopeResource: 'project',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer' },
        quarter: { type: 'string', enum: ['Q1', 'Q2', 'Q3', 'Q4'] },
        status: { type: 'string', enum: ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'], description: '项目状态' },
        keyword: { type: 'string', description: '项目名称关键词' },
        owner: { type: 'string', description: '负责人姓名关键词' },
        riskOnly: { type: 'boolean', description: '只看风险项目' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_project_detail',
    label: '查看项目详情',
    description: '按项目 ID 获取项目详情与最近的更新日志。',
    requiredPerm: 'project.read',
    scopeResource: 'project',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', description: '项目 ID' },
        logLimit: { type: 'integer', minimum: 1, maximum: 15, description: '更新日志条数，默认 8' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'query_cps_metrics',
    label: '查询 CPS 数据',
    description: '查询 CPS 连包投流看板：区间实收、新签、续费、有效单、退款率、日环比、Top 渠道、预警数。',
    requiredPerm: 'cps.read',
    scopeResource: 'cps',
    parameters: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: '开始日期 YYYY-MM-DD' },
        endDate: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        channelIds: { type: 'array', items: { type: 'integer' }, description: '渠道 ID 列表（可选）' },
        productIds: { type: 'array', items: { type: 'integer' }, description: '产品 ID 列表（可选）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_aso_metrics',
    label: '查询 ASO 数据',
    description: '查询 ASO 看板：到榜率（T1/T3）、优化词数、量级与花费、关键词变化（新上/掉榜）。',
    requiredPerm: 'aso.read',
    scopeResource: 'aso',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '单日 YYYY-MM-DD（与前一天对比）' },
        startDate: { type: 'string', description: '区间开始 YYYY-MM-DD' },
        endDate: { type: 'string', description: '区间结束 YYYY-MM-DD' },
        productIds: { type: 'array', items: { type: 'integer' } },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_forecast',
    label: '查询经营预测',
    description: '查询经营预测（整体 KPI 预测，或 CPS 预测区间与情景）。',
    requiredPerm: ['dashboard.read', 'cps.read'],
    scopeResource: 'dashboard',
    parameters: {
      type: 'object',
      properties: {
        domain: { type: 'string', enum: ['overall', 'cps'], description: '预测域：overall 整体经营 / cps CPS' },
        scenario: { type: 'string', enum: ['optimistic', 'neutral', 'pessimistic'] },
        year: { type: 'integer' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_weekly_report',
    label: '读取周报',
    description: '读取最新或指定 ID 的周报要点（本周结论、关键变化、下周重点）。',
    requiredPerm: 'weekly_report.read',
    scopeResource: 'weekly_report',
    parameters: {
      type: 'object',
      properties: {
        reportId: { type: 'integer', description: '周报 ID（不传则取最新）' },
        latest: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_actions_risks',
    label: '查询行动项与风险',
    description: '查询行动项（action）或风险台账（risk），可按状态、项目过滤。',
    requiredPerm: 'action_item.read',
    // 形态 B：action_item 与 risk_register 的部门范围不同（后者还要按部门项目集合收窄）
    scopeResource: (args) => (args && args.type === 'risk' ? 'risk_register' : 'action_item'),
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['action', 'risk'], description: 'action=行动项，risk=风险台账' },
        status: { type: 'string', description: '行动项状态：pending/in_progress/done/cancelled；风险状态：open/monitoring/mitigated/closed' },
        projectId: { type: 'integer', description: '项目 ID（风险台账可用）' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      required: ['type'],
      additionalProperties: false,
    },
  },
];

// 工具级额外权限：查风险台账需要 risk_register.read（在 runner 里按 args.type 判断）
const EXTRA_PERMS = {
  query_actions_risks: (args) => (args && args.type === 'risk' ? ['risk_register.read'] : []),
  // 基础任一即可进入，按 domain 强制对应权限：CPS 预测要 cps.read，整体预测要 dashboard.read
  query_forecast: (args) => [args && args.domain === 'cps' ? 'cps.read' : 'dashboard.read'],
};

const BY_NAME = new Map(TOOL_DEFS.map((d) => [d.name, d]));

function listToolDefs() { return TOOL_DEFS; }
function getTool(name) { return BY_NAME.get(name) || null; }
function getHandler(name) { return HANDLERS[name] || null; }

function listOpenAiTools() {
  return TOOL_DEFS.map((d) => ({
    type: 'function',
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}

module.exports = { listToolDefs, getTool, getHandler, listOpenAiTools, EXTRA_PERMS };
