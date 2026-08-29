# 2026-08-29 第六轮审计 —— v1.83.0 上线后全面 review + debug

> **修复进度**：
> · 第一批（Top5 + cron 覆盖 + AC-N1/N2 + 提交锁 + Ticker + 部署告警）已随 **v1.84.0**（dff0c93）上线，S-4 存量清洗走迁移 009。
> · 数据条改版（恒定滚动+指标扩容，产品拍板）随 **v1.85.0**（49cb4da）上线。
> · **第二批 + 全部产品拍板项已随 v1.86.0（63e0def）上线**：风险一词唯一判据（今天/本周要盯的分栏）、supervisor 菜单隐藏、代理解耦、归档摘 performances、商机验证 self 收窄；季度回顾剔归档、预测速览/反解护栏、paranoid、利润匹配、反向指标方向感知、周报/月度/成果乐观锁、页签竞态守卫、错误响应收敛约 90 处、迁移事务、备份告警、回放地平线守卫、首登弹窗限量等。历史周报回填按拍板**不做**。
> · 仍未修：第 4 节低危卫生项（normIndicator 碰撞、UTC 清晨日期、rescue tag 累积、iOS 吞错等）与 importController 逐 sheet 错误明细是否收敛（需产品判断）。

> 基线：HEAD=162257c（v1.83.0 已上线生产）。六路并行只读审计（回归 / 遗留核验 / 数据口径 / 访问控制 / 运维部署链 / 前端逻辑），Top 发现均经主控亲验或双 agent 独立交叉确认。
> 本文件为第六轮唯一事实来源；上一轮见 audit-2026-08-29-state.md（其 9.4 节已过期，勘误见本文第 7 节）。

---

## 0. 总体结论

- **运行时健康**：v1.83.0 在线 0 重启，/health 全绿（db_writable、frontend_ready、LLM 可用）；DB integrity_check ok、外键干净；后端测试 327/327、前端测试 5/5、隔离预览构建通过；8/19–8/25 错误日志的三类反复报错（moment deprecation、红线 findAll of undefined、AuditLog notNull）**均已根治**，8/28 起 error 日志零字节。
- **上一轮修复质量**：访问控制 9 项修复逐条验证**全部到位无绕过**；KPI 乐观锁、AI 风险规则四态、周报三列增量锚定、DATA-1/2/3/5/6/7、GMV 聚合铁律、CPS 日模型/红线/留成经济学全部复核合规。
- **新发现**：严重 5 条（本轮全部亲验/交叉确认）、中危约 18 条、低危约 20 条；另对遗留清单完成重估并给出修复顺序建议。**无需紧急止血项**——5 条严重项都有明确触发条件，当下未在持续损害生产数据。

---

## 1. 严重发现 Top 5（均已确认）

### S-1 快速更新弹窗每保存一次就把项目进展日志污染一轮
- `frontend/src/pages/WeekPage.js:94`、`frontend/src/pages/TodayPage.js:166`：`setQuickProgress(item.weekly_progress || '')` 把**带 [MM/DD] 标记的完整历史日志**预填进输入框。
- 而后端 `projectController.js:473-484` 的追加语义会对提交文本再加一层 `[今日]` 前缀；今日已有标记时用正则整段替换。
- 结果（已模拟复现）：用户对预填文本小改一处→保存 → `[08/29] [08/29] 新内容\n[08/28] 旧B[08/28] 旧B`——嵌套标记 + 历史段翻倍，每保存一次再膨胀一轮，污染直接流入周报「重点工作进展」。
- 对照组 `components/ui/TodayUpdateDrawer.jsx:38`（置空、只交新增文本）才是正确契约。WeekPage 弹窗 placeholder 还写着「追加模式，不会覆盖已有内容」。
- **这是每天在用的入口，属数据损坏级，建议第一优先修**：预填改为空 + 历史只读展示。

### S-2 部署版本门禁基线取自惰性缓存的 /api/changelog（162257c 的修复留了新洞）
- `.github/workflows/auto-deploy.yml:203` 在 `git reset --hard`（磁盘已是新代码）**之后**才 curl 旧进程的 `/api/changelog` 当「线上版本」基线；而该端点是**首次请求才读盘的惰性缓存**（`routes/index.js:83-96`）。
- 缓存冷时（回滚后重启只探 /health 必冷；内存墙/崩溃重启后无人访问也冷），这记 curl 读到的是磁盘上**新** changelog → 基线=本次版本 → 误判「版本未递增」把正常发版拦下——162257c 想修的假阻断换了条通路复活，且高发位恰是「回滚后紧急补发修复」的场景。
- 副作用：这次 curl 把未上线版本号灌进旧进程缓存 → 全体在线用户弹「有新版本」但刷新拿到的还是旧前端。
- 两个 agent 从不同路径独立确认。修法：基线在第 1 步「Record rollback point」（磁盘被动前）采集，或 /health 下发启动时钉住的版本。

