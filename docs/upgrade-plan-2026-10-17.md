# growth-system 全面升级与修复方案 · 2026-10-17

> 基线：生产 v1.106.1（main 80e1388）+ 工作区未提交运维热修；pm2 在线、Node 22.23.1、/health 全绿。
> 本方案由 6 路只读审计汇总：前端、后端、数据与运行态、iOS（含 MacBook Xcode 27.1 实编）、GitHub 开源调研 ×2。全程未改代码、未写库、未重启服务。
> 原始报告（会话 scratchpad，/private/tmp 日清，需要的话我可以挪进 docs/audits/）：frontend-audit.md · backend-audit.md · data-audit.md · ios-audit.md · oss-ui.md · oss-product.md。

---

## 0. 一页结论

**先说最急的三件事（不做就会出事）：**

1. **生产正在跑未提交的代码，下一次 push main 会把它冲掉并卡死发版。** 10/15–16 那批备份链路 / LLM 告警 / 罗盘热修只在工作区：auto-deploy 会 `git stash`（不含 -u）→ `reset --hard` → 跑单测。未跟踪的新测试会对着已还原的旧代码断言，单测必挂；同时 backup.sh、start-prod.sh、health-check.sh 被退回旧版，而 crontab 直接执行它们，备份会悄悄退回「外盘非必需」。→ **第 0 步先把它提交落袋，发 v1.106.2（只含这批改动 + 一处回归修正 + 版本号，两个 commit 同一次 push）。**
2. **iOS 正在给管理层显示错误的经营数字。** CPS 退款率、客诉率、ASO 到榜率后端给的是 0–1 比值，iOS 当百分数显示，永远「0.0%」（`BusinessView.swift:187-188, 94-95`，自 6/13 起）；项目列表不带季度，混入全部往季项目；CPS「实收」是历史全量却没标期间；利润率缺数据显示 0%。iOS 功能实际停在 9/23（v1.100.1），版本号却跟着 Web 涨到 1.106.1；推送从没通过（无 entitlements、无 APNS_* 配置、device_tokens 0 行）。
3. **2027 年节假日日历缺失。** 1 月起日报、周报外发、POPO 工作时段会按「周一到周五」判断（春节调休判错）；Q1 预测跨年先验不做季末补录外推，会系统性偏低。**必须在 2026-12 前完成。**

**再说现状判断：**

- 地基是稳的：GMV 口径全部精确等值匹配、hook 顺序 0 违规、动效治理全站最好、后端生产依赖 0 漏洞、库 integrity ok、孤儿外键 0、备份三地（内置 / Leo-bubu / iCloud）当日都成功。
- 问题集中在三类：**静默失败**（查库失败被当成「今天正常」、范围缺失时放行、iOS 宽松解码把一行坏数据变成整列表空）、**两处维护**（四套金额格式化、令牌 tokens.js 与 index.css 双写、iOS 跟 Web 口径各写各的）、**边界日期**（跨年、2027 节假日、写死年份）。
- 用得少的地方要敢减：近 30 天活跃 7 人；工作提醒发 198 条只读 13 条（7%），预测告警 53 读 5（9%），CPS 告警 31 读 23（74%）；AI 副驾抽屉五种模式（自由问答 / 今日判断 / 风险收口 / 会议议程 / 周简报）**从上线至今 0 次调用**，实际在用的 AI 只有个人日报、告警建议、周报结论。

**怎么做：** 按「一个版本只做一类事」切成约 15 个小版本，每个都能单独回滚，按既有铁律发布（隔离栈验收 → 真实登录逐页 + 子页签 + 弹窗 → 四处版本号 + changelog → 避开 02:00–04:00 → 发布后对账）。iOS 单列一条并行轨道。**本轮承诺范围**止于 §9 的 R0–R4 与 iOS I-0～I-5、I-7；其余列为未排期 backlog，做不做由你逐项定。需要你拍板的 15 项集中在 §8。

---

## 1. 现状扫描

### 1.1 规模与运行态

| 项 | 现状 |
|---|---|
| 前端 | React 18 + Vite 6 + antd **5.29.3（v5 最后一版）** + echarts 6；215 文件 3.47 万行；21 个页面，全部懒加载；首屏 gzip 约 357KB |
| 后端 | Node 22 + Express 4 + Sequelize + SQLite(WAL)；约 228 个端点、63+17 个 service、58 个模型、22 条迁移、4.1 万行；cron 13 个（含启动补偿） |
| iOS | SwiftUI，iOS 16+，60 文件 9243 行，无第三方依赖；Xcode 27.1 模拟器与真机 SDK 均可编过（未签名），3 条并发告警 |
| 数据 | 主库 26.35MB + WAL 2.29MB，日增约 0.5MB；66 张表，21 张 0 行；最大表 aso_daily_keyword_metrics 4.7 万行 |
| 测试 | 后端 143 文件约 1000 例；前端 50 文件 217 例全过；iOS 合成契约 4 组全过；页面级测试只覆盖 3/21 页 |
| 运行 | pm2 在线 13h、重启 0、内存 29MB；runner 在线；cloudflared 在跑；内置盘余 69GiB，Leo-bubu 余 1335GB |
| 备份 | 主快照与外盘副本都在 Leo-bubu（同一块盘）；iCloud 保留 14 份约 12 天；每次备份做 integrity + 表数核对；**从未做过「拿备份起应用并对账」的端到端演练** |

### 1.2 使用画像（生产库只读，近 30 天）

| 信号 | 数字 | 含义 |
|---|---|---|
| 活跃账号 | 7 人（yuanbo 145 次会话，suzehong 60，shanglushan 41，putui 34，Iris 31，zhijian 29，guben 26） | 16 个账号里 9 个不活跃；13 个没邮箱 |
| 写入分布 | 商露珊 663（几乎全是 ASO 导入）、刘姿婷 83、袁博 32 | KPI / 项目由 3 人维护 |
| 工作提醒 | 198 条，已读 13（7%），反馈 0 | 提醒在打扰人，不在帮人 |
| 预测告警 | 53 条，已读 5（9%） | 同上 |
| CPS 告警 | 31 条，已读 23（74%） | 这类有用：具体、和钱直接相关 |
| AI 调用 | personal_digest 75、告警建议 37、周报结论 6、商机 3、周洞察 1；副驾抽屉的 free_ask / free_ask_stream / today_judgment / risk_closure / meeting_agenda / weekly_brief **历史全部 0 次** | 副驾抽屉没人用；有用的是「推给我」的 AI |

### 1.3 已经做得好的（升级时保住，别动）

GMV 聚合 `indicator_name === 'GMV'` + 白名单；scopeWhere 单一出处（只是没被强制）；动效令牌 v3 + reduced-motion 守卫 + 例外登记；LedgerIcon 96 枚统一图标；SurfaceModal 提交锁；8 秒可撤销删除；部署前真实页面冒烟 + Node 22 闸门 + 原子回滚；iOS 权限表与后端 11 个角色逐条一致；Motion.swift 与 Web 同一条缓动；备份 fail-closed 不回落内置盘。

