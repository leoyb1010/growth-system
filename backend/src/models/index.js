/**
 * TODO: 此文件包含了所有模型定义（Department, User, Kpi, Project, Performance,
 * MonthlyTask, Achievement, WeeklyReport, AuditLog, QuarterArchive, ProjectUpdateLog,
 * ActionItem, RiskRegister, AiCallLog, AiResultCache, RefreshToken, CpsChannel,
 * CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot, CpsUploadLog, CpsAlertRule,
 * CpsAlertEvent, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoCampaign,
 * AsoCampaignKeyword, AsoCampaignDailyPlan, AsoProductBaselineMetric,
 * AsoMetadataVersion, AsoSnapshot, AsoImportLog）。
 * 建议在后续重构中拆分为独立的模型文件（如 models/User.js, models/Project.js）
 * 以提高可维护性和降低单文件认知负担。
 */
const sequelize = require('../../config/database');
const { DataTypes } = require('sequelize');

// 部门表
const Department = sequelize.define('Department', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  name: { type: DataTypes.STRING(50), allowNull: false, unique: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' }, // active / deleted
  type: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'team' }, // team / manager
  // 部门负责人（迁移 023）：显式配置，与账号角色解耦（负责人可以是管理员角色）
  manager_user_id: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'departments',
  timestamps: false
});

// 用户表
const User = sequelize.define('User', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  username: { type: DataTypes.STRING(50), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(50), allowNull: false },
  role: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'dept_staff' },
  dept_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: Department, key: 'id' } },
  password_hash: { type: DataTypes.STRING(255), allowNull: false },
  // V4 新增字段
  email: { type: DataTypes.STRING(100), allowNull: true },
  mobile: { type: DataTypes.STRING(20), allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' }, // active / disabled / pending
  must_change_password: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  last_login_at: { type: DataTypes.DATE, allowNull: true },
  last_login_ip: { type: DataTypes.STRING(50), allowNull: true },
  data_scope_type: { type: DataTypes.STRING(20), allowNull: true }, // all / department / self / custom
  data_scope_value: { type: DataTypes.TEXT, allowNull: true }, // JSON for custom
  // V6 安全字段
  token_version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  cps_channel_id: { type: DataTypes.INTEGER, allowNull: true },
  cps_role: { type: DataTypes.STRING(20), allowNull: true },
  cps_import_create_product: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  aso_role: { type: DataTypes.STRING(20), allowNull: true },
  // CPS 产品级白名单：JSON 数组字符串如 "[20,21,23]"。为空 = 不额外限制(渠道内全部产品)
  cps_product_ids: { type: DataTypes.TEXT, allowNull: true },
  // token版本号，修改后强制重登录
}, {
  tableName: 'users',
  timestamps: false,
  paranoid: false // users 表无 deleted_at 列：不做软删，账号「删除」实为通过 status 字段禁用(status='disabled'/'active')
});

// A表：核心指标
const Kpi = sequelize.define('Kpi', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Department, key: 'id' } },
  quarter: { type: DataTypes.ENUM('Q1', 'Q2', 'Q3', 'Q4'), allowNull: false },
  year: { type: DataTypes.INTEGER, allowNull: false, defaultValue: () => new Date().getFullYear() }, // 2026-09-11 审计：原写死 2026，跨年后漏传 year 的行会落进旧年份、在所有按 (year, quarter) 过滤的视图里消失
  indicator_name: { type: DataTypes.STRING(100), allowNull: false }, // GMV / 净利润
  target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  unit: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '万元' },
  // 生产库存在该列(REFERENCES users)但当前无业务逻辑使用，历史行全 NULL；此处声明以对齐 schema，暂不启用。
  owner_user_id: { type: DataTypes.INTEGER, allowNull: true }
}, {
  tableName: 'kpis',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  paranoid: true,
  deletedAt: 'deleted_at'
});

// B表：重点工作追踪
const Project = sequelize.define('Project', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Department, key: 'id' } },
  type: { type: DataTypes.STRING(50), allowNull: false }, // 项目类型
  name: { type: DataTypes.STRING(200), allowNull: false }, // 项目名称
  management_mode: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'continuous', validate: { isIn: [['continuous', 'delivery']] } },
  owner_name: { type: DataTypes.STRING(50), allowNull: false }, // 负责人（展示用，过渡期保留）
  owner_user_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } }, // V4: 稳定用户主键
  goal: { type: DataTypes.TEXT, allowNull: true }, // 工作目标
  weekly_progress: { type: DataTypes.TEXT, allowNull: true }, // 本周进展
  progress_pct: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }, // 进度%
  status: { type: DataTypes.ENUM('未启动', '进行中', '合作中', '阻塞中', '风险', '完成'), allowNull: false, defaultValue: '未启动' },
  risk_desc: { type: DataTypes.TEXT, allowNull: true }, // 风险与问题
  next_week_focus: { type: DataTypes.TEXT, allowNull: true }, // 下周重点工作
  due_date: { type: DataTypes.DATEONLY, allowNull: true }, // 预计完成时间
  quarter: { type: DataTypes.ENUM('Q1', 'Q2', 'Q3', 'Q4'), allowNull: false },
  year: { type: DataTypes.INTEGER, allowNull: false, defaultValue: () => new Date().getFullYear() }, // 2026-09-11 审计：原写死 2026，跨年后漏传 year 的行会落进旧年份、在所有按 (year, quarter) 过滤的视图里消失
  creator_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } }, // 创建人
  updater_id: { type: DataTypes.INTEGER, allowNull: true }, // 最后更新人
  // V4 闭环字段
  priority: { type: DataTypes.ENUM('高', '中', '低'), allowNull: false, defaultValue: '中' },
  next_action: { type: DataTypes.TEXT, allowNull: true }, // 下一步动作
  action_owner_user_id: { type: DataTypes.INTEGER, allowNull: true }, // 动作负责人
  action_due_date: { type: DataTypes.DATEONLY, allowNull: true }, // 动作截止日
  decision_needed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, // 是否需决策
  decision_owner_user_id: { type: DataTypes.INTEGER, allowNull: true }, // 决策负责人
  closed_at: { type: DataTypes.DATE, allowNull: true }, // 关闭时间
  closed_by: { type: DataTypes.INTEGER, allowNull: true }, // 关闭人
  block_reason: { type: DataTypes.TEXT, allowNull: true }, // 阻塞原因
  member_user_ids: { type: DataTypes.TEXT, allowNull: true }, // 协作人（迁移 023），紧凑 JSON 数组串，见 utils/projectMembers
}, {
  tableName: 'projects',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  paranoid: true,
  deletedAt: 'deleted_at'
});

// 持续运营项目的周期目标：与项目生命周期分开，每季独立留档。
const ProjectCycleGoal = sequelize.define('ProjectCycleGoal', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  project_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Project, key: 'id' } },
  year: { type: DataTypes.INTEGER, allowNull: false },
  quarter: { type: DataTypes.STRING(2), allowNull: false },
  metric_name: { type: DataTypes.STRING(200), allowNull: false },
  target_value: { type: DataTypes.DECIMAL(15, 2), allowNull: false },
  actual_value: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  unit: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '' },
  checkpoint_value: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
  checkpoint_date: { type: DataTypes.DATEONLY, allowNull: true },
}, { tableName: 'project_cycle_goals', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['project_id', 'year', 'quarter'], name: 'project_cycle_goals_project_period' }] });

// C表：业务线业绩追踪
const Performance = sequelize.define('Performance', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Department, key: 'id' } },
  business_type: { type: DataTypes.STRING(100), allowNull: false }, // 业务类型
  indicator: { type: DataTypes.STRING(100), allowNull: false }, // 指标
  unit: { type: DataTypes.STRING(20), allowNull: false, defaultValue: '万元' },
  q1_target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q1_actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q2_target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q2_actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q3_target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q3_actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q4_target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  q4_actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  // 累计完成和目标由后端计算
  total_target: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  total_actual: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  gap: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  warning_status: { type: DataTypes.ENUM('正常', '预警', '严重'), allowNull: false, defaultValue: '正常' }
}, {
  tableName: 'performances',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  paranoid: true,
  deletedAt: 'deleted_at'
});

// D表：月度重点工作
const MonthlyTask = sequelize.define('MonthlyTask', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Department, key: 'id' } },
  project_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: Project, key: 'id' } }, // 关联项目（可空）
  month: { type: DataTypes.STRING(10), allowNull: false }, // 格式：2026-04
  owner_name: { type: DataTypes.STRING(50), allowNull: false },
  category: { type: DataTypes.STRING(50), allowNull: false }, // 工作类别
  task: { type: DataTypes.TEXT, allowNull: false }, // 工作事项
  goal: { type: DataTypes.TEXT, allowNull: true }, // 工作目标
  actual_result: { type: DataTypes.TEXT, allowNull: true }, // 实际完成情况
  output: { type: DataTypes.TEXT, allowNull: true }, // 成果/产出
  completion_rate: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }, // 完成度
  status: { type: DataTypes.ENUM('未启动', '进行中', '风险', '完成'), allowNull: false, defaultValue: '未启动' },
  highlights: { type: DataTypes.TEXT, allowNull: true }, // 亮点与问题
  next_month_plan: { type: DataTypes.TEXT, allowNull: true }, // 下月跟进
  quarter: { type: DataTypes.ENUM('Q1', 'Q2', 'Q3', 'Q4'), allowNull: false },
  year: { type: DataTypes.INTEGER, allowNull: true }, // 跨年过滤用；历史行由迁移从 month 前4位回填，新行由 beforeValidate 从 month 派生
  creator_id: { type: DataTypes.INTEGER, allowNull: true },
  updater_id: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'monthly_tasks',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  paranoid: true,
  deletedAt: 'deleted_at',
  hooks: {
    // year 始终以 month(形如 2026-04)为准派生，保证与 month 一致(month 为必填)。
    // 必须做合理性校验：month 传成 8 时 parseInt('8') = 8 也是有限数，
    // 会把 year 静默写成 8，这行数据之后按季度查就再也查不出来了。
    beforeValidate: (row) => {
      const y = row.month ? parseInt(String(row.month).slice(0, 4), 10) : NaN;
      if (Number.isFinite(y) && y >= 2000 && y <= 2199) row.year = y;
      else if (row.year === undefined || row.year === null) row.year = new Date().getFullYear();
    },
  },
});

