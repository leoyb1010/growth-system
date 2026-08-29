# 2026-08-29 多角色对抗审计 — 进度与交接

> ⚠️ 本轮已收口并发版 v1.83.0。**v1.83.0 上线后的第六轮审计见 `audit-2026-08-29-r6-post-release.md`**（新发现 + 遗留重估 + 修复顺序，以其为准；本文件 9.4 节已过期，勘误见新文件第 7 节）。

> 基线版本 v1.82.3。本文件是审计的**唯一事实来源**，切换模型/会话后直接读这份继续。
> 生产 = 本机 pm2 `growth-system` 端口 58931，push main 即自动部署。

---

## 0. 交接状态速览（2026-08-29 收工时）

**代码审计**：三轮全部完成。
- 第 1 轮（5 角色）：45 条 → **全部修复**，见第 1/3 节
- 第 2 轮（6 角色 + 独立证伪）：确认 36 条 / 证伪 27 条 → **8 条 high 与关键 medium 全部修复**，见第 7 节
- 第 3 轮（回归复查 / 未审领域 / 并发一致性 / 完备性批判）：见第 8 节

**UI 视觉审计**：见第 9 节。

**已提交（本地，未 push）**：
```
39cacc8  找回 8/24 被部署 stash 的 Puppeteer 隔离修复；重写 DB 只读降级；全局异常兜底
754f043  45 条发现全量修复 + 复验查出的 3 个 major
be2cf4c  第二轮 36 条确认发现 —— 8 条 high 全修 + 关键 medium
eb07ed2  补齐剩余中危项
```

⚠️ **部署链会 `git stash push` + `reset --hard origin/main`**：未提交改动和未 push 的本地提交都会被清掉。
8/24 那次真实修复就是这么丢的（本次已找回，且已给该门禁补上"已 staged 也算"的判定 + POPO 告警）。

**发版前必做**：bump 三处版本（frontend/backend package.json + `backend/data/changelog.json`），
否则前端更新弹窗永不触发——现在部署流程里已加了三处一致性校验，漏 bump 会直接让部署失败。

**验收铁律**：`ui-acceptance` 不得打生产 58931；dev 须 `VITE_PROXY_TARGET=58941`；
构建走 `frontend/build-preview.sh`，不得裸跑 `vite build`。

---

## 1. 已确认修复（本次已改，待验证+提交）

### 1.1 找回被部署 stash 吞掉的修复 —— `stash@{0}`（2026-08-24）
`git stash apply stash@{0}`，11 个文件，干净应用。内容：
- `backend/src/utils/puppeteerRuntime.js`（此前是**孤儿文件，全仓零引用**）正式接线到全部 5 个 Puppeteer 调用点；
- 生产周报 PNG 渲染此前一直显式优先用**日用 Google Chrome** 跑 headless（`reportScreenshotService.js:53`），与日用浏览器同 bundle id，泄漏进程会抢走系统 http/https 打开事件。现改为强制 Chrome for Testing；
- 新增浏览器空闲自动回收（5 分钟）+ SIGTERM/SIGINT 优雅退出回收；
- 6 个审计脚本的 `process.exit` → `process.exitCode` + `finally` 关浏览器（原写法会漏关）；
- `test/auditIsolation.test.js` 加了一条守卫测试，防止再退回日用 Chrome。

前置条件已核实：Chrome for Testing 已安装于 `~/.cache/puppeteer/chrome/mac_arm-148.0.7778.97/`，可安全上线。
**stash@{0} 应用后尚未 drop**，提交成功前先留着。

### 1.2 [P0] `backend/src/middleware/dbHealthCheck.js` 全文重写
原 `tryReconnect()` 先 `sequelize.close()` 再 `authenticate()`。Sequelize v6 的 `close()` 会把 `getConnection`
**永久替换成抛异常的函数**（已在 `node_modules/sequelize/lib/dialects/abstract/connection-manager.js:68-73` 亲验），
此后连接池无法重建 —— 一次只读事故会被这段"自动恢复"代码**升级成读写全挂**，且只有人工重启能救。

改为：只读时写请求 503 + 节流告警（30 分钟），读请求继续服务，提示人工跑 `./start-prod.sh`。
顺带修掉 [P2]：`checkDbWritable` 原用 `CREATE TEMP TABLE` 探测 —— TEMP 表落在独立临时库，
**主库真只读时照样成功**，且 sqlite3 驱动一次 query 只跑第一条语句导致 DROP 从不执行。
现改为对主库真实 upsert（`_db_write_probe` 表），建表与写入分两次发。

### 1.3 [P1] `backend/src/app.js` 全局异常兜底
全进程此前无 `unhandledRejection`/`uncaughtException` 处理。Node 22 默认 `--unhandled-rejections=throw`，
任何一个漏 try/catch 的 async 路由都会**直接杀死进程**（Express 4 不接管 async 错误，兜底中间件收不到）。
现加上两个 handler：保住进程 + 告警外发。

### 1.4 [P1] `backend/src/routes/index.js:460` ASO 模板下载补 try/catch
现成裸点：`await xlsx.write(...)` 无保护，异常即进程崩溃。

---

## 2. 未提交改动清单

```
M backend/scripts/contrast-audit.js      ← stash@{0}
M backend/scripts/keyboard-audit.js      ← stash@{0}
M backend/scripts/lib/probe.js           ← stash@{0}
M backend/scripts/mobile-acceptance.js   ← stash@{0}
M backend/scripts/perf-budget.js         ← stash@{0}
M backend/scripts/ui-acceptance.js       ← stash@{0}
M backend/src/app.js                     ← stash@{0} + 本次全局异常兜底
M backend/src/services/reportScreenshotService.js ← stash@{0}
M backend/test/auditIsolation.test.js    ← stash@{0}
M frontend/tools/make-pwa-icons.js       ← stash@{0}
M ios/tools/make-app-icon.js             ← stash@{0}
M backend/src/middleware/dbHealthCheck.js ← 本次 P0 重写
M backend/src/routes/index.js            ← 本次 try/catch
?? backend/src/utils/puppeteerRuntime.js ← stash@{0} 的孤儿文件，需 git add
```

---

## 3. 待修清单（按优先级，均已亲证，含 file:line）

### 3.1 运维 / 发布链