---

## 2. 问题清单（按严重度）

> 证据格式：文件:行号。「已验」= 我在汇总时亲自复核过。

### 高

| # | 问题 | 证据 | 修法 | 批次 |
|---|---|---|---|---|
| H1 | 生产跑未提交代码；下次部署单测必挂 + 运维脚本被退回旧版（已验） | auto-deploy.yml:132 `git stash push` 不含 -u；:199 reset；:300 node --test；未跟踪 llmAlertPolicy.test.js、compassHealth.test.js（vm 直读源码断言）、backupWorkerService.js | 拆两个 commit（备份链路 / LLM 告警 + 罗盘），**同一次 push**（ui-contract-v194.json 一份指纹覆盖两组改动，分开推单测必挂）；提交前修掉热修自带回归 R3（见下）；先在隔离副本跑 `NODE_ENV=test node --test`；v1.106.2 走正常 CI | R0 |
| H1b | 热修自带回归 R3：未提交的 health-check.sh 删掉了「超时后清节流戳」，若超时恰落在 pm2 delete→start 之间，服务最长 30 分钟无人拉起（原 5 分钟） | backend/scripts/health-check.sh diff | 节流判断前先查 `pm2 pid growth-system`，进程不存在时不受节流；补一条测试 | R0 |
| H2 | iOS 比值当百分数显示（已验，git log 确认 6/13 引入） | iOS BusinessView.swift:187-188, 94-95；后端 cpsDashboardService.js:93-94、asoDashboardService.js:17-20；夹具 DecodingTests.swift:169 用的也是百分数量级的值 | ×100 显示 + 夹具改成比值并补显示断言；ASO 换 v1.91 T1 字段；分母 0 显示「—」 | R0 |
| H3 | iOS 项目列表混入往季；CPS 实收无期间；利润率 null→0% | Services.swift:118-123（只传 quarter 且 ProjectsView 不传）；BusinessView.swift:179；DashboardModels.swift:42 `@FlexibleDouble` | 传当季 + 年份并显示承接；CPS 卡加季/年期间；利润率改可空 | R0 |
| H4 | 41 个 SurfaceModal 表单无未保存保护，点遮罩 / Esc 即丢 | `dirty=` 全仓仅 2 处；useUnsavedGuard 仅 2 页 | 在 SurfaceModal 层接 `form.isFieldsTouched()`：脏时关 maskClosable + 关闭确认 | R5 |
| H5 | 2027 节假日缺失 + Q1 跨年先验偏低 | cnHolidays.js:11-26 仅 2025/2026；dashboardForecastService.js:380（`cqIdx > 0` 补录不跨年）, 414-421 | 先上「12 月起缺下一年日历即 notifyAdmin」；11 月国办发布后补 2027；**12/15 仍未发布则按惯例预填（元旦 / 春节 / 清明 / 劳动 / 端午 / 中秋 / 国庆）并标「预填」继续告警**；prevPerQ.Q4 走同一套补录外推 + MODEL_VERSION v11 + 跨年 golden test | R3 |

### 中

| # | 问题 | 证据 | 修法 | 批次 |
|---|---|---|---|---|
| M1 | 查库失败被吞成「今日无信号」→ 静默或发「今日正常」 | workReminderService.js:200-250 十余处 `.catch(() => [])`；cpsCronService.js:214 | ctx 记 `degraded[]`，日报加「数据不全：X 读取失败」+ notifyAdmin | R2 |
| M2 | 自写范围逻辑缺 scope 时放行；`req.deptFilter` 遇无部门账号等于看全部 | actionItemController.js:11-41、riskRegisterController.js:10-40、aiController.js:16-50；auth.js:189 及 15 处消费方 | 三处改用 buildScopeWhere，缺 scope 抛 403；injectAccessContext 拒「部门范围但 dept_id 空」；补 action-items / risk-register 越权测试与权限矩阵。全局 beforeFind 钩子（借 CASL / Cerbos 的范围三态思想）**先只记日志不拦截**，观察 ≥2 周确认零命中（cron、日报、预测、导出、AI 上下文的内部查询都显式标 systemBypass）后，再单独一个版本改为拦截 | R4 / R6 |
| M3 | SQLite 事务连接不吃启动 PRAGMA，15 处写事务是 DEFERRED，并发写可能 SQLITE_BUSY | config/database.js:25-41；sequelize sqlite connection-manager.js:43-50 | 封装 `writeTx()` 统一 IMMEDIATE；事务内 `PRAGMA busy_timeout` 是否生效（驱动可能钉死 1000ms）先在隔离栈并发写实测，再决定方案；修正误导注释 | R4 |
| M4 | 金额 / 计数格式化 4 套以上，同名不同义；预测页缺失显示 0、出现 ¥ 和 emoji | cpsFormat.js:3-19 vs format.js:54 `fmtCount`；AsoDashboardTab.js:37 vs format.js:76 `fmtPct`；ForecastPage.js:51-60；ForecastInsightPanel.js:9-12, 39-58 | format.js 补 fmtWan/fmtYi/fmtSignedPct，其余全部替换 + ESLint 禁展示层 `\|\| 0`（**改文案，需拍板 D6**） | R8 |
| M5 | `/insights` 不在 refined 白名单（已验），外壳尺寸跳、弹层拿不到样式 | refinedScope.js:3 | 立即补；根治是收编 refined 进基础层、删白名单 + 环境开关；加「白名单覆盖 navConfig」一致性测试 | R2 |
| M6 | 预测 v10 字段 iOS 全没接：已锁定显示「100%」、待录入无说明、看不到断更与区间来源 | DashboardForecastModels.swift:85-105, 280-329 | 接 state/current_quarter_state/p10/p90/basis.*；状态文案与 Web HeroBand 一致 | I-7 |
| M7 | iOS 宽松解码：一行坏数据整列表变空；断网骨架屏一直转 | Services.swift:196-204 ListWrap 整体 try?；APIClient.swift:31 waitsForConnectivity 无 resource 超时；Components.swift:214 有错就整页替换 | 逐行解码 + 坏行计数上报；timeoutIntervalForResource=30s；失败保留旧数据 | I-7 |
| M8 | 推送三段都没接上 | 无 .entitlements；.env 无 APNS_*；device_tokens 0 行；PushManager.swift:72 只 print | 见 iOS 轨道 I-3 | I-4 |
| M9 | 备份：外盘离线时 predeploy 也失败（部署被阻断，符合规则但无 runbook）；主快照与外盘副本同盘 | backup.sh diff；data-audit §3 | runbook 写清处置；异地长期归档或 Litestream（D2） | R1b |
| M10 | 3 个前端依赖未声明靠传递：dayjs（29 文件）、postcss、@babel/parser（后端 CI 也靠它） | frontend/package.json | 显式声明 | R7 |
| M11 | 单测直接在生产工作区跑，吃未跟踪文件、往 uploads/exports 写临时文件 | auto-deploy.yml:279-300；reportingPeriod.test.js:79 | CI 改为 `git worktree add` 干净副本装依赖、测试、构建，再同步产物 | R1 |
| M12 | 页面级测试只有 3/21 页；WeeklyReportPage 1616 行 0 测试 | frontend/src/pages | 5 大页各补「挂载不崩 + 一条主路径」 | R10 |
| M13 | 工作提醒 / 预测告警阅读率 7–9%，提醒在制造噪音 | §1.2 | 见 §5.1 通知改造 | R11 |