// E表：季度成果沉淀
const Achievement = sequelize.define('Achievement', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Department, key: 'id' } },
  project_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: Project, key: 'id' } }, // 关联项目（可空）
  quarter: { type: DataTypes.ENUM('Q1', 'Q2', 'Q3', 'Q4'), allowNull: false },
  year: { type: DataTypes.INTEGER, allowNull: true }, // 跨年过滤用；历史行由迁移从 completed_at/created_at 回填，新行由 beforeValidate 设置
  owner_name: { type: DataTypes.STRING(50), allowNull: false },
  achievement_type: { type: DataTypes.STRING(50), allowNull: false }, // 成果类型
  project_name: { type: DataTypes.STRING(200), allowNull: false }, // 项目/工作名称
  description: { type: DataTypes.TEXT, allowNull: true }, // 成果描述
  quantified_result: { type: DataTypes.TEXT, allowNull: true }, // 量化结果
  business_value: { type: DataTypes.TEXT, allowNull: true }, // 业务价值
  reusable_content: { type: DataTypes.TEXT, allowNull: true }, // 沉淀/可复用内容
  include_next_quarter: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, // 纳入下季计划
  archive_owner: { type: DataTypes.STRING(50), allowNull: true }, // 沉淀负责人
  completed_at: { type: DataTypes.DATEONLY, allowNull: true }, // 完成时间
  priority: { type: DataTypes.ENUM('高', '中', '低'), allowNull: false, defaultValue: '中' },
  achievement_status: { type: DataTypes.ENUM('草稿', '已确认'), allowNull: false, defaultValue: '已确认' }, // 成果状态：草稿=自动生成待补充，已确认=人工确认
  creator_id: { type: DataTypes.INTEGER, allowNull: true },
  updater_id: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'achievements',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  paranoid: true,
  deletedAt: 'deleted_at',
  hooks: {
    // 保证 year 始终有值：优先 completed_at 的年份，否则当前年。
    beforeValidate: (row) => {
      if (row.year === undefined || row.year === null) {
        const src = row.completed_at ? new Date(row.completed_at) : null;
        row.year = (src && !Number.isNaN(src.getTime())) ? src.getFullYear() : new Date().getFullYear();
      }
    },
  },
});

// 周报表
const WeeklyReport = sequelize.define('WeeklyReport', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  week_start: { type: DataTypes.DATEONLY, allowNull: false },
  week_end: { type: DataTypes.DATEONLY, allowNull: false },
  content_json: { type: DataTypes.JSONB, allowNull: false },
  html_content: { type: DataTypes.TEXT, allowNull: true },
  png_url: { type: DataTypes.STRING(500), allowNull: true },
  pdf_url: { type: DataTypes.STRING(500), allowNull: true },
  generated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}, {
  tableName: 'weekly_reports',
  timestamps: false
});

// 周报附件/插图表
// 设计：图片字节以 base64 存 data_base64（TEXT），随 sqlite 一起被 backup.sh 备份，
// 无需额外的文件级备份，也天然受数据范围隔离。适合周报这种低频、单图体积可控的场景。
// 通过 (report_id, project_id) 关联到「某份周报里的某个项目」，section 区分用途。
const ReportAsset = sequelize.define('ReportAsset', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  report_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: WeeklyReport, key: 'id' } },
  project_id: { type: DataTypes.INTEGER, allowNull: true }, // 关联到周报内某项目（按 project.id）；为空表示整报级附图
  section: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'project' }, // project / cover / risk / achievement
  filename: { type: DataTypes.STRING(255), allowNull: true }, // 原始文件名（展示用）
  mime_type: { type: DataTypes.STRING(60), allowNull: false, defaultValue: 'image/png' },
  byte_size: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  width: { type: DataTypes.INTEGER, allowNull: true },
  height: { type: DataTypes.INTEGER, allowNull: true },
  caption: { type: DataTypes.STRING(200), allowNull: true }, // 图注
  sort_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  include_in_export: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, // 是否进导出（PNG/docx）
  data_base64: { type: DataTypes.TEXT, allowNull: false }, // 图片内容（base64，不含 data: 前缀）
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  dept_id: { type: DataTypes.INTEGER, allowNull: true }, // 冗余存上传者部门，便于数据范围过滤
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}, {
  tableName: 'report_assets',
  timestamps: false,
  indexes: [
    { fields: ['report_id'] },
    { fields: ['report_id', 'project_id'] }
  ]
});

// 审计日志表
const AuditLog = sequelize.define('AuditLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  table_name: { type: DataTypes.STRING(50), allowNull: false },
  record_id: { type: DataTypes.INTEGER, allowNull: false },
  action: { type: DataTypes.ENUM('create', 'update', 'delete'), allowNull: false },
  operator_id: { type: DataTypes.INTEGER, allowNull: false },
  operator_name: { type: DataTypes.STRING(50), allowNull: false },
  changed_fields: { type: DataTypes.JSONB, allowNull: true },
  old_values: { type: DataTypes.JSONB, allowNull: true },
  new_values: { type: DataTypes.JSONB, allowNull: true },
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
}, {
  tableName: 'audit_logs',
  timestamps: false
});

// 季度归档表
const QuarterArchive = sequelize.define('QuarterArchive', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  module: { type: DataTypes.ENUM('kpis', 'projects', 'performances', 'monthly_tasks', 'achievements'), allowNull: false },
  quarter: { type: DataTypes.ENUM('Q1', 'Q2', 'Q3', 'Q4'), allowNull: false },
  year: { type: DataTypes.INTEGER, allowNull: false, defaultValue: () => new Date().getFullYear() }, // 2026-09-11 审计：原写死 2026，跨年后漏传 year 的行会落进旧年份、在所有按 (year, quarter) 过滤的视图里消失
  archived_by: { type: DataTypes.INTEGER, allowNull: false },
  archived_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  note: { type: DataTypes.TEXT, allowNull: true }
}, {
  tableName: 'quarter_archives',
  timestamps: false
});

// F表：项目更新日志（每日内容更新，非操作审计）
const ProjectUpdateLog = sequelize.define('ProjectUpdateLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  project_id: { type: DataTypes.INTEGER, allowNull: false },
  update_date: { type: DataTypes.DATEONLY, allowNull: false }, // 更新日期
  progress_content: { type: DataTypes.TEXT, allowNull: true }, // 本次进展
  status: { type: DataTypes.STRING(20), allowNull: true }, // 更新时状态
  progress_pct: { type: DataTypes.INTEGER, allowNull: true }, // 更新时进度
  management_mode: { type: DataTypes.STRING(20), allowNull: true },
  cycle_goal_snapshot: { type: DataTypes.TEXT, allowNull: true }, // 新口径快照；旧日志不回填、不重写
  risk_desc: { type: DataTypes.TEXT, allowNull: true }, // 风险说明
  next_action: { type: DataTypes.TEXT, allowNull: true }, // 下一步动作
  created_by: { type: DataTypes.INTEGER, allowNull: true }, // 更新人
  created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  tableName: 'project_update_logs',
  timestamps: false
});

// Agent 身份绑定表（外部 Agent 用户 -> 系统用户）
const AgentIdentity = sequelize.define('AgentIdentity', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  provider: { type: DataTypes.STRING(50), allowNull: false },
  external_user_id: { type: DataTypes.STRING(100), allowNull: false },
  external_username: { type: DataTypes.STRING(100), allowNull: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  bind_token_hash: { type: DataTypes.STRING(128), allowNull: true },
  agent_token_hash: { type: DataTypes.STRING(128), allowNull: true },
  last_used_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'agent_identities',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  indexes: [
    { unique: true, fields: ['provider', 'external_user_id'] },
    { fields: ['user_id'] }
  ]
});

// Agent 输入请求日志
const AgentRequest = sequelize.define('AgentRequest', {
  access_fingerprint: { type: DataTypes.STRING(80), allowNull: true },
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  provider: { type: DataTypes.STRING(50), allowNull: false },
  external_user_id: { type: DataTypes.STRING(100), allowNull: true },
  external_username: { type: DataTypes.STRING(100), allowNull: true },
  message_id: { type: DataTypes.STRING(100), allowNull: true },
  user_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } },
  raw_text: { type: DataTypes.TEXT, allowNull: false },
  parsed_intent: { type: DataTypes.STRING(50), allowNull: true },
  parsed_payload: { type: DataTypes.JSONB, allowNull: true },
  match_result: { type: DataTypes.JSONB, allowNull: true },
  status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'received' },
  error_message: { type: DataTypes.TEXT, allowNull: true },
  ip: { type: DataTypes.STRING(80), allowNull: true },
  user_agent: { type: DataTypes.STRING(500), allowNull: true },
}, {
  tableName: 'agent_requests',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  indexes: [
    { fields: ['user_id'] },
    { fields: ['status'] },
    { fields: ['provider', 'external_user_id'] }
  ]
});

// Agent 操作草稿（确认后才执行）
const AgentOperationDraft = sequelize.define('AgentOperationDraft', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  request_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: AgentRequest, key: 'id' } },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  operation_type: { type: DataTypes.STRING(50), allowNull: false },
  target_type: { type: DataTypes.STRING(50), allowNull: true },
  target_id: { type: DataTypes.INTEGER, allowNull: true },
  payload: { type: DataTypes.JSONB, allowNull: false },
  preview_text: { type: DataTypes.TEXT, allowNull: false },
  confirm_code: { type: DataTypes.STRING(20), allowNull: false },
  status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'pending' },
  expires_at: { type: DataTypes.DATE, allowNull: false },
  executed_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'agent_operation_drafts',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  indexes: [
    { fields: ['request_id'] },
    { fields: ['user_id'] },
    { fields: ['status'] }
  ]
});

