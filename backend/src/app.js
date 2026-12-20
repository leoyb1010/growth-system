// 从 backend/.env 加载环境变量（置于最顶部，确保 config/database、aiLLMProvider 等在 require 时即可读到）
// override:true 让 backend/.env 成为唯一配置真源，避免 pm2 在首次启动时烤死的旧变量（如失效的 API Key）与 .env 漂移
// DOTENV_PATH：测试/隔离实例可指定替代 env 文件（如本机并行起验证实例），未设置时行为不变。
// override:true 保证 .env 始终赢过 pm2 残留环境，勿改。
require('dotenv').config({ path: process.env.DOTENV_PATH || require('path').resolve(__dirname, '../.env'), override: true });
// 季度进度、日报「昨天」、moment() 等仍按进程本地时间计算：服务器不在东八区（如 Docker 默认 UTC）时会整体错 8 小时。
process.env.TZ = process.env.TZ || process.env.APP_TIMEZONE || 'Asia/Shanghai';
// 关键环境变量缺失只打印警告、不退出（L13，清单见 config/envSchema.js）
require('./config/envSchema').warnMissingCritical();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const bcrypt = require('bcryptjs');
const multer = require('multer');

const { sequelize, Department, User } = require('./models');
const routes = require('./routes');
const { initCronJobs } = require('./services/cronService');
const { initCpsCron } = require('./services/cpsCronService');
const { initForecastCron } = require('./services/forecastCronService');
const { initWorkReminderCron } = require('./services/workReminderService');
const { initProactiveCron } = require('./services/proactiveCronService');
const { closeBrowser } = require('./services/reportScreenshotService');
const { dbWriteGuard, dbReadOnlyGuard, checkDbWritable, periodicCheck } = require('./middleware/dbHealthCheck');

const app = express();
if (process.env.NODE_ENV !== 'test') {
  try {
    const { monitorEventLoopDelay } = require('perf_hooks');
    const elMonitor = monitorEventLoopDelay({ resolution: 20 });
    elMonitor.enable();
    const elTimer = setInterval(() => {
      const maxMs = Math.round(elMonitor.max / 1e6);
      if (maxMs >= 2000) {
        console.warn(JSON.stringify({ type: 'event_loop_lag', ts: new Date().toISOString(), max_ms: maxMs, p99_ms: Math.round(elMonitor.percentile(99) / 1e6) }));
      }
      elMonitor.reset();
    }, 30000);
    elTimer.unref?.();
  } catch (_) { /* perf_hooks unavailable */ }
}
const PORT = process.env.PORT || 58931;
let httpServer = null; // shutdown() 需要它来 close()

// 慢请求日志：最先挂载，量的是整条中间件链的耗时；超过 SLOW_REQUEST_MS（默认 1000ms）写一行 warn。
// 只记方法 / 路由模板（无查询串）/ 状态码 / 耗时 / 用户 id，见 middleware/slowRequestLog.js。
app.use(require('./middleware/slowRequestLog').createSlowRequestLogger());

// HTTP 响应压缩（gzip/br）：前端入口包 ~1.24MB → ~390KB，首屏下载提速约 3 倍。
// 用 try/require 优雅降级：若服务器尚未 `npm install compression`，不阻断启动，仅跳过压缩。
let compression = null;
try {
  compression = require('compression');
} catch (e) {
  console.warn('[perf] compression 未安装，跳过响应压缩（请在 backend 下执行 npm install）');
}
if (compression) {
  app.use(compression({
    filter(req, res) {
      if (req.path && req.path.includes('stream')) return false;
      const ctype = res.getHeader('Content-Type');
      if (ctype && String(ctype).includes('text/event-stream')) return false;
      return compression.filter(req, res);
    },
  }));
}

// 安全中间件
app.use(helmet({
  hsts: {
    maxAge: 31536000,        // 1年（与 leonote.top 对齐）
    includeSubDomains: true,
    preload: true
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  frameguard: { action: 'deny' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      imgSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      upgradeInsecureRequests: [],
    }
  }
}));

// 信任 Cloudflare Tunnel 代理，使限流器能正确识别真实 IP
app.set('trust proxy', 1);