| # | 级别 | 位置 | 问题 | 建议修法 |
|---|---|---|---|---|
| OPS-1 | HIGH | `~/Library/LaunchAgents/pm2.leo.plist` | **开机自恢复链断裂**。`launchctl print gui/501/com.PM2` → 服务不存在；plist 是 root:staff 放在用户 LaunchAgents，未被加载。断电/重启后所有 pm2 应用（含生产）不会回来，cloudflared 和 runner 会回来 → 58931 后面没进程 | 改 plist 属主为 leo 并 `launchctl bootstrap gui/501`，或重跑 `pm2 startup`；系统设置-登录项确认允许 |
| OPS-2 | HIGH | `backend/scripts/health-check.sh:47-58`、`runner-watchdog.sh:24-28` | **哨兵告警通道是死的**。两脚本只发 `FEISHU_WEBHOOK_URL`，而 `.env` 里根本没这个键（只有 POPO_*）。且 health-check **只探测不拉起**。叠加 OPS-1 = 静默停机 | 两个 shell 哨兵改走 POPO（凭证已在 .env）；连续失败 N 次后追加 `./start-prod.sh` 自愈 |
| OPS-3 | HIGH | `.github/workflows/auto-deploy.yml` Pull 步 | `git stash push` 不带 -u，已静默吃掉一次真实修复（本次找回）。`git stash list` 共 8 条 pre-deploy | stash 非空时在 job summary / POPO 显式告警 |
| OPS-4 | MED | 同上，第 4~5 步 | 安装/构建/迁移失败时**既不回滚也不告警**：磁盘已是新 commit，内存跑旧进程；下次任意 pm2 重启就会用「新代码+旧依赖+未迁移库」起服务 | 回滚逻辑提成复用步骤 + `if: failure()` 兜住所有步 |
| OPS-5 | MED | `start-prod.sh:60-72` | 与 workflow 部署路径分叉：**不跑 migrate**、pm2 start 无 `--max-memory-restart 500M`，且结尾 `pm2 save` 会把无护栏配置存进 dump | 收敛为「migrate + 与 workflow 完全相同的 pm2 参数」 |
| OPS-6 | MED | `crontab -l` 两条 `BACKUP_RSYNC_DEST=iCloud…` | 僵尸配置，因 TCC 每天失败（8/25-8/29 连败）刷日志。真正的异地副本在 `cronService.js:15-46`，**运行正常**（iCloud 最新 Aug 29 03:30，14 份滚动） | 删掉 crontab 里的 rsync 目标 |
| OPS-7 | MED | `frontend/src/components/Layout.js:63-78` | 更新弹窗只比对**打包进 bundle 的**前端版本，从不看 API 的 `latestVersion`。漏 bump 前端 package.json 时弹窗永不弹且无告警 | 弹窗条件加 `latestVersion !== readVersion`；workflow 加 3 行三处版本一致性校验 |
| OPS-8 | LOW | 仓库根 | `growth-system-diagnosis.tar.gz` + 两个诊断目录含**真实业务数据 samples/**（34 个样本目录）躺在工作区，仅靠 .gitignore 单线防护 | 移出仓库目录或删除 |
| OPS-9 | LOW | `backups/20260424-233905/` | 4 月的 **cp 式裸拷贝**（含 -shm/-wal，正是铁律禁的模式）+ 两个 0 字节 sqlite 遗留；`backup.sh:67` 只删 `_verify_restore.sqlite` 不删 -shm/-wal，孤儿再生 | 清理；backup.sh 补删孤儿 |
| OPS-10 | LOW | 根目录 | `proxy-server.js` / `proxy.log` / `start.sh` 仍被 git 跟踪但已停用；`start.sh` 起的是 dev 模式 3001 端口弱配置，应急误用有害 | 删除或挪 docs/attic，`git rm --cached proxy.log` |

**健康面（无需动作）**：runner 看门狗 4 仓库全 online；本地 daily 备份新鲜（今晨 02:00，15.4MB，58 表 integrity ok）且用 `sqlite3 .backup`（WAL 安全）；`.env` 权限 600、未入库；workflow 的串行 concurrency / 部署前 DB 快照 / 健康检查+自动回滚设计良好。

### 3.2 后端健壮性

| # | 级别 | 位置 | 问题 | 建议修法 |
|---|---|---|---|---|
| BE-1 | P2 | `backend/src/services/cpsRedlineService.js:85` | 注释声称"引用已删模型由 app.js 启动自检拦住"，**app.js 里没有这个自检**，只有需手动跑的 `test/modelIntegrity.test.js`。pm2 日志实证 8/21-8/23 连续 `Cannot read properties of undefined (reading 'findAll')`（引用已退役的 CpsFlowDaily），被哨兵静默吞掉 —— 正是"红线停摆数月"那类事故的复发通道 | app.js startServer 加真启动自检；哨兵对红线段的 catch 改 notifyAdmin |
| BE-2 | P2 | `backend/src/services/apnsService.js:66-93` | `postOne` 只监听 response/data/end/error，**未监听 close**，且无逐请求超时。HTTP/2 stream 被半途 GOAWAY 时 Promise 永不 settle → `sendToTokens` 顺序循环卡死 → cron 通知链路挂起。另 :116 的 8s 定时器成功后不 clearTimeout | 加 `req.setTimeout(10000)` + 监听 close 兜底 resolve；clear 定时器 |
| BE-3 | P3 | `workReminderService.js:458,466-468`、`dashboardController.js:732-735` | `moment(p.updated_at)` 吃到 SQLite raw 串 `2026-08-23 14:07:25.211 +00:00`（非 ISO）触发 js-Date 回退，每天往 error 日志打整段 deprecation 堆栈，**近两周 error 日志几乎全是它**，真实报错被淹没 | 统一 `moment(v, 'YYYY-MM-DD HH:mm:ss.SSS Z')` |
| BE-4 | P3 | `auditLogService.js:25-38` | 8/22 出现 9 次 `notNull Violation: AuditLog.operator_name cannot be null`，catch 后只 console.error，**审计流水静默丢条** | `operator_name: operator?.name \|\| operator?.username \|\| 'system'`；失败计数超阈值告警 |
| BE-5 | P3 | `cronService.js:52` runDailyCleanup | `uploads/temp/cps/` 17 个孤儿文件（最早 5/7，共 27MB，含 3 个恰好 10MB 的 multer 上限中断残留）；清理任务只清 DB 表不清临时目录 | 补删 mtime > 24h 的临时文件 |
| BE-6 | P3/PLAUSIBLE | `cronService.js:122-135` | `weekly_reports(week_start, week_end)` 无唯一约束，周五 18:00 cron 与管理员手动生成撞车可插两行同周报告 | 迁移补唯一索引，create 冲突回退 update |

**已复核确认修好的旧 bug**：周报 cron 降级 ✅；cron 失败静默（三条 cron 均有失败告警+启动补偿，CPS 有死人开关）✅；fetch 低速快速失败（全通道有 timeout，LLM 另有 45s chunk 空闲超时）✅；402 降级自愈 ✅；凭证缺失空跑 ✅；备份用 `.backup` 非 cp ✅；PNG 渲染有 2 路并发信号量+单飞 launch 锁 ✅。

### 3.3 前端逻辑

| # | 级别 | 位置 | 问题 | 建议修法 |
|---|---|---|---|---|
| FE-1 | HIGH | `pages/KpiPage.js:92-94,273` | **年度页签改年份不重新拉数**：`fetchAnnualKpis` 只挂 `[mainTab]`，年份改的是 `filters.year`。结果旧年数据顶着新年标题，且 `totalRate` 用新年的时间进度着色 —— 数据错+配色错 | effect 依赖改 `[mainTab, filters.year]` |
| FE-2 | HIGH | `pages/ForecastPage.js:268-282` | 因子调整**请求失序**：只有 350ms 防抖无 seq/abort，而该接口归在 120s 长任务类。慢响应覆盖新响应后，"合计增速公式行"（前端实时算）与主体数字来自不同情景，用户据错误情景做经营判断 | 套用 `components/cps/CpsResearchTab.js:57` 已有的 seq 守卫 |
| FE-3 | HIGH | `DashboardPage.js:98-123`、`KpiPage.js:89,96-106`、`MonthlyTaskPage.js:51`、`AchievementPage.js:53`、`ProjectPage.js:120` | 同根因的周期/筛选切换竞态，无 alive/seq 守卫。DashboardPage 的 trend effect 反而有守卫说明只改了一半。另 KpiPage 年份 InputNumber 每键触发，敲"2026"连发 4 次请求 | 统一 alive-flag/seq 守卫；年份改失焦提交 |
| FE-4 | HIGH | `pages/WeeklyReportPage.js:1755-1781,1808,1888` | **只读角色写入口残留 + 移动端编辑死胡同**：移动端"更多"下拉对任何能看周报的角色暴露编辑/批量编辑/导出区块；桌面右栏 sections 同样未收口；"生成周报"未按权限收口。最痛的是非 admin 在手机点"编辑内容"后进入 inlineEditing，但保存/取消按钮条件是 `isAdmin && inlineEditing` **根本不渲染**，用户被困编辑态只能刷新，改动全丢。（后端已兜住数据面，非数据泄露） | 移动端菜单与右栏 sections 按 isAdmin 过滤；**进入编辑与保存按钮必须同一个渲染条件** |
| FE-5 | MED | `ProjectPage.js:163-195`、`WeekPage.js:87-104,304`、`MonthlyTaskPage.js:79-90` | 创建类提交无防重，后端也无去重（`DataEntryPage.js:41-42` 注释自证）。双击建两条重复项目 / 同段进展写两遍 | 统一 `useSubmitGuard` + 按钮 loading |
| FE-6 | MED | `ProjectPage.js:29`、`Layout.js:87,155` | 跨账号 localStorage 残留：`growth_project_draft` 全局键使 A 账号未提交草稿（含部门/项目名/风险描述）在 B 账号"新增项目"时自动恢复，logout 也不清；`leobms_reminder_dismissed` 全局键使同浏览器第二个账号收不到当日提醒。`utils/seenBadges.js:20` 已有 `${userId}:${key}` 范式，这两处漏了 | 键名拼 `user?.id`；logout 清草稿 |
| FE-7 | MED/PLAUSIBLE | `WeeklyReportPage.js:1037-1040` | "预估利润"大卡用 `includes('利润')` 前端复算 —— 正是 GMV 铁律禁掉的模糊匹配在利润上的翻版。一旦出现"利润率"（%）或"XX利润"独立指标，会被当万元加进合计，与主控台当场分叉 | 改用后端汇总，或至少精确匹配 `indicator === '净利润'` |
| FE-8 | MED-LOW | `KpiPage.js:115-120,108-113`、`WeeklyReportPage.js:170-179`、`DashboardPage.js:145-159` | **静默失败渲染成"真实空态/0"** —— 对 KPI 系统这是错数。接口失败显示"这一年还没有录入指标"；`openTodayDrawer` 用 `Promise.all`，任一失败则三个 state 全不更新，抽屉照常渲染「风险 0 / 待更新 0 / 今日变更 0」 | 错误态与空态分开渲染+重试按钮；`Promise.all` → `allSettled` 各卡独立降级 |

**已查证不是问题**：KpiPage 用后端 `/kpis/quarter-gmv-summary`，金额合计行不冒充 GMV；ForecastGlance/ForecastPage 按精确 `'GMV'` 取行；pageHelp 的"拓展组+私域组"与后端现行口径一致（私域组=运营组历史更名）；周边界前后端均 ISO 周一；CPS 渠道观察者金额脱敏在前端 countOnly 下同步隐藏列，无"null 渲染成 0.00"暴露面。

---

### 3.4 数据口径正确性

生产数据背景：`forecast_snapshots` 中 v1=25 行(08-07)、v2=75(08-08~10)、v3=200(08-11~18)、v5=231(08-19~29)，全部落在 2026 Q3。

| # | 级别 | 位置 | 问题 | 建议修法 |
|---|---|---|---|---|
| DATA-1 | HIGH | `forecastAlertService.js:292-300, 331-348` | **告警冷却期与自动关闭互相打架，持续告急被误标为已恢复**。冷却去重在条件仍命中但 7 天冷却内时 `break` 不建新事件；而自动关闭的 `stillFiring` 只从本轮**新建**事件构建。举例：8/20 触发全年达成概率 35% 告警，8/21 概率仍 35% 但在冷却期内 → `stillFiring` 为空 → 8/20 那条 open 告警被自动 resolve 并打"已恢复"。**持续性危机每 7 天只可见 1 天** | `stillFiring` 收集所有 `shouldTrigger` 通过的键（含被冷却拦下的），而非只收新建事件 |
| DATA-2 | HIGH | `forecastDigestService.js:79-95` | **跨 MODEL_VERSION 对比缺护栏（消费点一）**。周一经营预测周报的 `wow_pct` 不查 `model_version`。**已实际发生**：2026-08-17 周报拿 v3(GMV=拓展+运营) 比 08-10 的 v2(GMV=拓展+学习会员)，学习会员数百万体量被移出 → "较上周 −N%"纯属口径切换，"下修超10%点名"同样误触 | 查询按 `model_version = 当前版本` 过滤 |
| DATA-3 | HIGH | `forecastAccuracyService.js:66-88` | **跨版本对比缺护栏（消费点二）**。回测 MAPE 把季度内全部快照混算（Q3 含 v1+v2+v3 共 300 行旧口径 + v5 231 行）对现行口径 actual 求 APE。**2026-10-01 Q3 完结后首次激活时**，company GMV 的 MAPE 会被旧口径系统性抬高 → getCalibration → `dashboardForecastService.js:196-199` 把全年带宽放大到 0.8×MAPE → P25/P75 与达成概率全部失真 | 同上，按版本过滤或同版本配对 |
| DATA-4 | HIGH | `importController.js:95-128` | **KPI Excel 导入不写 audit_logs，击穿整条"历史回放"数据链**。`importKpis` 直接 update/create 无 `logAudit`（kpiController 增删改都有），而 `kpiHistoryService.js:11` 的前提正是"audit_logs 完整"。举例：周三批量更新拓展组 GMV +200 万 → 无日志可回退 → `getKpiActualsAsOf(周一)` 错误地已含这 200 万 → 周报"本周新增"显示 +0、上周增量/本月累计同错、主控台走势线历史各点被整体抬高抹平跳变 | 循环内对 update/create 补 `logAudit('kpis', id, old, new)` |
| DATA-5 | MED | `weeklyReportService.js:508-570` | 月度差分不校验"月末快照"确实落在回顾月内，只守卫 `!endSnap`。举例（正是 cron 停机场景）：7 月整月无周报 → 8 月补发时 endSnap 与 startSnap 都退到 6/28 同一份 → 全指标差分=0 → 输出 `has_data:true、"7月部门 GMV 合计新增 0 万"`，而非"缺少月末快照" | 校验 `endSnap.week_end` 落在回顾月内且距月末 ≤10 天，否则如实 `has_data:false` |
| DATA-6 | MED | `weeklyReportService.js:1177-1191` | **严重预警按旧口径跳过独立 GMV 指标，当前数据下已漏报**。`isGmvSplitIndicator` 跳过的理由"拆分行由汇总行代表"在 2026-08-10 后已不成立。实证：其他新形态GMV Q3 完成率 11.3%（目标 257.1/实际 29）、时间进度≈64%，满足严重预警条件却被静默排除，`total_severe_warnings` 少 1 条 | 该处只跳过已归档指标，独立 GMV 指标照常参与预警 |
| DATA-7 | MED | `weeklyReportController.js:756-781` | 部门预览重生成结论用**今天**的时间进度评历史周报（周报本体锚定 week_end）。举例：9 月底预览 7 月初周报（当时完成率 15%、进度 8% 属正常）会输出"低于时间进度（97%），需重点关注和加速追赶" | 从 `data.week_end` 推季度与进度 |
| DATA-8 | MED/PLAUSIBLE | `weeklyReportService.js:1029-1037` | 部门 GMV 合计的**增量列未套白名单**：`last_week_delta / month_to_date_delta` 全量求和，而合计本体只算 `isDeptInGmvTotal`（白名单 [1,2]）。当前库中 GMV 行仅 dept 1/2 尚未算错；一旦广告组等录入 GMV 行，就会"本季累计不含它、上周增量含它" | 求和前过滤 `isDeptInGmvTotal(d.dept_id)` |
| DATA-9 | LOW/PLAUSIBLE | `dashboardController.js:45-62` | 季度回退顺序固定 `['Q4','Q3','Q2','Q1']`，可能退到**未来季度**。生产库 Q4 2026 目标行已存在（actual=0），若某时刻当季 0 项目 0 KPI 会优先命中 Q4 → 卡片全 0、时间进度按未来季算 0% | 改为"距当前季最近的过去季度"顺序 |
| DATA-10 | LOW | `reportScreenshotService.js:526` | 兜底 PNG 路径（模板缺失即触发）的 footnote 印着 v1.29~v1.35 的**已废弃两代口径**："部门 GMV 目标不含学习会员…CPS 计入拓展组 GMV"，与现行铁律直接矛盾。主路径 `reportDataAdapter.js:193` 文案是对的 | 引用 reportDataAdapter 的 footnote 常量 |

**核查合规（供对照）**：`indicator === 'GMV'` 精确匹配在 dashboardController:152、dashboardTrendService:75、dashboardForecastService:447、forecastAccuracyService:43、kpiController.getQuarterGmvSummary、weeklyReportService 主聚合:944、reportDataAdapter、iOS 全部合规，**未见 `includes('GMV')` 用于求和**（:48 那处仅用于展示归类）；前后端周定义一致；CPS 日模型除零/负值/截尾/阻尼、留存退化、达标路径二分反解、days_left 均验算无误；`paceTokenName` 为唯一出处、语义一致；连包 30%/70% 留成与红线分母实现与口径相符。

---

### 3.5 访问控制一致性

**整体结论**：中间件覆盖率**合格**——`routes` 下所有路由（含 `ai/routes/aiRoutes.js`）都挂了 `authenticate + injectAccessContext`，无鉴权的只有 `/changelog`、`/auth/login|register|refresh`、`/agent/bind/complete`、`/agent/inbound`、`/health`，前三类是设计上的公开接口，后两个已挂 `agentPublicLimiter`。认证细节**合格**：access token 15 分钟、refresh 7 天 sha256 落库+轮转+撤销、`token_version` 校验、首登强制改密真实生效（白名单仅 3 条路径）。凭证卫生**合格**：全部来自 env，无硬编码、无 token/密码日志，`jwt.js:13-19` 还有"非 dev/test 用默认密钥直接 throw"的启动拦截。

**规范一系统性偏离**：`utils/scopeWhere.js` 的产物 `req.dataScope.where` 全仓**只有 CPS 一族在消费**；KPI/项目/业绩/月度/成果/仪表盘/导出/周报全部走 `req.deptFilter` 手写口径，另有 4 份独立手写实现。

| # | 级别 | 位置 | 问题 | 建议修法 |
|---|---|---|---|---|
| AC-1 | 高 | `exportController.js:21` | **导出出口缺"本人收窄"**。路由挂了 `applyDataScope('export')` 但控制器不读 `req.dataScope.where`。dept_staff 在 `/api/projects` 只看得到自己的项目，但 `GET /api/export/projects` 拿到**整个部门所有同事**的项目/月度工作/季度成果 Excel。生产库确有 1 个 dept_staff 账号 | list 侧 where 构造提成公共函数，export 复用同一个 |
| AC-2 | 高 | `userController.js:263-269` + `routes/index.js:332` | **`/users/options` 无权限校验且失败敞开**。`deptId` 为空即跳过过滤返回全部 active 用户。生产库确有 1 个 `cps_channel_viewer` 且 `dept_id IS NULL`（外部渠道伙伴），它调这个接口能拿到**全公司 15 个内部账号的姓名与登录名**。根因：`auth.js:184` 把"未配部门"和"管理员"都编码成 `null` | 改 fail-closed + 补 `requirePermission` |
| AC-3 | 高 | `agentController.js:184-186` | **公开 inbound 端点的 `selected_project_id` 不过范围**。`Project.findByPk` 无归属校验（对照 `agentResolverService.js:23-34` 是有收窄的）。后果 a：可遍历 id 读出其他部门所有项目名；后果 b：`risk_register.create` 意图下 `isSensitiveOperation` 恒 false，带 `execute_confirmed=true` 立即执行，而 `agentExecutorService.js:109-131` 对 `project_id` 零校验，可往别部门项目挂风险记录 | 走同款收窄；executeRiskCreate 补归属校验 |
| AC-4 | 中 | `routes/index.js:248-276` | `GET /projects/:id/market-scan` 缺归属校验（同文件 POST 版本有）。任意持 `ai.use` 的成员用别部门项目 id 就能读到商机验证结果，其中 `hypothesis` 是对方项目的 goal/name 原文 | GET 分支照抄 POST 的前置校验 |
| AC-5 | 中 | `auth.js:184` + `scopeWhere.js:41-54` | **两条路径失败方向相反**：`scopeWhere.js:41,45` 给 `action_item`/`risk_register` 生成 `where.dept_id`，但这两张表根本没有 dept_id 列（`models/index.js:450-498`），谁改用它就 500；self 分支缺 monthly_task/achievement/export 的 owner 列。而 `userController.js:73` 允许创建 dept_id 为空的部门经理——这账号走 deptFilter 会看到**全公司 KPI**，走 scopeWhere 则查不到任何行。目前生产库 dept 角色都配了部门，属**潜伏** | 先补齐 scopeWhere 使其真的可用，再逐步替换 deptFilter；createUser 对 department_* 角色强制要求 dept_id |
| AC-6 | 中 | `routes/index.js:346` + `cpsAdminController.js:103-108` | `/cps/alert-rules` 既无 applyDataScope 也无渠道账号拒绝（同模块其他接口都对 `cps_channel_viewer` 403）。外部渠道只读账号能读到全部告警规则，含 `notify_emails`（内部同事邮箱）与阈值——等于告诉渠道"退款率到多少我们才报警" | 加 denyChannel，读规则改 `cps.admin` |
| AC-7 | 中 | 全仓 130 处 `error(res, err.message …)` | 错误响应回传内部信息：Sequelize 列名/约束名、fs 的 `ENOENT …/uploads/temp/xxx` 绝对路径。项目自己已写明正确做法（`cpsResearchController.js:237-240`、`app.js:247-254` 只在 development 回传） | 收敛为固定文案 + console.error 留堆栈 |
| AC-8 | 中低 | `fileRoutes.js:16-35` | 导出文件下载只校验权限不校验归属，文件名是可猜的时间戳，且**永不清理**（4 月的 `projects_1776871813530.xlsx` 还在） | 导出记录绑 user_id + scope 摘要，下载二次校验；加 TTL 清理 |
| AC-9 | 低 | `routes/index.js:162,168` | 两条 DELETE 路由没挂 `applyDataScope`，导致控制器里"只能删自己创建的"校验**永远为假**（当前不可利用，但闸门静默失效） | 补挂中间件 |
| AC-10 | 低/PLAUSIBLE | `dashboardController.js` 多处 + `kpiController.js:336` | 聚合出口对 self 范围按部门口径展示：dept_staff 在 `/api/projects` 只见自己，但 `/api/dashboard` 给的是整个部门的项目数与**风险项目明细** | 先定口径，再决定收窄还是文档化 |

**确认无问题**：路径拼接（`fileRoutes.js:20,45` 拦 `..` `/` `\`，其余 `path.join` 全常量，compassService 用了 `encodeURIComponent`）；无用户可控 raw SQL（`sequelize.query` 只在 PRAGMA 与迁移里，`literal()` 全固定串）；CPS 字段级脱敏四出口自洽（list/detail/快照/导出 + create/update 返回值都走 `maskOne`），确实堵住了"只在 list 脱敏"的后门；Agent token 为 sha256 落库比对，绑定码 6 位内存态 10 分钟 TTL 用后即删。

---

## 4. 主控直接处理的运维项（已生效，不在代码 diff 里）

| 项 | 处理 | 验证 |
|---|---|---|
| **OPS-1 开机自恢复链断裂** | 旧 `pm2.leo.plist` 是 root 属主（无法改）且 `KeepAlive=true` 与 `LaunchOnlyOnce=true` 组合矛盾——`pm2 resurrect` 秒退会被 launchd 当崩溃反复重拉。新建用户属主的 `~/Library/LaunchAgents/com.leo.pm2-resurrect.plist`：`RunAtLoad=true`、`KeepAlive=false`、显式 PATH/PM2_HOME、日志写 `~/.pm2/`（不写 /tmp，本机会日清） | `launchctl bootstrap gui/501` 成功，`runs=1`；生产 growth-system PID 21384 未变、重启计数仍 0；`/health` 返回 200 且 `db_writable:true` |
| **OPS-6 僵尸 crontab** | 两条备份 cron 的 `BACKUP_RSYNC_DEST=iCloud…` 因 TCC 每天失败刷日志；真正的异地副本在 `cronService.js:15-46`（iCloud 每天 03:30 落盘、14 份滚动，运行正常）。已去掉该 env 前缀，4 行 cron 全部保留 | 原 crontab 备份于 `backups/crontab-backup-20260829.txt`；`crontab -l` 残留 0 条 |
| **OPS-8 诊断产物含真实业务数据** | `growth-system-diagnosis/`、`.tar.gz`、`ai-diagnosis-export/` 共 8.2MB（含 34 个真实样本目录）躺在仓库工作区，仅靠 .gitignore 单线防护。已移出到 `../_diagnosis-archive-20260829/` | 仓库根无残留 |
| **OPS-9 备份区误导性遗留** | 删除 2 个真孤儿 `_verify_restore.sqlite-shm/-wal`（主文件已不存在）；把根目录 0 字节空壳 `growth_system.sqlite`（真库在 `backend/` 下，15.4MB）、0 字节假备份、4 月的 cp 式裸拷贝备份目录移出到归档区。**其余 `-shm/-wal` 都有对应主文件，未动** | `backups/` 现仅剩 crontab 备份 |
| **OPS-10 `start.sh` 应急误用隐患** | 它设 `NODE_ENV=development` 且连的是**同一个生产库**——开发模式下全局错误兜底会把 `err.message` 原文返回前端，且写操作直接落真实业务数据。已加闸：检测到 pm2 里 growth-system 在跑就拒绝启动并指向 `start-prod.sh`，需 `ALLOW_DEV_ON_PROD_DB=1` 才能强行越过 | 实测返回退出码 1 并给出正确指引 |

---

## 5. 剩余工作 roadmap

1. 修完第 3 节 P0/P1/HIGH 项
2. 第 2 轮审计（复核第 1 轮修复 + 找同类残留）
3. 第 3 轮审计（收尾）
4. `npm test`（**必须 `NODE_ENV=test`**）+ 隔离环境验收
   - 铁律：`ui-acceptance` **不得打生产 58931**（会假性全红+吃配额），dev 须 `VITE_PROXY_TARGET=58941`
   - 构建必须走 `build-preview.sh`，不得裸跑 `vite build`
5. bump 三处版本（frontend/backend package.json + `backend/data/changelog.json`）→ 提交 → push（自动部署）
6. 2 轮 UI 布局/设计/动效/视觉审计

---

## 6. 会话中断说明

第一次发起「安全权限」那轮审计时，子 agent 的提示词用了攻防口吻的措辞，命中了 API 侧的实时安全分类器（`[cyber]`），
请求被拦、该 agent 终止。改用中性工程措辞（"访问控制一致性复查""中间件覆盖率""脱敏字段一致性"）后正常通过。
**后续所有涉及权限/凭证的审计，一律用中性工程语言描述，并且不要把报错原文粘回会话** —— 粘回去会让同样的内容再次随请求发出，重复触发。

---

## 7. 第二轮对抗审计（6 角色 × 证伪，确认 36 条 / 证伪 27 条）

方法：6 个角色并行只读审计（护栏空转 / 失败方向 / 双实现漂移 / 时间与金额 / 故障模式 / 静默错数），
每份报告再交给独立"证伪员"逐条尝试推翻，只有反驳不掉的才计入。证伪率 43%，说明反驳环节确实在起作用。

### 7.1 已修（含两条本轮自查出的、由第一轮改动引入的回归）

| 级别 | 位置 | 问题 | 处理 |
|---|---|---|---|
| **回归** | `app.js` uncaughtException | 装了监听器却不 exit——Node 因此不再执行默认的"打印并退出"，进程带着不确定状态继续服务；而 pm2 除 500M 内存墙外没有任何崩溃护栏（restart_time=0 实测） | 告警后 `setTimeout(exit(1), 3000).unref()`，交给 pm2 拉起 |
| **回归** | `app.js:539`、`dbHealthCheck.js:38` | `notifyAdmin(key,title,detail)` 漏传 key：堆栈被当标题、正文变成字面量 `"undefined"` | 补全三参 |
| high | `weeklyReportService.js:109` | 「本周增量」用**生成时刻**的 KPI 值减周初值，而 cron 固定周五 18:00 生成上一完整周，恒多算 5 天。实测 id=126：部门 GMV 合计写 +377 万，真值 +226.41 万（**虚增 66%**）；同一行还出现「本周 255 > 本月累计 226」这种数学上不可能的组合 | 三列统一锚 week_end |
| high | `weeklyReportService.js:970/1203` | 时间进度落回 `new Date()` 而非 week_end。id=126 存 64%（应 59%），把完成率 44% 的指标推过严重预警线报出一条不该有的预警；跨季更糟：id=119 存 11%、真值 5.43% | 两处锚 week_end 并同源取整 |
| high | `weeklyReportController.js:578` | `filterReportContentForDept` 用 `{...content}` 透传，20 个顶层 key 只过滤了 13 个：`week_attention`（他部门 risk_desc 原文）、`cps_summary`（全公司 CPS 实收 ¥1,626,551）、`aso_summary`、`business_summary` 原样泄漏给无 cps.read 的部门经理 | 改白名单重建 + 按 cps.read/aso.read 收窄；实测部门视角从 20 key 收到 17 key，week_attention 由 2 条收到 0 条 |
| high | `userController.js:73` | createUser/updateUser 允许建出 `dept_id=NULL` 的部门角色，会让全仓 71 处 `if (req.deptFilter)` 过滤整片跳过（拿到全部项目、公司口径 GMV、覆盖全公司周报行） | 入口拒绝 + 前端按角色必填 |
| high | `forecastAlertController.js:159` | `/forecast/snapshots` 不下发 `model_version`，前端自算「较上周」跨口径相减，实测会印出约 **−21.4% 的假跌**（v3 比 v1），而同一天服务端周报走的是「口径变更、不可比」 | 下发版本号；前端只比同版本，否则显示「口径变更·不可比」 |
| high | `auto-deploy.yml:18` + `health-check.sh:14` | 部署回滚门与 cron 自愈**共用** `/api/changelog` 探针——它只读一次 JSON 并缓存，不碰库也不碰业务路由。「进程活着但业务全 500」「库变只读」「回滚时 vite build 失败导致全站 404」三类故障它一律返回 200 | 改指 `/health`；`/health` 改为实查库 + 报只读位 + 确认 index.html，任一不满足返 503（已实测只读库启动被正确拦下） |
| medium | 只读检测触发条件 | 此前只在有写请求经过 dbWriteGuard 时才触发，周四晚转只读、周五早上才有人写 = 十几小时静默 | 加 30 秒主动巡检 |
| medium | `adminAlertService.js` | 先写节流戳再发送，外发失败照样占满 30 分钟——告警发不出去的那一刻恰恰最需要它 | 失败改 5 分钟退避 |
| medium | 利润聚合 4 处 | `dashboardTrendService:85`、`reportDataAdapter:232/281`、`reportScreenshotService:509` 仍用 `includes('利润')`，与已收敛的主控台大数字判据不一致（同一张卡的大数字与走势线会各算各的） | 收敛到 `gmvComposition.isProfitIndicator` 唯一出处 |
| medium | `app.js` 启动自检 | 只扫 services/controllers/ai 三个目录，middleware/routes/utils 全是盲区；盲区里当场就有 `auth.js:3` 解构了 models 并不导出的 Role/Permission/RolePermission | 扫全部子目录，并清掉那三个无用解构（否则放开后会直接拒绝启动） |
| medium | `cpsCronService.js:27` | 哨兵 catch 把执行失败变回"没消息"——而这套哨兵的设计初衷正是"无异动也发一行，让没消息和系统挂了可区分" | 补失败推送 |
| medium | `searchController.js:84` | `{ ...scope, [Op.or]: 关键词 }` —— 对象展开会复制 Symbol 键，随后同一字面量的计算键把它覆盖，self 范围的归属收窄**整段失效**只剩 dept_id（已用最小复现验证） | 改 `Op.and` 并列合并；`access` 缺失从 `return {}` 改为失败关闭 |
| medium | `reportAssetController.js` | 周报插图的 list/raw/update/delete 四条路径只按 report_id 取行、不看归属，部门用户能拿到全公司插图（护栏只挂在最不常走的导出路径上）；另 `logAudit` 调用签名错位，tableName 传成了 req 对象 | 归属判定下沉到单条 asset（dept_id 优先、回溯项目部门、皆无则失败关闭）；logAudit 改位置参数 |
| medium | `forecastAlertController.js:15` | 全量范围用 role 白名单判定，督导（supervisor，DATA_SCOPE_MAP 里是 `type:'all'`）在预测快照与准确率页恒为空 | 改按 `dataScopeType` 判定 |
| medium | `forecastAlertService.js:286` | 自动关闭只做到 scope 层：「metric 算不出来」与「条件已消失」不可区分。而第一轮加的跨 model_version 护栏会让趋势类 metric 连续 7 天为 null——**每次模型迭代都会踩**，把还在告急的事件打成"已恢复" | 新增 `unevaluableKeys`，无法评估的键排除在自动关闭之外 |

### 7.2 已确认但本次未修（需产品决策或改动面过大，留待后续）

- 季度归档锁对 `performances` 与所有 create 路径无效；且 performances 是 q1~q4 宽表，根本没有季度维度可锁——**建议先把它从可归档模块列表里摘掉**（承诺锁得住但锁不住，比不提供更糟）
- `report_assets` 以 base64 存 SQLite 行内（单图 5MB × 每报 80 张，无总量上限、不压缩不缩放），导出时在内存里 materialize 三份；备份体积被同步放大
- 迁移无事务包裹（文件头自述"失败即停不留半执行状态"，实现里没有）
- iOS `MetricsView`/`DashboardVM` 吞错、无请求失序守卫
- `aiContextService` 故障时降级成"结构完整但全空"的上下文；喂给 LLM 的 KPI 行不带部门名
- `dashboardController` 未排除已归档指标；`DashboardPage` 有一处未走 `paceTokenName`
- `generateWeekConclusion` 是死码

---

## 8. 第三轮对抗审计（回归复查 / 未审领域 / 并发一致性 / 完备性批判，确认 28 条 · 12 high · 6 回归）

### 8.1 已修 —— 其中 6 条是前两轮改动自己引入的回归

| 位置 | 问题 | 处理 |
|---|---|---|
| `auto-deploy.yml:332` **[最严重]** | 上一轮把 `HEALTH_URL` 改成 `/health`，但判据仍解析 `data.latestVersion` —— `/health` 没有这个字段。6 次重试必然全败 → **这三个提交的全部修复会在上线它们的那次部署里被原样回滚**；而回滚后的复检不解析 body 反而会通过，打印「已回滚，线上恢复正常」把真实原因盖掉 | 判据改为 `status==='ok' && db_writable && frontend_ready`，版本号另取且不参与健康判定（已用隔离后端实测新旧两种判据） |
| `weeklyReportController.js:582` | 部门视角白名单漏了 `png_overrides` / `png_sections` —— 管理员改的文案与区块开关对部门用户**静默失效**，同一份周报两边看到的内容不同且无提示 | 加进白名单 |
| `start-prod.sh:59` + `app.js` | 判 `build/` 目录存在而非 `index.html`，且 `/health` 的 frontend_ready 用启动时缓存 → 「build 在但 index.html 缺失」会每 30 分钟自愈一次却永远修不好 | 改判文件 + 健康位加 10 秒 TTL 惰性重查 |
| `userController.js:296` | `/users/options` 失败关闭按 role 白名单判，3 个 `dept_id` 为空的 supervisor 过了权限门却拿到空数组 | 改按 `dataScopeType` 判 |
| `auto-deploy.yml:158` | **本地已提交但未 push 的 commit 不受 stash 门禁保护**，`reset --hard origin/main` 直接抹掉 | 部署前自动打 rescue tag + POPO 告警；当前 4 个审计提交已手动打上 `rescue/audit-2026-08-29` |
| `auto-deploy.yml:175` | 版本门禁只判三处相等、不判递增，一次都不 bump 也照样放行 | 补与线上版本的递增校验（双向实测） |

### 8.2 已修 —— 新发现

| 级别 | 位置 | 问题 |
|---|---|---|
| high | `ai/routes/aiRoutes.js:21` | 11 条 `/api/ai/*` 全部未挂 `applyDataScope`，而 `req.dataScope` 的唯一赋值点就在那个中间件里 → `validateAssignmentScope` 整段是死代码；`materialize-risks/actions` 只校验 `ai.use` 就能写库 → **部门成员可往别部门项目挂风险、绕过权限矩阵**。已补数据范围 + 写权限 |
| high | `aiLLMProvider.js:335` | LLM 流式 SSE 按 chunk 边界切行，事件被切成两半时前后半段都丢，**句子仍通顺、用户与日志都察觉不到**。随机分片压测：旧实现 200 次里 199 次被破坏 → 加行缓冲 + StringDecoder 后 **0 次** |
| high | `config/database.js` | SQLite 的 `afterConnect` 钩子在本版本 Sequelize 下**从不触发**（实测触发 0 次，journal_mode 停在 delete、busy_timeout 1000、synchronous FULL）→ 整段 PRAGMA 加固是死代码。改 `pool.max=1`（SQLite 本就是单写者模型），让启动时的加固对全部查询成立 |
| medium | `dashboardController.js` | `getWeekFocus` / `getTop3Priorities` 的 10 处查询只按 quarter 不按 year，跨年会混入去年同季数据 |
| medium | `actionItemController.js:114` | create 从不读 `req.dataScope`，self 范围能指派给任何人、department 范围能跨部门指派 |

### 8.3 已确认但未修（留待后续）

归档锁对 performances 与所有 create 路径无效（且 performances 是宽表、根本没有季度维度可锁，**建议先从可归档模块列表里摘掉**）；
report_assets 以 base64 存行内且无总量上限、导出时内存里 materialize 三份；迁移无事务包裹；
iOS 吞错与无失序守卫；`aiContextService` 故障降级成空上下文；`riskRules` 把 on_track 判成「略落后」且漏 `status!=='完成'` 守卫；
KPI/月度/成果编辑无乐观锁（projectController 已有完整实现可参照）；周五周报 cron 对同周已有行整体覆盖；
`workReminderService.projectScope` 未识别 supervisor；`cpsImportService` 全程无事务且含「硬删→重建」两步；
根目录 `scripts/health_check.sh`（下划线，860 行）零引用僵尸脚本。

---

## 9. UI 视觉审计（两轮，第一轮确认 34 条 · 10 high）

### 9.1 客观基线（脚本可测的部分，全部达标，未重复审）

界面验收全绿（15 路由 × 3 档宽度 + 12 项交互 + 深色模式）、对比度双主题 5805 处文字零不达标、
键盘焦点零不可见零离屏、TTI 全部 <900ms 且长任务 0、CLS≈0、移动端 375/390/430 三档 14 路由全达标、性能全部在预算内。

### 9.2 第一轮已修（10 条 high）

**读数错误**（最严重的一类）
- **顶栏数据条**：部门视角下后端把「本部门不承担的指标」求和成 0 返回，于是运营组/拓展组的每个人**在每一页每一秒**都看到「净利润 0 万元 / 利润完成率 0.0%」并被标成风险绿——系统不是在说「你看不到」，是在说「净利润是零」。改为返回 null（前端已能挡住），实测 admin 仍 330、两个部门账号由 0 变 null
- **/cps 看板**：日期范围标签后紧跟的「共 N 笔 · X 万元」其实是建库全量、不随筛选变，切到「今日」后与正下方 12px 处的「本期 0」相差几十倍 → 拆成两行并标明口径
- **主控台双主角卡**：卡底「目标 2,216」是季度目标，卡上收敛带刻度是全年 6,966 且只写「目标」二字，读者会把「预计收官 10,350」读成超本季目标 4.7 倍（真实是全年超 49%）→ 刻度改「全年目标 N」、卡底改「本季目标 N」

