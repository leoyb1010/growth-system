const test = require('node:test'); const assert = require('node:assert/strict');
const baseline = require('./fixtures/ui-contract-v194.json');
const {collect,sourceContract} = require('../scripts/ui-contracts');
test('UI upgrade preserves all existing API calls, form fields and route identities',()=>{
  // 2026-12-12 多模型审计与体验升级：CPS 新增 create_only 防覆盖(409)、周报事务条件版本更新与读链路减负、今日变更独立返回 updated_project_ids、经营预测准确率批量查询消循环放大、全局搜索并行与周报深链、经营脉冲并发优化，并补齐前序 231b59b 遗漏的 3 个后端指纹；鉴权/安全/备份/存储不变，由 auditFixesCore/forecastAccuracyBatch/globalSearchParallel/aiStreamObject 等回归覆盖。
  const current=collect();
  for(const [file,expected] of Object.entries(baseline.frontend)) assert.deepEqual(current.frontend[file],expected,file);
});
test('Reviewed backend contract stays pinned after the documented October security fixes',()=>{
  // 2026-12-23 v1.117.0 AI 助理扩到 16 个只读工具（联网检索 + 主动分析产出）、联网检索多供应商切换、项目体检扩面与思考模型、闭环提醒：
  // 路由/鉴权/写入契约不变，只定点更新 proactiveCronService / projectHealthCheckService / webSearchAdapter / weeklyInsightService / opportunitySearchService / safeCron / proactiveDigestBlocks / projectHealthCheckController / insightController / projectOpportunityController / proactivePulseService / workReminderService / userController / auth.js / routes/index.js 的指纹（第 2 轮审计修复：项目分析入口统一要 project.read、商机 intel 要内部经营角色、渠道绑定不回退、日报按产品白名单收窄、洞察待确认状态统一）。
  // 2026-12-23 v1.116.0 POPO 机器人接入 AI 助理 2.0：popoBotService.ask 优先走工具循环，失败回落旧链路；
  // 权限/范围/限流/快捷指令不变，由 popoBotInteractive / popoAiAgent 覆盖，定点更新该文件指纹。
  // 2026-12-23 v1.115.0 AI 助理 2.0：新增只读工具层/多轮会话/SSE 新事件；validateAiRequest 扩展页面白名单与 messages/conversationId 校验，
  // models 新增 AiConversation/AiMessage（纯新增表）。接口与鉴权不变，由 aiAgentTools/aiStreamTerminal 覆盖，定点更新这两处指纹。
  // 2026-11-06 feat/cps-living-system（CPS 活系统一期）：新增作战室接口 /cps/war-room/*（cpsWarRoomController，内部角色专用、渠道账号 403）、
  // 三张新表模型（cps_insights / cps_daily_briefs / cps_actions）、cron 第四段每日分析员、研究台导出 notifyHighImpactIntel 供复用；
  // 既有接口与鉴权不变，由 cpsWarRoomAccess / cpsInsights / cpsIntelFeed / cpsLivingMigration029 覆盖，定点更新以上文件指纹。
  // 2026-10-27 v1.109.0：周报 v3 版式（截图视口 1080）、改写按条目稳定键保存（keyListOverrides，保存时剥离表字段）、
  // 页脚不列隐藏项目、日报标题不再把有经营信号的日子写成「今日正常」；接口与鉴权不变，由 reportOverrideKeys / workReminderDegraded 覆盖。
  // 2026-10-21 v1.108.2：独立渠道导入建产品授权；账号授权/撤权、文件伪造、跨渠道、白名单与迁移回归通过；新增导入后字典刷新。
  // 2026-10-19 v1.108.0：授权的运营周期目标改造；新增模型/接口/表单及周报、AI语义，经历史保留和权限/归档/乐观锁回归后更新指纹。
  // 2026-10-17 v1.107.0：全面升级集成后统一重生成（ops/backend/notify/fe-core/fe-visual/ios 六条流，见 docs/upgrade-plan-2026-10-17.md）。
  // 前端契约差异已逐项核对：仅删除死编辑模式里的一处 PUT（行内编辑仍走同一接口）、删除 RegisterPage / echarts Sparkline、新增 5 个组件。
  // 2026-10-16: 后台预测建议 timeout 15s -> 45s，业务口径与接口保持不变。
  // 2026-10-16: cron 的 iCloud 同步隔离到有硬超时的子进程；API/鉴权不变。
  // backupWorker.test.js 验证阻塞不影响主线程、并发去重与副本校验。
  // 2026-10-15: compassService 仅增加公共健康状态 15 秒缓存、并发合并与计时器清理；
  // API/鉴权契约不变，行为由 compassHealth.test.js 覆盖，定点更新该文件指纹。
  // 2026-11-13 v1.111.0: 首页只读聚合兼容增加已存签约金额/记录存在性及部门构成元数据；
  // 仅更新 dashboardController/cpsDashboardService 指纹，公式/写入/权限不变；dashboardHomeCps 与契约快照覆盖零值、scope 和金额脱敏。
  // 2026-11-27 R1-2: compassService 补齐 60s 成功/45s 失败缓存、800ms 硬超时、force 冷却与 checked_at 元数据，routes/index.js 单行节流日志；
  // API/鉴权不变，由 compassHealth.test.js 覆盖，定点更新 compassService.js 与 routes/index.js 指纹。
  // 2026-11-27 R1-3: scopeGuard 三分类治理——已收窄用户路径仅加 markScoped，系统内部聚合显式标 systemBypass 并锁定白名单；
  // scopeGuardEquivalence.test.js 证明 admin/dept_manager/dept_staff 在 off 与 enforce 下逐字节等价，定点更新所触文件指纹。
  // 2026-11-27 R1-4: 新增只读接口 GET /api/dashboard/proactive-pulse（proactivePulseService），严格按用户/权限/范围隔离且带新鲜度可信门禁；
  // 由 proactivePulse.test.js 覆盖跨用户隔离、forbidden、故障隔离与滞后拦截，定点更新指纹。
  // 2026-11-27 R1-6: 全局搜索改为参数化字面量匹配(INSTR/STRPOS 防 %/_ 通配)、项目命中带自身 year/quarter 与 focus=id、
  // 增量覆盖按范围过滤的周报与 CPS 渠道/产品；由 globalSearch.test.js 覆盖，定点更新 searchController.js 指纹。
  // 2026-11-27 R2-3: notificationService 导出单源类型注册表 NOTIFICATION_TYPES，notificationController.markAllRead 支持可选 type 按类批量已读
  // 且排除已归档与未到期稍后记录，notificationApi 新增 readByType；由 notificationBatchRead.test.js 覆盖，定点更新指纹与契约。
  // 2026-12-20 R4 审计修复：首页项目查询合并（P1-11）、KPI 历史批量回放（P1-12）、
  // 周报占比精度/缺对照保留（P1-6/10）、Excel 回导严格校验（P0-2）、ASO 导入预检/批量预取（P0-4/新3）、
  // CPS 队列与日模型期间修正（P1-7/8/9）、周报 summary_only（P1-13）、AI 流终态（P1-14）。
  // 路由/鉴权/写入契约不变，行为由各回归测试覆盖；前端仅 ManagementDashboard 增加默认期间共享请求 /dashboard。
  const current=collect();assert.deepEqual(current.backend,baseline.backend);assert.deepEqual(current.emailLogic,baseline.emailLogic);
});
test('contract guard self-proof: a changed HTTP method or dropped field is detected',()=>{
  const good=sourceContract(`api.patch('/cps/metrics/1/flow-dims', payload); const f=<Form.Item name="version"/>;`);
  const bad=sourceContract(`api.put('/cps/metrics/1/flow-dims', payload); const f=<Form.Item/>;`);
  assert.throws(()=>assert.deepEqual(bad,good));
});