// 限流 - 全局默认
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15分钟
  // 每个IP最多1000请求。生产不设 RATE_LIMIT_MAX，取默认值，行为与此前一致；
  // 只有本地验收实例（独立端口 + 独立库副本）才会把它调高，避免自动化验收
  // 与真实用户共用配额。
  max: Number(process.env.RATE_LIMIT_MAX) || 1000,
  message: { code: 429, data: null, message: '请求过于频繁，请稍后再试' }
});
// 只对 /api 限流：静态资源(/assets、index.html)、SPA 回退、/health 不应消耗 API 配额，
// 否则同办公室多人经隧道同 IP 出口、频繁刷新时会误伤把 API 打成 429。
app.use('/api', limiter);

// 限流 - 登录接口：双层防线（按 IP+账号 5次/分 + 按纯 IP 30次/10分，成功登录不消耗共享出口配额，拒绝非字符串数组绕过）
const loginPerAccountLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const u = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase().slice(0, 64) : '__invalid__';
    return `${req.ip}:${u}`;
  },
  message: { code: 429, data: null, message: '登录尝试过于频繁，请1分钟后再试' }
});
const loginPerIpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true,
  message: { code: 429, data: null, message: '当前网络登录失败次数过多，请稍后再试' }
});
const loginLimiter = (req, res, next) => loginPerIpLimiter(req, res, (err) => (err ? next(err) : loginPerAccountLimiter(req, res, next)));

// 限流 - 注册接口：防批量注册滥用
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1小时
  max: 3, // 最多3次注册尝试
  message: { code: 429, data: null, message: '注册请求过于频繁，请稍后再试' }
});

// 限流 - AI 接口：防滥用（LLM调用有成本）
const aiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: process.env.AUDIT_MODE === '1' ? 100000 : 20, // 隔离遍历不挤占生产限额；生产仍每分钟20次
  message: { code: 429, data: null, message: 'AI请求过于频繁，请稍后再试' }
});

// 限流 - AI 流式接口：更严格的限制（长连接消耗更大）
const aiStreamLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10, // 流式接口最多10次/分钟
  message: { code: 429, data: null, message: 'AI流式请求过于频繁，请稍后再试' }
});

// 限流 - 导入接口：防批量冲击
const importLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: 10, // 最多10次导入
  message: { code: 429, data: null, message: '导入操作过于频繁，请稍后再试' }
});

// 限流 - Agent 公开端点（/agent/inbound、/agent/bind/complete）：
// 这两个端点无需登录即可调用。bind/complete 的 6 位绑定码若不限流可被暴力枚举（账号接管风险），
// inbound 在校验身份前即写入 AgentRequest 行，未限流时可被匿名刷库（存储放大/DoS）。
const agentPublicLimiter = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: 15, // 每IP每分钟最多15次（绑定/入站本就低频）
  message: { code: 429, data: null, message: 'Agent 请求过于频繁，请稍后再试' }
});

// 限流 - /health（2026-09-02 审计，低危）：
// 这个端点公网可达、无需鉴权、且每次都真查一次库，此前不在任何限流里，等于一个免费的探测/压库入口。
//
// 阈值的取法要看清两边的代价不对称：挡住刷探针是**低危**收益，而把部署流水线卡成
// 429 会让健康检查全轮失败 → **自动回滚一个其实健康的新版本**，是严重后果。
// 所以宁可放宽也不要卡紧。真实调用方（都从 127.0.0.1 走，共用一个计数桶）：
//   · auto-deploy.yml：健康循环最多 10 次 + 版本号 1 次 + 回滚复检 6 次 + 告警探活 1 次
//   · health-check.sh 哨兵：每 5 分钟 3 次（连续 3 次抗抖）
//   · 人工排查若干
// 单分钟最坏叠加约 20 次。取 120 次/分/IP ≈ 6 倍余量；而脚本化轰击是每分钟成千上万次，
// 120 依然拦得死。cloudflared 隧道进来的公网流量按 X-Forwarded-For 分桶，与本机探针互不挤占计数。
//
// 【勿动返回体】status / db_writable / frontend_ready / version 是部署门禁与哨兵的判据，
// 结构一旦变化会被判成不健康 → 误回滚。
const healthLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.HEALTH_RATE_LIMIT_MAX) || 120,
  message: { code: 429, data: null, message: '健康检查请求过于频繁，请稍后再试' }
});

// CORS（同源模式无需跨域，仅开发环境需要）
app.use(cors({
  origin: process.env.NODE_ENV === 'production' ? false : ['http://localhost:3000', 'http://localhost:3456'],
  credentials: true
}));