// Agent 执行影响记录（用于服务器端撤销）
const AgentOperationEffect = sequelize.define('AgentOperationEffect', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  draft_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: AgentOperationDraft, key: 'id' } },
  table_name: { type: DataTypes.STRING(50), allowNull: false },
  record_id: { type: DataTypes.INTEGER, allowNull: false },
  action: { type: DataTypes.STRING(20), allowNull: false },
  old_values: { type: DataTypes.JSONB, allowNull: true },
  new_values: { type: DataTypes.JSONB, allowNull: true },
  reverted_at: { type: DataTypes.DATE, allowNull: true },
  reverted_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'agent_operation_effects',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  indexes: [
    { fields: ['draft_id'] },
    { fields: ['table_name', 'record_id'] }
  ]
});

// 建立关联关系
Department.hasMany(User, { foreignKey: 'dept_id' });
User.belongsTo(Department, { foreignKey: 'dept_id' });

Department.hasMany(Kpi, { foreignKey: 'dept_id' });
Kpi.belongsTo(Department, { foreignKey: 'dept_id' });

Department.hasMany(Project, { foreignKey: 'dept_id' });
Project.belongsTo(Department, { foreignKey: 'dept_id' });

Department.hasMany(Performance, { foreignKey: 'dept_id' });
Performance.belongsTo(Department, { foreignKey: 'dept_id' });

Department.hasMany(MonthlyTask, { foreignKey: 'dept_id' });
MonthlyTask.belongsTo(Department, { foreignKey: 'dept_id' });

Department.hasMany(Achievement, { foreignKey: 'dept_id' });
Achievement.belongsTo(Department, { foreignKey: 'dept_id' });

// 项目关联：更新日志、月度任务、季度成果
Project.hasMany(ProjectUpdateLog, { foreignKey: 'project_id', as: 'UpdateLogs' });
ProjectUpdateLog.belongsTo(Project, { foreignKey: 'project_id' });

Project.hasMany(MonthlyTask, { foreignKey: 'project_id', as: 'MonthlyTasks' });
MonthlyTask.belongsTo(Project, { foreignKey: 'project_id' });

Project.hasMany(Achievement, { foreignKey: 'project_id', as: 'Achievements' });
Achievement.belongsTo(Project, { foreignKey: 'project_id' });

// 说明（#48）：核心业务外键（dept_id / project_id 及 CPS/ASO 各链路）均已建立 association，供 include 使用。
// 而「所有权/审计」类逻辑外键（creator_id / updater_id / owner_user_id / action_owner_user_id / operator_id
// / refresh_tokens.user_id 等，多数指向 users）刻意不建 Sequelize association：它们从不参与 include，
// 且同一模型多个指向 User 的外键需各自起别名，容易与现有查询产生别名冲突。完整性由应用层保证
// （departmentController 删除前 User.count、projectController 级联软删等），当前孤儿扫描为 0。

// 行动项表
const ActionItem = sequelize.define('ActionItem', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  title: { type: DataTypes.STRING(200), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  owner_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } },
  priority: { type: DataTypes.ENUM('low', 'medium', 'high', 'urgent'), allowNull: false, defaultValue: 'medium' },
  status: { type: DataTypes.ENUM('pending', 'in_progress', 'done', 'cancelled'), allowNull: false, defaultValue: 'pending' },
  due_date: { type: DataTypes.DATEONLY, allowNull: true },
  source_type: { type: DataTypes.STRING(50), allowNull: true }, // ai_risk / ai_kpi / weekly_report / project / manual
  source_id: { type: DataTypes.INTEGER, allowNull: true },
  created_by_ai: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  confirmed_by_user: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  updated_by: { type: DataTypes.INTEGER, allowNull: true },
  completed_at: { type: DataTypes.DATE, allowNull: true }
}, {
  tableName: 'action_items',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  deletedAt: 'deleted_at',
  paranoid: true
});

// 风险台账表
const RiskRegister = sequelize.define('RiskRegister', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  project_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: Project, key: 'id' } },
  title: { type: DataTypes.STRING(200), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  risk_level: { type: DataTypes.ENUM('low', 'medium', 'high', 'critical'), allowNull: false, defaultValue: 'medium' },
  risk_type: { type: DataTypes.STRING(50), allowNull: true }, // schedule / quality / resource / cost / communication / other
  impact: { type: DataTypes.TEXT, allowNull: true },
  probability: { type: DataTypes.ENUM('low', 'medium', 'high'), allowNull: false, defaultValue: 'medium' },
  mitigation_plan: { type: DataTypes.TEXT, allowNull: true },
  owner_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } },
  status: { type: DataTypes.ENUM('open', 'monitoring', 'mitigated', 'closed'), allowNull: false, defaultValue: 'open' },
  detected_by: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'manual' }, // manual / ai
  source_type: { type: DataTypes.STRING(50), allowNull: true },
  source_id: { type: DataTypes.INTEGER, allowNull: true },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  updated_by: { type: DataTypes.INTEGER, allowNull: true },
  resolved_at: { type: DataTypes.DATE, allowNull: true }
}, {
  tableName: 'risk_register',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at'
});

// AI 调用日志表
const AiCallLog = sequelize.define('AiCallLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: true, references: { model: User, key: 'id' } },
  task_type: { type: DataTypes.STRING(50), allowNull: false },
  provider: { type: DataTypes.STRING(20), allowNull: false },
  success: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  latency_ms: { type: DataTypes.INTEGER, allowNull: true },
  prompt_tokens: { type: DataTypes.INTEGER, allowNull: true },
  completion_tokens: { type: DataTypes.INTEGER, allowNull: true },
  total_tokens: { type: DataTypes.INTEGER, allowNull: true },
  error_message: { type: DataTypes.TEXT, allowNull: true },
  request_hash: { type: DataTypes.STRING(64), allowNull: true },
  // 2026-10 §5.4（迁移 025）：结构化结果状态 schema_ok / invalid / repaired / fell_back / unchecked；
  // trace_id 串起同一次调用的首轮与修复轮；prompt_version = 系统提示词指纹（或调用方显式版本）
  structured_status: { type: DataTypes.STRING(16), allowNull: true },
  trace_id: { type: DataTypes.STRING(40), allowNull: true },
  prompt_version: { type: DataTypes.STRING(20), allowNull: true }
}, {
  tableName: 'ai_call_logs',
  timestamps: true,
  updatedAt: false,
  createdAt: 'created_at'
});

// AI 结果缓存表
const AiResultCache = sequelize.define('AiResultCache', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  cache_key: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  task_type: { type: DataTypes.STRING(50), allowNull: false },
  result_json: { type: DataTypes.TEXT, allowNull: false },
  expires_at: { type: DataTypes.DATE, allowNull: false }
}, {
  tableName: 'ai_result_cache',
  timestamps: true,
  updatedAt: false,
  createdAt: 'created_at'
});

const AiUserDigest = sequelize.define('AiUserDigest', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  digest_date: { type: DataTypes.DATEONLY, allowNull: false },
  summary: { type: DataTypes.TEXT, allowNull: true },
  risk_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  action_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  kpi_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'draft' },
  generated_by: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'rule' }
}, {
  tableName: 'ai_user_digests',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at'
});

const AiUserDigestItem = sequelize.define('AiUserDigestItem', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  digest_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: AiUserDigest, key: 'id' } },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  type: { type: DataTypes.STRING(50), allowNull: false },
  title: { type: DataTypes.STRING(200), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  priority: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'medium' },
  source_type: { type: DataTypes.STRING(50), allowNull: true },
  source_id: { type: DataTypes.INTEGER, allowNull: true },
  suggested_action: { type: DataTypes.TEXT, allowNull: true },
  due_date: { type: DataTypes.DATEONLY, allowNull: true },
  is_read: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }
}, {
  tableName: 'ai_user_digest_items',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at'
});

const AiFeedback = sequelize.define('AiFeedback', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  target_type: { type: DataTypes.STRING(50), allowNull: false },
  target_id: { type: DataTypes.INTEGER, allowNull: true },
  rating: { type: DataTypes.STRING(20), allowNull: false },
  comment: { type: DataTypes.TEXT, allowNull: true }
}, {
  tableName: 'ai_feedback',
  timestamps: true,
  updatedAt: false,
  createdAt: 'created_at'
});

// AI 会话（多轮对话）表：按用户隔离，服务端只存最近若干轮，写入发生在回合结束（SQLite 单次写）
const AiConversation = sequelize.define('AiConversation', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  title: { type: DataTypes.STRING(200), allowNull: false, defaultValue: '' },
  last_message_at: { type: DataTypes.DATE, allowNull: true },
  // 会话建立时的权限指纹：账号的角色 / 部门 / 渠道 / 产品范围变了，旧会话不再可读
  access_fingerprint: { type: DataTypes.STRING(255), allowNull: true }
}, {
  tableName: 'ai_conversations',
  timestamps: true,
  updatedAt: 'updated_at',
  createdAt: 'created_at',
  indexes: [{ fields: ['user_id', 'last_message_at'], name: 'ai_conversations_user_last' }]
});

const AiMessage = sequelize.define('AiMessage', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  conversation_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: AiConversation, key: 'id' } },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  role: { type: DataTypes.STRING(16), allowNull: false },
  content: { type: DataTypes.TEXT, allowNull: false },
  sources_json: { type: DataTypes.TEXT, allowNull: true },
  follow_ups_json: { type: DataTypes.TEXT, allowNull: true },
  tool_calls_json: { type: DataTypes.TEXT, allowNull: true }
}, {
  tableName: 'ai_messages',
  timestamps: true,
  updatedAt: false,
  createdAt: 'created_at',
  indexes: [{ fields: ['conversation_id', 'id'], name: 'ai_messages_conversation_id' }]
});