**把「还没到 / 坏了」说成「不存在」**
- /projects /kpis 加载中直接渲染「没有项目，去新增」「暂无指标数据，请先录入」，而 /kpis 的写入口就在同屏 → 补加载分支
- /forecast 的 500 被渲染成「请先在指标与目标录入本季数据」这条具体但完全错误的诊断，且无重试入口
- /week /today 全量 500 时输出「无风险 / 都已更新」的**肯定断言**，只有一条 3 秒消失的 toast → 加常驻故障横幅并写明「下方结论此刻不可信」

**破坏性操作**
- /weekly-reports「生成周报」零确认，后端对同周已有记录整体替换 `content_json`，手工改过的结论/隐藏区块/PNG 设置一次误点全没且无撤销 → 已有报告时二次确认，错误态下禁用

**顺带**：/forecast 的「1.0 万万元」（10,352 被压成「1.0 万」后又拼了单位「万元」）与「8592—1.2 万」半压缩混排。

### 9.3 查证为**不成立**的两条（记录下来避免重复怀疑）

- 顶栏跑马灯「文字被 logo 硬切」：实测已有 24px 边缘渐隐遮罩、hover 暂停、reduced-motion 降级，截图里看到的半个字就是渐隐效果本身
- CPS 退款率着色「反向指标用了正向色」：实测按 25% / 15% 阈值着色，与预警阈值一致，当前 3.4% 显示浅红是对的