// 解析请求体（2026-09-23 v1.101.0：默认收紧到 2MB）
// 解析发生在鉴权之前：此前全局 10MB 意味着任何人（包括未登录请求）每次都能让服务
// 反序列化 10MB JSON。唯一真正需要大包体的是周报附图上传（单图 ≤5MB，base64 后约 6.7MB），
// 只对它放宽；其余接口 2MB 绰绰有余（周报正文、批量指标都在几十 KB 量级）。
const LARGE_BODY_ROUTE = /^\/api\/weekly-reports\/[^/]+\/assets(?:\/[^/]+)?\/?$/;
const jsonLarge = express.json({ limit: '10mb' });
// 仅回调需要原始字节参与签名，且限制为小型事件。
app.use('/api/popo/webhook', express.json({ limit: '128kb', verify(req, res, buf) { req.popoRawBody = buf.toString(); } }));
const jsonDefault = express.json({ limit: '2mb' });
app.use((req, res, next) => (LARGE_BODY_ROUTE.test(req.path) ? jsonLarge : jsonDefault)(req, res, next));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// DB 写入守卫：写操作前检查 SQLITE_READONLY 状态
app.use(dbWriteGuard);
app.use('/api/popo', require('./routes/popoRoutes'));

// 静态文件（导出文件、周报文件）—— 已移除直接静态服务，改为 API 鉴权下载
// 旧方式：app.use('/uploads', express.static(...)) — 任何人知道URL就能下载
// 新方式：通过 /api/files/exports/:filename 和 /api/files/weekly-reports/:filename 鉴权后下载

// API 路由（传入精细化限流器）
app.use('/api', routes({
  loginLimiter,
  registerLimiter,
  aiLimiter,
  aiStreamLimiter,
  importLimiter,
  agentPublicLimiter
}));

// 前端产物存在性的惰性重查（10 秒 TTL）。
// indexHtmlExists 在启动时算一次，SPA 回退是热路径不宜每次 stat；
// 但健康检查需要「现在到底有没有」——产物重建后健康位必须能自己翻回来。
let _feCheckAt = 0;
let _feCheckVal = false;
// 前端产物目录：默认 frontend/build。部署前页面冒烟用 FRONTEND_BUILD_PATH 指向「已构建、尚未切换上线」的新产物
// （scripts/verify/ci-page-smoke.sh）；生产进程不设这个变量，行为不变。
const FRONTEND_BUILD_DIR = process.env.FRONTEND_BUILD_PATH
  ? path.resolve(process.env.FRONTEND_BUILD_PATH)
  : path.join(__dirname, '../../frontend/build');

function frontendReadyNow() {
  const now = Date.now();
  if (now - _feCheckAt < 10 * 1000) return _feCheckVal;
  _feCheckAt = now;
  try {
    _feCheckVal = require('fs').existsSync(path.join(FRONTEND_BUILD_DIR, 'index.html'));
  } catch (e) {
    _feCheckVal = false;
  }
  return _feCheckVal;
}

// 健康检查（含 DB 可达性、写入状态、前端产物）
//
// 这个端点是部署回滚门与 crontab 自愈的唯一判据，所以它必须真的**做事**：
//  - 真查一次库（只 SELECT，不写，避免每 30 秒的心跳把 WAL 撑大）；
//  - 报告 dbReadOnly 标志位——它现在由下方的定时 periodicCheck 主动维护，
//    不再依赖"恰好有人发了个写请求"才翻转；
//  - 确认前端产物还在：回滚路径里 vite build 失败会留下被清空的 build 目录，
//    此时全站 404，而只看进程活没活的探针照样判 OK；
//  - 任一项不满足返回 503。返回 200 就等于告诉部署流程"这版能用"，不能轻易给。
// 启动时钉住的版本号：部署门禁的「线上当前版本」基线必须来自**正在跑的进程**。
// /api/changelog 是首请求才读盘的惰性缓存，reset --hard 之后冷缓存会读到磁盘上的
// 新 changelog——基线=本次版本 → 正常发版被误判「未递增」，还把未上线版本号灌进
// 旧进程缓存触发假更新弹窗（2026-08-29 审计 S-2）。这里在 require 时读一次并钉死，
// 进程活多久它就是多久前启动时的版本，与磁盘后续怎么变无关。
const BOOT_VERSION = (() => {
  try { return require('../package.json').version || ''; } catch (e) { return ''; }
})();