// Refresh Token 表
const RefreshToken = sequelize.define('RefreshToken', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  token: { type: DataTypes.STRING(500), allowNull: false, unique: true },
  expires_at: { type: DataTypes.DATE, allowNull: false },
  revoked: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  // 撤销时刻（迁移 010）：重放检测要区分「攻击者拿旧票再来」与「多标签并发轮转，
  // 慢的那个拿着刚被换掉的票」。两者唯一的差别就是「这枚票是多久前被撤的」，
  // 而这个表 updatedAt:false，没有任何时间戳可用 —— 早先只能靠进程内存记，
  // 一重启就失忆，把并发误判成攻击。落库后跨重启依然成立。
  revoked_at: { type: DataTypes.DATE, allowNull: true },
  // 撤销原因（迁移 016）：rotated / expired / logout / password / disabled / replay。
  // 只有「因轮转被换掉的票」再次出现才是重放信号；登出、改密、禁用撤掉的票被滞留设备
  // 拿来刷新是正常失败——旧判据不看原因，把「A 登出重登后 B 拿旧票刷新」判成重放，
  // 连 A 刚登上的会话一起踢掉（2026-09-23 日志 8 次 / 4 人）。存量行为 NULL，按非重放处理。
  revoke_reason: { type: DataTypes.STRING(16), allowNull: true }
}, {
  tableName: 'refresh_tokens',
  timestamps: true,
  updatedAt: false,
  createdAt: 'created_at'
});

// 设备推送令牌（APNs）：一个用户可有多台设备，token 唯一，登出/换设备时失活
const DeviceToken = sequelize.define('DeviceToken', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  token: { type: DataTypes.STRING(255), allowNull: false, unique: true },
  platform: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'ios' },
  bundle_id: { type: DataTypes.STRING(128), allowNull: true },
  app_env: { type: DataTypes.STRING(16), allowNull: true },   // sandbox / production
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  last_seen_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'device_tokens',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  indexes: [{ fields: ['user_id'] }, { unique: true, fields: ['token'] }],
});

// ==================== CPS 连包投流模块 ====================
const CpsChannel = sequelize.define('CpsChannel', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  contact_name: { type: DataTypes.STRING(100), allowNull: true },
  contact_info: { type: DataTypes.STRING(255), allowNull: true },
  commission_rate: { type: DataTypes.DECIMAL(8, 4), allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'cps_channels', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const CpsProduct = sequelize.define('CpsProduct', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  product_type: { type: DataTypes.STRING(64), allowNull: true },
  unit_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'cps_products', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const CpsDailyMetric = sequelize.define('CpsDailyMetric', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  channel_id: { type: DataTypes.INTEGER, allowNull: false },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  new_sign_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  new_terminate_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  new_refund_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  renewal_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  renewal_refund_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  after_sale_refund_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  complaint_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  unit_price: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
  new_sign_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  new_refund_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  renewal_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  renewal_refund_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  effective_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  effective_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  actual_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  actual_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  // ── 连包投流研究维度（2026-08-20 新增，全部可空；不填即维持原有行为）──
  // 放在这张表而不是另起新表：日期/渠道/产品/订单/GMV 这张表都有了，
  // 另起一张只会让同一份数据录两遍且必然对不上。
  spend_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: true },       // 投放消耗（渠道垫付，拿得到就录）
  boost_order_count: { type: DataTypes.INTEGER, allowNull: true },          // 冲量单数（为压客诉率买入的无客诉单）
  boost_cost: { type: DataTypes.DECIMAL(15, 2), allowNull: true },          // 冲量成本（从我方留成里直接扣的利润减项）
  pay_channel_id: { type: DataTypes.INTEGER, allowNull: true },             // 支付通道（红线归属）
  traffic_source_id: { type: DataTypes.INTEGER, allowNull: true },          // 流量场
  source: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'manual' },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'confirmed' },
  uploader_id: { type: DataTypes.INTEGER, allowNull: true },
  uploader_name: { type: DataTypes.STRING(100), allowNull: true },
  version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'cps_daily_metrics', timestamps: true, paranoid: true,
  createdAt: 'created_at', updatedAt: 'updated_at', deletedAt: 'deleted_at',
  indexes: [{ unique: true, fields: ['stat_date', 'channel_id', 'product_id'] }, { fields: ['stat_date'] }, { fields: ['channel_id', 'stat_date'] }, { fields: ['product_id', 'stat_date'] }],
});

const CpsDailyMetricSnapshot = sequelize.define('CpsDailyMetricSnapshot', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  metric_id: { type: DataTypes.INTEGER, allowNull: false },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  channel_id: { type: DataTypes.INTEGER, allowNull: false },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  version: { type: DataTypes.INTEGER, allowNull: false },
  payload_json: { type: DataTypes.TEXT, allowNull: false },
  changed_by: { type: DataTypes.INTEGER, allowNull: true },
  changed_by_name: { type: DataTypes.STRING(100), allowNull: true },
  change_reason: { type: DataTypes.STRING(255), allowNull: true },
}, { tableName: 'cps_snapshots', timestamps: true, createdAt: 'created_at', updatedAt: false });

const CpsUploadLog = sequelize.define('CpsUploadLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  channel_id: { type: DataTypes.INTEGER, allowNull: false },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'pending' },
  uploaded_at: { type: DataTypes.DATE, allowNull: true },
  row_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  error_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  error_message: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'cps_upload_logs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at', indexes: [{ unique: true, fields: ['stat_date', 'channel_id'] }] });

const CpsAlertRule = sequelize.define('CpsAlertRule', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  level: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'warning' },
  metric: { type: DataTypes.STRING(64), allowNull: false },
  operator: { type: DataTypes.STRING(16), allowNull: false, defaultValue: '>=' },
  threshold_value: { type: DataTypes.DECIMAL(15, 6), allowNull: false, defaultValue: 0 },
  min_base_value: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
  scope_type: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'global' },
  scope_json: { type: DataTypes.TEXT, allowNull: true },
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  notify_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  notify_emails: { type: DataTypes.TEXT, allowNull: true },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'cps_alert_rules', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const CpsAlertEvent = sequelize.define('CpsAlertEvent', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  rule_id: { type: DataTypes.INTEGER, allowNull: true },
  rule_code: { type: DataTypes.STRING(64), allowNull: false },
  level: { type: DataTypes.STRING(32), allowNull: false },
  stat_date: { type: DataTypes.DATEONLY, allowNull: true },
  channel_id: { type: DataTypes.INTEGER, allowNull: true },
  product_id: { type: DataTypes.INTEGER, allowNull: true },
  metric: { type: DataTypes.STRING(64), allowNull: true },
  metric_value: { type: DataTypes.DECIMAL(15, 6), allowNull: true },
  threshold_value: { type: DataTypes.DECIMAL(15, 6), allowNull: true },
  title: { type: DataTypes.STRING(255), allowNull: false },
  message: { type: DataTypes.TEXT, allowNull: false },
  suggestion: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'open' },
  ack_by: { type: DataTypes.INTEGER, allowNull: true },
  ack_by_name: { type: DataTypes.STRING(100), allowNull: true },
  ack_at: { type: DataTypes.DATE, allowNull: true },
  closed_at: { type: DataTypes.DATE, allowNull: true },
}, { tableName: 'cps_alert_events', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });


// ══════════════════════════════════════════════════════════════════
// 连包投流研究台（2026-08 新增）
// 全部为新表，不改动上面任何既有 CPS 表的一列。整组表 + 对应路由构成闭包，
// 整体删除不影响任何既有能力。
//
// 经济结构（决定了下面每张表存什么）：
//   我方每期固定留成 30%（可按通道/产品覆盖），不垫投放费 → 首单即盈利、无回本问题。
//   渠道服务商拿 70% 但自垫投放费，靠累计续费分成回本 → 回本健康是我们的一等风险信号。
//   客诉率触通道红线时我方买无客诉订单冲抵 → 冲量成本是从那 30% 里直接扣的利润减项。
// ══════════════════════════════════════════════════════════════════

// 支付通道档案：支付宝/微信/银联/快钱/包服代扣/网联/京东…
const CpsPayChannel = sequelize.define('CpsPayChannel', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  // 代扣 / 主扫 / 话费 等
  channel_type: { type: DataTypes.STRING(32), allowNull: true },
  // 通道手续费率（小数，如 0.006 = 0.6%）
  fee_rate: { type: DataTypes.DECIMAL(8, 6), allowNull: true },
  // 结算周期：T+1 / T+7 / 月结
  settle_cycle: { type: DataTypes.STRING(32), allowNull: true },
  // 客诉率红线（万分比，如 3 表示万分之三）。到线即触发补充订单对冲。
  complaint_redline_bp: { type: DataTypes.DECIMAL(10, 4), allowNull: true },
  // 我方留成比例（小数，如 0.30）。为空则取全局默认 30%。
  our_share_rate: { type: DataTypes.DECIMAL(6, 4), allowNull: true },
  // 触线后的实际处置方式（当前无处罚机制，触线即补单，据实记录）
  redline_action: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'cps_pay_channels', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

// 情报流：通道政策 / 渠道舆情 / 行业动态 / 事件复盘
const CpsIntelFeed = sequelize.define('CpsIntelFeed', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  happened_at: { type: DataTypes.DATEONLY, allowNull: false },
  // pay_policy | provider_news | industry | postmortem
  intel_type: { type: DataTypes.STRING(32), allowNull: false },
  title: { type: DataTypes.STRING(255), allowNull: false },
  content: { type: DataTypes.TEXT, allowNull: true },
  pay_channel_id: { type: DataTypes.INTEGER, allowNull: true },
  channel_id: { type: DataTypes.INTEGER, allowNull: true },
  // high | medium | low：high 录入即推送
  impact_level: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'medium' },
  // 政策类情报的生效日：到期前自动提醒重估
  effective_date: { type: DataTypes.DATEONLY, allowNull: true },
  source_url: { type: DataTypes.STRING(500), allowNull: true },
  author_id: { type: DataTypes.INTEGER, allowNull: true },
  author_name: { type: DataTypes.STRING(100), allowNull: true },
}, {
  tableName: 'cps_intel_feed', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ fields: ['happened_at'] }, { fields: ['intel_type'] }, { fields: ['impact_level'] }],
});