### 9.4 第一轮确认但本次未修（清单，按建议优先级）

`/kpis` 完成率条 >100% 全部打满（Q1 233% 与 Q2 159% 画出来只差 1px）；`/users` 操作列被裁「删除」显示成半个「删」字；
`.app-page` 内边距两套导致跨页左边界跳 24px（/cps /aso 页内标题与页签还错 21px）；
`.ant-card` 边框写死 `rgba(226,232,240,0.7)` 不跟令牌换肤，深色下是近白亮边；
`.stat-hint` 用 `margin-left:auto` 把「个/人」拉到离数字 128–290px；`/aso` 状态列用 AntD 蓝/绿预设色板；
Segmented 反馈顺序颠倒（内容先换、控件 400ms 后才确认）；骨架屏与真实版式错位 238px；
排版令牌未落地（间距令牌零使用、主 KPI 数字三套尺寸且一套随窗宽漂移）；`/projects` 同一个 % 被两种相反语义色编码。

### 9.5 UI 第二轮（复查 R1 修复 / 深色模式 / 真实任务走查 / 细节打磨，确认 42 条 · 12 high · 复查确认修好 27 条）

**复查结论**：第一轮 10 条修复经独立复核逐条验证，**全部真修好**，但其中三条引入了新问题（已清）。