### S-3 CPS 哨兵「持续偏离」的 180 天常态参照被 90 天取数窗口架空
- `cpsSentinelService.js:44` 定义 `REF_LOOKBACK_DAYS=180`（注释明言：事故拖过 90 天必须往更远历史找"正常的样子"），:423/:459 的参照循环也按 180 天写；但 `runSentinel`（:506）只 `loadRows(targetDate-90, targetDate)`——90 天前的日期在 byDate 里永远 miss。
- 后果：任何持续超过 90 天的偏离（如某渠道新签自 T-100 起归零），窗口内全是异常数据 → 常态中位数=0 → 哨兵天天报「无异动」。正是此前修过的「检测窗口被异常自身侵蚀」盲区在更长尺度复现。
- 修法一行：loadRows 窗口改用 REF_LOOKBACK_DAYS。

### S-4 审计日志把 password_hash 明文落库并经接口回传（生产库已实证 33 条）
- `auditLogService.js:31-40` 以 `user.toJSON()` 做 oldValues（User 模型无 toJSON 剥除），userController 的改/删/重置密码/改密全走此路 → bcrypt 散列 + token_version 全量进 `audit_logs.old_values`；`auditLogController` 两个接口原样返回。
- 生产库只读核实：**33 条 users 表审计行含 password_hash**。持 audit.read 的 supervisor（3 个账号）可翻出全员含管理员的口令散列离线破解——超出其「全量只读业务数据」的矩阵定位。
- 修法：logAudit 入口按表名剥 `password_hash/token_version` + 一次性清洗存量 33 行。

### S-5 多标签页并发刷新令牌互杀，输家把整个浏览器的会话标记清掉
- `frontend/src/hooks/useAuth.js:40-59,99-113` + `backend/src/services/refreshTokenService.js:57-110`：refresh cookie 全 tab 共享、轮转即撤销无宽限；后端锁的重试对同一 token 的并发必判死。双 tab 同时 bootstrap → 慢方 401 → `clearStoredAuth()` 清掉**共享的** hasSession → 另一 tab 下次刷新也落登录页（cookie 明明还有效）。
- 修法：refresh 失败后重试一次即可自愈（重试时 cookie 已是赢家轮转出的新 token），或 `navigator.locks` 串行化。

---

## 2. 中危发现（按域）

### 2.1 访问控制（复核 9 项全到位，新增如下）
| # | 位置 | 问题 |
|---|---|---|
| AC-N1 | `actionItemController.js:181` | update 动词未复用 create 的指派收窄：dept_staff 建行动项后 PATCH 可把 owner_id 改成任意部门任意人，对方的待办/每日提醒会收到跨部门指派 |
| AC-N2 | `kpiController.js:390-406` | `/api/kpis/weekly-delta` 挂了 applyDataScope 但控制器完全不消费（亲验）：dept 角色可拿全公司所有 KPI 行（含公司 GMV/净利润）的本周增量，kpi id 可枚举 |
| AC-N3 | `monthlyTaskController.js:114,164`、`achievementController.js:116,166` | self 校验 `creator_id && ...` 失败敞开；importController 批量 create 不写 creator_id——当前 0 行 NULL 属潜伏，一次 Excel 导入即激活「读窄写宽」 |
| AC-N4 | `cpsController.js:458-491` | 预警事件出口向渠道账号透出 rule_code/threshold_value（阈值=内部报警口径）；ack 返回值未走 maskCpsResponse |
| AC-N5 | err.message 回传 | 从 130 处收敛到约 80 处，asoController(19)/cpsController(13)/forecastAlertController(9)/notification(7) 是大头，cpsResearchController 的范式可作模板 |