// 客诉台账（手工录入）。
// 为什么不复用 cps_daily_metrics.complaint_count：红线是**按支付通道**算的，
// 而那张表只有渠道服务商与产品两个维度，没有支付通道 —— 填了也算不出红线距离。
// 另外客诉的来源与日报完全不同：它来自通道方通报或客服侧，不是渠道自报的经营数据，
// 混在同一张表里既容易被渠道覆盖，也说不清哪个数是谁给的。
const CpsComplaint = sequelize.define('CpsComplaint', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  // 红线归属通道，必填 —— 缺了这个维度整条红线链路就断了
  pay_channel_id: { type: DataTypes.INTEGER, allowNull: false },
  // 归因用：这批客诉是谁的量带来的
  channel_id: { type: DataTypes.INTEGER, allowNull: true },
  product_id: { type: DataTypes.INTEGER, allowNull: true },
  complaint_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  // 数据来源：channel_official=通道方通报 / customer_service=客服侧 / user_direct=用户直诉 / other
  source: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'channel_official' },
  // 通道方口径的官方客诉率（万分比）。他们的分母算法未必与我们一致，
  // 拿到就原样记下来，作为红线判定的第一依据；我们自算的只作参考。
  official_rate_bp: { type: DataTypes.DECIMAL(10, 4), allowNull: true },
  // 我们自算客诉率时用的分母（当期订单数）。为空则回落到日指标表的订单数。
  base_order_count: { type: DataTypes.INTEGER, allowNull: true },
  // 已消解/已处理数，用于看处置进度
  handled_count: { type: DataTypes.INTEGER, allowNull: true },
  recorder_id: { type: DataTypes.INTEGER, allowNull: true },
  recorder_name: { type: DataTypes.STRING(100), allowNull: true },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'cps_complaints', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [
    { fields: ['stat_date'] },
    { fields: ['stat_date', 'pay_channel_id'] },
    { fields: ['pay_channel_id'] },
  ],
});

// 续费队列台账（表 2026-08 就建好了，一直没有模型也没有写入路径 → 0 行）。
// 它是队列预测唯一能拿到「真实第 k 期扣费成功率」的地方：日报表的续费行不带签约月，
// 精确归因做不到，只能用几何 r^k 近似。渠道对账单里的「第 N 期扣费成功数」录进来之后，
// cpsCohortForecastService 会自动用真实曲线替换几何近似（survivalAt）。
const CpsRenewalCohort = sequelize.define('CpsRenewalCohort', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  // 签约月 'YYYY-MM'：队列的身份
  cohort_month: { type: DataTypes.STRING(7), allowNull: false },
  channel_id: { type: DataTypes.INTEGER, allowNull: true },
  product_id: { type: DataTypes.INTEGER, allowNull: true },
  pay_channel_id: { type: DataTypes.INTEGER, allowNull: true },
  // 第几期续费（1 = 签约后第一次扣费）
  period_no: { type: DataTypes.INTEGER, allowNull: false },
  due_count: { type: DataTypes.INTEGER, allowNull: true },        // 应扣数
  paid_count: { type: DataTypes.INTEGER, allowNull: true },       // 扣费成功数
  paid_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
  terminate_count: { type: DataTypes.INTEGER, allowNull: true },  // 解约数
  refund_count: { type: DataTypes.INTEGER, allowNull: true },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'cps_renewal_cohorts', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [
    { fields: ['cohort_month'] },
    { fields: ['cohort_month', 'channel_id'] },
    { fields: ['period_no'] },
  ],
});

// ══════════════════════════════════════════════════════════════════
// CPS 活系统一期（2026-11-06）：AI 每日分析员 / 今日简报 / 事项台账
// 三张新表，不改任何既有 CPS 表的列，也不给既有表加关联。新服务只写这三张（外加经用户确认的 cps_intel_feed）。
// 整体删除（三张表 + cpsInsightService / cpsWarRoomController / 前端作战室页签）不影响既有能力。
// ══════════════════════════════════════════════════════════════════

// 定义写成工厂：迁移 029 要在「传进来的那个 sequelize 实例」上建表（迁移测试与独立迁移脚本用的不是这里的实例），
// 模型与迁移共用同一份定义，保证建出来的表逐列一致。
const CPS_LIVING_DEFS = {
  // 每日洞察：问题 / 机会 / 需要人判断的问题。fingerprint 唯一 —— 同一件事不每天新起一条，
  // 而是刷新 last_seen_date 与 seen_days（「已持续 N 天」本身就是信息）。
  CpsInsight: () => [{
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    insight_date: { type: DataTypes.DATEONLY, allowNull: false },       // 首次出现的数据日
    last_seen_date: { type: DataTypes.DATEONLY, allowNull: false },     // 最近一次仍被识别出来的数据日
    seen_days: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    insight_type: { type: DataTypes.STRING(16), allowNull: false },     // problem | opportunity | question
    priority: { type: DataTypes.STRING(4), allowNull: false, defaultValue: 'P2' },
    title: { type: DataTypes.STRING(255), allowNull: false },
    evidence: { type: DataTypes.TEXT, allowNull: true },
    // 影响金额只能来自计算器或可追溯的模型值（impact_basis 写明出处）；算不出就是 null
    impact_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
    impact_basis: { type: DataTypes.TEXT, allowNull: true },
    impact_month: { type: DataTypes.STRING(7), allowNull: true },
    suggested_action: { type: DataTypes.TEXT, allowNull: true },
    channel_id: { type: DataTypes.INTEGER, allowNull: true },
    product_id: { type: DataTypes.INTEGER, allowNull: true },
    pay_channel_id: { type: DataTypes.INTEGER, allowNull: true },
    fingerprint: { type: DataTypes.STRING(64), allowNull: false, unique: true },
    topic_key: { type: DataTypes.STRING(120), allowNull: true },
    source: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'rule' }, // ai | rule | action_review
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'open' }, // open | converted | dismissed | resolved
    action_id: { type: DataTypes.INTEGER, allowNull: true },
    refs_json: { type: DataTypes.TEXT, allowNull: true },
  }, {
    tableName: 'cps_insights', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
    indexes: [{ fields: ['last_seen_date'] }, { fields: ['status'] }, { fields: ['insight_type'] }],
  }],
  // 今日简报：每个数据日一条。mode=rule 表示 AI 未生成、走的是规则版（哨兵文本 + 计算器结果）。
  CpsDailyBrief: () => [{
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    brief_date: { type: DataTypes.DATEONLY, allowNull: false, unique: true }, // 数据日（cron 跑昨天）
    mode: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'rule' }, // ai | rule
    ai_error: { type: DataTypes.TEXT, allowNull: true },
    headline: { type: DataTypes.STRING(255), allowNull: true },
    body: { type: DataTypes.TEXT, allowNull: true },
    kpi_json: { type: DataTypes.TEXT, allowNull: true },
    inputs_json: { type: DataTypes.TEXT, allowNull: true },
    stats_json: { type: DataTypes.TEXT, allowNull: true },
    model_version: { type: DataTypes.STRING(64), allowNull: true },
  }, { tableName: 'cps_daily_briefs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' }],
  // 事项台账：洞察转成的待办，带负责人、预期影响与复盘日期。到期写一条「到期待复盘」（自动复盘留三期）。
  CpsAction: () => [{
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    insight_id: { type: DataTypes.INTEGER, allowNull: true },
    title: { type: DataTypes.STRING(255), allowNull: false },
    owner_name: { type: DataTypes.STRING(100), allowNull: true },
    owner_user_id: { type: DataTypes.INTEGER, allowNull: true },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'open' }, // open | doing | done | dropped
    expected_impact: { type: DataTypes.DECIMAL(15, 2), allowNull: true },
    expected_impact_note: { type: DataTypes.TEXT, allowNull: true },
    review_date: { type: DataTypes.DATEONLY, allowNull: true },
    review_conclusion: { type: DataTypes.TEXT, allowNull: true },
    review_reminded_at: { type: DataTypes.DATE, allowNull: true },
    created_by: { type: DataTypes.INTEGER, allowNull: true },
    created_by_name: { type: DataTypes.STRING(100), allowNull: true },
    closed_at: { type: DataTypes.DATE, allowNull: true },
  }, {
    tableName: 'cps_actions', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
    indexes: [{ fields: ['status'] }, { fields: ['review_date'] }, { fields: ['insight_id'] }],
  }],
};
const CpsInsight = sequelize.define('CpsInsight', ...CPS_LIVING_DEFS.CpsInsight());
const CpsDailyBrief = sequelize.define('CpsDailyBrief', ...CPS_LIVING_DEFS.CpsDailyBrief());
const CpsAction = sequelize.define('CpsAction', ...CPS_LIVING_DEFS.CpsAction());

CpsRenewalCohort.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });
CpsRenewalCohort.belongsTo(CpsProduct, { foreignKey: 'product_id', as: 'product' });
CpsRenewalCohort.belongsTo(CpsPayChannel, { foreignKey: 'pay_channel_id', as: 'payChannel' });

CpsComplaint.belongsTo(CpsPayChannel, { foreignKey: 'pay_channel_id', as: 'payChannel' });
CpsComplaint.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });
CpsComplaint.belongsTo(CpsProduct, { foreignKey: 'product_id', as: 'product' });

// 关联（只在新表之间建，不给既有表加反向关联，避免影响其既有查询）
CpsIntelFeed.belongsTo(CpsPayChannel, { foreignKey: 'pay_channel_id', as: 'payChannel' });
CpsIntelFeed.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });


// CPS 模型关联
CpsDailyMetric.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });
CpsDailyMetric.belongsTo(CpsProduct, { foreignKey: 'product_id', as: 'product' });
CpsChannel.hasMany(CpsDailyMetric, { foreignKey: 'channel_id', as: 'metrics' });
CpsProduct.hasMany(CpsDailyMetric, { foreignKey: 'product_id', as: 'metrics' });
CpsDailyMetricSnapshot.belongsTo(CpsDailyMetric, { foreignKey: 'metric_id', as: 'metric' });
CpsDailyMetric.hasMany(CpsDailyMetricSnapshot, { foreignKey: 'metric_id', as: 'snapshots' });
CpsUploadLog.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });
CpsAlertEvent.belongsTo(CpsChannel, { foreignKey: 'channel_id', as: 'channel' });
CpsAlertEvent.belongsTo(CpsProduct, { foreignKey: 'product_id', as: 'product' });
CpsAlertEvent.belongsTo(CpsAlertRule, { foreignKey: 'rule_id', as: 'rule' });