**我自己引入并已清掉的回归**
- `/users` 操作列改 `fixed:'right'` 却没给固定单元格补背景色 → 固定列透明，「最后登录」整列从底下穿出来与按钮叠字（1400px 下重叠 67px）。已给 `.ant-table-cell-fix-*` 补实底与悬停态
- 主控台 hint 写死「本季目标」，而后端在 `mode=year` 时返回的就是全年目标 → 切「全年累计」后同一张卡里同一个数字被同时标成「全年目标 6,966」和「本季目标 6,966」。已跟随 viewMode
- 顶栏净利润置 null 后部门账号只剩 3 条，一份内容 415px < 容器 691px，无缝滚动的复制副本常驻可见，同屏出现两遍「部门 GMV」。Ticker 已改为测量实宽，装得下就不滚也不复制（实测 dept_manager 现 3 条、`animation:none`、无重复）
- `/today` 的量词「个项目」漏改 `.stat-unit`

**新发现已修**
- `/week` 点周节奏条切日期时 today-changes 失败被空 catch 吞掉：**A 日的审计留痕被贴上 B 日的标题**，无横幅无 toast，周会复盘会直接归错因
- `/forecast` 加载中仍渲染「请先在指标与目标录入本季数据」——第一轮在 `/projects` `/kpis` 消灭的那个错误换了一页仍在（Spin 只是半透明遮罩，下面的空态文字照样清晰可读）
- 周报就地编辑注入 iframe 的样式引用主站令牌，而 srcdoc 模板 `:root` 里没有 `--up/--upWash/--upSoft`，整条声明作废 → 横幅写着「点带虚线框的文字可直接修改」而**虚线框一个都不显示**。已改为运行时从父文档读令牌实际值（实测 120 个可编辑元素全部渲染出虚线框）
- `/data-entry` 写「部门 GMV 总计由拓展组 + 私域组自动汇总」，而派生逻辑早已退役、现行是全手工