### 2.2 数据口径（铁律全合规，新增如下）
| # | 位置 | 问题 |
|---|---|---|
| DT-N1 | `weeklyReportService.js:729-747` | 季度回顾不剔除已归档指标——**2026-10 第一份周报必现**：已归档的「私域（语培）GMV」Q3 行(1/120, 1%)会突然出现在季度回顾里，而周度主体从未展示过它 |
| DT-N2 | `weeklyReportController.js:96-97,138-149` | 「最新周报」按 generated_at 排序 + 重生成刷新 generated_at → 重生成 7 月周报会把它顶成 latest（web+iOS 同错）。修法：排序改 `week_end DESC` |
| DT-N3 | `dashboardController.js:534-537,760` | 今日变更/周节奏条的部门过滤缺 `paranoid:false`（同文件 :368 已修的同款）：部门视角下「今日删除」被静默吞掉，同一个数两个出口两个值 |
| DT-N4 | 周报预警/KPI 状态链 | 反向指标（客诉率）无方向感知：健康的 2%/5% 会进严重预警，恶化的 15%/5%(300%) 反而「超前」；当前库仅 target=actual 一行侥幸未错 |
| DT-N5 | `weeklyReportService.js:79,487,950,953-955` | `includes('利润')` 残留 4 处（铁律违规）：将来出现「利润率」类指标会被静默剔出周报 |
| DT-N6 | `dashboardController.js:712-729` | 「本周完成/新增风险」实为「状态如此且本周被编辑过」：编辑历史完成项即计入本周完成 |
| DT-N7 | `reportDataAdapter.js:293-296` | 部门预估利润三列永远「—」：兜底键 kpi_deltas 不存在，而 :1041 其实已算出净利润三列增量未挂载 |

### 2.3 前端逻辑
| # | 位置 | 问题 |
|---|---|---|
| FE-N1 | CPS/ASO 全部页签 + AuditLogPage | seq/alive 守卫修复没覆盖组件层：CpsMetricsTab:65、CpsDashboardTab:109、CpsForecastTab:137（ForecastPage 已修问题的同型克隆）、CpsAlertsTab:40、Aso 四页签、AuditLogPage:49——「只改一半」教训在页签家族重演 |
| FE-N2 | `CpsResearchTab.js:416-433,243-261` 等 | **客诉台账**用自家文档明说无效的 state 锁（双击双放行）——重复行→假触线→真金白银买冲量单；Achievement/Performance/KpiPage 创建、TodayPage 快速更新按钮同样无锁 |
| FE-N3 | `WeeklyReportPage.js:288,373,400` 等四路径 | 周报内容编辑无乐观锁，整份 content_json 以打开时快照覆盖写回（电脑+手机先后编辑即互抹） |
| FE-N4 | `Layout.js:241` + UserPage/DepartmentPage/ArchivePage | supervisor 看到全副武装的系统管理页，所有写按钮点了全 403（生产 3 个 supervisor 账号） |
| FE-N5 | CpsForecastTab:141-148、MonthlyTask/Achievement 页 | 「把故障说成没数据」还剩三处：500 渲染成「暂无预测数据」；失败不清旧行，旧筛选数据挂新标题下 |

### 2.4 运维/部署
| # | 位置 | 问题 |
|---|---|---|
| OPS-N1 | auto-deploy.yml:374-426,358-367 | 部署链最坏两结局无 POPO：健康检查失败→回滚（成功或失败）只 workflow 标红；Restart 步自身失败（delete 已执行 start 失败）零告警停机，靠哨兵 ≥15 分钟兜底 |
| OPS-N2 | backend/backup.sh | 备份自身失败静默：02:00 失败只写 log，03:30 iCloud 同步取「最新一份」会拿昨天的且报 already_synced 不报警 |
| OPS-N3 | dump.pm2 实证 | 生产进程 env 携带 HTTP_PROXY=127.0.0.1:7890：POPO 告警与 DeepSeek 调用全依赖本机代理存活，代理挂掉时「shell 告警通、应用告警/AI 全哑」。若非刻意依赖，Restart 步应补 unset |
| OPS-N4 | auto-deploy.yml:380-396,419-424 | 健康检查预算 ~20s 偏紧（冷启动需预热），健康新版可能被误回滚；回滚后 5s 单次复检易误报「仍不健康」 |

### 2.5 回归审计（最近 6 个提交）
- 除 S-2 外仅 1 条 P2：`Ticker.jsx` measure 假设 track 恒两份内容——不滚状态下宽度算半，窗口缩小时右侧指标被 overflow:hidden 静默裁掉且不恢复滚动（刷新可临时自愈）。
- 2 条 P3：`aiProjectDiagnosisService.js:37` 把 e2720d3 的 null 语义又兜回 'on_track'；WeeklyReportCanvas 深色主题下取到的 EDIT_SOFT 注进白底报告纸约 2.8:1。
- KPI 乐观锁（无漏传/绕锁入口）、AI 风险规则四态、6eae3d1/226b18f 其余各项复核无误。

---

## 3. 遗留清单重估（要点）