### 低（列代表项，完整见原始报告）

- AuditLog 无加载态，先闪「没有记录」（AuditLogPage.js:26/152）；Layout 里 4 处 localStorage 未包 try（Layout.js:127/156/232/723），存储被禁时外壳崩到顶层；Archive 年份写死 2025–2027（ArchivePage.js:177）；登录 `autoComplete="off"` 妨碍密码管理器（LoginPage.js:148）；每日提醒条目 `<div onClick>` 键盘不可达（Layout.js:826）；DashboardPage 按 owner_name 匹配「我负责」会同名串（:561）；导出 Markdown 可能写出「+null万」（weeklyReportExport.js:159）。
- 后端：启动补偿绕过 safeCron 锁，09:40 附近部署会并发发日报（workReminderService.js:1023）；ai_call_logs / agent_requests / scheduled_runs / notification_deliveries 不在清理清单；两套内存节流 Map 重启即清零；约 50 个 env 键不在 .env.example；CPS 导入不在事务里，中途失败留半批（cpsImportService.js:277-464）；日期工具重复 7 份、`num()` 9 份。
- 数据：scheduled_runs 1 行卡在 running（10/16 宕机现场）；cps_snapshots 1 行日期 "Invalid date"；2026Q4 有 5 条 KPI 无负责人；ai_call_logs 258 行无 token 数；cps_channels.upload_token 4 行凭证残留（代码已不用）。
- 配置漂移：docs/production-safety-checklist.md 还在用 cp 拷 WAL 库、端口写 3001，已过时且有害。

---

## 3. 数据保护与稳妥上线

### 3.1 升级期间的保护规则（每次发布都执行）

1. 发布前：确认 Leo-bubu 挂载且 UUID 正确、iCloud 当日副本存在 → 手动做一份版本快照（`VACUUM INTO`，不用 cp）。
2. 避开 02:00–04:00（备份 + 03:30 清理会删行，干扰对账）；不在 09:30–09:45 部署（日报窗口，见低危 L8）。
3. 验收只在隔离栈：`refresh-db.sh`（.backup API）刷 verify.sqlite → 后端 :58941 → 前端 :3000；**不对 58931 跑任何验收**；隔离 API 带 `FRONTEND_BUILD_PATH`，避免假 503。
4. 会改写数据的迁移：先在验收库跑 → 写好对账 SQL 与「从哪份快照恢复」说明 → 单独一个版本发。
5. 发布后跑**只读对账脚本**（新增，§3.2）；任何数字对不上，5 分钟定位不到直接 revert。

### 3.2 新增的保护能力

| 能力 | 做法 | 成本 | 参考 |
|---|---|---|---|
| 发布前后对账（P0） | `scripts/verify/reconcile.sh`：**复用 backup.sh 已有的 integrity + 表数核对逻辑**，再加 KPI 按季汇总、CPS 按月金额、schema 摘要；发布前存基线，发布后比对，差异进 job summary | S | — |
| 外部心跳（P0） | safeCron 每个任务、备份、日报、runner 看门狗开始 / 成功 / 失败各 ping 一次；**接收端在生产机之外**（D11）；ping 地址放 .env；出站走系统代理，必须在 ClashX 规则里给心跳域名加 DIRECT（runner 假死的同一个坑），否则会误报 | S | healthchecks（10.4k★，BSD-3）/ Uptime Kuma（92.6k★，MIT）Push 监控 |
| 时间点恢复（P1，需拍板 D2） | Litestream 把 WAL 持续复制到 Cloudflare R2；iCloud 日快照保留为第三份。**三个前提**：① 它会长期持读锁，cronService.js:119 每日 03:30 与启动后 2 分钟的 `wal_checkpoint(TRUNCATE)` 会退化成 busy 却仍记 ok——必须先去掉应用内 TRUNCATE 或改 PASSIVE；② 用 launchd 独立托管，不放 pm2（start-prod.sh 的 `pm2 delete` 不得牵连它）；③ shadow 目录位置先对照存储规则。真做过一次 `restore -timestamp` 并对账通过，才宣布「时间点恢复可用」 | S–M | Litestream v0.5.17（14.5k★，Apache-2.0） |
| 恢复演练（P1） | 每季度一次：取 iCloud 最新份起隔离环境 → 冒烟 + 对账 → 结果 ping 心跳 | S | — |
| 迁移可回滚（P2） | Umzug 接管：每条迁移 up/down，执行前自动快照；首次切换单独一个版本，存量迁移只标记不重放 | M | umzug v3.8.3（2.2k★，MIT） |
| schema 漂移检查（P2） | 30 行脚本：describeTable vs rawAttributes，发版前在备份库跑 | S | 借 Atlas 思想 |
| 重写安全清单（P0） | production-safety-checklist.md 按现状重写（.backup / VACUUM INTO、58931、外盘路径、本节规则） | S | — |

### 3.3 清理清单（都需要你授权；删前先快照）