// ==================== ASO 苹果商店优化模块 ====================
const AsoProduct = sequelize.define('AsoProduct', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  app_store_id: { type: DataTypes.STRING(64), allowNull: true },
  bundle_id: { type: DataTypes.STRING(128), allowNull: true },
  category: { type: DataTypes.STRING(100), allowNull: true },
  owner_name: { type: DataTypes.STRING(100), allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'aso_products', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const AsoKeyword = sequelize.define('AsoKeyword', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  keyword: { type: DataTypes.STRING(255), allowNull: false },
  keyword_type: { type: DataTypes.STRING(32), allowNull: true },
  keyword_group: { type: DataTypes.STRING(100), allowNull: true },
  language: { type: DataTypes.STRING(50), allowNull: true },
  search_index: { type: DataTypes.INTEGER, allowNull: true },
  popularity: { type: DataTypes.INTEGER, allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'aso_keywords', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['product_id', 'keyword'] }],
});

const AsoDailyKeywordMetric = sequelize.define('AsoDailyKeywordMetric', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  keyword_id: { type: DataTypes.INTEGER, allowNull: false },
  keyword_status: { type: DataTypes.STRING(100), allowNull: true },
  search_index: { type: DataTypes.INTEGER, allowNull: true },
  popularity: { type: DataTypes.INTEGER, allowNull: true },
  initial_rank: { type: DataTypes.INTEGER, allowNull: true },
  yesterday_rank: { type: DataTypes.INTEGER, allowNull: true },
  current_rank: { type: DataTypes.INTEGER, allowNull: true },
  best_rank: { type: DataTypes.INTEGER, allowNull: true },
  yesterday_volume: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  today_volume: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  cost_amount: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  rank_delta: { type: DataTypes.INTEGER, allowNull: true },
  is_t1: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  is_t3: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  is_t10: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  is_covered: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  source: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'manual' },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'confirmed' },
  uploader_id: { type: DataTypes.INTEGER, allowNull: true },
  uploader_name: { type: DataTypes.STRING(100), allowNull: true },
  version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'aso_daily_keyword_metrics', timestamps: true, paranoid: true,
  createdAt: 'created_at', updatedAt: 'updated_at', deletedAt: 'deleted_at',
  indexes: [
    { unique: true, fields: ['stat_date', 'product_id', 'keyword_id'] },
    { fields: ['product_id', 'stat_date'] },
    { fields: ['keyword_id', 'stat_date'] },
    { fields: ['stat_date'] },
  ],
});

const AsoCampaign = sequelize.define('AsoCampaign', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  campaign_month: { type: DataTypes.STRING(7), allowNull: false },
  name: { type: DataTypes.STRING(200), allowNull: false },
  total_plan_volume: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  total_plan_cost: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
  objective: { type: DataTypes.TEXT, allowNull: true },
  strategy: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'draft' },
  owner_name: { type: DataTypes.STRING(100), allowNull: true },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  updated_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'aso_campaigns', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['product_id', 'campaign_month', 'name'] }],
});

const AsoCampaignKeyword = sequelize.define('AsoCampaignKeyword', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  campaign_id: { type: DataTypes.INTEGER, allowNull: false },
  keyword_id: { type: DataTypes.INTEGER, allowNull: false },
  stage: { type: DataTypes.STRING(64), allowNull: true },
  target_rank: { type: DataTypes.STRING(32), allowNull: true },
  start_rank: { type: DataTypes.INTEGER, allowNull: true },
  plan_start_date: { type: DataTypes.DATEONLY, allowNull: true },
  plan_end_date: { type: DataTypes.DATEONLY, allowNull: true },
  plan_volume: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  strategy: { type: DataTypes.TEXT, allowNull: true },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'aso_campaign_keywords', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

/**
 * @deprecated 2026-10 审计确认：除自身关联外全仓 0 处引用（没有接口、服务、前端在用）。
 * 表 aso_campaign_daily_plans 保留（可能有历史行）；模型也保留，避免 sequelize.sync 行为变化。
 * 新代码不要再用它；确认表内无数据后再单独一个版本删除。
 */
const AsoCampaignDailyPlan = sequelize.define('AsoCampaignDailyPlan', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  campaign_keyword_id: { type: DataTypes.INTEGER, allowNull: false },
  plan_date: { type: DataTypes.DATEONLY, allowNull: false },
  plan_volume: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  plan_cost: { type: DataTypes.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
}, {
  tableName: 'aso_campaign_daily_plans', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['campaign_keyword_id', 'plan_date'] }],
});

const AsoProductBaselineMetric = sequelize.define('AsoProductBaselineMetric', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  stat_date: { type: DataTypes.DATEONLY, allowNull: false },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  keyword_coverage: { type: DataTypes.INTEGER, allowNull: true },
  effective_keyword_coverage: { type: DataTypes.INTEGER, allowNull: true },
  effective_t3_keywords: { type: DataTypes.INTEGER, allowNull: true },
  effective_t10_keywords: { type: DataTypes.INTEGER, allowNull: true },
  overall_rank: { type: DataTypes.INTEGER, allowNull: true },
  category_rank: { type: DataTypes.INTEGER, allowNull: true },
  rating: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
  rating_count: { type: DataTypes.INTEGER, allowNull: true },
  source: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'manual' },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'aso_product_baseline_metrics', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['stat_date', 'product_id'] }],
});

const AsoMetadataVersion = sequelize.define('AsoMetadataVersion', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  product_id: { type: DataTypes.INTEGER, allowNull: false },
  version_date: { type: DataTypes.DATEONLY, allowNull: false },
  locale: { type: DataTypes.STRING(64), allowNull: false },
  before_keywords: { type: DataTypes.TEXT, allowNull: true },
  after_keywords: { type: DataTypes.TEXT, allowNull: true },
  change_type: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'update' },
  expected_effect: { type: DataTypes.TEXT, allowNull: true },
  actual_effect: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'draft' },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  updated_by: { type: DataTypes.INTEGER, allowNull: true },
}, { tableName: 'aso_metadata_versions', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const AsoSnapshot = sequelize.define('AsoSnapshot', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  record_type: { type: DataTypes.STRING(64), allowNull: false },
  record_id: { type: DataTypes.INTEGER, allowNull: false },
  version: { type: DataTypes.INTEGER, allowNull: false },
  payload_json: { type: DataTypes.TEXT, allowNull: false },
  changed_by: { type: DataTypes.INTEGER, allowNull: true },
  changed_by_name: { type: DataTypes.STRING(100), allowNull: true },
  change_reason: { type: DataTypes.STRING(255), allowNull: true },
}, { tableName: 'aso_snapshots', timestamps: true, createdAt: 'created_at', updatedAt: false });