- **已顺手修掉**：workReminderService supervisor、/users 半个「删」字、.ant-card 边框、.stat-hint 量词、/aso 状态列、/cps 固定列透明、riskRules on_track（修得对）。
- **仍在且重估变重**：周五周报 cron 整体覆盖同周行（**中高**，生产 id=126 实证 cron 活跃覆写，手工编辑会全灭）；预测速览 0/0 仍报「高置信」（**中高**，2026 年多个指标只有 Q3 目标行，触发面真实，后端 full_year_target_note 已下发前端不消费）；/forecast 用只覆盖 1-2 季的目标反解 Q4（后端缺 targetCoversYear gate）。
- **仍在未变**：归档锁对 performances/create 无效（生产 0 归档，潜伏）；迁移无事务；cpsImportService 无事务硬删重建；月度/成果无乐观锁；首登弹窗已 148 版本/697 条且每发版 +1；DashboardPage:297-299 手写 pace 色与 tokens.js 唯一出处**真语义漂移**（downSoft vs upSoft）；audit_logs 365 天裁剪 vs 历史回放的定时炸弹（2027-04 后爆）。
- **iOS**：MetricsView 三个 `try?` 全吞错未修；Dashboard mode 切换无 seq 守卫；自 v1.70.1 零提交。

## 4. 低危/卫生项（修复时顺手带走）

前端：KPI 409 后死循环（不 refetch 永远 409）；`fmtSignedMoney` 产出「+¥1.2 万元」双单位；notifyFetchError 双弹 toast ×2；navCounts 每次路由切换全量打 /dashboard 且渠道账号必 403；裸 fetch 绕过 401 刷新 ×2（PNG 导出/AI 流式）；前后端权限矩阵已漂移（前端缺 ai.use 等，暂无消费点）；>100% 完成率条打满；间距令牌 0 使用。
后端/数据：normIndicator 去括号碰撞风险（「私域（少儿）GMV」会与语培同 key 互抹）；走势 as_of 用 UTC 取日期（清晨 0-8 点标签错一天）；告警冷却锚 Date.now() 非评估日（潜伏）；generateWeekConclusion 死码；scripts/health_check.sh 僵尸（33KB 零引用）。
运维：rescue tag 无限累积；health-check 自愈互斥 pgrep 不分仓库（leonote 长 job 也压制自愈）；周日 daily 备份永远进不了 iCloud（被 weekly 遮蔽）；备份目录有今天新产生的 -shm/-wal（有流程以 WAL 打开备份未干净关闭，来源未查明，低置信）；旧 root 属主 pm2.leo.plist 建议删除防翻案。

---

## 5. 建议修复顺序（按 风险×成本 性价比）

**第一批（数据损坏/误导决策，均小改动）**
1. S-1 快速更新预填污染（前端两处改预填为空 + 历史只读）
2. S-3 哨兵窗口一行（loadRows 用 REF_LOOKBACK_DAYS）
3. S-4 logAudit 剥凭证字段 + 清洗存量 33 行
4. FE-N2 客诉台账等接 useSubmitGuard（真金白银面优先）
5. 周五 cron 停止整体覆盖（保留编辑类 key 的 merge）
6. S-2 部署门禁基线挪到第 1 步采集 + OPS-N1 补 POPO
7. AC-N2 weekly-delta 补部门收窄；AC-N1 update 补指派校验

**第二批（一次性套模板/几行级）**
8. S-5 refresh 失败重试一次；FE-N1 页签家族套 seq 模板；FE-N5 三处错误态
9. 预测速览消费 full_year_target_note + /forecast 反解加 gate
10. DT-N1 季度回顾剔归档；DT-N2 latest 排序改 week_end；DT-N3 补 paranoid:false
11. 月度/成果照搬 KPI 乐观锁；DashboardPage pace 色收敛一行；aiProjectDiagnosisService 一行
12. 首登弹窗 slice+折叠；DT-N5 利润匹配收敛到 isProfitIndicator

**需产品决策，暂不动**：主控台「风险」双答案判据；历史周报 time_progress 回填；DT-N4 反向指标方向感知的口径设计；HTTP_PROXY 依赖是否刻意；supervisor 系统管理页是隐藏还是只读化。

---

## 6. 复核确认到位（本轮验证过的上一轮修复，不必再疑）

访问控制 AC-1~6/9 + searchController + reportAsset + aiRoutes + actionItem.create + filterReportContentForDept 白名单 + forecastAlertController + CPS 四出口脱敏；DATA-1/2/3/5/6/7；周报三列增量同源锚 week_end；时间进度同源；季度回退「最近过去季」；GMV 聚合全部精确匹配 + 白名单；CPS 日模型/红线/留成/哨兵（除 S-3）/快照告警自动关闭/预测主引擎；FE-1~7 主干；OPS-5 已收敛、哨兵已接 POPO、cron 无冲突、备份链闭环、launchd 正常、8/19-8/25 三类报错根治。

## 7. 勘误：audit-2026-08-29-state.md 第 9.4 节已过期

其中 4 条实际已被 d9618f7 修掉：/users 操作列、.ant-card 边框写死、.stat-hint 量词、/aso 状态列预设色。以本文件第 3 节重估为准。