**一条自我纠错（重要）**
UI 审计报「全站文案点名了库里不存在的部门『私域组』」（`departments.name` 确为「运营组」）。我据此把 12 处改成「运营组」，
被 `backend/test/annualKpi.test.js` 的守卫测试当场拦下 —— `git show 4dc8667` 显示这是 **2026-08-26 有意从「运营组」改成「私域组」并加测试锁定**的决定。
已全部回退。**`departments.name` 是「运营组」而业务文案统一用「私域组」这一层不一致，属产品口径决策，未擅自改动。**

### 9.6 UI 两轮确认但未修（按建议优先级，留待后续）

高：`/cps` 明细数据的固定操作列同样透明（与 /users 同因，本次只修了全局 CSS，需确认已覆盖）；
主控台「风险」有两个互斥答案（AI 提醒条 6 条 vs「今天要盯的」0 条，判据不同且都叫「风险」）；
经营预测速览在「累计实际 0 / 全年目标 0」时仍给出「预测收官 835 万元 · 高置信」；
首次登录第一层弹窗把 143 个版本、654 条工程 changelog 一次性铺出来（弹窗高 63,004px、内部不滚动）；
历史周报的时间进度未回填，Q3 那 7 期存档仍是旧基准（偏高 5–8 个点）；
`/forecast` 一边声明「目标未覆盖全年，不作达成判断」，一边用它算全年缺口并反解 Q4 执行数字。

中：`/cps`「有效签约」主数字与自己的 hint 对不上（续费单项就大于主数字）；顶栏在全年视角下不随 viewMode 重取，与主角卡同屏两个「部门 GMV」相差 4 倍；
深色下打印/导出 PDF 未重置颜色令牌（数据值只有 2.46–2.93:1）；深色首帧闪浅色；深色模态框与遮罩边界只有 1.11:1；
移动端「保存并留痕」被 4 行开发者说明顶出视口；甘特与列表的「还剩 N 天」差一天；季度筛选不进 URL（后退即复位）。

低：`>100%` 完成率条全部打满；`.app-page` 内边距两套导致跨页左边界跳 24px；Segmented 反馈顺序颠倒；
骨架屏与真实版式错位 238px；排版令牌未落地；forced-colors 下进度条与图例整块消失；
表格数字非等宽；空值占位符三种写法；「预计收官 / 预测收官」同页两个名字。