const AsoImportLog = sequelize.define('AsoImportLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  import_type: { type: DataTypes.STRING(64), allowNull: false },
  product_id: { type: DataTypes.INTEGER, allowNull: true },
  file_name: { type: DataTypes.STRING(255), allowNull: true },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'pending' },
  row_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  success_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  error_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  error_message: { type: DataTypes.TEXT, allowNull: true },
  uploaded_by: { type: DataTypes.INTEGER, allowNull: true },
  uploaded_by_name: { type: DataTypes.STRING(100), allowNull: true },
}, { tableName: 'aso_import_logs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

// ASO 模型关联
AsoDailyKeywordMetric.belongsTo(AsoProduct, { foreignKey: 'product_id', as: 'product' });
AsoDailyKeywordMetric.belongsTo(AsoKeyword, { foreignKey: 'keyword_id', as: 'keyword' });
AsoProduct.hasMany(AsoKeyword, { foreignKey: 'product_id', as: 'keywords' });
// 反向关联不能省：asoController 里 5 处 include { model: AsoProduct, as: 'product' }，
// 没有这条时 Sequelize 直接抛「not associated」→ 关键词页签自 v1.15.0 起一直 400。
AsoKeyword.belongsTo(AsoProduct, { foreignKey: 'product_id', as: 'product' });
AsoProduct.hasMany(AsoDailyKeywordMetric, { foreignKey: 'product_id', as: 'dailyMetrics' });
AsoKeyword.hasMany(AsoDailyKeywordMetric, { foreignKey: 'keyword_id', as: 'dailyMetrics' });
AsoCampaign.belongsTo(AsoProduct, { foreignKey: 'product_id', as: 'product' });
AsoCampaignKeyword.belongsTo(AsoCampaign, { foreignKey: 'campaign_id', as: 'campaign' });
AsoCampaignKeyword.belongsTo(AsoKeyword, { foreignKey: 'keyword_id', as: 'keyword' });
AsoCampaignDailyPlan.belongsTo(AsoCampaignKeyword, { foreignKey: 'campaign_keyword_id', as: 'campaignKeyword' });
AsoProductBaselineMetric.belongsTo(AsoProduct, { foreignKey: 'product_id', as: 'product' });
AsoMetadataVersion.belongsTo(AsoProduct, { foreignKey: 'product_id', as: 'product' });
AsoSnapshot.belongsTo(AsoDailyKeywordMetric, { foreignKey: 'record_id', constraints: false });

// 新模型关联
User.hasMany(ActionItem, { foreignKey: 'owner_id', as: 'OwnedActionItems' });
ActionItem.belongsTo(User, { foreignKey: 'owner_id', as: 'Owner' });
ActionItem.belongsTo(User, { foreignKey: 'created_by', as: 'Creator' });

Project.hasMany(RiskRegister, { foreignKey: 'project_id' });
RiskRegister.belongsTo(Project, { foreignKey: 'project_id' });
User.hasMany(RiskRegister, { foreignKey: 'owner_id', as: 'OwnedRisks' });
RiskRegister.belongsTo(User, { foreignKey: 'owner_id', as: 'Owner' });

AiCallLog.belongsTo(User, { foreignKey: 'user_id' });
AiUserDigest.belongsTo(User, { foreignKey: 'user_id' });
AiUserDigest.hasMany(AiUserDigestItem, { foreignKey: 'digest_id', as: 'items' });
AiUserDigestItem.belongsTo(AiUserDigest, { foreignKey: 'digest_id' });
AiUserDigestItem.belongsTo(User, { foreignKey: 'user_id' });
AiFeedback.belongsTo(User, { foreignKey: 'user_id' });
AiConversation.belongsTo(User, { foreignKey: 'user_id' });
AiConversation.hasMany(AiMessage, { foreignKey: 'conversation_id', as: 'messages' });
AiMessage.belongsTo(AiConversation, { foreignKey: 'conversation_id' });
AiMessage.belongsTo(User, { foreignKey: 'user_id' });
RefreshToken.belongsTo(User, { foreignKey: 'user_id' });
AgentIdentity.belongsTo(User, { foreignKey: 'user_id' });
User.hasMany(AgentIdentity, { foreignKey: 'user_id', as: 'AgentIdentities' });
AgentRequest.belongsTo(User, { foreignKey: 'user_id' });
AgentRequest.hasMany(AgentOperationDraft, { foreignKey: 'request_id', as: 'Drafts' });
AgentOperationDraft.belongsTo(AgentRequest, { foreignKey: 'request_id' });
AgentOperationDraft.belongsTo(User, { foreignKey: 'user_id' });
AgentOperationDraft.hasMany(AgentOperationEffect, { foreignKey: 'draft_id', as: 'Effects' });
AgentOperationEffect.belongsTo(AgentOperationDraft, { foreignKey: 'draft_id' });

// 周报附件
WeeklyReport.hasMany(ReportAsset, { foreignKey: 'report_id', as: 'Assets' });
ReportAsset.belongsTo(WeeklyReport, { foreignKey: 'report_id' });

// ==================== 通知中枢与主动预测模块 ====================
// 站内通知：每条通知一行，多通道分发的"必达"落点（邮件/推送为 best-effort 扇出）
const Notification = sequelize.define('Notification', {
  access_fingerprint: { type: DataTypes.STRING(80), allowNull: true },
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  type: { type: DataTypes.STRING(50), allowNull: false, defaultValue: 'system' }, // forecast_alert / cps_alert / digest / system
  level: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'info' }, // info / warning / critical
  title: { type: DataTypes.STRING(255), allowNull: false },
  body: { type: DataTypes.TEXT, allowNull: true },
  link: { type: DataTypes.STRING(255), allowNull: true }, // 前端路由，如 /forecast
  data_json: { type: DataTypes.TEXT, allowNull: true },
  read_at: { type: DataTypes.DATE, allowNull: true },
  feedback: { type: DataTypes.STRING(16), allowNull: true }, // useful / false_alarm / snooze
  feedback_at: { type: DataTypes.DATE, allowNull: true },
  // 2026-10 通知改造（迁移 026a）：为什么是我 / 不可静音 / 稍后 / 归档 / 窗口内合并摘要
  reason: { type: DataTypes.STRING(20), allowNull: true }, // owner / collaborator / manager / threshold / deadline / digest / system / mention
  critical: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  snoozed_until: { type: DataTypes.DATE, allowNull: true },
  archived_at: { type: DataTypes.DATE, allowNull: true },
  digest_key: { type: DataTypes.STRING(80), allowNull: true },
  digest_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
}, {
  tableName: 'notifications', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  hooks: {
    beforeCreate: (row, options) => stampNewNotifications([row], options),
    beforeBulkCreate: stampNewNotifications,
  },
  indexes: [
    { fields: ['user_id', 'read_at'] }, { fields: ['user_id', 'created_at'] },
    { name: 'notifications_user_digest_key', fields: ['user_id', 'digest_key'] },
    { name: 'notifications_type_created_at', fields: ['type', 'created_at'] },
  ],
});

// 通知服务已经在解析收件人时取了快照。直接写入的通知也要记录当时的权限，不能回填历史记录。
async function stampNewNotifications(rows, { transaction }) {
  const pending = rows.filter(r => r.access_fingerprint == null);
  if (!pending.length) return;
  const { USER_ATTRS } = require('../utils/recipientEligibility');
  const { accessFingerprint } = require('../utils/accessFingerprint');
  const users = await User.findAll({ where: { id: [...new Set(pending.map(r => r.user_id))] }, attributes: USER_ATTRS, transaction, raw: true });
  const byId = new Map(users.map(u => [Number(u.id), accessFingerprint(u)]));
  for (const row of pending) row.access_fingerprint = byId.get(Number(row.user_id)) || null;
}

// 通知静音：用户对某条告警点「稍后提醒 / 误报」后，同一告警键在 until 之前不再作为新提醒出现。
const NotificationMute = sequelize.define('NotificationMute', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: User, key: 'id' } },
  mute_key: { type: DataTypes.STRING(160), allowNull: false },
  until: { type: DataTypes.DATE, allowNull: false },
  reason: { type: DataTypes.STRING(16), allowNull: false },
}, {
  tableName: 'notification_mutes', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['user_id', 'mute_key'] }],
});

// 通知偏好：每用户一行。email 为空回退 users.email；录入邮箱即默认接收（email_enabled 默认开）。
// popo_enabled：POPO 机器人私聊通道，receiver 即生效邮箱（POPO 账号=公司邮箱）。
const NotificationPreference = sequelize.define('NotificationPreference', {
  daily_summary_opt_in: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false, unique: true, references: { model: User, key: 'id' } },
  email: { type: DataTypes.STRING(100), allowNull: true },
  email_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  popo_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  push_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  digest_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, // 周一经营预测周报
  min_level: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'info' }, // info=全收 / warning / critical
}, { tableName: 'notification_preferences', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

// 预测快照：每日定时计算留痕，供 7 日对比告警、趋势图与（二期）准确率回测。
// scope_id 用 NOT NULL DEFAULT 0（0=公司级/CPS 全量）：SQLite 唯一索引中 NULL 互不相等，
// 若允许 NULL 则同一天的公司级快照会重复插入，幂等 upsert 失效。
const ForecastSnapshot = sequelize.define('ForecastSnapshot', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  snapshot_date: { type: DataTypes.DATEONLY, allowNull: false },
  scope_type: { type: DataTypes.STRING(16), allowNull: false }, // company / dept / cps
  scope_id: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }, // dept 时为 dept_id，其余 0
  indicator: { type: DataTypes.STRING(100), allowNull: false },
  unit: { type: DataTypes.STRING(20), allowNull: true },
  year: { type: DataTypes.INTEGER, allowNull: false },
  p50_quarter: { type: DataTypes.DECIMAL(18, 2), allowNull: true },
  p50_year: { type: DataTypes.DECIMAL(18, 2), allowNull: true },
  prob_quarter: { type: DataTypes.DECIMAL(6, 2), allowNull: true },
  prob_year: { type: DataTypes.DECIMAL(6, 2), allowNull: true },
  gap_year: { type: DataTypes.DECIMAL(18, 2), allowNull: true }, // >0 缺口 <0 富余
  confidence: { type: DataTypes.STRING(16), allowNull: true },
  // 数据修订护栏（2026-09-03 二期 S-4）：把「输入变了」与「预测变了」分开。
  // 已完结季度的实际之和 / 本季目标，两者任一在两份快照之间变化 → 那是历史数据修订，
  // 不是业务下滑或改善，不得报 DROP/WIDEN（见 forecastAlertService.computeMetric）。
  actual_completed_sum: { type: DataTypes.DECIMAL(18, 2), allowNull: true },
  current_target: { type: DataTypes.DECIMAL(18, 2), allowNull: true },
  horizons_json: { type: DataTypes.TEXT, allowNull: true },
  model_version: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'v1' },
}, {
  tableName: 'forecast_snapshots', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [
    { unique: true, fields: ['snapshot_date', 'scope_type', 'scope_id', 'indicator'] },
    { fields: ['scope_type', 'indicator', 'snapshot_date'] },
  ],
});

// 预测告警规则：结构对齐 CpsAlertRule。cooldown_days 区别于 CPS 的按日去重——
// 预测类条件（如达成概率低）会连续成立数周，冷却期内不重复告警，避免每天刷屏。
const ForecastAlertRule = sequelize.define('ForecastAlertRule', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  code: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(100), allowNull: false },
  level: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'warning' },
  metric: { type: DataTypes.STRING(64), allowNull: false }, // prob_year / p50_year_drop_pct / gap_widen / data_stale_days / cps_renewal_drop_pct
  operator: { type: DataTypes.STRING(16), allowNull: false, defaultValue: '<=' },
  threshold_value: { type: DataTypes.DECIMAL(15, 6), allowNull: false, defaultValue: 0 },
  scope_type: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'all' }, // all / company / dept / cps
  cooldown_days: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 7 },
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  remark: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'forecast_alert_rules', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

const ForecastAlertEvent = sequelize.define('ForecastAlertEvent', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  rule_id: { type: DataTypes.INTEGER, allowNull: true },
  rule_code: { type: DataTypes.STRING(64), allowNull: false },
  level: { type: DataTypes.STRING(32), allowNull: false },
  snapshot_date: { type: DataTypes.DATEONLY, allowNull: true },
  scope_type: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'company' },
  scope_id: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  indicator: { type: DataTypes.STRING(100), allowNull: true },
  metric: { type: DataTypes.STRING(64), allowNull: true },
  metric_value: { type: DataTypes.DECIMAL(15, 6), allowNull: true },
  threshold_value: { type: DataTypes.DECIMAL(15, 6), allowNull: true },
  title: { type: DataTypes.STRING(255), allowNull: false },
  message: { type: DataTypes.TEXT, allowNull: false },
  suggestion: { type: DataTypes.TEXT, allowNull: true },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'open' }, // open / ack(人工确认) / resolved(本轮不再命中，自动关闭)
  ack_by: { type: DataTypes.INTEGER, allowNull: true },
  ack_by_name: { type: DataTypes.STRING(100), allowNull: true },
  ack_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'forecast_alert_events', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ fields: ['status', 'created_at'] }, { fields: ['rule_code', 'scope_type', 'scope_id', 'indicator', 'created_at'] }],
});