app.get('/health', healthLimiter, async (req, res) => {
  const { isDbReadOnly } = require('./middleware/dbHealthCheck');
  const llmProvider = require('./ai/services/aiLLMProvider');

  let dbReachable = true;
  try {
    await sequelize.query('SELECT 1');
  } catch (e) {
    dbReachable = false;
    // 审计 M-14：/health 无鉴权、公网可达，DB 报错原文（含数据库文件绝对路径、
    // SQLITE_* 错误码与表名）绝不能回给匿名调用方。运维要看细节就看进程日志。
    console.error('/health 数据库探测失败:', e);
  }

  let dbWritable = true;
  try { dbWritable = !isDbReadOnly(); } catch (e) { /* 标志位不可读时不误判为故障 */ }

  // 不能只用启动时缓存的那个判定：产物被重建后，健康位要能自己翻回来，
  // 否则「修好了但仍报 503」会继续触发自愈重启。带 10 秒 TTL 的惰性重查，
  // 既不让 SPA 回退那条热路径每请求都 stat，也不会一错错到下次重启。
  const frontendOk = frontendReadyNow();
  const healthy = dbReachable && dbWritable && frontendOk;

  // reasons 是回给匿名调用方的 message：只说「哪一项不健康」，不带任何底层错误原文（M-14）
  const reasons = [];
  if (!dbReachable) reasons.push('数据库不可达');
  if (!dbWritable) reasons.push('数据库只读，写入功能不可用');
  if (!frontendOk) reasons.push('前端产物缺失（index.html 不存在），页面会 404');

  res.status(healthy ? 200 : 503).json({
    code: healthy ? 0 : 1,
    data: {
      status: healthy ? 'ok' : 'degraded',
      db_reachable: dbReachable,
      db_writable: dbWritable,
      frontend_ready: frontendOk,
      // 启动时钉住，供部署门禁当递增基线用；不参与健康判定
      version: BOOT_VERSION,
      // 只回可用性（2026-09-11 审计 L-2）：provider/model/baseUrl/lastError 是匿名可达的供应商指纹
      ai_llm: (({ configured, available }) => ({ configured: !!configured, available: !!available }))(llmProvider.getStatus() || {}),
      time: new Date().toISOString()
    },
    message: healthy ? '服务正常' : reasons.join('；')
  });
});

// 前端静态文件托管（Vite 构建产物）
// 静态文件服务的唯一出处（根目录 proxy-server.js 早已停用，2026-09-23 删除）。
const frontendBuildPath = FRONTEND_BUILD_DIR;
// index.html existence uses the shared short-TTL readiness check, including after a rebuild.
const indexHtmlPath = path.join(frontendBuildPath, 'index.html');

// /assets/* — Vite 带 content hash 的文件（如 index-_NPr1ogI.js），可长缓存 1 年
// CF 边缘缓存 + 浏览器强缓存 = 静态资源秒开
app.use('/assets', express.static(path.join(frontendBuildPath, 'assets'), {
  immutable: true,
  maxAge: '365d',
  setHeaders: (res, filePath) => {
    // .map 文件（source map）：不缓存，避免暴露源码
    if (filePath.endsWith('.map')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));
// 发版后旧页面再请求已删除的哈希分包：必须是 404，不能落到 SPA 回退拿到 200 的 index.html。
app.use('/assets', (req, res) => res.status(404).end());

// /icons, /favicon.ico, /manifest.webmanifest 等其他前端静态资源，短缓存 1 小时
// 注意：index.html 由下方专用路由处理（no-cache），这里排除它
app.use(express.static(frontendBuildPath, {
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (/(?:^|[\\/])(?:sw|pwa-revision)\.js$/.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// index.html 不缓存，确保每次都获取最新的 JS hash
app.get('/', (req, res) => {
  if (frontendReadyNow()) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(indexHtmlPath);
  } else {
    res.status(404).send('Frontend not built');
  }
});
// SPA 回退：所有非 API、非静态文件的 GET 请求返回 index.html
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/') || req.path.startsWith('/weekly-reports/')) {
    return next();
  }
  if (frontendReadyNow()) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.sendFile(indexHtmlPath);
  } else {
    next();
  }
});

// Body parser failures are client errors, not server faults; never echo request contents.
app.use((err, req, res, next) => {
  const clientErrors = {
    'entity.parse.failed': [400, '请求 JSON 格式不正确'],
    'entity.too.large': [413, '请求内容过大'],
    'request.aborted': [400, '请求已中断'],
    'encoding.unsupported': [415, '不支持的请求编码'],
    'charset.unsupported': [415, '不支持的字符编码'],
  };
  const failure = clientErrors[err.type];
  if (failure) return res.status(failure[0]).json({ code: failure[0], data: null, message: failure[1] });
  next(err);
});

// 错误处理
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? '上传文件不能超过10MB'
      : '文件上传失败';
    return res.status(400).json({ code: 1, data: null, message });
  }
  next(err);
});
// 第一层：SQLITE_READONLY 专用拦截（在通用 500 之前）
app.use(dbReadOnlyGuard);
// 第二层：通用错误兜底
// 中间件抛出的客户端错误（body-parser 的 413/400、路由参数解码失败的 400 等）带着 status，
// 按原状态回，不记堆栈——此前一律 500 + 整段堆栈，扫描器流量淹没真实错误，超限导入也只看到「服务器内部错误」
const CLIENT_ERROR_MESSAGES = { 400: '请求格式不正确', 413: '提交的内容过大', 415: '不支持的内容类型' };
app.use((err, req, res, next) => {
  const status = Number(err.status || err.statusCode);
  if (status >= 400 && status < 500) {
    console.warn(`客户端错误 ${status} ${req.method} ${req.path}: ${err.message}`);
    return res.status(status).json({ code: 1, data: null, message: CLIENT_ERROR_MESSAGES[status] || '请求无法处理' });
  }
  console.error('服务器错误:', err);
  res.status(500).json({
    code: 1,
    data: null,
    message: process.env.NODE_ENV === 'development' ? err.message : '服务器内部错误'
  });
});

