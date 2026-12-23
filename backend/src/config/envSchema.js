/**
 * 环境变量清单（2026-10 L13）
 * ------------------------------------------------------------------
 * 代码实际读取的全部 env 键（backend/src 与 backend/config 里 grep `process.env.X` 得出），附说明与默认值。
 * 用途两个：
 *   1. 启动时 warnMissingCritical() 只打印「关键键缺失」警告，**不退出、不改变任何行为**；
 *   2. test/envSchema.test.js 守卫：代码新读了一个键却没登记 / 登记了却没人读，单测失败。
 * .env.example 的「env schema 补全」段落按本清单补齐（集成时由人工同步，不自动生成）。
 *
 * critical：缺了功能会静默降级、而且没人会注意到的键。只在非测试环境检查。
 */

const ENV_SCHEMA = [
  // ── 运行时 ──
  { key: 'NODE_ENV', group: 'runtime', default: '(未设)', desc: 'production / development / test；test 时数据库默认 :memory:' },
  { key: 'PORT', group: 'runtime', default: '58931', desc: 'HTTP 端口（生产必须 58931，隧道指向它）' },
  { key: 'BIND_HOST', group: 'runtime', default: '127.0.0.1', desc: '监听地址；只绑回环，外网经 cloudflared' },
  { key: 'TZ', group: 'runtime', default: 'Asia/Shanghai', desc: '进程时区（app.js 启动时兜底设置）' },
  { key: 'APP_TIMEZONE', group: 'runtime', default: 'Asia/Shanghai', desc: '业务时区（businessDate）；优先于 BUSINESS_TIMEZONE' },
  { key: 'BUSINESS_TIMEZONE', group: 'runtime', default: 'Asia/Shanghai', desc: '业务时区（旧名，兼容）' },
  { key: 'DOTENV_PATH', group: 'runtime', default: 'backend/.env', desc: '替代 env 文件（隔离验收实例用）' },
  { key: 'FRONTEND_BUILD_PATH', group: 'runtime', default: 'frontend/build', desc: '静态前端目录' },
  { key: 'AUDIT_MODE', group: 'runtime', default: '(未设)', desc: '=1 隔离验收：不注册 cron、告警只记日志不外发' },
  { key: 'RATE_LIMIT_MAX', group: 'runtime', default: '见 app.js', desc: '全局限流上限' },
  { key: 'HEALTH_RATE_LIMIT_MAX', group: 'runtime', default: '见 app.js', desc: '/health 限流上限' },
  { key: 'SCOPE_GUARD_MODE', group: 'runtime', default: 'warn', desc: '数据范围全局守卫：off / warn（只计数记日志）/ enforce（裸查询抛错，默认不开）' },

  // ── 数据库 ──
  { key: 'DB_DIALECT', group: 'db', default: 'postgres（test 下 sqlite）', desc: '生产是 sqlite；漏配会去连 Postgres', critical: true },
  { key: 'DB_STORAGE', group: 'db', default: 'backend/growth_system.sqlite', desc: 'SQLite 文件路径' },
  { key: 'DB_HOST', group: 'db', default: 'localhost', desc: 'Postgres 主机（未使用形态）' },
  { key: 'DB_PORT', group: 'db', default: '5432', desc: 'Postgres 端口' },
  { key: 'DB_NAME', group: 'db', default: 'growth_system', desc: 'Postgres 库名' },
  { key: 'DB_USER', group: 'db', default: 'growth', desc: 'Postgres 用户' },
  { key: 'DB_PASSWORD', group: 'db', default: '(未设)', desc: 'Postgres 密码；production + postgres 时必填' },

  // ── 认证与账号 ──
  { key: 'JWT_SECRET', group: 'auth', default: '(内置开发密钥)', desc: 'JWT 签名密钥；生产必须是强随机值', critical: true },
  { key: 'JWT_EXPIRES_IN', group: 'auth', default: '7d', desc: '旧式长令牌有效期' },
  { key: 'JWT_ACCESS_EXPIRES_IN', group: 'auth', default: '15m', desc: 'access token 有效期' },
  { key: 'REFRESH_ROTATION_GRACE_MS', group: 'auth', default: '见 refreshTokenService', desc: 'refresh 轮换宽限（多端并发刷新）' },
  { key: 'ENABLE_PUBLIC_REGISTER', group: 'auth', default: 'false', desc: '是否开放公开注册' },
  { key: 'DEFAULT_SEED_PASSWORD', group: 'auth', default: '(随机)', desc: '种子账号初始密码' },
  { key: 'ALLOW_INSECURE_DEFAULT_SEED', group: 'auth', default: 'false', desc: '仅本地调试：允许弱默认种子密码' },

  // ── AI ──
  { key: 'AI_LLM_PROVIDER', group: 'ai', default: 'openai-compatible', desc: '日志里的主通道标签' },
  { key: 'AI_LLM_API_KEY', group: 'ai', default: '(空=AI 关闭，走规则版)', desc: '主模型网关 key', critical: true },
  { key: 'AI_LLM_MODEL', group: 'ai', default: 'cn/deepseek-v4.1-flash', desc: '主模型' },
  { key: 'AI_LLM_BASE_URL', group: 'ai', default: 'http://127.0.0.1:8319', desc: '本机 ai-gateway（带不带 /v1 均可）' },
  { key: 'AI_LLM_MAX_TOKENS', group: 'ai', default: '2048', desc: '默认 max_tokens' },
  { key: 'AI_LLM_TEMPERATURE', group: 'ai', default: '0.5', desc: '默认温度（结构化调用另设 0.2）' },
  { key: 'AI_LLM_REASONING_EFFORT', group: 'ai', default: 'none', desc: '思考档；开启后超时下限 90s' },
  { key: 'AI_ASSISTANT_MODEL', group: 'ai', default: 'cn/kimi-k3.1-pro-highspeed', desc: 'AI 助理（工具循环）专用思考模型' },
  { key: 'AI_ASSISTANT_REASONING_EFFORT', group: 'ai', default: 'high', desc: 'AI 助理思考档' },
  { key: 'AI_PROACTIVE_REASONING_EFFORT', group: 'ai', default: 'medium', desc: '主动分析（项目体检 / 周度洞察）思考档' },
  { key: 'AI_WEB_SEARCH_DAILY_LIMIT', group: 'ai', default: '30', desc: 'AI 助理联网检索每人每日次数上限' },
  { key: 'AI_LLM_FALLBACK_MODELS', group: 'ai', default: '(空)', desc: '同网关兜底模型，逗号分隔，@effort 指定思考档' },
  { key: 'AI_LLM_EXTERNAL_FALLBACK_BASE_URL', group: 'ai', default: 'https://api.deepseek.com', desc: '网关整体挂掉时的直连兜底' },
  { key: 'AI_LLM_EXTERNAL_FALLBACK_API_KEY', group: 'ai', default: '(空=不启用)', desc: '直连兜底 key' },
  { key: 'AI_LLM_EXTERNAL_FALLBACK_MODEL', group: 'ai', default: 'deepseek-v4-flash', desc: '直连兜底模型' },
  { key: 'AI_LLM_EXTERNAL_FALLBACK_REASONING_EFFORT', group: 'ai', default: '(空)', desc: '直连兜底思考档' },
  { key: 'AI_LLM_STREAM_USAGE', group: 'ai', default: '(未设)', desc: '=1 时流式请求带 stream_options.include_usage，让副驾流式调用也落 token' },
  { key: 'AI_SIDE_CAR_ENABLED', group: 'ai', default: 'true', desc: 'AI 旁路增强总开关' },
  { key: 'AI_PERSONAL_DIGEST_ENABLED', group: 'ai', default: 'true', desc: 'AI 个人提醒' },
  { key: 'AI_WEEKLY_OPERATING_BRIEF_ENABLED', group: 'ai', default: 'true', desc: 'AI 备会分析' },

  // ── Agent / 外部服务 ──
  { key: 'AGENT_FEATURE_ENABLED', group: 'agent', default: 'true', desc: '外部 Agent 输入助手开关' },
  { key: 'AGENT_DRAFT_TTL_MINUTES', group: 'agent', default: '30', desc: 'Agent 草稿有效期' },
  { key: 'BACKUP_LOCAL_DIR', group: 'jobs', default: 'backend/backups', desc: 'SQLite 本地/外置主快照目录（供备份脚本与健康脉冲只读检查）' },
  { key: 'COMPASS_URL', group: 'external', default: '(空=市场验证未配置)', desc: '商机罗盘地址' },
  { key: 'COMPASS_USER', group: 'external', default: '(空)', desc: '罗盘服务账号' },
  { key: 'COMPASS_PASSWORD', group: 'external', default: '(空)', desc: '罗盘服务账号密码' },
  { key: 'COMPASS_TIMEOUT_MS', group: 'external', default: '20000', desc: '罗盘请求超时' },
  { key: 'SEARCH_API_PROVIDER', group: 'external', default: '(空=只用内部来源)', desc: '联网检索供应商，逗号分隔按顺序切换：tavily / exa / bocha / serper' },
  { key: 'SEARCH_API_KEY', group: 'external', default: '(空)', desc: '联网检索 key（只给配置里的第一家供应商）' },
  { key: 'SEARCH_API_KEY_TAVILY', group: 'external', default: '(空)', desc: 'Tavily 专用 key（多供应商时用）' },
  { key: 'SEARCH_API_KEY_EXA', group: 'external', default: '(空)', desc: 'Exa 专用 key（多供应商时用）' },
  { key: 'SEARCH_API_KEY_BOCHA', group: 'external', default: '(空)', desc: '博查专用 key（多供应商时用）' },
  { key: 'SEARCH_API_KEY_SERPER', group: 'external', default: '(空)', desc: 'Serper 专用 key（多供应商时用）' },
  { key: 'SEARCH_API_TIMEOUT_MS', group: 'external', default: '12000', desc: '联网检索单次尝试超时' },
  { key: 'SEARCH_API_MAX_RESULTS', group: 'external', default: '10', desc: '联网检索条数' },
  { key: 'SEARCH_API_RETRIES', group: 'external', default: '1', desc: '联网检索单供应商重试次数' },
  { key: 'SEARCH_API_BUDGET_MS', group: 'external', default: '25000', desc: '联网检索单次调用总预算（超时后不再切换供应商）' },
  { key: 'SEARCH_DAILY_LIMIT_PER_USER', group: 'external', default: '20', desc: '每人每日搜商机次数' },
  { key: 'SEARCH_TIME_RANGE_DAYS', group: 'external', default: '30', desc: '联网检索时间窗' },
  { key: 'HEALTH_CHECK_DAILY_LIMIT_PER_USER', group: 'external', default: '10', desc: '每人每日项目体检次数' },
  { key: 'HEALTH_CHECK_BATCH_MAX', group: 'external', default: '15', desc: '周一项目体检批量上限' },

  // ── 通知 ──
  { key: 'POPO_APP_KEY', group: 'notify', default: '(空=POPO 不可用)', desc: 'POPO 机器人 appKey', critical: true },
  { key: 'POPO_APP_SECRET', group: 'notify', default: '(空)', desc: 'POPO 机器人 appSecret', critical: true },
  { key: 'POPO_BASE_URL', group: 'notify', default: 'https://open.popo.netease.com', desc: 'POPO 开放平台地址' },
  { key: 'POPO_ADMIN_RECEIVER', group: 'notify', default: '(空=管理员告警只记日志)', desc: '管理员告警接收人（邮箱或群 sessionId）', critical: true },
  { key: 'POPO_BUSINESS_DAILY_CAP', group: 'notify', default: '见 popoDeliveryService', desc: '每人每日业务 POPO 上限' },
  { key: 'POPO_CHANNEL_SUMMARY_USERS', group: 'notify', default: '(空)', desc: '渠道摘要 POPO 收件白名单' },
  { key: 'POPO_LEDGER_DIR', group: 'notify', default: 'backend/data/popo-ledger', desc: 'POPO 外发账本目录' },
  { key: 'GROWTH_PUSH_TARGET_USERNAME', group: 'notify', default: 'yuanbo', desc: '公司级负责人（推送目标账号）' },
  { key: 'FEISHU_WEBHOOK_URL', group: 'notify', default: '(空)', desc: '飞书 webhook（管理员告警兜底）' },
  { key: 'NOTIFY_EMAIL_DOMAINS', group: 'notify', default: '(空=不限)', desc: '通知邮箱允许的域名' },
  { key: 'CLAW_MAIL_USER', group: 'notify', default: '(空)', desc: 'Claw 邮箱账号（主邮件通道）' },
  { key: 'CLAW_MAIL_APIKEY', group: 'notify', default: '(空)', desc: 'Claw 邮箱 API key' },
  { key: 'SMTP_HOST', group: 'notify', default: '(空)', desc: 'SMTP 兜底主机' },
  { key: 'SMTP_PORT', group: 'notify', default: '见 emailService', desc: 'SMTP 端口' },
  { key: 'SMTP_SECURE', group: 'notify', default: '按端口推断', desc: 'SMTP TLS' },
  { key: 'SMTP_USER', group: 'notify', default: '(空)', desc: 'SMTP 用户' },
  { key: 'SMTP_PASS', group: 'notify', default: '(空)', desc: 'SMTP 密码' },
  { key: 'MAIL_FROM', group: 'notify', default: 'SMTP_USER', desc: '发件人' },
  { key: 'APNS_KEY_ID', group: 'notify', default: '(空=iOS 推送空跑)', desc: 'APNs key id' },
  { key: 'APNS_TEAM_ID', group: 'notify', default: '(空)', desc: 'APNs team id' },
  { key: 'APNS_KEY_PATH', group: 'notify', default: '(空)', desc: 'APNs .p8 路径' },
  { key: 'APNS_BUNDLE_ID', group: 'notify', default: '(空)', desc: 'iOS bundle id' },
  { key: 'APNS_ENV', group: 'notify', default: 'sandbox', desc: 'APNs 环境 sandbox / production' },
  { key: 'APP_PUBLIC_URL', group: 'notify', default: '(空)', desc: '通知里的外链前缀' },

  // ── 定时 / 业务 ──
  { key: 'FORECAST_CRON_ENABLED', group: 'jobs', default: '开启', desc: '预测快照 cron 开关' },
  { key: 'FORECAST_SNAPSHOT_ON_WRITE', group: 'jobs', default: '见 forecastSnapshotService', desc: '录入后防抖重算快照' },
  { key: 'FORECAST_SNAPSHOT_DEBOUNCE_MS', group: 'jobs', default: '90000', desc: '录入后重算快照的防抖' },
  { key: 'PROACTIVE_CRON_ENABLED', group: 'jobs', default: '开启', desc: '主动能力 cron（体检/商机巡查/周洞察）开关' },
  { key: 'HEARTBEAT_BASE_URL', group: 'jobs', default: '(空=不发心跳)', desc: '外部心跳接收端（healthchecks.io 风格），定时任务/备份/自愈开始成功失败各 ping 一次' },
  { key: 'HEARTBEAT_SLUG_PREFIX', group: 'jobs', default: '(空)', desc: '心跳 slug 前缀' },
  { key: 'NOTIFY_DIGEST_WINDOW_MIN', group: 'jobs', default: '30', desc: '同人同类通知合并摘要窗口（分钟）' },
  { key: 'NOTIFY_THROTTLE_DB_TIMEOUT_MS', group: 'jobs', default: '3000', desc: '通知节流落库查询超时，超时退回进程内节流' },
  { key: 'CN_HOLIDAYS_FILE', group: 'jobs', default: '(空=内置日历)', desc: '节假日日历 JSON（同年份整体覆盖内置数据）' },
  { key: 'CPS_RESEARCH_SENSITIVE_USERS', group: 'jobs', default: '见 cpsAccess', desc: '可见 CPS 研究台敏感字段的账号' },
  { key: 'CPS_INSIGHTS_LLM_TIMEOUT_MS', group: 'jobs', default: '120000', desc: 'CPS 每日分析员（活系统一期）单次 AI 调用的总超时；超时即降级为规则版简报，不拖住 09:00 哨兵推送' },
  { key: 'CPS_INTEL_FETCH_TIMEOUT_MS', group: 'jobs', default: '8000', desc: '作战室人工投喂抓取链接正文的超时（只收 http(s)、拒绝内网地址）' },
  { key: 'EXCEL_MAX_ROWS', group: 'jobs', default: '见 safeExcel', desc: 'Excel 导入行数上限' },
  { key: 'EXCEL_MAX_UNCOMPRESSED_BYTES', group: 'jobs', default: '见 safeExcel', desc: 'Excel 解压体积上限' },
  { key: 'PUPPETEER_IDLE_TIMEOUT_MS', group: 'jobs', default: '见 reportScreenshotService', desc: '截图浏览器空闲回收' },
  { key: 'PUPPETEER_NO_SANDBOX', group: 'jobs', default: 'root 下自动', desc: 'Chromium --no-sandbox' },
];

function criticalKeys() {
  return ENV_SCHEMA.filter((e) => e.critical).map((e) => e.key);
}

function missingCritical(env = process.env) {
  return ENV_SCHEMA.filter((e) => e.critical && !String(env[e.key] || '').trim());
}

/** 启动时调用：只打印警告，不退出、不改行为。返回缺失的键名。 */
function warnMissingCritical(env = process.env, log = console.warn) {
  if (env.NODE_ENV === 'test') return [];
  const missing = missingCritical(env);
  if (missing.length) {
    log(`[配置] 关键环境变量缺失（服务照常启动，相关功能会降级）：${missing.map((e) => `${e.key}（${e.desc}）`).join('；')}`);
  }
  return missing.map((e) => e.key);
}

module.exports = { ENV_SCHEMA, criticalKeys, missingCritical, warnMissingCritical };