| 对象 | 能否删 | 前提 |
|---|---|---|
| backend/data/ 下 3 个 0 字节库文件、空目录 backend/migrations/ | 可以 | 删前再确认无引用、无进程占用 |
| 根目录 package.json / package-lock.json / node_modules / proxy.log | 可以 | 给 9/23 已删的 proxy-server.js 用的；官方源 audit 1 critical + 3 high。**删前 grep backend/src 与 scripts**：backend 里 `require('http-proxy-middleware')` 目前能沿目录向上解析到根 node_modules，确认无引用再删 |
| backend/.env.bak-deepseek-20261012 | 可以 | 明文旧密钥：**先轮换**这把 DeepSeek key（兜底链第 4 级在用旧 key，换新后更新 .env），再删除 |
| cps_channels.upload_token 4 行残留值 | 建议清空 | 先快照，再用迁移置空 |
| scheduled_runs 卡住的 1 行、cps_snapshots 的 Invalid date 1 行 | 修正 | 迁移内处理并留对账 |
| 2026Q4 的 5 条无负责人 KPI | 补齐 | 按既定规则填 yuanbo（全部 KPI 负责人），写库前快照 |
| 9 条 stash（最早 7/06）、9 个本地分支、2 个 worktree、1 个 rescue tag | 归档后清理 | 每条 stash 导出为 patch，**导出前扫一遍是否含密钥、token、外盘 UUID**，含则放仓库外受控位置；确认无未上线修复后再 drop（8/24 曾有真实修复被静默 stash 掉） |
| docs/*.bak、*.patch、frontend/frontend.log、backend/backend.log | 可以 | — |
| 21 张 0 行表（4 张连模型都没有）、12 个多余列 | **不建议删** | 不可逆、收益小；模型标 deprecated 即可 |
| Leo-bubu 快照、iCloud 备份、旧快照旁的 -wal/-shm | **禁止** | 按存储规则遵守现有轮转；-wal/-shm 可能含未合并数据 |

---

## 4. 死码与冗余（import / require 图已核实）

**结论**：前后端文件层面都没有孤儿（从入口出发全可达），死码在文件内部、导出、CSS、配置与仓库残留。全部在 R7 清理，零视觉变化，按「先删后跑全量守卫」执行。

| 位置 | 内容 | 判定 |
|---|---|---|
| WeeklyReportPage.js:41-51, 184-201, 355-399 + 25 处 `editing` 分支 | 旧编辑模式约 150–250 行，`handleStartEdit` 只定义不调用 | 确定死 |
| AuditLogPage.js:8-119 | ACTION_COLORS（还违反「不用蓝」）、ACTION_LABELS、整段 columns | 确定死（loading 接到加载态） |
| AsoDashboardTab.js:52 AsoKpiCard；AIAssistantDrawer chatInput 等；3 处未用 Modal 导入；约 20 个未用标识 | — | 确定死 |
| services/aiService.js:65 fetchWeeklyOperatingBrief | 全仓无调用（后端接口保留另议） | 确定死 |
| shell.css / refined.css 约 24 个遗留类（.card-act、.pfb-all、.tu-step*、.dl-idx、.dl-today 等）；index.css 6 个无引用令牌别名 | — | 确定死 |
| App.js:102 react-router v6 future 开关；package.json eslintConfig / proxy / browserslist；vite REACT_APP_ 前缀 | CRA 遗留 | 确定死（REACT_APP_ 先查 .env） |
| 后端模型 AsoCampaignDailyPlan；中间件 requireDeptAccess / requireDeptManager；7 个死导出 | — | 确定死（表保留） |
| /register + RegisterPage | 站内无入口，后端默认 403 | 疑似 → 重定向 /login 后删 |
| Sparkline.jsx（echarts 版） | 仅 AsoDashboardTab 用，与 Sparkline2 重复 | 迁移后删 |
| Dockerfile ×2、docker-compose.yml、init.sql、seed-cps*.sql、pg 依赖 | Postgres 形态，audit.yml 的 postgres job 还在用 pg | 移到 optional，不直接删 |
| cpsCohortForecastService 1065 行 | 口径已定「仅参考」 | 冻结不再演进 |
| backend/scripts 下已完成的一次性脚本、验收工具 | — | 归档到 scripts/oneoff/、scripts/acceptance/ |
| iOS Sparkline（Components.swift:119）、NSFaceIDUsageDescription（project.yml:70，无 LAContext） | — | 确定死 |
| V3-UPGRADE-PLAN.md、README.md（94KB，7/30 后未更新） | — | 过时，归档 / 重写 |

**防复发**：前端装 eslint-plugin-react 只开 jsx-uses-vars，再开 no-unused-vars（warn）与 exhaustive-deps（warn）；CI 加 knip（12.5k★，ISC）报未用导出 / 依赖 / 文件；dependency-cruiser（7.3k★，MIT）写架构规则：controllers 不许直接查列表模型、pages 不许直引色值、禁止循环依赖。

---

## 5. 产品与系统能力升级（基于使用数据 + 开源借鉴）

> 原则：只做「十几人部门工具」用得上的；重的系统只借思想不引入。每项注明借鉴来源、落地页、引入方式。

### 5.1 通知：从「多发」改成「发对的人、对的事、少而准」（P1，M）

问题：提醒阅读率 7%，人们已经学会忽略它。
- **合并摘要（digest）**：同一人、同一 digestKey（如 `cps_alert:{渠道}`）在窗口内合并成一条 POPO / 站内。NotificationDelivery 加 `digest_key, window_until`。借 Novu（40.2k★）digest 引擎思想，不部署 Novu。
- **为什么是我（reason）**：Notification 加 reason 枚举（负责人 / 协作人 / 阈值 / 到期 / 摘要），列表上显示。借 OpenProject 通知原因。
- **关键告警不可静音**：客诉红线、备份失败标 critical，绕过 Mute 与偏好。
- **收件箱状态**：未看 → 已看 → 已读 → 归档，加「稍后」。站内铃铛与 iOS 推送共用。
- **成效即指标**：体检页显示每类提醒近 30 天阅读率与反馈；某类连续 4 周 <15% 自动进入「建议合并或停发」名单，由你决定。
- 节流从内存 Map 落到 notification_deliveries（重启不再重复告警）。
- 13/16 账号无邮箱：在「关注 → 通知设置」顶部加一次性补填提示（只提示活跃 7 人）。

### 5.2 指标注册表：口径单一出处（P1，M）

问题：GMV 口径改过 6 次以上，CPS 续费池曾错 26 倍量纲。
- `gmvComposition.js` 升级成 `metrics/registry.js`：每个指标写死 `key, label, source(表 + 精确等值), agg, grain, unit, direction, includedIn, owner, version, effectiveFrom`。
- `unit` 防量纲：只允许同单位相加，单测断言；`version + effectiveFrom` 让历史季度按当时口径算。
- `query()` 必须带 scope，内部调 buildScopeWhere，没传就抛错——指标层与权限层合一个入口，导出、AI 上下文、Agent 读数都绕不开。
- 逐个消费方迁移（驾驶舱 → 周报 → 预测 → 回测 → iOS 接口），每切一个新旧数值完全相等再删旧代码。
- 借 dbt MetricFlow（1.8k★，Apache-2.0）的语义模型 / 指标类型分离、Cube（21k★）的查询改写注入权限。**不部署** Metabase / Lightdash / Cube 服务。

### 5.3 预测与哨兵：校准优先于换模型（P1，M）

> 遵守已拍板：CPS GMV 卡以手工 KPI 为准、不做 CPS 日模型；不做「三期」。以下只动经营预测 v10 的**评估方式**与 CPS 哨兵，不改预测数字本身。它和「三期不做」的边界由你确认（D14），默认不排期。
- **回测补三项**：区间覆盖率（真实值落在 80% 区间的比例，长期 <65% 区间太窄、>95% 太宽）、MASE（必须 <1 才算赢过朴素基线）、pinball loss。MAPE 在分母近 0 时会爆，单看会误判。
- **滚动起点回测**：每个历史季度第 10/30/60 天各切一次，只用当时的快照（不能用后来补录的值）。
- **哨兵补盲区**：加 CUSUM / 双窗口中位数差检测器，专抓「8 月新签塌方 23 天无告警」这种缓慢下移；MAD=0 时退回 `max(MAD, 0.1×中位数, 绝对下限)` 并标「尺度兜底」；基线排除已判异常点。借 ADTK 组合检测器、Twitter S-H-ESD 思想。
- statsforecast（Nixtla，4.9k★）只在开发机做月度离线对照，**不让生产依赖 Python**。
- 改模型必须 bump MODEL_VERSION。

### 5.4 AI：留下推给人的，砍掉没人问的（P1，S–M，需拍板 D7）

- 副驾抽屉五种模式历史 0 次调用 → 建议把常驻副驾入口降级：改为在 KPI 卡、预测卡、项目详情上放「问一下」，自动带入这张卡的上下文，回答在卡片原位的弹层里出（不用侧边抽屉）。抽屉代码保留，入口收进命令面板。
- 结构化输出：每个任务一个 zod schema，第一次 safeParse 失败把精简错误回喂再请求一次，仍失败才走规则兜底；AiCallLog 记 `schema_ok / repaired / fell_back`，用于兜底链排序。zod（44k★，MIT）。
- **数字落地校验**：日报、周洞察里模型写出的每个数字都必须能在输入上下文里找到（允许单位换算），找不到就删掉或标「未核实」。这是防 AI 编数最便宜的办法。
- 补齐 token 记录（258 行缺失）；AiCallLog 加 trace_id / prompt_version（借 Langfuse 的 trace → generation → score 结构，不部署 Langfuse）。
- 主模型切换前跑 20–30 条脱敏回归集（promptfoo 26k★，P2）。

### 5.5 调度可观测（P1，S）

- ScheduledRun 加 `attempts, last_error, started_at, finished_at, duration_ms`；失败 5/10/20 分钟重试，3 次后进「死信」，体检页标红 + POPO 推真人。借 BullMQ 状态模型，**不引 Redis**。
- 启动补偿统一走 `cron.runOnce(sameKey)`。
- 底层 node-cron 换 croner（2.6k★，MIT，零依赖，自带防重叠与时区，`nextRun()` 喂给体检页「下次执行」）——作为独立专项里 node-cron 4 升级的替代方案，换之前对每个表达式断言 nextRuns(5) 新旧一致。

### 5.6 页面能力（P1–P2）

| 能力 | 落地 | 借鉴 | 成本 |
|---|---|---|---|
| KPI 卡下钻（部门 → 组 → 人），用 PanelModal 居中弹层或行内展开（**不用侧边抽屉**），复用 scopeWhere | 主控台、指标页 | Metabase / Superset 指标卡 | M |
| 周期选择写进 URL（刷新、分享不丢）+ 同页多图十字准线联动 `echarts.connect` | 预测、CPS、周报 | Grafana 变量与联动（只借思想，AGPL） | S–M |
| 「对比上周」开关：基于已有快照高亮变化的数字 | 周报、预测 | OpenProject Baseline | S |
| 项目时间线：AuditLog 字段 diff + 更新日志 + 行动项 + 体检结论合并成只读流（先剔除 hash / 成本字段） | 项目详情 | Twenty 记录时间线 | M |
| 保存视图（筛选 / 排序 / 显示列，个人或部门可见；数据仍按查看人范围过滤） | 项目、KPI、CPS 渠道、ASO 词表 | Plane saved views | M（P2） |
| 季度复盘模板（做得好 / 没做好 / 下季动作 → 直接生成行动项） | 闭环页 | Leantime retrospectives | S（P2） |
| 列表列显隐 + 密度切换（自写两个小功能，不引整包） | 用户、审计、ASO 词表 | ProComponents ProTable | S |
| 轻量 `/nav-counts` 接口，替代切路由时拉整份 /dashboard 取 3 个角标 | Layout | — | S |

---

## 6. UI、动效、交互、按钮

> 遵守已拍板：不换皮、不做移动端重构、不加 spring / 过冲、不用侧边抽屉、不做 hover 抬升；交互色墨 / 红=达成 / 绿=风险 / 冷灰中性；短文案。

### 6.1 收口（P1–P2）

- **按钮（有视觉变化，需拍板 D13）**：antd Button 213 个里只有 54 个带 `ui-control`，另 159 个拿不到 refined 圆角、字号、按压反馈 → 改由 ConfigProvider 组件 token 或全局选择器提供，不再要求调用点加类；`ui-field` 同理（257 处手工）。这会让 159 个按钮的圆角、字号、按压反馈变样，属于全站视觉变化：先出前后截图给你看，计算样式快照逐项比对后单独一个版本发。
- **refined 收编**：refined 已是全站默认，把 refined.css 175 条规则并入基础层，删白名单与 VITE_UI_REFINED 开关，新页面不再漏。
- **空态 / 加载态各 4 套** → 统一 EmptyState（带原因和下一步）与「无数据出骨架、有数据只出局部 Spin」。ArchivePage 直接用 antd Modal 的改 SurfaceModal。
- **令牌单一出处**：tokens.js 生成 index.css 的 :root 段（现在两处手工同步，已缺 --up-900/--down-900），再按 DTCG 格式导出生成 iOS Theme.swift 令牌段（现在 iOS 手工读 JSON）。借 Style Dictionary（4.9k★）格式，只做开发期脚本。
- **CSS 拆分**：shell.css 2860 行随首屏全下载（159KB），按页拆（照 cockpit.css / insights.css），同时机械合并 165 个重复选择器；断点从约 20 个收敛到 767 / 1099 / 1279 / 1619 四档并导出 JS 常量。用计算样式快照（5 视口 × 30 页）改前改后逐项比对兜底。
- **大文件拆分**：Layout.js 拆出 useDailyReminder / useChangelogGate / useOnboarding / useNavCounts；WeeklyReportPage 拆渲染器 / 导出 / 区块设置；后端 weeklyReportService（1651 行）拆数据装配 / 规则结论 / 回顾，models/index（1403 行）按域拆。
- **小修**：DepartmentSelect 吞调用方 className + 每实例重复请求（DepartmentSelect.js:56）；Layout.js:830 把图形色 --downSoft 当标签底色；navConfig 里 ASO 还写着已下线的「投放计划」；7 个 antd Table 没设 scroll.x；登录页 100vh → 100dvh。

### 6.2 交互与动效增强（借鉴，P1–P2）

| 增强 | 落地 | 借鉴 | 引入方式 | 成本 |
|---|---|---|---|---|
| 撤销条鼠标悬停时暂停 8 秒倒计时（切页仍照常提交，不改既有设计） | undoableDelete.jsx | sonner 源码（13k★） | 只借思想 | S |
| 快捷键作用域：弹层 / 抽屉打开时自动停用页面级快捷键；读出已注册快捷键自动生成「快捷键」帮助面板（? 键） | Layout、今日更新抽屉、周报画布 | react-hotkeys-hook v5（3.5k★，MIT） | 依赖或自写 scope 栈 | S |
| 看板跨列拖拽改状态：键盘可拖（空格拿起、方向键移动）、读屏播报，落位弹「已移到风险 · 撤销」，接口失败回滚；状态变更走权限校验与审计 | ProjectKanban | @dnd-kit/core 6.3.1（17.7k★，MIT，用稳定的 core，不用 0.x 新包） | 直接依赖 | M |
| 命令面板：拼音首字母别名、最近使用置顶、二级页（切换部门 → 选部门） | CommandPalette.jsx | cmdk 打分与分组思想 | 只借思想 | S |
| 列表增删过渡（遵守 reduced-motion，时长走令牌） | 通知中心、行动项、今日更新 | auto-animate（13.9k★，MIT） | 直接依赖 | S |
| 主数字逐位翻动试点（只给 1 个主数字，A/B 后决定）；它默认带 spring 类缓动，**必须强制改成令牌缓动**，否则违背「不做 spring / 过冲」 | 主控台 GMV | number-flow（7.8k★，MIT，0.x） | 试点依赖 | S（P2） |
| 弹层叠弹层 Esc 只关最上层、关闭后焦点归还 | 项目详情 → 编辑 → 确认 | Radix DismissableLayer 范式 | 只借思想 | S |

### 6.3 数据可视化（P1）

- **扇形预测图**：P50 中线 + 50/80% 两层同色相透明度递减的嵌套区间带；已实现实线、预测虚线、目标 markLine；「达成概率」标在目标线末端；Web 与 iOS 同一套分位口径。用 echarts 官方 confidence-band 堆叠写法，或参考 echarts-custom-series 的 lineRange 自写。沿用「置信 / 区间」术语。
- **子弹图补定性背景区间**（时间进度刻度 + 及格线 / 达标线灰阶带），按 Stephen Few 规范；参考 IBM carbon-charts bullet 的读屏表格兜底。
- **echarts 6 未用能力**：`setTheme` 动态切主题（不再销毁重建实例）；axis break 截断量级悬殊的 Y 轴；6 个文件各自 `echarts.use` 收成一个 `charts/registry.js`；ASO 旧 echarts 版 Sparkline 迁到 SVG 版 Sparkline2。
- 对比度检测脚本加一列 APCA Lc 作参考（合规基准仍是 WCAG 2）。

### 6.4 可访问性

登录字段 autocomplete=username/current-password；每日提醒条目改 button；AuditLog 假空态；iOS 34 处写死字号改 Dynamic Type。

---

## 7. iOS 大升级（并行轨道）

**现状一句话**：能编、契约测试全过、权限对齐；但口径有错、功能停在 9/23、推送和发布链路从未打通、没有任何可核实的装机记录。

| 步 | 内容 | 价值 | 成本 | 依赖 / 风险 |
|---|---|---|---|---|
| I-0 | **口径热修**：H2 + H3 全部；修正夹具；ASO 换 T1；分母 0 显示「—」。默认随 R0（v1.106.2）同一次 push（D15）：只改 ios/ 文件，不碰服务端代码；CI 现在要求 iOS 版本号与 Web 一致，若单独发就得再 bump 一次 Web、多一次生产重启。push 前在本机跑合成契约测试、在 MacBook 跑 xcodebuild test | 极高（现在给决策者看错数） | 0.5–1 天 | 先用 MacBook Xcode 现有路子手工装机（SSH 下走 launchctl bootstrap gui/501） |
| I-1 | **发布链路**：Apple 付费开发者账号（D3）；填 DEVELOPMENT_TEAM；MacBook 上 `xcodebuild archive` + 上传 TestFlight；build 号按 git 提交数自增 | 高：结束 7 天过期和「谁装了什么」说不清 | 1–2 天 + 年费 | 需要你本人在 App Store Connect 建 API Key |
| I-2 | **版本号脱钩**（D5）：iOS 不再跟 Web 涨 MARKETING_VERSION；改为声明「兼容后端 ≥ x」，auto-deploy 的四处一致性校验对 iOS 改成兼容性校验 | 高：版本号不再掩盖能力差距 | 0.5 天 | 改 CI 规则 |
| I-3 | **CI 编译门禁**：MacBook 注册 self-hosted runner，`ios/**` 变动或发版时跑 xcodegen + xcodebuild test + 契约测试 + 告警清零；MacBook 离线时标黄不阻断 | 高 | 0.5–1 天 | MacBook 不常开 |
| I-4 | **推送打通**：加 entitlements + Push 能力；.env 配 APNS_*（p8 按存储规则放受控位置）；注册失败上报后端；点通知按 link 深链跳转；补通知反馈（有用 / 误报 / 稍后） | 高：哨兵、告警手机端收不到 | 1–2 天 | 依赖 I-1；sandbox / production 分环境 |
| I-5 | **契约快照**：从后端测试夹具生成 JSON，同时喂给 Web 与 iOS 解码测试，从根上杜绝 H2 类单位漂移 | 高 | 1–2 天 | — |
| I-6 | **最低版本升 iOS 17**（D4，先统计 7 个活跃账号设备）+ 21 个 ObservableObject 迁 `@Observable`；去掉 #available 补丁 | 中：为 I-8/I-9 铺路 | 2–3 天 | 契约测试的 Combine 桩要跟着改 |
| I-7 | **对齐 Web v1.101–v1.106**：期间选择（年 + Q1–Q4）；预测 v10 状态 / 区间 / 断更（M6）；今日更新队列（进度步长 1%）；项目协作人、断更天数、承接标记、更新日志；通知 link；ASO T1；扇形图 | 高 | 5–8 天 | 按 I-5 契约驱动 |
| I-8 | **离线与错误态**：逐行解码 + 坏行上报（M7）；resource 超时 30s；失败保留旧数据；SwiftData 只读缓存（驾驶舱 / 项目 / 通知），登出与权限收窄时清缓存 | 中：冷启动秒开、离线可读 | 2–3 天 | iOS 17+ |
| I-9 | **锁屏 / 桌面小组件**：本季 GMV 完成率、收官 P50、风险数、今日待更新；App Group 共享令牌 + 新增只读汇总接口；守住 cps_channel_viewer 金额脱敏 | 中高：不打开 App 也能看 | 2–3 天 | 参考 apple/sample-food-truck（MIT） |
| I-10 | **Swift 6 语言模式**（先修 MetricsView.swift:32-35 三条 Sendable 告警 → complete → 6）；Dynamic Type；VoiceOver；iPad 列表 + 详情双栏真机验收；删 FaceID 声明或真做生物识别 | 中 | 3–4 天 | 依赖 I-1 真机 |
| I-11 | App Intents / 快捷指令（「本季 GMV 多少」）；写操作二次确认，评估 Spotlight 索引外露 | 低–中 | 2 天 | P2 |

不引入：TCA（违背无依赖原则、十几人用不上）、swift-perception、Pow、Charts 第三方库、Pulse。

**iOS 本机门禁的隐患**：本机 CLT 用 SDK 27 做 typecheck 必败（`@State` 已成宏、CLT 缺宏插件），只能退回 26.5 SDK；哪天 26.5 被清掉，本机就没有全模块检查——所以 I-3 必须落到有 Xcode 的机器。

---

## 8. 需要你拍板的事

| # | 决策 | 我的建议 | 不拍板的后果 |
|---|---|---|---|
| D1 | 10/15–16 未提交运维热修：提交上线还是丢弃 | **提交上线**（v1.106.2：两个 commit 同一次 push + 修掉 health-check 的 30 分钟回归 + 补测试） | 下次 push 发版卡死，备份脚本退回旧版 |
| D2 | 时间点恢复：Litestream → Cloudflare R2（有账号、少量费用、要先去掉应用内 WAL TRUNCATE），还是只加月度长期异地归档 | Litestream + R2；iCloud 日快照保留；真演练通过才算可用 | 只有 12 天异地窗口，Leo-bubu 坏了只剩 iCloud |
| D3 | Apple 付费开发者账号 + TestFlight | 开通 | 每次装机都要人肉，7 天过期，推送做不了 |
| D4 | iOS 最低版本升 17 | 升（先确认 7 个活跃用户设备都 ≥17） | 继续手写插值，用不了 Observation / SwiftData / 交互式小组件 |
| D5 | iOS 版本号与 Web 脱钩 | 脱钩，改兼容性声明 | 版本号继续掩盖能力差距，iOS 每发一次都要陪 Web 重启一次 |
| D6 | 金额 / 计数格式统一（会改部分页面文案） | 统一到 format.js，单位一律「万 / 亿」，去 ¥ 和 emoji，缺失显示「—」 | 同名函数不同义，缺失继续显示 0 |
| D7 | AI 副驾抽屉 0 使用 | 常驻入口降级，改成卡片原位「问一下」 | 维护一个没人用的入口 |
| D8 | 工作提醒阅读率 7% | 先合并成摘要 + 加原因，4 周后看阅读率再定是否停发某类 | 继续制造噪音，真正的告警被一起忽略 |
| D9 | 9 条 stash、9 个本地分支、旧 worktree | 扫密钥后导出 patch 归档，再清理 | 再出现「真实修复被静默 stash」 |
| D10 | 根目录 package、.env.bak（先轮换 key）、0 字节库文件等残留 | 删除（清单见 §3.3） | 1 critical 漏洞挂着、明文旧密钥留在盘上 |
| D11 | 外部心跳接收端 | healthchecks.io 托管免费档（最省事）；或 MacBook 上 Uptime Kuma | cron 静默失败只能靠人发现 |
| D12 | antd 6 升级什么时候做 | 本轮不做，单独立项 | v5 已停在 5.29.3（npm 实查），越晚 CSS 覆盖返工越多 |
| D13 | 159 个按钮统一到 refined 样式（圆角、字号、按压反馈会变） | 做，先看前后截图再定 | 同页按钮继续两种样子 |
| D14 | §5.3 回测评估（覆盖率 / MASE / 滚动起点）+ CPS 哨兵 CUSUM，算不算「三期」 | 你定；默认不排期 | — |
| D15 | iOS 口径热修是否随 v1.106.2 同发 | 同发（只改 ios/，省一次生产重启） | 单独发要多一次 Web bump 与重启 |

---

## 9. 发布批次与排期

> 原则：**一个版本只做一类事**，每个都能单独回滚；周数按单人连续投入估，可按你的节奏拉长；iOS 轨道并行。
> **本轮承诺范围 = R0–R11 + iOS I-0～I-5、I-7。** 其余（§5.2 指标注册表的 version/effectiveFrom、Umzug、promptfoo、croner 替换、保存视图、时间线、复盘模板、SwiftData 缓存、小组件、Swift 6、App Intents、§5.3）列为未排期 backlog，逐项由你定。

| 批次 | 版本 | 只做这一类 | 关键验证 | 时间 |
|---|---|---|---|---|
| **R0** | v1.106.2 | 未提交热修落袋（两个 commit 同一次 push）+ health-check 回归修正 + `.gitignore` 加 backups + 四处版本号；默认附 iOS I-0 口径热修（D15） | 隔离副本跑全量后端单测（含依赖 /usr/bin/python3 的 maintenanceTimeout）；部署后看 crontab 调的脚本是新版、备份当晚写到外盘与 iCloud | 第 0 周 |
| **R1** | v1.106.3 | CI 改为干净 worktree 跑测试与构建（M11）；worktree 放内置盘工作区外的固定目录、每次部署后 prune；backend 仍在 APP_DIR reset，worktree 只隔离测试与构建 | 用一次「只改 changelog」的空改动部署验证新流水线 | 第 0 周 |
| **R1b** | v1.106.4 | 保护能力：对账脚本（复用 backup.sh）、重写安全清单、外部心跳（D11）、残留清理（D10）、数据小修（卡住的 run、Invalid date、Q4 负责人填 yuanbo） | 对账前后一致；心跳 24h 内无误报 | 第 1 周 |
| **R2** | v1.107.0 | 静默失败与小修：M1 降级标记、M5 /insights 白名单 + 一致性测试、低危前端修复（AuditLog 加载态、localStorage 包 try、Archive 年份、登录 autocomplete、提醒条目可键盘、按 owner_id 匹配） | 真实登录逐页 + 子页签 + 弹窗 | 第 1 周 |
| **R3** | v1.107.1 | 跨年：H5（2027 日历缺失告警 + 预填兜底 + Q1 先验补录外推，MODEL_VERSION v11） | 跨年 golden test；预测数字变化逐项列在 changelog | **12 月前必须上线** |
| **R4** | v1.107.2 | 写路径：M3 IMMEDIATE 写事务（先实测 busy_timeout）+ M2 三处范围逻辑失败关闭 + 全局钩子只记日志 | 隔离栈并发写压测；越权测试 | 第 2 周 |
| **R5** | v1.107.3 | H4 表单未保存保护（41 个弹层） | 逐个弹层手测：脏关闭有确认、干净关闭无打扰 | 第 2 周 |
| **R6** | v1.107.4 | M2 全局钩子改为拦截（观察 ≥2 周零命中后） | 日志零命中证据附在 changelog | 第 4 周起 |
| **R7** | v1.108.0 | 死码清理（§4）+ 依赖声明（M10）+ ESLint / knip / dependency-cruiser | 全量守卫 + 计算样式快照零差异 | 第 3 周 |
| **R8** | v1.108.1 | 格式统一（D6，M4） | 文案前后对照表给你过目 | 第 3 周 |
| **R9** | v1.108.2 | 按钮 / 字段全局化 + refined 收编（D13） | 前后截图 + 计算样式快照 | 第 4 周 |
| **R10** | v1.108.3 | 空态加载态统一、令牌单一出处、五大页冒烟测试（M12） | — | 第 4 周 |
| **R11** | v1.109.0 | 通知改造（§5.1，D8）：digest、reason、critical 不可静音、节流落库、阅读率指标 | 上线 4 周后复盘阅读率 | 第 5–6 周 |
| backlog | v1.110+ | §5.2–5.6、§6.2–6.3 的交互与可视化增强，按你挑的顺序逐项发 | — | 待定 |
| 独立专项 | 单独版本 | antd 6；Node 24（22 于 2027-04 停止维护）；express 5（`app.get('*')` 通配需改写）；node-cron 4 或换 croner；moment → dayjs / Intl；sqlite3 驱动已归档（先锁精确版本，观察 Sequelize 官方替代） | 每项单独隔离验收 | 待定 |

**iOS 轨道**：I-0（随 R0）→ I-1 发布链路 + I-2 版本脱钩 + I-3 CI 门禁（第 1–2 周，依赖 D3、D5）→ I-4 推送 + I-5 契约快照（第 3–4 周）→ I-7 对齐 Web（第 5–8 周）→ I-6、I-8～I-11 进 backlog。

### 每个版本的发布门槛

1. 隔离栈验收：refresh-db.sh → :58941 → :3000（build-preview.sh 产物，不裸跑 vite build，不碰 frontend/build）。
2. 真实登录逐页：/ /today /week /forecast /insights /projects /kpis /cps /aso /weekly-reports /data-entry，**每页点开子页签与主要弹窗**；断言无 pageerror / console.error、正文无 ErrorBoundary。
3. 后端 `NODE_ENV=test npm test`、前端 `npm test`、lint、对比度两主题、键盘审计、perf-budget（生产构建 + gzip）。
4. 四处版本号（frontend / backend package.json、changelog latestVersion、ios/project.yml——D5 后 iOS 改兼容性校验）+ changelog。
5. 发布前快照 + 发布后对账；改预测模型 bump MODEL_VERSION；会改数据的迁移单独发；不在 02:00–04:00、09:30–09:45 部署。
6. 出事：5 分钟定位不到直接 revert 推 main。

---

## 10. 开源参考总表（实查 2026-10-17）

| 项目 | ★ | 最近推送 | License | 本系统用法 |
|---|---|---|---|---|
| Litestream | 14.5k | 2026-10-16 | Apache-2.0 | 侧车，时间点恢复（D2） |
| healthchecks / Uptime Kuma | 10.4k / 92.6k | 2026-10-16 / 10-17 | BSD-3 / MIT | 外部心跳（D11） |
| Umzug | 2.2k | 2026-10-13 | MIT | 迁移 up/down（P2） |
| croner | 2.6k | 2026-10-16 | MIT | 替代 node-cron |
| zod | 44.1k | 2026-10-13 | MIT | AI 输出 schema |
| knip / dependency-cruiser | 12.5k / 7.3k | 2026-10-16 / 10-13 | ISC / MIT | 死码与架构约束 |
| @dnd-kit/core | 17.7k | 2026-10-15 | MIT | 看板拖拽 |
| react-hotkeys-hook | 3.5k | 2026-10-12 | MIT | 快捷键作用域 |
| auto-animate | 13.9k | 2026-07-10 | MIT | 列表过渡 |
| number-flow | 7.8k | 2026-09-20 | MIT | 主数字试点（P2） |
| ECharts 6 / echarts-custom-series | 67.5k / 74 | 2026-10-13 / 08-18 | Apache-2.0 | 扇形图、axis break、setTheme |
| Style Dictionary | 4.9k | 2026-10-16 | Apache-2.0 | 令牌 DTCG → CSS / Swift |
| apple/sample-food-truck | 1.9k | 2023-08 | MIT | iOS 小组件与分栏参考 |
| Swift-Charts-Examples | 2.5k | 2025-05 | MIT | 区间带、目标线 |
| 只借思想 | — | — | — | Plane（视图 / 周期）、Twenty（时间线）、OpenProject（通知原因 / 基线）、MetricFlow / Cube（语义层）、Novu（digest）、CASL / Cerbos（范围三态）、BullMQ（任务状态）、ADTK / S-H-ESD（突变检测）、Langfuse（trace 结构）、Grafana（URL 变量 / 联动）、Metabase（下钻）、sonner（悬停暂停）、Radix（层叠焦点）、Radix Colors（12 阶用途分层） |

**明确不引入**：shadcn/ui + Tailwind 换 antd（75 处 antd 导入 + 大量覆盖，L 级重写）；tremor（已停更）；ant-design-pro / refine 整体迁移；ProComponents 整包（换代期）；@ant-design/x 2.x（需 antd 6）；TanStack Table；recharts / nivo / visx（第二套图表库）；react-spring；Lottie；vaul（已不维护）；Metabase / Lightdash / Cube 服务；Novu / BullMQ / Temporal 部署；Casbin / Cerbos / Permify；LiteFS；Prophet / darts / Kats / Merlion（Merlion 已归档）；Sentry self-hosted / GlitchTip；Lost Pixel（已归档）；LiteLLM / Langfuse / Helicone 部署；TCA；Huly / Focalboard / Taiga。

---

## 附：核实口径说明

- 「已验」项为汇总时亲自复核源码；其余证据来自子审计并附文件:行号，可直接打开核对。
- 开源项目 star / 推送 / license 均为 2026-10-17 用 `gh api` 实查；WebSearch 当日不可用，未在 README 出现的功能点在原始报告中标「据官方文档，未逐页核实」。
- 使用数据来自生产库只读查询（`sqlite3 -readonly ...?mode=ro`），未拷贝数据库。
- iOS 编译验证在 MacBook 临时目录完成并已清理；未签名、未装真机；两台已配对设备当时锁屏，读不到已安装版本。

## 附：Fable 5.1 审阅记录

独立审阅抽查 12 条带行号的结论，全部属实（2 处措辞偏重已改）。提出 8 条必须修改，已全部吸收：

| 审阅意见 | 处理 |
|---|---|
| 阶段 0 不是最小集，混入心跳、清理、对账 | R0 只留热修 + 回归修正 + .gitignore + 版本号；其余挪到 R1b |
| 两个 commit 必须同一次 push（共用一份 ui-contract 指纹） | 写进 H1 与 R0 |
| 热修自带回归：health-check 不清节流戳，最长 30 分钟无人拉起 | 新增 H1b，R0 内修掉 |
| KPI 下钻用了已否决的侧边抽屉 | 改为居中弹层或行内展开；AI「问一下」也不用抽屉 |
| 全局 beforeFind 钩子直接拦截会把内部查询关掉 | 先只记日志 ≥2 周，零命中后 R6 单独改为拦截 |
| v1.107.0 太大 | 拆成 R2–R6 五个版本，CI 改造独立为 R1 并用空改动验证 |
| Litestream 与 03:30 / 启动时的 WAL TRUNCATE 冲突 | §3.2 写明三个前提：去掉 TRUNCATE、launchd 托管、shadow 目录对照存储规则；真演练通过才算可用 |
| iOS 热修与版本号耦合的时序矛盾 | I-0 默认随 R0 同发（D15），I-2 脱钩随后 |
| 按钮全局化不是零视觉变化 | 改列 D13，先截图后单独发 |

吸收的建议项：§5.3 与「三期」边界列为 D14；心跳域名加 ClashX DIRECT；删根 node_modules 前 grep http-proxy-middleware；.env.bak 先轮换 key；stash 导出前扫密钥；Q4 无负责人 KPI 填 yuanbo；M3 先实测 busy_timeout；H5 加 12/15 预填兜底；M11 写明 worktree 位置与 prune；number-flow 强制令牌缓动；对账复用 backup.sh；承诺范围收窄，重项进 backlog。