// ASO 产品幂等种子：确保词典/echo/翻译官默认存在
async function seedAsoProducts() {
  try {
    const { AsoProduct } = require('./models');
    const seeds = [
      { code: 'dict', name: '词典', aliases: ['网易有道词典', '有道词典'] },
      { code: 'echo', name: 'echo', aliases: ['Echo'] },
      { code: 'translator', name: '翻译官', aliases: ['有道翻译官', '翻译官'] },
    ];

    for (const item of seeds) {
      const [product] = await AsoProduct.findOrCreate({
        where: { code: item.code },
        defaults: {
          code: item.code,
          name: item.name,
          status: 'active',
          remark: `aliases=${item.aliases.join(',')}`,
        },
      });

      if (product.name !== item.name || product.status !== 'active') {
        await product.update({ name: item.name, status: 'active' });
      }
    }
  } catch (err) {
    console.error('ASO产品种子初始化失败:', err.message);
  }
}

// 启动自检：services / controllers / ai 里从 ../models 解构出来的模型名必须真实存在。
// 2026-08-22 事故：cpsRedlineService 解构了已退役的 CpsFlowDaily，require 得 undefined，
// 每次调用抛 "Cannot read properties of undefined (reading 'findAll')"，而调用方(哨兵)
// 把它 catch 成「今日无异动」——红线倒计时在生产停摆而无人察觉。这类错必须在启动时炸出来，
// 不能等某条被 catch 包住的支路默默失灵。同名回归测试在 test/ 下（部署流水线也会跑），
// 运行时这道仍保留：它拦的是「测试没覆盖到、启动才暴露」的那一类。
// 大写开头但并非模型的合法导出名（models 未导出它们，解构会拿到 undefined）
const KNOWN_NON_MODEL_NAMES = new Set(['Sequelize', 'Op', 'DataTypes', 'QueryTypes']);

function collectMissingModels() {
  const fs = require('fs');
  const models = require('./models');
  const missing = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.js')) continue;
      const src = fs.readFileSync(p, 'utf8');
      // 末尾的 (?:\/index)? 不能省：写成 require('../models/index') 是等价写法，漏了就是护栏盲区
      const re = /const\s*\{([^}]+)\}\s*=\s*require\(['"][./]*models(?:\/index)?['"]\)/g;
      let m;
      while ((m = re.exec(src))) {
        for (const raw of m[1].split(',')) {
          const name = raw.split(':')[0].trim();
          // 只查模型类(大写开头)；sequelize / Op 这类工具导出跳过
          if (!name || !/^[A-Z]/.test(name)) continue;
          // Sequelize / Op / DataTypes 是「大写但不是模型」的常见写法。models 并不导出它们，
          // 于是「大写即模型」这条启发式会把一句无害的解构变成生产拒绝启动。
          // 这类名字仍然是 undefined、仍然值得喊一声，但不该由它决定服务起不起得来。
          if (KNOWN_NON_MODEL_NAMES.has(name)) {
            if (models[name] === undefined) {
              console.warn(`[启动自检] ⚠️ ${path.relative(__dirname, p)} 从 models 解构了 ${name}，但 models 并不导出它（该处会拿到 undefined）`);
            }
            continue;
          }
          if (models[name] === undefined) missing.push(`${path.relative(__dirname, p)} → ${name}`);
        }
      }
    }
  };
  // 扫全部子目录，别只挑三个：middleware / routes / utils / migrations 同样会解构模型，
  // 而这条护栏正是为「解构了已退役模型 → 运行时 undefined → 被 catch 静默吞掉数月」造的。
  // 只扫三个目录等于对一半代码结构性失明。
  for (const entry of fs.readdirSync(__dirname, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== 'models' && entry.name !== 'node_modules') {
      walk(path.join(__dirname, entry.name));
    }
  }
  return [...new Set(missing)];
}