// 邮件发送日志：排查"邮件没收到"用。status: sent / failed / skipped(未配置SMTP)
const EmailLog = sequelize.define('EmailLog', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  to_address: { type: DataTypes.STRING(255), allowNull: false },
  subject: { type: DataTypes.STRING(255), allowNull: false },
  template: { type: DataTypes.STRING(64), allowNull: true },
  status: { type: DataTypes.STRING(16), allowNull: false },
  error: { type: DataTypes.TEXT, allowNull: true },
}, { tableName: 'email_logs', timestamps: true, createdAt: 'created_at', updatedAt: false });

// 预测评估执行记录（2026-09-04 M8）：一天一行，是「当日是否已跑过快照 + 告警评估」的唯一依据。
// 启动补偿此前用「当天有没有任意一行快照」判定，而录入后重拍（forecastSnapshotService.scheduleSnapshotRebuild）
// 也会留下当日快照——18:30 之前重启过的日子，补偿看到快照就退出，当天的告警评估就此缺席。
const ForecastEvalRun = sequelize.define('ForecastEvalRun', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  eval_date: { type: DataTypes.DATEONLY, allowNull: false, unique: true },
  alerts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },   // 本次评估新建的告警数
  source: { type: DataTypes.STRING(32), allowNull: true },                  // cron / startup / manual
}, { tableName: 'forecast_eval_runs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

// 经营预测离线回放回测结果（2026-10 v10）：一天 × 一个模型版本一行，summary_json 存汇总与残差模型。
// 预测引擎的区间/概率从这里读残差；前端「回测：误差 x%，区间覆盖 y%」也读这里。
const ForecastBacktestRun = sequelize.define('ForecastBacktestRun', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  run_date: { type: DataTypes.DATEONLY, allowNull: false },
  model_version: { type: DataTypes.STRING(32), allowNull: false },
  prior_weight: { type: DataTypes.DECIMAL(6, 4), allowNull: true },
  summary_json: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'forecast_backtest_runs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ unique: true, fields: ['run_date', 'model_version'] }],
});

Notification.belongsTo(User, { foreignKey: 'user_id' });
User.hasMany(Notification, { foreignKey: 'user_id', as: 'Notifications' });
NotificationPreference.belongsTo(User, { foreignKey: 'user_id' });
User.hasOne(NotificationPreference, { foreignKey: 'user_id', as: 'NotificationPreference' });
ForecastAlertEvent.belongsTo(ForecastAlertRule, { foreignKey: 'rule_id', as: 'rule' });

const { ScheduledRun, NotificationDelivery } = require('./operational');

// 项目商机台账（2026-09-15 商机雷达一期）：与 cps_intel_feed 同构的「情报台账」模式，多出项目关联、
// 置信、状态机与采纳回填。每行必须带依据（evidence_quote + source_url），没有依据的候选在写入前就被丢弃。
const ProjectOpportunity = sequelize.define('ProjectOpportunity', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  project_id: { type: DataTypes.INTEGER, allowNull: false, references: { model: Project, key: 'id' } },
  dept_id: { type: DataTypes.INTEGER, allowNull: true },                 // 冗余自项目，供跨项目列表按部门范围过滤
  related_project_id: { type: DataTypes.INTEGER, allowNull: true },      // 线索指向的另一项重点工作（可空）
  context_project_ids: { type: DataTypes.JSON, allowNull: true },        // 内部推理完整来源；旧 NULL 不推定为已授权
  opportunity_type: { type: DataTypes.ENUM('partner', 'channel', 'budget', 'policy', 'rival', 'internal', 'direction'), allowNull: false },
  source_type: { type: DataTypes.ENUM('web', 'compass', 'internal', 'intel'), allowNull: false },
  title: { type: DataTypes.STRING(255), allowNull: false },
  summary: { type: DataTypes.TEXT, allowNull: true },                    // 一句话说明 / 延展依据
  evidence_quote: { type: DataTypes.TEXT, allowNull: true },             // 依据原文（联网来源必须是候选摘要的子串）
  source_url: { type: DataTypes.STRING(1000), allowNull: true },         // 只收 http(s)
  source_title: { type: DataTypes.STRING(255), allowNull: true },
  action: { type: DataTypes.TEXT, allowNull: true },                     // 建议第一步
  confidence: { type: DataTypes.ENUM('low', 'medium', 'high'), allowNull: false, defaultValue: 'medium' },
  status: { type: DataTypes.ENUM('new', 'seen', 'adopted', 'ignored'), allowNull: false, defaultValue: 'new' },
  ignore_reason: { type: DataTypes.STRING(100), allowNull: true },
  adopted_action_item_id: { type: DataTypes.INTEGER, allowNull: true },
  dedupe_hash: { type: DataTypes.STRING(64), allowNull: false },
  run_id: { type: DataTypes.STRING(40), allowNull: true },
  found_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  created_by: { type: DataTypes.INTEGER, allowNull: true },
  updated_by: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'project_opportunities', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [
    { unique: true, fields: ['project_id', 'dedupe_hash'] },
    { fields: ['status'] }, { fields: ['dept_id'] }, { fields: ['found_at'] },
  ],
});
ProjectOpportunity.belongsTo(Project, { foreignKey: 'project_id' });
Project.hasMany(ProjectOpportunity, { foreignKey: 'project_id', as: 'Opportunities' });
ProjectOpportunity.belongsTo(Project, { foreignKey: 'related_project_id', as: 'RelatedProject' });

// 项目体检 2.0（2026-10 主动能力）：每次体检一行，结构化结果存 JSON 文本列，
// 前端卡片按 /projects/:id/health-check/latest 契约读取。trigger: manual / cron / agent。
const ProjectHealthCheck = sequelize.define('ProjectHealthCheck', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  project_id: { type: DataTypes.INTEGER, allowNull: false },
  user_id: { type: DataTypes.INTEGER, allowNull: true },                  // 触发人（cron 为空）
  trigger: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'manual' },
  model: { type: DataTypes.STRING(64), allowNull: true },                 // 'rule' 或实际服务模型
  generated_by: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'rule' }, // ai / rule
  confidence: { type: DataTypes.STRING(4), allowNull: false, defaultValue: '低' },
  result_json: { type: DataTypes.TEXT, allowNull: false },
  input_fingerprint: { type: DataTypes.STRING(64), allowNull: true },     // 输入指纹：项目变更后 latest 标 stale
  feedback: { type: DataTypes.STRING(16), allowNull: true },              // useful / not_useful
  feedback_by: { type: DataTypes.INTEGER, allowNull: true },
  feedback_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'project_health_checks', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at',
  indexes: [{ fields: ['project_id', 'created_at'] }, { fields: ['created_at'] }],
});

// 周度经营洞察（2026-10 主动能力 P2）：每周五预测评估后生成一份草稿（status=pending），
// 管理员确认后才分发给各业务负责人（status=distributed）；dismissed 为驳回。
const WeeklyInsight = sequelize.define('WeeklyInsight', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  week_start: { type: DataTypes.DATEONLY, allowNull: false, unique: true },
  week_end: { type: DataTypes.DATEONLY, allowNull: false },
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'pending' }, // pending / distributed / dismissed
  generated_by: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'rule' },
  model: { type: DataTypes.STRING(64), allowNull: true },
  result_json: { type: DataTypes.TEXT, allowNull: false },
  confirmed_by: { type: DataTypes.INTEGER, allowNull: true },
  confirmed_at: { type: DataTypes.DATE, allowNull: true },
  distributed_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
}, { tableName: 'weekly_insights', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

// 数据范围全局守卫（2026-10 M2）：有数据范围的模型挂 beforeFind/beforeCount，默认只计数记日志（SCOPE_GUARD_MODE=warn），
// 不改变查询。见 utils/scopeGuard.js；计数在 GET /api/system/scope-guard（管理员）。
require('../utils/scopeGuard').install({
  Project, Kpi, Performance, MonthlyTask, Achievement, WeeklyReport, ActionItem, RiskRegister, CpsDailyMetric, CpsAlertEvent,
});

module.exports = {
  ProjectHealthCheck,
  WeeklyInsight,
  ProjectOpportunity,
  ScheduledRun, NotificationDelivery,
  sequelize,
  Department,
  User,
  Kpi,
  Project,
  ProjectCycleGoal,
  Performance,
  MonthlyTask,
  Achievement,
  WeeklyReport,
  ReportAsset,
  AuditLog,
  QuarterArchive,
  ProjectUpdateLog,
  ActionItem,
  RiskRegister,
  AiCallLog,
  AiResultCache,
  AiUserDigest,
  AiUserDigestItem,
  AiFeedback,
  AiConversation,
  AiMessage,
  RefreshToken,
  DeviceToken,
  CpsChannel,
  CpsProduct,
  CpsDailyMetric,
  CpsDailyMetricSnapshot,
  CpsUploadLog,
  CpsAlertRule,
  CpsAlertEvent,
  CpsPayChannel,
  CpsRenewalCohort,
  CpsIntelFeed, CpsComplaint,
  CpsInsight, CpsDailyBrief, CpsAction, CPS_LIVING_DEFS,
  AsoProduct,
  AsoKeyword,
  AsoDailyKeywordMetric,
  AsoCampaign,
  AsoCampaignKeyword,
  AsoCampaignDailyPlan,
  AsoProductBaselineMetric,
  AsoMetadataVersion,
  AsoSnapshot,
  AsoImportLog,
  AgentIdentity,
  AgentRequest,
  AgentOperationDraft,
  AgentOperationEffect,
  Notification,
  NotificationMute,
  NotificationPreference,
  ForecastSnapshot,
  ForecastAlertRule,
  ForecastAlertEvent,
  ForecastEvalRun,
  ForecastBacktestRun,
  EmailLog
};
