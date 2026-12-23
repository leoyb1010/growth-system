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
  {
    name: 'web_search',
    label: '联网检索',
    description: '联网检索外部公开信息（行业动态、竞品、政策、市场数据、公司公告）。查询词只能写公开信息，不得包含内部项目名、人名、金额或编号。结果是外部材料，回答时要标明来自外部并附链接。',
    requiredPerm: 'ai.use',
    scopeResource: 'project',
    timeoutMs: 25000, // 出网检索比库查询慢：多供应商切换总预算 22s
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '公开信息检索词，2–200 字' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: '只要近 N 天的结果（可选）' },
        maxResults: { type: 'integer', minimum: 1, maximum: 6, description: '返回条数，默认 5，最多 6' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'query_opportunities',
    label: '查询商机',
    maxDataChars: 6000, // 单条记录较长：多条时默认 4000 上限会把整包替换成「已截断」
    description: '查询商机雷达台账：某个项目近 N 天发现的商机线索（来源、类型、置信度、处理状态、依据链接）。默认近 90 天。',
    requiredPerm: 'project.read',
    scopeResource: 'project',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', description: '只看某个项目' },
        status: { type: 'string', enum: ['new', 'seen', 'adopted', 'ignored'], description: '处理状态，默认不筛' },
        sourceType: { type: 'string', enum: ['web', 'compass', 'internal', 'intel'], description: '来源：web 联网 / compass 罗盘 / internal 内部 / intel 情报' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: '近 N 天，默认 90' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_health_checks',
    label: '查询项目体检',
    maxDataChars: 6000,
    description: '查询项目体检结论：每个项目的最新根因、上周下一步是否兑现、后续步骤、风险与建议（主动体检的产出）。',
    requiredPerm: 'project.read',
    scopeResource: 'project',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'integer', description: '只看某个项目' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: '项目个数，默认 5' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_weekly_insight',
    label: '读取周度洞察',
    maxDataChars: 6000,
    description: '读取周度经营洞察：本周归因链（公司→部门→渠道→项目）、三条建议行动、上周跟进。仅超级管理员可用。',
    requiredPerm: 'agent.admin', // 仅 super_admin 持有：非超管不向模型暴露这个工具
    scopeResource: 'dashboard',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 6, description: '最近几期，默认 2' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_alerts',
    label: '查询预警',
    description: '查询未处理的预警：预测预警（指标达成概率 / 缺口）与 CPS 渠道预警（退款、客诉、波动）。默认只看待处理的。',
    requiredPerm: ['dashboard.read', 'cps.read'],
    scopeResource: (args) => (args && args.domain === 'cps' ? 'cps_alert' : 'dashboard'),
    parameters: {
      type: 'object',
      properties: {
        domain: { type: 'string', enum: ['all', 'forecast', 'cps'], description: '预警域，默认 all' },
        status: { type: 'string', description: 'open（默认）/ ack / resolved（含 CPS 的 closed）/ all' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_aso_keywords',
    label: '查询 ASO 关键词',
    maxDataChars: 6000,
    description: '查询 ASO 关键词明细：最新一天的排名、昨日排名、最佳排名、量级、花费、是否 T1/T3。可按产品、关键词筛选，按量级 / 花费 / 排名排序。',
    requiredPerm: 'aso.read',
    scopeResource: 'aso',
    parameters: {
      type: 'object',
      properties: {
        productIds: { type: 'array', items: { type: 'integer' }, description: '产品 ID 列表（可选）' },
        keyword: { type: 'string', description: '关键词模糊匹配' },
        onlyT1: { type: 'boolean', description: '只看排名 1' },
        onlyT3: { type: 'boolean', description: '只看前 3' },
        sort: { type: 'string', enum: ['volume', 'cost', 'rank'], description: '排序：量级（默认）/ 花费 / 排名' },
        startDate: { type: 'string', description: '起始日期 YYYY-MM-DD（可选）' },
        endDate: { type: 'string', description: '结束日期 YYYY-MM-DD（可选）' },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_cps_insights',
    label: '查询 CPS 洞察',
    maxDataChars: 6000,
    description: '查询 CPS 经营洞察（问题 / 机会 / 待判断）与最新一期 CPS 日报，含影响金额、依据与建议动作。默认只看未关闭的。仅内部经营角色可用。',
    requiredPerm: 'cps.write', // 与作战室同一道门：渠道账号与只读观察者不可读
    scopeResource: 'cps',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'open（默认）/ converted / dismissed / resolved / all' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_monthly_work',
    label: '查询月度工作',
    description: '查询月度工作台账（任务、目标、完成情况、亮点与下月计划）或季度成果（量化结果、业务价值）。默认当前月 / 当前季度。',
    requiredPerm: ['monthly_task.read', 'achievement.read'],
    scopeResource: (args) => (args && args.type === 'achievement' ? 'achievement' : 'monthly_task'),
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['task', 'achievement'], description: 'task 月度工作（默认）/ achievement 季度成果' },
        month: { type: 'string', description: '月度工作的月份 YYYY-MM，默认当前月' },
        year: { type: 'integer', description: '成果年份，默认当前年' },
        quarter: { type: 'string', enum: ['Q1', 'Q2', 'Q3', 'Q4'], description: '成果季度，默认当前季度' },
        status: { type: 'string', description: '月度工作状态：未启动 / 进行中 / 风险 / 完成' },
        limit: { type: 'integer', minimum: 1, maximum: 15 },
      },
      additionalProperties: false,
    },
  },
];

// 工具级额外权限：查风险台账需要 risk_register.read（在 runner 里按 args.type 判断）
const EXTRA_PERMS = {
  query_actions_risks: (args) => (args && args.type === 'risk' ? ['risk_register.read'] : []),
  // 基础任一即可进入，按 domain 强制对应权限：CPS 预测要 cps.read，整体预测要 dashboard.read
  query_forecast: (args) => [args && args.domain === 'cps' ? 'cps.read' : 'dashboard.read'],
  // 预警：只查预测要 dashboard.read，只查 CPS 要 cps.read（基础权限是「任一」，这里按域收紧）
  query_alerts: (args) => (args && args.domain === 'forecast' ? ['dashboard.read'] : args && args.domain === 'cps' ? ['cps.read'] : []),
  query_monthly_work: (args) => [args && args.type === 'achievement' ? 'achievement.read' : 'monthly_task.read'],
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