async function assertModelIntegrity() {
  let missing;
  try {
    missing = collectMissingModels();
  } catch (scanErr) {
    // 自检本身不该成为新的启动故障点，所以扫描失败只降级不中止。
    // 但「护栏静默失效」和「护栏通过」在日志里长得太像了——这正是本护栏要根治的病，
    // 所以必须外发一次，让人知道这一轮启动其实是裸奔的。
    console.warn('[启动自检] ⚠️ 模型引用扫描失败，本次启动未做完整性校验:', scanErr.message);
    if (process.env.AUDIT_MODE !== '1') {
      try {
        const { notifyAdmin } = require('./services/adminAlertService');
        notifyAdmin('model_integrity_scan_failed', '启动自检未能执行', `扫描失败：${scanErr.message}\n本次启动跳过了模型引用完整性校验。`).catch(() => {});
      } catch (e) { /* 告警不可用时不阻断启动 */ }
    }
    return;
  }
  if (!missing.length) {
    console.log('[启动自检] ✅ 模型引用完整性通过');
    return;
  }
  console.error('❌❌❌ 致命错误：以下文件解构了不存在的模型，运行时必然抛 undefined，且往往被 catch 静默吞掉：');
  missing.forEach((item) => console.error('❌   ' + item));
  if (process.env.AUDIT_MODE !== '1') {
    try {
      const { notifyAdmin } = require('./services/adminAlertService');
      await notifyAdmin('model_integrity_failed', '启动自检失败：引用了不存在的模型', missing.join('\n').slice(0, 1200));
    } catch (alertErr) {
      console.error('[启动自检] 告警外发失败:', alertErr.message);
    }
  }
  throw new Error(`模型引用完整性自检失败：${missing.join('; ')}`);
}

// 种子数据初始化
async function seedDatabase() {
  try {
    // 部门种子数据
    const deptCount = await Department.count();
    if (deptCount === 0) {
      await Department.bulkCreate([
        { id: 1, name: '拓展组' },
        { id: 2, name: '运营组' },
      ]);
      console.log('种子数据：已插入 2 个部门');
    }

    // 用户种子数据
    const userCount = await User.count();
    if (userCount === 0) {
      const isProduction = process.env.NODE_ENV === 'production';
      const allowInsecureSeed = process.env.ALLOW_INSECURE_DEFAULT_SEED === 'true';
      const configuredSeedPassword = process.env.DEFAULT_SEED_PASSWORD;
      const defaultPassword = configuredSeedPassword || (
        allowInsecureSeed && !isProduction
          ? '123456'
          : require('crypto').randomBytes(16).toString('hex')
      );
      const defaultHash = await bcrypt.hash(defaultPassword, 10);
      const mustChangePassword = true;
      await User.bulkCreate([
        { id: 1, username: 'admin', name: '管理员', role: 'admin', dept_id: null, password_hash: defaultHash, must_change_password: mustChangePassword },
        { id: 2, username: 'expand', name: '拓展组账号', role: 'dept', dept_id: 1, password_hash: defaultHash, must_change_password: mustChangePassword },
        { id: 3, username: 'ops', name: '运营组账号', role: 'dept', dept_id: 2, password_hash: defaultHash, must_change_password: mustChangePassword },
      ]);
      if (configuredSeedPassword) {
        console.log('种子数据：已插入 3 个默认用户（使用 DEFAULT_SEED_PASSWORD，首次登录必须改密）');
      } else if (allowInsecureSeed && !isProduction) {
        console.log('种子数据：已插入 3 个默认用户（开发显式开启 123456，首次登录必须改密）');
      } else {
        console.log('种子数据：已插入 3 个默认用户（密码已随机化，首次登录必须改密）');
      }
    }
  } catch (err) {
    console.error('种子数据初始化失败:', err.message);
  }
}

// 数据库连接并启动服务
async function startServer() {
  try {
    // 先于一切：引用了不存在的模型就别起了。部署流水线在重启后有健康检查+自动回滚，
    // 启动失败会被回滚到上一个 commit，比带着一条哑掉的支路跑几个月安全。
    await assertModelIntegrity();

    await sequelize.authenticate();
    console.log('数据库连接成功');

    // ⚠️ 关键自检：验证数据库写入权限（检测 SQLITE_READONLY 问题）
    try {
      const dialect = process.env.DB_DIALECT || 'postgres';
      if (dialect === 'sqlite') {
        await sequelize.query('PRAGMA journal_mode=WAL');
        const [results] = await sequelize.query('PRAGMA journal_mode');
        console.log(`[DB] SQLite journal_mode: ${results[0]?.journal_mode || 'unknown'}`);
        // 性能+安全加固：NORMAL 模式在 WAL 下安全，比 FULL 快 10-50 倍
        await sequelize.query('PRAGMA synchronous=NORMAL');
        // 并发等待：5 秒内重试而不是立即报 SQLITE_BUSY
        await sequelize.query('PRAGMA busy_timeout=5000');
        // 额外优化：WAL 自动检查点设为 1000 页（默认 1000，显式设置便于维护）
        await sequelize.query('PRAGMA wal_autocheckpoint=1000');
        console.log('[DB] SQLite PRAGMA加固完成: synchronous=NORMAL, busy_timeout=5000ms');

        // 主动写入测试（比 PRAGMA 更可靠地检测 SQLITE_READONLY）
        const writable = await checkDbWritable();
        if (!writable) {
          console.error('❌❌❌ 致命错误：数据库只读（SQLITE_READONLY）！');
          console.error('❌ 这通常是因为 pm2 restart 没有释放旧连接。');
          console.error('❌ 解决方法：在仓库根目录运行 ./start-prod.sh（它会 pm2 delete + start，避免 restart 复用只读连接）。');
          process.exit(1);
        }
        console.log('[DB] ✅ SQLite 写入测试通过');
      }
    } catch (dbWriteErr) {
      if (dbWriteErr.original && dbWriteErr.original.code === 'SQLITE_READONLY') {
        console.error('❌❌❌ 致命错误：数据库只读（SQLITE_READONLY）！');
        console.error('❌ 这通常是因为 pm2 restart 没有释放旧连接。');
        console.error('❌ 解决方法：pm2 delete growth-system && cd backend && DB_DIALECT=sqlite NODE_ENV=development pm2 start src/app.js --name growth-system');
        process.exit(1);
      }
      console.warn('[DB] 写入自检警告（非致命）:', dbWriteErr.message);
    }

    // 数据库迁移：在 sync 之前执行。
    // sequelize.sync({force:false}) 只创建缺失的「表」，不会给已有表「加列」；
    // 因此「给已有表加列 / 加索引」这类变更必须由迁移 runner 幂等补上。
    // 迁移只增不改不删、可重放；失败即抛错中止启动，交由部署护栏回滚。
    try {
      const { runMigrations } = require('./migrations/run');
      await runMigrations(sequelize);
    } catch (migErr) {
      console.error('❌❌❌ 致命错误：数据库迁移失败，中止启动以保护数据:', migErr.message);
      throw migErr;
    }

    // 同步模型：始终以 force:false 运行，确保新增表被创建且不影响已有表
    // SQLite: force:false 只创建不存在的表
    // PostgreSQL: 生产环境 force:false（不修改已有表结构），开发环境 alter:true（自动添加新列）
    const dialect = process.env.DB_DIALECT || 'postgres';
    const syncOptions = (dialect === 'sqlite' || process.env.NODE_ENV === 'production')
      ? { force: false }
      : { alter: true };
    await sequelize.sync(syncOptions);
    console.log('数据库模型同步完成');

    // 种子数据：确保部门和初始用户存在
    await seedDatabase();

    // ASO 种子：确保词典/echo/翻译官默认存在
    await seedAsoProducts();

    // 隔离验收禁止任何 cron / 推送 / 外发副作用。
    if (process.env.AUDIT_MODE === '1') {
      console.log('[隔离验收] AUDIT_MODE=1：定时任务与外发能力已禁用');
    } else {
      initCronJobs();
      initCpsCron();
      initForecastCron();
      initWorkReminderCron();
      initProactiveCron();
    }

    // 只绑回环（2026-09-11 审计）：公网经 cloudflared 从 localhost 进来，绑全接口等于把明文 HTTP
    // 直接暴露给局域网（绕过 TLS / WAF / CF 日志）。需要对外时用 BIND_HOST 显式放开。
    const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';
    httpServer = app.listen(PORT, BIND_HOST, () => {
      require('./services/popoWsService').start();
      console.log(`增长组业务管理系统后端服务已启动，监听 ${BIND_HOST}:${PORT}`);
      console.log(`环境: ${process.env.NODE_ENV || 'development'}`);
    });

    // 只读检测此前唯一的触发点是 dbWriteGuard——也就是说，必须**恰好有人发了个写请求**
    // 才会发现库变只读。周四晚上转只读、周五早上才有人写数据，中间十几个小时里
    // /health 会一直报 db_writable:true。这里主动巡检，让探针说的是当下的事实。
    // periodicCheck 自带 30 秒节流，重复调用不会加压。
    // 这条巡检不受 AUDIT_MODE 影响：它既不是定时业务任务也不外发（告警侧自己判了 AUDIT_MODE），
    // 关掉它会让隔离验收环境测不出只读降级这条路径。
    const dbProbeTimer = setInterval(() => { periodicCheck().catch(() => {}); }, 30 * 1000);
    dbProbeTimer.unref?.();
  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
}

startServer();

let shutdownStarted = false;
async function shutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`[shutdown] 收到 ${signal}，停止接入新请求并回收资源`);
  const forceExitTimer = setTimeout(() => {
    console.error('[shutdown] 回收超时，强制退出');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref?.();

  try {
    // 先停 accept、等在途请求收尾（2026-09-11 审计：此前直接 process.exit，部署重启会截断进行中的写请求）。
    // 最多等 5 秒，超时也继续往下走——pm2 的 kill timeout 之内必须退出。
    require('./services/popoWsService').stop();
    if (httpServer) {
      await Promise.race([
        new Promise((resolve) => httpServer.close(() => resolve())),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    await closeBrowser();
    await sequelize.close().catch(() => {});
    clearTimeout(forceExitTimer);
    process.exit(0);
  } catch (err) {
    console.error('[shutdown] 资源回收失败:', err.message);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
}

process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('SIGINT', () => { void shutdown('SIGINT'); });

// Express 4 不接管 async 路由抛出的错误，兜底中间件收不到；而 Node 22 默认
// --unhandled-rejections=throw，任何一个漏 try/catch 的 async handler 都会直接
// 杀掉进程、掐断所有在途请求。这里保住进程并把现场告警出去。
function reportFatal(kind, err) {
  const detail = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
  console.error(`[${kind}]`, detail);
  if (process.env.AUDIT_MODE === '1') return;
  try {
    const { notifyAdmin } = require('./services/adminAlertService');
    // notifyAdmin(key, title, detail)：key 是节流键，漏掉它会让堆栈当标题、正文变成字面量 "undefined"
    notifyAdmin(`fatal_${kind}`, `后端未捕获异常（${kind}）`, detail.slice(0, 1500)).catch(() => {});
  } catch (e) {
    console.error('[fatal] 告警外发失败:', e.message);
  }
}

// unhandledRejection 保住进程是对的：Express 4 收不到 async handler 的抛出，
// 而 Node 22 默认会因此杀掉整个进程、掐断所有在途请求。
process.on('unhandledRejection', (reason) => reportFatal('unhandledRejection', reason));

// uncaughtException 不是同一类：装了监听器就等于关掉 Node 默认的「打印并退出」，
// 进程会带着不确定状态继续服务——事务半途、连接半开、内存结构可能已经不自洽。
// 生产 pm2 除了 500MB 内存墙没有别的崩溃护栏，所以这里必须主动退出让 pm2 拉起新进程；
// 留 3 秒窗口把告警发出去，unref 保证它不会自己拖住退出。
process.on('uncaughtException', (err) => {
  reportFatal('uncaughtException', err);
  setTimeout(() => process.exit(1), 3000).unref();
});

module.exports = app;
