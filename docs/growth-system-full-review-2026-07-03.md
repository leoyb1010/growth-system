# growth-system 生产全面 Review — 2026-07-03

> 多智能体工作流(71 agents / 1070 次工具调用)对生产系统做的全面审查:性能时效、数据关系、正确性、安全、前端性能、运维健康、线上实测延迟。
> 共 **59 条确认发现**(高 8 / 中 24 / 低 27),另有 4 条初始发现被验证驳回。
> 每条均经独立验证 agent 核实;#8 与 .env 疑虑由主会话人工二次核实(见文内标注)。
> 线上版本:v1.22.6。全部 25 个主要 GET 接口实测中位延迟 2~37ms,无慢接口。


## 高危(High)

### #1 ASO Excel 重导入撞软删行唯一索引:findOne 未加 paranoid:false,62 个键位永久无法重导
- **级别**: high | **维度**: data-relations | **分类**: 唯一约束与软删冲突
- **位置**: `backend/src/services/asoImportService.js:155`
- **详情**: aso_daily_keyword_metrics 是 paranoid 表且有 UNIQUE(stat_date, product_id, keyword_id) 索引(索引名 aso_daily_keyword_metrics_stat_date_product_id_keyword_id,已在库中实查确认)。导入时 `let row = await AsoDailyKeywordMetric.findOne({ where })` 未传 paranoid:false,软删行会被过滤掉、findOne 返回 null,随后走 create 分支直接撞唯一索引报 SQLITE_CONSTRAINT,该行被 catch 记为 error/skip。对照:CPS 导入在 cpsImportService.js:172-173 明确写了注释「paranoid:false:查找包含软删除行,避免唯一索引冲突」并做了快照+硬删+重建,ASO 完全漏掉了同样的处理。
- **证据**: 实查:SELECT COUNT(*) FROM aso_daily_keyword_metrics d WHERE d.deleted_at IS NOT NULL AND NOT EXISTS(同键活跃行) → 62。即当前库里 62 个(日期,产品,关键词)组合全部处于「已软删且无活跃行」状态,任何对这些键的重导入都会失败。代码:asoImportService.js:155 `let row = await AsoDailyKeywordMetric.findOne({ where });`(无 paranoid:false),对比 cpsImportService.js:173 `let row = await CpsDailyMetric.findOne({ where, paranoid: false });`
- **影响**: 管理员删错数据后重新上传 Excel 修正时,这些行会静默失败(计入 errors/skip),数据缺口无法通过正常导入修复。
- **修复建议**: 仿照 cpsImportService.js:172-185:findOne 加 paranoid:false,命中软删行时先 AsoSnapshot 留痕再 row.destroy({force:true}) 后重建。
- **验证结论**(confirmed): 逐项实查全部属实：asoImportService.js:155 确为 findOne({where}) 无 paranoid:false，模型 paranoid:true 且 UNIQUE(stat_date,product_id,keyword_id) 索引不含 deleted_at（PRAGMA 实查）；只读 SELECT 复现 62 个「已软删且无活跃行」键位（如 product 2 / 2026-05-12 / keyword 95-99）；重导入走 create 分支必撞 SQLITE_CONSTRAINT，被 catch 记为 error/skip，无任何上游清理或 hook 兜底。cpsImportService.js:172-184 的 paranoid:false+快照+硬删+重建对照属实。changelog v1.22.4~v1.22.6 均与此无关，未修。且影响比报告略广：手工录入 upsert（asoController.js:89）同样漏 paranoid:false，62 个键位连手工补录也会失败；deleteDailyMetric 是软删，删后重导的管理员纠错流程会持续制造新的阻塞键。

### #2 monthly_tasks / achievements 无 year 列,quarter 过滤跨年必混数据(2027-01-01 起统计出错)
- **级别**: high | **维度**: data-relations | **分类**: quarter/year 冗余字段一致性
- **位置**: `backend/src/models/index.js:174`
- **详情**: kpis 和 projects 都有 year 列,但 MonthlyTask(models/index.js:142-167)和 Achievement(models/index.js:170-196)只有 quarter ENUM 没有 year——DB schema 实查确认两表均无 year 列。列表查询按裸 quarter 过滤:achievementController.js:20 `if (quarter) where.quarter = quarter`、monthlyTaskController.js:21 同样。monthly_tasks 尚可靠 month('2026-04')兜底,但 achievements 完全没有年份载体:completed_at 可空,archiveCheck 用 completed_at 提取年份、为空则回落当前年(achievementController.js:117-119 注释自认「Achievement 模型无 year 字段」)。到 2027 年 Q1/Q2,成果列表、按 quarter 的沉淀统计、归档锁定判断都会把 2026 年同季数据混入或锁错。
- **证据**: DB schema 实查:CREATE TABLE achievements(...quarter TEXT NOT NULL...无 year 列);CREATE TABLE monthly_tasks(...month VARCHAR(10), quarter TEXT...无 year 列)。当前数据:achievements 活跃 6 行全是 Q2(created_at 2026-05-24~06-26)。另 monthly_tasks 的 month 与 quarter 由前端独立提交(monthlyTaskController.js:76 allowedFields 同时含 month 和 quarter,无一致性校验),目前 0 行不一致纯靠前端自觉。
- **影响**: 跨入 2027 年后按季度查询/统计/归档会把上一年同季数据计入,属确定性数据错误,只是尚未到触发时间。
- **修复建议**: 给两表补 year 列(achievements 必须;monthly_tasks 可从 month 派生)并在列表/归档过滤中带上 year;创建/更新时校验 month 与 quarter 一致。
- **验证结论**(confirmed): 全部证据实查属实：live DB schema 确认 achievements/monthly_tasks 均无 year 列（kpis/projects/quarter_archives 均有 year，系统明确按多年设计）；achievementController.js:20 与 monthlyTaskController.js:21 均为裸 where.quarter 过滤；achievementController.js:117-119 注释自认无 year 字段、completed_at 为空回落当前年——且当前 6 条活跃成果 completed_at 全为 NULL，该回退是 100% 的实际路径，2027 年起已归档的 2026-Q2 记录会算成 recordYear=2027 而绕过归档锁（fail-open）。反驳尝试均不成立：前端 AchievementPage.js:38 只传裸 quarter；exportController.js:17 导出同样裸 quarter（报告未提及的额外佐证）；唯一带年份的路径是周报（按 created_at 区间），不覆盖列表/导出/归档锁。v1.22.4~v1.22.6 changelog 为 GMV 汇总、KPI 去重、项目保存修复，与此无关，未修。monthlyTaskController.js:76 的 month/quarter 双字段无一致性校验也属实。唯一可挑剔处是影响为未来定时触发（2027 年起、归档功能当前 0 行未启用），但触发是确定性的（只需时间流逝），届时列表/导出静默混入跨年同季数据且归档锁失效，属静默数据正确性问题，high 不虚高。

### #3 周报「整体完成率」把 GMV 汇总行与拆分行同时计入，且混加不同单位指标
- **级别**: high | **维度**: correctness | **分类**: 计算错误/GMV聚合铁律违反
- **位置**: `backend/src/services/weeklyReportService.js:552`
- **详情**: generateWeekConclusion 的 totalTarget/totalActual 直接 reduce 全部 kpiSummary 行，未排除 GMV 拆分行（私域（语培）GMV、学习会员GMV），运营组 GMV 被计入两次；还把 万单/百分比/个 等非金额指标与 万元 直接相加。同文件 weeklyReportController.js:562 的 regenerateConclusion 已按铁律排除拆分行（`!(k.indicator.includes('GMV') && k.indicator !== 'GMV')`），证明这是 v1.22.6 修复的遗漏路径——新生成周报的结论用的是未修复版本。severeWarnings 同理会对同一缺口重复报警（拆分行+汇总行各报一次）。
- **证据**: backend/src/services/weeklyReportService.js:552-554: `const totalTarget = kpiSummary.reduce((s, k) => s + parseFloat(k.target || 0), 0)`（kpiSummary 含全部指标行）。实测 DB Q2 2026 dept2: GMV 161.6/741 与 私域GMV 80/9.59 + 学习会员GMV 81.6/731.42 并存，741 万实收被计两次；含拆分行完成率≈171%，剔除后≈149%。生产周报 id=117 结论即为该函数输出「整体完成率137%」。
- **影响**: 每周自动推送给管理层的周报头条结论（整体完成率、超前/落后判断）系统性虚高
- **修复建议**: 在 generateWeekConclusion（和 severeWarnings 提取）中复用 regenerateConclusion 的过滤规则：排除 indicator 含 GMV 但 !== 'GMV' 的拆分行；金额汇总只累加 unit 为 万元 的行
- **验证结论**(confirmed): Verified in code: weeklyReportService.js:552-554 generateWeekConclusion reduces ALL kpiSummary rows with no GMV-split filtering and no unit filtering, while the same file's v1.22.6 fix only patched kpiSummaryGrouped (lines 248-272) and the controller's regenerateConclusion (weeklyReportController.js:562) — which moreover only runs for dept-filtered non-admin views, not the stored/admin conclusion. Verified in production DB: Q2 2026 dept2 has rollup GMV 161.6/741 coexisting with splits 私域（语培）GMV 80/9.59 + 学习会员GMV 81.6/731.42; recomputed rate with splits ≈169% vs ≈146% without (finding said 171%/149% — trivially off due to rounding, direction and magnitude correct). Q3 2026 has the same coexistence, so the next generated report will double-count. severeWarnings (lines 370-382) likewise iterates all rows including splits. One nuance: report id=117's 137% conclusion recomputes exactly from its stored snapshot which predates the split rows (only one GMV row per dept then), so no shipped report has yet displayed an inflated figure — the bug is latent but will materialize on the next generation against current data. This does not refute the defect, which is a confirmed v1.22.6 fix omission violating the documented GMV rollup rule.

### #4 周五自动周报的时间窗是 14 天且包含 2 天未来日期，与手动生成口径不一致
- **级别**: high | **维度**: correctness | **分类**: 边界计算错误
- **位置**: `backend/src/services/cronService.js:16`
- **详情**: cronService 每周五 18:00 计算 weekStart=moment().subtract(7,'days').startOf('week').add(1,'days')（moment 默认周起点是周日，得到的是上上个周日+1=上周一），weekEnd=moment().subtract(1,'days').endOf('week').add(1,'days')（=本周日 23:59）。窗口横跨上周一到本周日共 14 天，还包含生成时刻之后的周六/周日；而手动生成默认是上一完整 ISO 周 7 天（weeklyReportController.js:12-13）。相邻两次 cron 报告窗口互相重叠 7 天，buildBusinessSummary 的『上周对比』窗口（weekStart-7 ~ weekEnd-7）也与报告自身窗口重叠。
- **证据**: backend/src/services/cronService.js:16-17。生产 DB 实证：weekly_reports id=117 generated_at='2026-06-26 18:00:00'（周五 cron 生成），week_start=2026-06-15、week_end=2026-06-28（14 天，且 06-27/06-28 在生成时点之后）；同期手动报告 id=116 为正确的 06-15~06-21。
- **影响**: 自动周报的项目进展/成果/CPS/ASO 统计覆盖两周并与上期重复计入，环比失真
- **修复建议**: 改用与 resolveWeeklyReportRange 相同的口径：moment().subtract(1,'week').startOf('isoWeek') / endOf('isoWeek')
- **验证结论**(confirmed): 代码与证据完全属实。cronService.js:16-17 现行代码（v1.22.6 生产在跑）用项目自带 moment 复算：周五 2026-06-26 18:00 触发时 weekStart=2026-06-15、weekEnd=2026-06-28 23:59:59，恰为 14 天且含生成时点之后的周六/周日；手动口径 resolveWeeklyReportRange（weeklyReportController.js:12-13）为上一 ISO 周 06-15~06-21 共 7 天。生产库只读实查证实：id=117（2026-06-26 10:00 UTC=18:00 CST cron 生成）week_start/end=06-15/06-28，且历史 cron 报告 id=115(06-08~06-21)、110(06-01~06-14)、104(05-25~06-07) 全部是 14 天窗口、相邻互相重叠 7 天；同期手动报告 id=116/114 均为正确 7 天窗口。weeklyReportService.js:108-109、210-211 的上周对比窗口=weekStart-7~weekEnd-7，对 cron 的 14 天窗口确实与报告自身窗口重叠（06-08~06-21 vs 06-15~06-28）。未在 v1.22.4~1.22.6 修复（当前版本 1.22.6，代码仍为原样，最新 cron 报告仍是 14 天）。严重度 high 合理：该报告每周五自动推送飞书，窗口翻倍、含未来空数据、环比失真，属持续产出的错误业务交付物。

### #5 所有备份（daily/weekly/predeploy）都在生产同一块磁盘上，无任何异地/异盘副本
- **级别**: high | **维度**: ops-health | **分类**: backup
- **位置**: `backend/backup.sh:12`
- **详情**: 备份机制本身健康：crontab 每日 02:00/每周日 03:00 触发，用 sqlite3 .backup（WAL 模式下安全热备，不是 cp），备份前 integrity_check、备份后恢复验证+表数量比对，daily 保留 7 天、weekly 4 周、predeploy 按份数保留 20 份，backup.log 无一条 ERROR/FATAL。但 BACKUP_DIR=${SCRIPT_DIR}/backups 与生产库同目录同磁盘，且本机同时是生产服务器+CI runner+隧道出口。crontab 与 LaunchAgents 中均无任何 rsync/rclone/云同步任务。backend/backups/ 被 .gitignore 排除，也不会随 git 走。
- **证据**: crontab -l: `0 2 * * * .../backup.sh daily`、`0 3 * * 0 .../backup.sh weekly`；backup.sh:35 `sqlite3 "${DB_FILE}" ".backup '${BACKUP_FILE}'"`；ls backend/backups/ 全部 92 个文件都在本机 /System/Volumes/Data（单盘 228Gi，已用 71%）；backup.log grep -c 'ERROR|FATAL' = 0。
- **影响**: 单盘故障、Mac mini 被盗/损坏、误格式化等任一事件将同时失去生产库和全部备份——对一个在线经营管理系统是不可恢复的数据全损。
- **修复建议**: 在 backup.sh 末尾追加一步把当日备份 rclone/rsync 到 iCloud/网盘/另一台机器或对象存储（哪怕只同步最新 daily+weekly），并在 backup.log 中记录同步结果。
- **验证结论**(confirmed): Every evidence point verified live: backup.sh line 12 sets BACKUP_DIR to ${SCRIPT_DIR}/backups (same dir/disk as prod DB, /dev/disk3s5 at 71%), line 35 uses sqlite3 .backup, crontab has only the daily/weekly entries with zero rsync/rclone/cloud jobs, the sole backup LaunchAgent belongs to the unrelated Bubu project, tmutil reports no Time Machine destination configured, .gitignore lines 37/39 exclude backend/backups/ so nothing leaves via git, and CI only makes local predeploy snapshots. Not addressed in v1.22.4–v1.22.6 (changelog is GMV fixes; only backup mention adds .gitignore exclusions). All ~90 backups plus the primary share one physical disk on a machine that is prod+CI+tunnel — single disk failure means total data loss, so high severity stands.

### #6 LLM API 余额耗尽（402 Insufficient Balance），AI 功能当前在生产静默失败且无告警
- **级别**: high | **维度**: ops-health | **分类**: monitoring
- **位置**: `backend/src/ai/services/aiPersonalDigestService.js:160`
- **详情**: 生产错误日志最新记录（文件 mtime 今天 07:47）是连续 3 次 `LLM API 错误: 402 {message: 'Insufficient Balance'}` 后跟 `AI 个人提醒润色失败`。代码在 aiPersonalDigestService.js:160 catch 后 console.error + return null 静默降级，没有任何告警通道（Telegram/邮件），运维方在本次巡检前不知道 AI 供应商账户已欠费。AI 解读/CPS 预测解读/个人摘要等付费 AI 功能目前全部处于失败状态。
- **证据**: ~/.pm2/logs/growth-system-error.log 末尾 3 组: `LLM API 错误: 402 { error: { message: 'Insufficient Balance', ... code: 'invalid_request_error' } }` + `AI 个人提醒润色失败: LLM API 错误 (402)`；error.log mtime 2026-07-03 07:47（进程 6/29 17:15 启动后持续出现）。
- **影响**: AI 相关功能对用户不可用/降级，且会一直持续到有人偶然发现——典型的监控盲区实证。
- **修复建议**: 立即给 DeepSeek 账户充值；同时在 LLM 调用封装层对 402/401 类致命错误接入已有的 Telegram 通知（leonote 已有该通道），避免静默烧失败。
- **验证结论**(confirmed): Every element of the finding verified against live production. (1) Log evidence exact: error.log tail is 3x '402 Insufficient Balance' + 'AI 个人提醒润色失败', mtime 07-03 07:47. (2) Code accurate: aiPersonalDigestService.js:159-162 catch → console.error + return null; additionally aiLLMProvider.js:44 classifies 402 as generic http_error with available:true, so no circuit breaker and failed calls keep retrying; grep confirms no Telegram/webhook/alert channel for LLM failures (only DB logAICall + passive getStatus). (3) Not fixed in v1.22.4-1.22.6 (those are GMV/KPI/project fixes per changelog.json). (4) Definitive live check: read-only GET to DeepSeek /user/balance with the production key returns is_available:false, total_balance -0.64 CNY — account is negative right now; single key serves all AI features. (5) ai_call_logs SELECT shows last success 06-30 07:27 UTC, 402 failures since 07-02 03:10 UTC — AI down ~1.5+ days unnoticed. Only nuance: chatJSON fallback means graceful degradation to rule-based output (no crash of core dashboards), but that is precisely why the failure is silent — high severity is appropriate for an active, unalerted production supplier-billing outage.

### #7 ASO Excel 导入未过滤'总计/日期'汇总行,生产库已产生 stat_date='Invalid date' 脏数据且仍在被持续更新
- **级别**: high | **维度**: live-latency | **分类**: 数据正确性(实测 DB + 日志)
- **位置**: `backend/src/services/asoImportService.js:114`
- **详情**: asoImportService.js:114 `const statDate = formatDate(getCell(raw, ['stat_date','日期']) || opts.stat_date)` 对每行取日期,但 Excel 里的'总计'汇总行/重复表头行的日期列值是'总计'/'日期'。businessDate.js parseBusinessDate 的兜底(line 77-80: new Date(text) 失败后 `return text.slice(0,10)`)原样返回'总计',Sequelize DATEONLY stringify 经 moment('总计').format() 变成字符串 'Invalid date' 写库。实测 aso_daily_keyword_metrics 有 5 行 stat_date='Invalid date'(id 11/62/654/655/3025),其中 id 654 带真实数值(today_volume=2490, cost_amount=2490)、id 3025 today_volume=3199;updated_at 最近为 2026-07-02(昨天),说明每次重复导入都在命中并更新这些脏行。asoDashboardService.getDashboard 在无 start_date/end_date 的区间模式下(dateWhere={})会把这些行计入 SUM 聚合;且字符串排序 'Invalid date' > '2026-…',任何 ORDER BY stat_date DESC 取最新日期的逻辑都会先命中脏行。
- **证据**: SELECT id,stat_date,today_volume,cost_amount FROM aso_daily_keyword_metrics WHERE stat_date NOT GLOB '[0-9][0-9][0-9][0-9]-*' → 5 行 'Invalid date',id654 volume/cost=2490,id3025 volume=3199,updated 2026-07-02;pm2 错误日志 9 次 moment 警告 "_i: 总计"/"_i: 日期" 且堆栈落在 sequelize DATEONLY._stringify → whereItemQuery
- **影响**: ASO 看板无日期过滤的聚合被脏数据污染(量级数千),导入'总计'行还会把汇总值当成某个关键词的单日数据反复写入
- **修复建议**: 导入循环内校验 parseBusinessDate 结果必须匹配 /^\d{4}-\d{2}-\d{2}$/,不合法则 skip 并计入 errors;另需人工清理这 5 行脏数据(id 11/62/654/655/3025)
- **验证结论**(confirmed): All evidence verified against live code and production DB. asoImportService.js:114 takes the raw date cell with no format validation; businessDate.js:77-80 fallback returns non-date text ('总计'/'日期') verbatim, which Sequelize DATEONLY stringifies via moment into the literal string 'Invalid date'. Read-only SELECT confirms exactly 5 dirty rows (ids 11/62/654/655/3025; id 654 volume/cost=2490 updated 2026-07-02, id 3025 volume=3199), whose keywords are '总计'/'关键词' — confirming the summary/header-row mechanism. MAX(stat_date) over the table returns 'Invalid date', proving the string-sort claim; asoController.js:58 lists metrics ORDER BY stat_date DESC with no default date filter, and asoDashboardService.js:126-143 includes the dirty rows in SUM aggregates when no date range is passed (double-counting since '总计' rows are themselves sheet totals). pm2 error log has 17 moment warning lines with _i:总计/_i:日期 (finding said 9; direction identical). Changelog v1.22.4-v1.22.6 contains no ASO fix. Severity high is correct: ongoing production data corruption actively refreshed by each import, but scoped to the ASO module and 5 rows.

### #8 CPS 渠道 Excel 导入的服务端渠道锁被 multer 清空，客户端可传 forced_channel_id 写入任意其他渠道
- **级别**: high | **维度**: critic | **分类**: security-access-control
- **位置**: `backend/src/routes/index.js:257`
- **详情**: POST /api/cps/channel-import 的设计是在路由中间件里预写 req.body.forced_channel_id = req.dataScope.value 和 req.body.source = 'channel_excel_import'，把渠道账号锁死在自己渠道。但该中间件排在 cpsUpload.single('file') 之前，multer(1.4.5-lts) 的 make-middleware.js 第23行执行 `req.body = Object.create(null)` 后用 multipart 文本字段重建 body——预写的两个字段被完全清空。随后 cpsController.js:277 取值为 `forced_channel_id: req.body.forced_channel_id || (isCpsChannelScope(req) ? req.dataScope.value : null)`：客户端在 multipart 表单里附带的 forced_channel_id 字段优先于服务端回退值，而 cpsImportService.importFromExcel(line 51/125-126) 对 forcedChannelId 不做任何归属校验，直接 upsert 到该渠道（stat_date+channel_id+product_id 命中即覆盖已有行）。生产库现有 4 个 cps_channel_user 外部渠道账号(guben/zhijian/putui/kedaxunfei)，任一账号仅凭 cps.channel_upload 权限即可向其他渠道注入/覆盖 CPS 日指标，直接污染 CPS 看板与已上线的续费/新签预测。对比同文件 upsertMetric(cpsController.js:148-150) 的 JSON 路径是无条件强制改写 channel_id 的，说明 channel-import 偏离了既定安全语义。
- **证据**: routes/index.js:257-261 预写 body 后才挂 cpsUpload.single('file')；node_modules/multer/lib/make-middleware.js:23 `req.body = Object.create(null)`；cpsController.js:277 `req.body.forced_channel_id || ...` 客户端值优先。生产库实证 body 确实被清空：SELECT source,COUNT(*) FROM cps_daily_metrics GROUP BY source → admin_excel_import|968, channel_entry|2, excel_import|50——渠道用户(指尖311行/普推248行/谷本409行)上传的全部 968 行 source 均为 'admin_excel_import'，没有任何一行是路由里写死的 'channel_excel_import'，证明预写字段在生产环境 100% 丢失。
- **影响**: 外部渠道合作方账号可跨渠道注入或覆盖 CPS 经营数据（新签/续费/退款），污染 CPS 看板、预警与 CPS 续费地板预测；同时来源审计字段全部错标为管理员导入，事后无法区分数据来源。
- **修复建议**: 把渠道锁移到 multer 之后：在 importMetrics 内改为 `forced_channel_id: isCpsChannelScope(req) ? req.dataScope.value : req.body.forced_channel_id`（渠道范围下无条件覆盖，忽略客户端字段），source 同理按 route 语义在 controller 里判定；或在 importFromExcel 内对 forcedChannelId 与 dataScope 做归属断言。
- **验证结论**(uncertain): verifier died

## 中危(Medium)

### #9 全局限流器挂在所有路由之前，静态资源/SPA 回退/health 全部计入 1000 次/15min 配额（已知曾误伤刷新，现状未修）
- **级别**: medium(验证后由 high 调整) | **维度**: perf-backend | **分类**: 性能-限流配置
- **位置**: `backend/src/app.js:69`
- **详情**: app.use(limiter)（L64-69，1000/15min）注册在 /api 路由（L133）、/assets 静态（L170）、其他静态（L183）、/ 与 SPA 通配回退（L195/L207）以及 /health（L143）之前，Express 的 app.use 无路径参数即匹配所有请求，所以每个 JS/CSS/图标/manifest/index.html/健康检查都消耗配额。index.html 强制 no-cache（L198-200、L213-215），每次刷新必回源；同办公室多人经 Cloudflare tunnel 同 IP 出口时更易触顶。静态资源 cache header 本身没问题：/assets immutable+365d（L170-179）、其他静态 1h（L183）、index.html no-cache，属正确配置，无需改动。
- **证据**: L69 `app.use(limiter);` 在 L133 `app.use('/api', routes(...))`、L170/L183 express.static、L207 `app.get('*')` 之前。limiter 定义 L64-68: windowMs 15min / max 1000。
- **影响**: 静态资源与 API 抢同一配额，重度使用或多人同 IP 时 API 被 429，前端表现为刷新被限流。
- **修复建议**: 把 L69 改为 `app.use('/api', limiter);`（登录/AI/导入等已有更严格的专用 limiter 兜底）；或保留全局但加 `skip: (req) => !req.path.startsWith('/api')`。改后 /health 与静态资源不再计数。
- **验证结论**(confirmed): 核对 backend/src/app.js 属实：L69 app.use(limiter)（1000/15min，无 skip）注册在 /api(L133)、/health(L143)、/assets(L170)、静态(L183)、/(L195)、SPA 通配(L207) 之前，所有行号与引用准确。部署链路证实暴露真实：cloudflared 将 growth.leoyuan.top 直连 localhost:58931，pm2 只跑 backend/src/app.js（proxy-server.js 不在链路中），且 commit 79658f8 的 trust proxy 1 使限流按真实客户端 IP 计数——同办公室 NAT 出口确共享一个配额桶。v1.22.4~v1.22.6 均为 GMV/KPI 数据修复，git log 中无任何提交收窄过全局限流，现状未修。加重因素：Layout.js L111 每 tab 每 60s 轮询角标接口，且每次上线弹更新提示引发同步刷新（build 含 59 个 hash 资源）。但两点夸大：(1)「已知曾误伤刷新」无任何证据（近期日志无 429、changelog/文档/commit 均无记录）；(2) /health 计入配额实际无害（监控方用自己 IP 的桶）；且 Cloudflare 边缘缓存会吸收大部分 /assets immutable 请求不到源站。内部系统约 14 用户、无实际事故记录、触发后 15 分钟自愈，故严重度由 high 下调为 medium：缺陷真实、修法简单（app.use('/api', limiter) 或加 skip），属"可能的部署日软故障"而非已发生的高危问题。

### #10 AI 面板三大主模式（今日判断/风险分析/简报）完全没接 ai_result_cache，每次打开面板都同步阻塞一次最长 30s 的 LLM 调用
- **级别**: medium(验证后由 high 调整) | **维度**: perf-backend | **分类**: 性能-AI缓存缺失
- **位置**: `backend/src/ai/services/aiInsightService.js:40`
- **详情**: POST /api/ai/panel → aiOrchestrator.handlePanel → aiInsightService.generate 在 L40 直接 `await llmProvider.call(...)`（axios timeout 默认 30000ms，aiLLMProvider.js L137），该文件未 import aiCacheService；aiRiskService.js L32、aiWeeklyBriefService.generate L42 同样直连 LLM 无缓存。而 aiCacheService.js L37-45 的 TASK_CACHE_TTL 里定义的 weekly_brief/risk_analysis/dashboard_insight/closure_review 四个 TTL 键全仓无任何调用点（grep 仅 project_diagnosis、personal_digest、weekly_operating_brief、cps_*、aso_* 使用缓存），属死配置。实测 ai_result_cache 表 103 行、103 行全部 expires_at 过期（TTL 仅 2-5 分钟），且 getCached 只判断过期不删除、无任何清理任务，过期行永久堆积。同一用户几分钟内反复开关 AI 面板即反复付出完整 LLM 延迟（deepseek-v4-flash 推理模型通常 5-20s）并消耗 20 次/min 的 aiLimiter 配额。
- **证据**: aiInsightService.js L5-8 import 列表无 aiCacheService，L40 `const llmOutput = await llmProvider.call(systemPrompt, userPrompt);`；aiRiskService.js L32 同；aiCacheService.js L37-45 TASK_CACHE_TTL 定义 vs grep 结果无 weekly_brief/risk_analysis/dashboard_insight/closure_review 使用点；sqlite 实测: ai_result_cache total=103, expired=103。
- **影响**: AI 助手栏是感知延迟最大的入口：每次打开 = assembleContext 3-5 次查询 + 一次完整 LLM 往返（最长 30s），无任何命中短路。
- **修复建议**: 在 aiInsightService/aiRiskService/aiWeeklyBriefService.generate 按 (taskType + userId + 派生信号摘要) 构建 cacheKey，接入 getCached/setCached（TTL 键已定义好）；同时在 setCached 或每日 cron 里 `AiResultCache.destroy({ where: { expires_at: { [Op.lt]: now } } })` 清理过期行。
- **验证结论**(confirmed): 核心缺陷属实且未修复：aiInsightService.js L40、aiRiskService.js L32、aiWeeklyBriefService.generate L42 均直连 llmProvider.call（axios timeout 30000ms，aiLLMProvider.js L137），三个面板主模式无任何 aiCacheService 接入；TASK_CACHE_TTL 中 weekly_brief/risk_analysis/dashboard_insight/closure_review 四键全仓零调用点（死配置）；只读 SELECT 实查 ai_result_cache 103 行全过期且无任何清理路径（全仓仅 findOne/upsert）；生产 .env 已配 AI_LLM_API_KEY，LLM 路径实际生效，ai_call_logs 显示同模型平均 13-19s、最大 30.5s，延迟量级属实；v1.22.4~1.22.6 changelog 仅 GMV/KPI/项目修复，与此无关。但报告的触发条件有夸大：悬浮球默认以 free_ask 打开抽屉不触发 panel 调用（Layout.js L478/L124-127），且 AIAssistantDrawer.jsx L143-147 打开时仅在 !data 时加载，纯粹反复开关抽屉并不重复请求；真正无条件重复付费的是每次切换到三大模式 tab（L150-155，单一 data 槽导致来回切 tab 每次全额调用）。综合：缺陷确认，但为用户主动触发、有规则降级兜底、内部低流量系统，且 TTL 仅 3-5 分钟、即使修复首次加载仍需 5-30s，103 行过期堆积规模可忽略，严重度下调为 medium。

### #11 驾驶舱季度回退：Q1 回退到上一年 Q4 后，后续查询仍用当前年，KPI 卡片全空、时间进度错算
- **级别**: medium(验证后由 high 调整) | **维度**: correctness | **分类**: 边界/回退逻辑错误
- **位置**: `backend/src/controllers/dashboardController.js:50`
- **详情**: getDashboard 回退循环里 Q1→Q4 时用 searchYear=currentYear-1 探测到上一年 Q4 有数据并设 effectiveQuarter='Q4'（line 50），但随后 KPI 查询硬编码 `{ quarter: effectiveQuarter, year: currentYear }`（line 84）查的是当年 Q4（空），且 getQuarterTimeProgress(effectiveQuarter, currentYear)（line 117）算的是未来 Q4 的进度=0，所有状态判定基于 0% 时间进度。项目类查询（line 155/171/194/291）只按 quarter 不带 year，又会把上一年 Q4 项目混入。另外回退顺序固定 Q4→Q3→Q2→Q1，会优先回退到已预建目标的未来季度而非最近的过去季度。
- **证据**: dashboardController.js:50 `const searchYear = (currentQuarter === 'Q1' && q === 'Q4') ? currentYear - 1 : currentYear;` vs :84 `where: { quarter: effectiveQuarter, year: currentYear, ...deptFilter }`。实测 DB：kpis 已存在 Q4 2026 目标行 5 条 → 2027-01-01 起（2027 Q1 无数据时）必然触发：quarter_fallback=true 显示 Q4，但 KPI 卡片 target/actual 全为 0。
- **影响**: 每年 1 月初驾驶舱必然显示空 KPI 卡片+错误预警状态，直到录入新年 Q1 数据
- **修复建议**: 把回退命中的 searchYear 一并存为 effectiveYear，后续所有查询与 getQuarterTimeProgress 均使用 (effectiveQuarter, effectiveYear)；回退顺序应从当前季度向过去遍历（含跨年）
- **验证结论**(confirmed): 代码证据逐条属实，无断章取义：/Users/leo/WorkBuddy/20260421163042/growth-system/backend/src/controllers/dashboardController.js line 50 回退探测用 searchYear=currentYear-1（Q1→Q4 跨年），但命中后只存 effectiveQuarter 不存年份；line 84 KPI 查询硬编码 `year: currentYear`；line 117 getQuarterTimeProgress(effectiveQuarter, currentYear)，且 timeProgress.js:42 对未来季度 cur<=start 返回 0；lines 155/160-167/171/194/271-279/291 项目查询确实只按 quarter 不带 year；回退顺序固定 ['Q4','Q3','Q2','Q1'] 会先命中同年未来 Q4。中间无 return/守卫可阻断。changelog 核对 v1.22.4（项目季度过滤 UX）、v1.22.5（KPI 去重）、v1.22.6（GMV 汇总行匹配）均与此无关，未修复（backend 当前 1.22.6）。只读 SELECT 实查：kpis 已存在 Q4/2026 目标 5 条、2027 无任何数据，故 2027-01-01 起若 Q1 目标未提前录入，quarter 模式驾驶舱必然回退显示 Q4 但查 (Q4,2027) 为空 → KPI 卡片全 0、时间进度 0%，复现路径成立。但严重度建议降为 medium：截至今日（2026-07-03）无任何触发路径（全局及各部门 Q3 2026 均有数据，广告组也无 Q4 目标），属季节性潜伏 bug；触发后仅影响展示（全 0 + quarter_fallback=true，属明显异常而非以假乱真的错数），无写入/数据损坏，且 Q1 数据一录入即自愈；跨年项目混入目前也无历史多年数据可混。是真实 correctness 缺陷但影响窗口窄、可自愈，够不上 high。

### #12 首页(默认路由)加载全量 echarts:多出 ~506KB(raw)/168KB(gzip) 未使用的图表代码
- **级别**: medium(验证后由 high 调整) | **维度**: frontend-perf | **分类**: bundle/首屏性能
- **位置**: `frontend/src/pages/DashboardPage.js:4`
- **详情**: DashboardPage.js:4 与 KpiPage.js:4 使用 `import ReactECharts from 'echarts-for-react'`(全量入口),导致构建出独立的全量 echarts 追加 chunk index-Bt32MeKq.js(505,789B raw / 167,649B gzip),内含 sunburst/treemap/sankey/gauge/funnel/candlestick 等全部图表类型。而 DashboardPage 实际只渲染 1 个 pie(line 204),KpiPage 只用 bar+gauge(KpiPage.js:181/212)。代码库其它地方已经是按需模式(Sparkline.jsx:2-3、CpsDashboardTab.js:4-5 用 echarts-for-react/lib/core + echarts/core),对应共享 chunk index-B2QpKywK.js(503,351B)。由于 '/' 默认路由就是 DashboardPage(App.js:75),首次进入系统即下载 entry 1,244,451B + 两个 echarts chunk 共 ~1.0MB,首屏 JS 合计约 2.3MB raw / ~770KB gzip。
- **证据**: 实测 dist:index-Bt32MeKq.js raw=505789 gzip=167649,仅被 DashboardPage-PMdz5bkU.js / KpiPage-CG_uVZmL.js 引用(grep -l 证实);chunk 内 grep 到 sunburst×10/treemap×29/sankey×5/candlestick×6/gauge×2。DashboardPage.js:4 `import ReactECharts from 'echarts-for-react';`,页面唯一图表为 line 204 `type: 'pie'`。
- **影响**: 默认落地页多下载并解析 ~500KB 无用 JS(移动端/弱网明显拖慢首屏可交互时间);gzip 后约 168KB 额外传输。
- **修复建议**: 将 DashboardPage/KpiPage 改为与 Sparkline.jsx 相同的按需引入:echarts-for-react/lib/core + echarts/core,只 use(PieChart/BarChart/GaugeChart/CanvasRenderer/Grid/Tooltip/Legend/GraphicComponent),index-Bt32MeKq.js 整块消失。
- **验证结论**(confirmed): 逐项核实全部属实：DashboardPage.js:4 与 KpiPage.js:4 确为全量 `import ReactECharts from 'echarts-for-react'`；DashboardPage 唯一图表是 line 204 的 pie，KpiPage 仅 bar(181/189)+gauge(212)；Sparkline/CpsDashboardTab/AsoDashboardTab/CpsForecastTab 已是按需模式。构建产物(实际在 frontend/build/assets/ 而非 dist/，仅目录名笔误)中 index-Bt32MeKq.js raw=505,789/gzip=167,649 与报告逐字节一致，内含 sunburst×10/treemap×29/sankey×5/candlestick×6 等未用图表，仅被 DashboardPage-PMdz5bkU.js 和 KpiPage-CG_uVZmL.js 静态引用；entry=1,244,451B 精确匹配；App.js:75-76 证实 '/' 默认路由即 DashboardPage，登录用户首屏确会下载该 chunk（localhost:58931 实测 200/505,789B）。未修复：当前 v1.22.6，v1.22.4~1.22.6 changelog 只有 GMV/周报修复，源码仍是全量引入。但严重度虚高：资产带 Cache-Control immutable(max-age=1年)，浪费的 ~168KB gzip 仅首次访问付费且 vendor chunk hash 跨版本稳定；v1.19.1 已启用 gzip，实际线上多传 168KB 而非 506KB(约占首屏 JS 22%)；且为 cloudflared 隧道内部小团队工具，故降为 medium。

### #13 线上 LLM 账户余额耗尽(402 Insufficient Balance),AI 功能当前在生产环境全线失败
- **级别**: medium(验证后由 high 调整) | **维度**: live-latency | **分类**: 线上运行事故(pm2 日志实测)
- **位置**: `backend/src/ai/services/aiLLMProvider.js:149`
- **详情**: pm2 错误日志最新条目(文件 mtime 2026-07-03 07:47,即今天早上)连续出现 3 次 DeepSeek 402 Insufficient Balance,随后 'AI 个人提醒润色失败'。.env 配置 AI_LLM_PROVIDER=deepseek / AI_LLM_MODEL=deepseek-v4-flash。个人提醒 digest 有规则降级(polishItems 返回 null),但 AI 对话、CPS/ASO AI 洞察、预测解读等直接依赖 LLM 的功能此刻全部报错。日志中另有一条 'LLM API 错误: 200 undefined'(HTTP 200 但响应体解析失败),与 .env AI_LLM_MAX_TOKENS=2048 偏低、deepseek-v4-flash 推理模型输出易被截断的已知约束相符。
- **证据**: ~/.pm2/logs/growth-system-error.log 末尾(2026-07-03): "LLM API 错误: 402 { error: { message: 'Insufficient Balance', code: 'invalid_request_error' } }" ×3 + "AI 个人提醒润色失败: LLM API 错误 (402)" ×3;另有 "LLM API 错误: 200 undefined"。.env: AI_LLM_PROVIDER=deepseek, AI_LLM_MAX_TOKENS=2048
- **影响**: 生产环境所有 AI 功能(AI 助手对话、CPS 日报/周期/预测洞察、ASO 洞察)当前对用户直接报错或静默降级,直到充值
- **修复建议**: 给 DeepSeek 账户充值;并考虑在前端对 402 类错误给出'AI 服务暂不可用'的明确提示,以及余额告警监控
- **验证结论**(confirmed): 核心事实全部属实且当前仍在发生:pm2 错误日志末尾(mtime 2026-07-03 07:47)确有 3 次 DeepSeek 402 Insufficient Balance + 3 次润色失败,aiLLMProvider.js:149 行号准确,.env 配置与描述一致;ai_call_logs 表显示最后一次成功调用是 2026-06-30 07:27 UTC,2026-07-02 03:10 UTC 起全部 402;决定性证据是我用生产 key 实时 GET DeepSeek /user/balance,返回 is_available:false、余额 -0.64 CNY——账户此刻确实欠费,LLM 全部调用失败,且 v1.22.4~1.22.6 均为 GMV/KPI 修复、与此无关,需充值才能恢复。但严重度虚高:发现声称'AI 对话、CPS/ASO 洞察、预测解读全部报错'不成立——代码里所有 LLM 消费方都有兜底(aiController stream catch 后返回 mockProvider 规则回答并标注'LLM 不可用';cpsAiController/asoAiController 各洞察端点 catch 后返回规则 fallback + degraded:true,注释明确'绝不把错误抛给前端')。实际线上表现是 AI 功能静默降级为规则分析,不是报错/宕机,核心业务(驾驶舱/KPI/CPS 数据)不受影响,故降为 medium。附带说明:classifyError 把 402 归为 available:true,无熔断也无余额告警,降级对用户几乎不可见,充值提醒/监控的建议合理。

### #14 仪表盘/周报多处按 quarter 过滤但不带 year：2027 年起同季度历史数据将混入当期统计（潜伏的跨年数据错误）
- **级别**: medium | **维度**: perf-backend | **分类**: 正确性-隐患
- **位置**: `backend/src/controllers/dashboardController.js:155`
- **详情**: getDashboard 中 L154-156 风险项目数、L160-167 本周到期、L170-174 状态分布、L193-198 最近项目、L271-279 本周收口、L290-292 长期未更新，全部 where 只有 quarter: effectiveQuarter 无 year（对比同函数 L42/L51/L66 都带 year，模型确有 year 列）；getWeekFocus L419-471、getTop3Priorities L572-615 同样只带 quarter。weeklyReportService.js L227 kpiWhere = { quarter: quarterLabel } 也无 year。当前实测 projects 全部是 2026 年数据（Q2 24 条 / Q3 1 条）所以尚未出错，但 2027 年 Q2 时，2026 Q2 的 24 个项目会重新计入风险数/到期数/状态分布/周报 KPI 汇总，且 kpis 表已有 Q1-Q4 四个季度数据，KPI target/actual 会跨年翻倍。属于 v1.22.6 GMV 汇总行问题同类的聚合口径隐患。
- **证据**: dashboardController.js L154-156 `where: { status: '风险', quarter: effectiveQuarter, ...deptFilter }`（无 year）vs L42 `{ quarter: currentQuarter, year: currentYear, ...deptFilter }`；weeklyReportService.js L227-229 kpiWhere 仅 quarter+dept。sqlite 实测 projects: 2026|Q2|24, 2026|Q3|1；kpis: 2026 年 Q1-Q4 共 29 行。
- **影响**: 2027-01-01 起仪表盘计数与周报 KPI 汇总开始重复计入 2026 年同季度数据，无报错、纯数字虚高，极难被发现。
- **修复建议**: 上述所有 where 统一补 `year: currentYear`（回退到上年 Q4 的场景用 searchYear），weeklyReportService kpiWhere 补 `year: currentYear`；建议今年内修掉，不要等触发。
- **验证结论**(confirmed): 逐条核对属实：dashboardController.js getDashboard 的 L154-156/L160-167/L170-174/L193-198/L271-279/L290-292、getWeekFocus L419-471（含 L468 Kpi 查询）、getTop3Priorities L572-615、weeklyReportService.js L227 kpiWhere 均只按 quarter 过滤无 year；同函数 L42/L51/L66/L84 确实带 year，证明 year 列存在且遗漏非设计。models/index.js 无 defaultScope 注入 year，quarter 存储为纯 'Q1'-'Q4'（DB 实查 projects 2026|Q2|24、2026|Q3|1；kpis 2026 年 Q1-Q4 共 29 行）。changelog v1.22.4-1.22.6 修的是 GMV 汇总行/KPI 重复录入，与本问题无关，当前代码未修。被点名的查询均无日期边界兜底，2027 年同季度时旧年数据必然混入风险数/状态分布/周报 KPI 汇总（target/actual 翻倍）。当前无实际错误（全库仅 2026 数据），属潜伏跨年聚合口径缺陷，medium 恰当。

### #15 kpis 表零索引、无 (dept_id,year,quarter,indicator_name) 唯一约束,去重仅靠应用层 findOne-then-create 存在竞态
- **级别**: medium | **维度**: data-relations | **分类**: 唯一性约束缺失
- **位置**: `backend/src/controllers/kpiController.js:74`
- **详情**: v1.22.5 的去重是 kpiController.js:74 `const dup = await Kpi.findOne({ where: { dept_id, quarter, year, indicator_name } })` 后再 create,无事务无 DB 唯一索引,并发双击/双端同时提交仍可双双通过 findOne 检查各自 create 成功。库中索引全量实查(sqlite_master type='index')确认 kpis 表没有任何索引。同类检查:users.username 有 UNIQUE(OK)、cps_daily_metrics/aso_daily_keyword_metrics/aso_keywords/cps_upload_logs 均有唯一索引(OK);performances 无 (dept_id,business_type,indicator) 唯一约束(当前实查无重复);weekly_reports 无唯一约束且已有大量重复(单列一条)。
- **证据**: SELECT tbl_name,name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL → 结果中无任何 kpis 索引。实查当前活跃 kpis 无重复(GROUP BY dept_id,year,quarter,indicator_name HAVING c>1 为空),但保护仅在应用层。
- **影响**: 并发重复创建 KPI 会导致目标/实际在部门与全年聚合中翻倍——正是 v1.22.5 想根治的问题,DB 层仍未兜底。
- **修复建议**: 加部分唯一索引 CREATE UNIQUE INDEX ... ON kpis(dept_id,year,quarter,indicator_name) WHERE deleted_at IS NULL(paranoid 表需 partial index 避免软删行阻塞重建),并给 create 包 transaction 或捕获约束错误。
- **验证结论**(confirmed): All evidence verified against the live system. kpiController.js:74 is exactly the quoted findOne-then-create with no transaction and no constraint-error handling. sqlite_master confirms the kpis table has zero indexes of any kind, and the Kpi model (models/index.js:56-72) defines no indexes block while sibling tables (cps_daily_metrics, cps_upload_logs, aso_keywords) do have unique indexes. Changelog shows v1.22.5 IS the app-layer check being critiqued; no DB-level fix exists in v1.22.4-v1.22.6. The exact failure mode occurred in production: kpis id=1 (active) and id=3 (soft-deleted 2026-06-29) are the duplicate dept-1/2026/Q1/GMV pair that v1.22.5 hotfixed after it inflated GMV targets. Current active rows have no duplicates, matching the reviewer's claim. The race is practically reachable: frontend KpiPage.js handleSubmit has no confirmLoading/button-disable, so a double-click fires two concurrent POSTs that both pass findOne before either create commits. The suggested partial unique index (WHERE deleted_at IS NULL) is correct since the model is paranoid. Severity medium is calibrated right: small race window and repairable data argue against high, but silent GMV-total corruption (a class that already required one production hotfix) argues against low.

### #16 项目软删不级联:已删项目名下仍有 3 条活跃月度任务、1 条活跃成果继续计入统计
- **级别**: medium | **维度**: data-relations | **分类**: 关联完整性/软删级联
- **位置**: `backend/src/controllers/projectController.js:325`
- **详情**: deleteProject 只执行 `await project.destroy()`(paranoid 软删),对 MonthlyTask、Achievement、ProjectUpdateLog、RiskRegister、ActionItem 等子记录既无级联软删也无 project_id 置空。模型层所有关联(models/index.js:409-416)均未配置 onDelete 行为。子记录仍是活跃行,继续出现在列表、月度统计和周报数据里,但其 project_id 指向的项目在正常(paranoid)查询下已不可见,前端关联跳转/名称展示悬挂。
- **证据**: 实查:软删项目 id=17「华为应用商店数据:建立有数看板」下 1 条活跃 monthly_task;id=18「华为应用商店-词典投放中台建设」下 1 条活跃 monthly_task + 1 条活跃 achievement;id=20 下 1 条活跃 monthly_task;另有 2 条 project_update_logs 挂在软删项目上。合计:monthly_tasks→软删项目 3 行、achievements→软删项目 1 行(均 deleted_at IS NULL)。
- **影响**: 删除项目后其月度任务/成果仍计入部门完成度与沉淀统计,且关联展示悬挂;用户以为删干净了实际没有。
- **修复建议**: deleteProject 事务内同步软删(或解除关联)活跃子记录,或列表查询 include Project 时过滤/标注已删父项目。
- **验证结论**(confirmed): 尽力反驳但反驳失败，发现完全属实。(1) 代码核对：backend/src/controllers/projectController.js:325 确为仅 `await project.destroy()`，事务外无任何子记录级联软删或 project_id 置空逻辑，行号准确、无断章取义；models/index.js:409-416 的 Project↔ProjectUpdateLog/MonthlyTask/Achievement 关联均未配置 onDelete。(2) 数据实查（只读 SELECT）逐条吻合：软删项目 id=17/18/20（2026-05-26 删除）名下活跃 monthly_tasks id=10/11/12（deleted_at IS NULL，状态均为「进行中」，Q2/2026-05），活跃 achievement id=5（草稿，挂 id=18），另有 project_update_logs id=3/4 挂在软删项目 14/17 上——与报告的 3+1+2 完全一致。(3) 泄漏路径成立：monthlyTaskController 和 achievementController 的列表查询仅按 dept/quarter/month 过滤且 include 只带 Department，不校验父项目存活，孤儿行确实继续进入列表与月度/季度统计，且 3 条任务永久停留「进行中」。(4) 未修复：changelog v1.22.4~v1.22.6 分别是项目季度过滤提示、KPI 去重、GMV 汇总行聚合，均与删除级联无关。严重度 medium 恰当：属结构性数据完整性缺陷（每次删项目都会新增孤儿），但当前仅影响 Q2 历史统计的少量行，非安全或财务计算错误，不虚高不虚低。

### #17 weekly_reports 每次生成都 create 新行、无 (week_start,week_end) 约束:117 行中单周重复 35 份,附件绑死旧报告 id
- **级别**: medium | **维度**: data-relations | **分类**: 唯一性约束缺失/数据膨胀
- **位置**: `backend/src/controllers/weeklyReportController.js:48`
- **详情**: generateReport 每次调用无条件 `WeeklyReport.create({...content_json 全量快照...})`,不查重不替换。report_assets 通过 report_id 绑定到某一次生成(reportAssetController.js:137-141),重新生成后 getLatestReport 取最新一行,旧行上传的插图不会跟随到新报告——用户上传的图在「重新生成」后即从最新周报消失(数据还在库里但入口丢失)。同时每行含全量 content_json+html_content,是 DB 体积主要增长源之一。
- **证据**: 实查:SELECT week_start,week_end,COUNT(*) FROM weekly_reports GROUP BY 1,2 HAVING c>1 → (2026-04-13,2026-04-26)×35、(2026-04-20,2026-04-26)×22、(2026-05-04,2026-05-10)×10 等 10 组重复,总行数 117。代码:weeklyReportController.js:48-53 直接 create;无任何 WeeklyReport.destroy 调用(全仓 grep 无)。
- **影响**: 同一周多份快照并存导致「最新」语义靠 generated_at 排序兜底,附件跨代丢失;长期无清理持续膨胀。
- **修复建议**: 按 (week_start,week_end) upsert 或生成新行时迁移 report_assets 并清理旧代;至少加清理策略保留每周最新 N 份。
- **验证结论**(confirmed): Evidence fully verified. Code: weeklyReportController.js:48-53 unconditionally WeeklyReport.create per generate call with no dedup/upsert/destroy anywhere in backend/src; getLatestReport returns newest row by generated_at; reportAssetController.js:140-141 binds assets to a specific report_id and getExportableAssetsGrouped fetches only by that id. Data: read-only SELECT reproduces exactly 117 rows with 10 duplicate (week_start,week_end) groups incl. ×35/×22/×10. The asset-orphaning is not hypothetical — it already happened in production: report 113 (week 2026-06-08~06-14) holds 2 assets while report 114 for the same week, generated a day later, has none, so the week's newest report/export lacks the uploaded images. dbstat confirms weekly_reports is the 2nd largest table (1692KB) + report_assets 1116KB in a ~10MB DB. Changelog v1.22.4-1.22.6 fixes are unrelated (GMV rollup, KPI dedup, project quarter filter) — not fixed. Minor mitigation only: old reports stay reachable via the 20-item list, so assets aren't fully inaccessible; medium severity is right (real user-facing loss of illustrations on regenerate, unbounded growth, but no data destruction/security impact).

### #18 refresh_tokens 只标记 revoked 从不删除:4990 行(14 个用户),近 30 天新增 2732 行,~91 行/天无限增长
- **级别**: medium | **维度**: data-relations | **分类**: TTL/清理机制缺失
- **位置**: `backend/src/services/refreshTokenService.js:105`
- **详情**: 全部生命周期操作都是 UPDATE revoked=true(过期 line 66、轮转 line 85、revokeAllUserTokens line 105-108),整个代码库对 RefreshToken 无任何 destroy/DELETE。每次登录+每次轮转各插一行(token VARCHAR(500) 唯一索引),行数随活跃度线性增长。
- **证据**: 实查:refresh_tokens 总 4990 行,其中 revoked=1 共 4851 行、已过期(expires_at<now)4452 行;近 30 天新增 2732 行(月度分布 2026-05:2001 / 2026-06:2887 / 2026-07 前 3 天:102)。14 个用户 ≈ 6.5 次刷新/人/天,年化 ~3.3 万行。代码 grep:services/refreshTokenService.js 无 destroy;无任何 cron 清理(cronService.js 仅周五 18:00 一个任务,cpsCronService.js 仅每日 9:00 一个)。
- **影响**: 无功能性错误(查询走 token 唯一索引),但表无限增长拖累备份/VACUUM/全表扫描类运维操作,是当前库内增速第一的表。
- **修复建议**: 加每日 cron:DELETE FROM refresh_tokens WHERE revoked=1 OR expires_at < datetime('now','-7 days')。
- **验证结论**(confirmed): 全部证据实查属实:refreshTokenService.js 行 66/85/105-109 确为 UPDATE revoked=true,全库无任何 RefreshToken destroy/DELETE;仅有的两个 cron(每日9:00、周五18:00)与系统 crontab(仅备份)均不清理。只读 SELECT 复核数字完全一致(4990 总行/4851 revoked/4452 过期/近30天 2732,月度 2001/2887/102),且最早行 2026-05-06,即 2 个月内累积全部 4990 行。v1.22.4~1.22.6 changelog 为季度保存/KPI去重/GMV汇总修复,未修此问题。dbstat 补充证据:refresh_tokens 表+唯一索引已约 1.11MB,为 10MB 生产库第 5 大对象,按年化 ~3.5 万行将在数月内成为最大表并拖累每日备份。无功能性破坏(token 查询走唯一索引),medium 定级合理。

### #19 周报与驾驶舱多处按 quarter 查询缺失 year 条件，2027 年起同季度跨年数据将重复计入
- **级别**: medium | **维度**: correctness | **分类**: 边界/过滤条件缺失
- **位置**: `backend/src/services/weeklyReportService.js:227`
- **详情**: weeklyReportService kpiWhere 只有 `{ quarter: quarterLabel }`（line 227），dashboardController getWeekFocus 的 Kpi.findAll 只有 `{ quarter: currentQuarter }`（line 469），getDashboard 的 riskProjects/projectStatusStats/recentProjects/staleProjects 等项目查询（line 155/171/194/291）也只按 quarter 过滤。projects/kpis 表均已有 year 列（NOT NULL DEFAULT 2026）。当前库中只有 2026 数据所以尚未显形；2027 年 1 月起，Q1 2026 的 KPI/项目会与 Q1 2027 数据一起被求和/计数，周报 GMV 合计直接翻倍。
- **证据**: backend/src/services/weeklyReportService.js:227 `const kpiWhere = { quarter: quarterLabel };`；dashboardController.js:469 `where: { quarter: currentQuarter, ...deptFilter }`；DB 实测 `SELECT year, quarter, COUNT(*) FROM kpis GROUP BY year,quarter` 目前仅 2026 行，schema 中 projects.year INTEGER NOT NULL DEFAULT 2026 存在但查询未使用。
- **影响**: 跨年后周报 KPI 汇总、驾驶舱风险数/状态分布/指标偏差全部把上一年同季数据重复计入
- **修复建议**: 所有按 quarter 过滤的 Kpi/Project 查询补充 year 条件（周报用 moment(weekStart).year()，驾驶舱用 effectiveYear）
- **验证结论**(confirmed): 证据全部属实且行号精确：weeklyReportService.js:227 kpiWhere 仅 { quarter: quarterLabel }（且第 214 行已算出 currentYear 却从未使用）；dashboardController.js:469 getWeekFocus 及 155/171/194/291 等项目查询均只按 quarter 过滤。同文件 getDashboard 的 KPI 查询（66/84 行）和 effectiveQuarter 探测（42-52 行）都带 year，证明缺 year 是遗漏而非设计。无法反驳的关键点：v1.22.5 的 KPI 去重键是 dept_id+quarter+year+indicator_name（kpiController.js:74），说明跨年同季度行按设计共存，2027 年数据一旦录入必与 2026 同季度行一起被求和/计数；v1.22.4~1.22.6 changelog 只修了 GMV 汇总/拆分行重复、KPI 重复录入、项目季度过滤 UX，均未触及本问题。DB 实查 kpis/projects 目前仅有 2026 数据，故为潜伏缺陷，与报告描述一致。medium 恰当：当前零影响，但 2027 年起周报 GMV 合计与驾驶舱计数会静默翻倍且无任何报错。

### #20 业绩导出调用 getYearTimeProgress() 漏传年份 → NaN 传播，所有导出行预警状态恒为「严重」
- **级别**: medium | **维度**: correctness | **分类**: NaN 传播/参数缺失
- **位置**: `backend/src/controllers/exportController.js:80`
- **详情**: exportController performances 分支调用 getWarningStatus(rate, getYearTimeProgress())，getYearTimeProgress(year) 收到 undefined：new Date(undefined,0,1).getTime()=NaN → 返回 NaN；getProgressStatus(rate, NaN) 中 `rate >= NaN+5` 与 `rate >= NaN-5` 均为 false → 恒返回 'behind' → 导出预警状态列恒为「严重」，与页面显示（performanceController.js:33 正确传了 currentYear）矛盾。当前 performances 表为空（0 行）所以未显形，但逻辑无条件错误。
- **证据**: backend/src/controllers/exportController.js:80 `const status = totalTarget > 0 ? getWarningStatus(rate, getYearTimeProgress()) : '正常';` 对比 timeProgress.js:53 签名 `function getYearTimeProgress(year, now)` 和 performanceController.js:33 `getYearTimeProgress(currentYear)`。
- **影响**: 业务线业绩 Excel 导出的预警状态列全部错误标记为「严重」
- **修复建议**: 改为 getYearTimeProgress(new Date().getFullYear())；顺带给 getYearTimeProgress 加参数校验兜底
- **验证结论**(confirmed): 证据完全属实，无法反驳。1) backend/src/controllers/exportController.js:80 确为 `getWarningStatus(rate, getYearTimeProgress())`，未传年份；timeProgress.js:53 签名为 getYearTimeProgress(year, now)。2) 实际用生产代码 node 复现：getYearTimeProgress() 返回 NaN（year=undefined 时两个年份比较均为 false，new Date(undefined,0,1).getTime()=NaN），getWarningStatus(200, NaN) 与 getWarningStatus(50, NaN) 均返回「严重」——NaN 比较恒 false 落入 'behind' 分支，与描述的传播链完全一致。3) performanceController.js:33/163 确实正确传了 currentYear，页面与导出行为矛盾属实。4) 只读 SELECT 确认 performances 表 0 行，reviewer 对「未显形」的说明准确。5) git log 显示该文件最后一次改动是 v1.16.0，v1.22.4~v1.22.6 均未修过此处。严重度 medium 合理：非崩溃非安全问题，且当前表为空无实际受害数据，但逻辑无条件错误——一旦录入业绩数据，导出的预警状态列每行必错且与页面矛盾，属确定性数据质量缺陷，keep。

### #21 Excel 导入 KPI 完全绕过去重逻辑，重复导入同一文件会把所有 KPI 行翻倍
- **级别**: medium | **维度**: correctness | **分类**: 并发/幂等性缺失
- **位置**: `backend/src/controllers/importController.js:95`
- **详情**: importKpis 对每行无条件 Kpi.create，没有任何『部门+季度+年+指标』去重或 upsert，完全绕过 v1.22.5 在 createKpi 加的应用层去重。用户重复上传同一份「部门追踪总表.xlsx」即静默产生成对重复行；年度模式驾驶舱用 SUM(target)/SUM(actual) 按 dept+indicator 分组（dashboardController.js:71-72），重复行直接使 GMV 目标/实际翻倍。历史上已实际发生：kpis id=1 与 id=3 为同日（2026-04-23）产生的 dept1 Q1 GMV 重复行（target 941.55/914.55、actual 均 2356.0376），直到 2026-06-29 才被人工软删。importProjects/importPerformances 等同样无幂等。
- **证据**: backend/src/controllers/importController.js:95 `await Kpi.create({...}, { transaction })`（前置无 findOne 去重）；DB 实证 `SELECT id,created_at,deleted_at FROM kpis WHERE dept_id=1 AND quarter='Q1' AND indicator_name='GMV'` → id1(05:37:44) / id3(05:41:31, deleted_at 2026-06-29)。
- **影响**: 一次误操作重复导入即污染全部 KPI 聚合（年度驾驶舱、经营预测、周报），需人工逐行清理
- **修复建议**: 导入循环内按 dept_id+quarter+year+indicator_name 先查后 update（upsert），并给 kpis 建 (dept_id,quarter,year,indicator_name) 唯一部分索引（WHERE deleted_at IS NULL）
- **验证结论**(confirmed): 代码证据完全属实：importController.js:95 的 importKpis 对每行无条件 Kpi.create（前置仅有空行跳过与部门名映射，无任何 findOne/upsert 去重），importProjects/importPerformances 等同样无幂等；v1.22.5 的去重仅加在 kpiController.js createKpi（73-76 行 findOne 检查），导入路径确实完全绕过。changelog 证实 v1.22.4~v1.22.6 均未修导入路径（v1.22.5 只修「新建 KPI」，v1.22.6 修汇总/拆分行聚合）。dashboardController.js:71-74 年度模式按 dept_id+indicator_name 分组 SUM(target)/SUM(actual)，重复行必然使 GMV 翻倍。/import/excel 路由在 routes/index.js:185 真实在线。DB 实查证实 id=1/id=3 重复行及软删时间与描述一致。唯一小瑕疵：历史重复对 target 不同（941.55 vs 914.55），v1.22.5 changelog 称其为「重复录入」，更可能是手工双录而非同文件重复导入——但这只削弱历史归因，不影响代码缺陷本身成立。严重度 medium 恰当：需有 import.excel 权限的用户重复上传才触发，静默污染驾驶舱核心 GMV 数字（重复行致数错已有真实前科），但可通过软删恢复、非远程可利用。

### #22 createKpi 去重为 findOne+create 非原子操作，且无数据库唯一索引兜底
- **级别**: medium | **维度**: correctness | **分类**: 并发竞态
- **位置**: `backend/src/controllers/kpiController.js:74`
- **详情**: v1.22.5 的应用层去重在 findOne（line 74）与 create（line 79）之间存在竞态窗口：同一用户双击提交或两个请求并发（Express 在 await findOne 时可交错处理第二个请求），两个请求都查不到重复行然后都成功 create。kpis 表无任何唯一索引（实测业务表零索引），数据库层无兜底。SQLite 单写队列不能防止这种应用层交错。
- **证据**: backend/src/controllers/kpiController.js:74-79 `const dup = await Kpi.findOne({ where: { dept_id, quarter, year: year || 2026, indicator_name } }); if (dup) {...} const kpi = await Kpi.create({...})`；`PRAGMA index_list(kpis)` 无唯一索引。
- **影响**: 网络卡顿下双击「创建」仍可产生重复 KPI，重现 v1.22.5 之前的目标虚高问题
- **修复建议**: 为 kpis 建 (dept_id,quarter,year,indicator_name) 唯一部分索引（WHERE deleted_at IS NULL），create 捕获 UniqueConstraintError 转为友好提示
- **验证结论**(confirmed): 证据完全属实：kpiController.js:74 findOne 与 :79 create 之间无事务/无锁，PRAGMA index_list(kpis) 为空、schema 仅主键、Sequelize 模型无 unique/indexes，数据库层零兜底；路由仅有 auth/权限中间件，无序列化机制。v1.22.5 正是引入该应用层去重的版本（本发现指其残留竞态），v1.22.4/v1.22.6 与此无关，未修复。影响非理论：库中仍存 v1.22.5 前的重复对（kpis id=1/id=3，dept 1 Q1 2026 GMV 941.55/914.55，其一软删），证明重复行确实导致目标虚高、完成度错乱；且前端 KpiPage.js handleSubmit 无 confirmLoading/防双击，年度录入还连发 4 个 POST，并发重复请求现实可发生。模型 paranoid:true，建议的 WHERE deleted_at IS NULL 部分唯一索引方案正确。严重度 medium 合理：真实 TOCTOU 且该系统已发生过同类数据污染，但内部低流量、竞态窗口窄、顺序重复入口已被拦截，当前无存活重复行。

### #23 入口 chunk 1.24MB 单体:未配 manualChunks,且用调高 chunkSizeWarningLimit 压掉告警;moment 与 dayjs 双日期库同时打进 entry
- **级别**: medium | **维度**: frontend-perf | **分类**: bundle/构建配置
- **位置**: `frontend/vite.config.js:43`
- **详情**: vite.config.js build 段(line 40-44)没有任何 rollupOptions.output.manualChunks 拆分配置,只是把 chunkSizeWarningLimit 调到 1300 来消除超限告警。结果 entry index-CM9H-9J1.js 达 1,244,451B raw / 396,974B gzip,antd+react-dom+moment+dayjs+icons 全在一个必须下载完才能渲染登录页的文件里。其中 moment(useAIContext.js:7 被 Layout 引入 → 进 entry;另有 10+ 页面 import moment)与 dayjs(index.jsx:5-6,antd5 自带)双日期库并存。moment 全量 locale 未被打入(grep januar/enero 为 0,只含 zh-cn),这点没问题,但 moment 主体约 50-70KB(min)纯属与 dayjs 重复。
- **证据**: 实测 index-CM9H-9J1.js raw=1244451 gzip=396974;chunk 内同时 grep 到 `_isAMomentObject`×5 与 `isDayjs`×2;vite.config.js:43 `chunkSizeWarningLimit: 1300`,build 段无 manualChunks。
- **影响**: 登录页/任何路由的首字节到可渲染都被 1.24MB entry 阻塞(gzip 397KB);antd 或 react 任一升级都会使整个 1.24MB 缓存失效。
- **修复建议**: 配置 manualChunks 把 react/antd/@ant-design/icons 拆为独立 vendor chunk 提升缓存命中;逐步用 dayjs 替换 moment(antd5 已依赖 dayjs),移除 moment 依赖。
- **验证结论**(confirmed): Every cited fact verified: vite.config.js:43 has chunkSizeWarningLimit:1300 with no manualChunks in the build block (lines 40-44); entry index-CM9H-9J1.js is exactly 1,244,451 B raw / 396,974 B gzip and is the blocking entry script in build/index.html; the chunk contains both moment (_isAMomentObject ×5) and dayjs (isDayjs ×2); useAIContext.js:7 imports moment and is pulled into the entry via Layout.js which App.js imports statically alongside LoginPage, so the full 1.24MB must load before login renders. Changelog v1.22.4-1.22.6 contains only GMV aggregation fixes — this was not addressed. Minor nit: 9 files import moment, not "10+ pages". Mitigation exists (routes are lazy-loaded; /assets served immutable+max-age=1y+gzip, so cost is per-deploy not per-visit), but since deploys are frequent and any code change re-hashes the monolithic entry, the vendor-splitting and duplicate-date-lib criticisms stand. Medium severity is calibrated correctly.

### #24 周报编辑模式每敲一个字符深拷贝整份周报 JSON 并重渲染 2077 行组件,EditableCell 的 React.memo 被 inline props 击穿
- **级别**: medium | **维度**: frontend-perf | **分类**: re-render 放大器
- **位置**: `frontend/src/pages/WeeklyReportPage.js:240`
- **详情**: updateEditField(line 240)每次 onChange 执行 `JSON.parse(JSON.stringify(prev))` 深拷贝整份周报 content(实测 DB weekly_reports.content_json 平均 9,905B、最大 20,624B),再 setEditData 触发整个 2077 行 WeeklyReportPage(含多个 antd Table)重渲染。EditableCell 虽然包了 React.memo(line 26),但调用处传 `path={[...editPathPrefix, origIdx, columns.textField]}`(line 458,每次 render 新数组)且 `onChange={updateEditField}`(line 460,函数体未 useCallback、每次 render 重建),shallow compare 永远不等 → memo 完全失效,所有 EditableCell 随每个键入全量重渲染。
- **证据**: WeeklyReportPage.js:240-250 `const next = JSON.parse(JSON.stringify(prev));`;line 458 `path={[...editPathPrefix, origIdx, columns.textField]}`;SQLite 只读实测 `SELECT COUNT(*),AVG(LENGTH(content_json)),MAX(LENGTH(content_json)) FROM weekly_reports` → 117 | 9905 | 20624。
- **影响**: 编辑周报时每个键入 = 一次 10-20KB 深拷贝 + 全页(含多张表格)重渲染,长周报下输入明显卡顿掉帧。
- **修复建议**: updateEditField 用 useCallback 包裹并改为按 path 结构化浅拷贝(或 immer);EditableCell 调用处用 useMemo 稳定 path,或把 onChange 签名改为 (value)=>,memo 才能生效。
- **验证结论**(confirmed): 全部证据实查属实：line 26 React.memo、line 240-250 每键入一次 JSON.parse(JSON.stringify(prev)) 深拷贝整份 editData、line 458/460 及另外 5 处调用点(510/1761/1786/1891/1918)均传 inline 新数组 path + 每次 render 重建的 updateEditField（全文件无任何 useCallback/useMemo），shallow compare 必不相等，memo 确定性失效；文件确为 2077 行，editData 为页面级 state，每键入全页重渲染。SQLite 只读复查 weekly_reports 得 117|9905|20624 与报告完全一致。changelog v1.22.4~v1.22.6 仅涉及项目季度过滤、KPI 去重、GMV 汇总，未修此问题。非风格偏好：memo 实际死代码 + 每键入深拷贝并全页重渲染是真实低效。严重度维持 medium 合理：仅影响单页管理员编辑模式的输入延迟（10-20KB 拷贝本身廉价，主要成本是多个 antd TextArea autoSize 单元格随全页重渲染），且建议修法只能减轻、无法完全消除页面级 state 导致的父组件重渲染，不应升为 high。

### #25 AI 角标 60s 轮询无页面可见性守卫,后台标签页永久轮询;每次轮询后端串行跑 4 条无索引表查询
- **级别**: medium | **维度**: frontend-perf | **分类**: 轮询
- **位置**: `frontend/src/components/Layout.js:111`
- **详情**: Layout.js:110-111 挂载即请求并 setInterval 每 60s 调 /api/ai/badge-summary,整个 frontend/src 中 grep 不到任何 visibilitychange/document.hidden 处理 → 标签页最小化/挂后台也持续轮询(每客户端 1440 次/天)。后端每次轮询走 aiOrchestrator.handleBadgeSummary → assembleContext → fetchPageData(aiContextService.js:96),内部 4 个 await 串行执行 Project/Kpi/ProjectUpdateLog(/Performance) findAll(line 108/117/128/144),且基线确认业务表无任何索引。当前数据量小(projects 25 行、kpis 29 行、update_logs 25 行,实测)所以单次便宜,但该成本随项目数线性放大,且每次轮询消耗全局限流额度(实测静态资源响应都带 X-RateLimit-Remaining,轮询同样计数)。
- **证据**: Layout.js:111 `const timer = setInterval(() => aiAssistant.refreshBadge(aiContext.currentPage), 60000);`;grep -rn 'visibilitychange|document.hidden' frontend/src → 0 结果;aiContextService.js:108-144 四个串行 await findAll;实测 curl 响应头含 X-RateLimit-Limit:1000 / Remaining:911。
- **影响**: 14 个用户若常开标签页 ≈ 2 万次/天纯后台请求;数据量增长后每分钟全表扫描放大;占用限流额度。
- **修复建议**: 加 visibilitychange 监听:document.hidden 时暂停轮询、恢复可见时立即刷新一次;后端 4 个查询可 Promise.all 并行。
- **验证结论**(confirmed): 证据全部属实且未修复:Layout.js:109-113 确为挂载即请求+60s setInterval,仅在卸载/换页清理;frontend/src 全库 grep 无任何 visibilitychange/document.hidden 处理,useAIAssistant.refreshBadge 也无客户端缓存,后台标签页确实永久轮询。后端链路核实无误:getBadgeSummary→handleBadgeSummary→assembleContext→fetchPageData,aiContextService.js:108/117/128/144 四个 await 串行 findAll,且 badge-summary 是 AI 模块中唯一不走 aiCache 的热路径(其余 AI 端点均有缓存)。只读 SELECT 实查:projects=25/kpis=29/update_logs=25/performances=0,四表无任何显式索引。v1.22.4~1.22.6 changelog 均为 GMV/KPI/季度过滤修复,与此无关。限流方面发现比原报告更实:badge 轮询除全局 1000/15min 外还消耗 routes/index.js:268 挂载的 aiLimiter(20次/分/IP),trust proxy 下同一办公室 NAT 出口约 20 个后台标签页即可打满 AI 限流额度、导致真实 AI 请求 429——这是最具体的失效场景。次要瑕疵不足以反驳:建议的 Promise.all 只能并行 projects+kpis(updateLogs 依赖 projectIds);第 4 条 performances 查询仅 dashboard 页触发且表为空,常规是 3 条查询;当前数据量下单次查询毫秒级(原报告已自认)。综合看 medium 恰当:纯查询成本论只值 low,但共享 aiLimiter 额度被静默吞噬 + 无守卫永久轮询的放大特性支撑 medium。

### #26 除部署时 6 次 curl 外无任何健康探针/告警；pm2 无 max_memory_restart 护栏
- **级别**: medium | **维度**: ops-health | **分类**: monitoring
- **位置**: `.github/workflows/auto-deploy.yml:125`
- **详情**: 唯一的健康检查是部署工作流第 7 步对 /api/changelog 的 6 次重试 curl；平时无任何定时探活（crontab 只有两条备份任务）、无进程内存/错误率告警。pm2 dump 显示 growth-system: fork_mode、autorestart=true，但 max_memory_restart=None、max_restarts=None。402 欠费事件持续未被发现即为此盲区的直接后果。当前进程本身健康（0 重启、RSS 129MB、磁盘余 62Gi、系统 uptime 28 天），但『健康』完全靠人肉感知。
- **证据**: ~/.pm2/dump.pm2: exec_mode=fork_mode, max_memory_restart=None, autorestart=True；crontab -l 仅 2 条 backup.sh；ps: node app.js RSS 129,904KB；df -h /System/Volumes/Data: 228Gi total / 62Gi avail (71%)。
- **影响**: 服务挂掉或内存泄漏时最长要等到下一次有人打开页面才发现；夜间故障可能持续数小时。
- **修复建议**: 加一条 crontab 每 5 分钟 curl localhost:58931/api/changelog 失败即发 Telegram（复用 leonote 通道）；pm2 设 max_memory_restart=500M 兜底。
- **验证结论**(confirmed): 全部证据实核属实：auto-deploy.yml 第 125 行正是「Health check (with auto-rollback)」步骤（6 次 curl /api/changelog），且是仓库内唯一 HTTP 健康检查、仅在部署时运行；crontab 仅 2 条 backup.sh；~/.pm2/dump.pm2 中 growth-system 确为 fork_mode/autorestart=True/max_memory_restart=None/max_restarts=None；LaunchAgents 与 workflows 中均无定时探活。反驳角度也排除了：后端 cpsAlertService/cronService 只是业务指标 APNs 推送与周五周报，均为进程内任务，无法探测进程宕机或 API 降级；pm2 error log 中实存 6 条「LLM API 错误: 402 Insufficient Balance」且无任何告警路径，直接印证盲区后果。v1.22.4~v1.22.6 均为 GMV/KPI/UI 修复，未涉及监控。严重度 medium 恰当：autorestart 兜底崩溃、部署有自动回滚、当前进程健康（0 重启/139MB），但「在线却降级」状态完全无检测。

### #27 pm2-logrotate 未安装，所有 pm2 日志无轮转、无时间戳
- **级别**: medium | **维度**: ops-health | **分类**: logging
- **位置**: `/Users/leo/.pm2/logs/:undefined`
- **详情**: ~/.pm2/modules 为空目录、module_conf.json 为 {}，即 pm2-logrotate 未安装。日志跨部署无限追加：growth-system-out.log 1.3MB/4999 行（含历史 212 次启动记录），同机 leomoney-error.log 已 12MB、homepage-out.log 2.2MB，logs 目录合计 18MB。pm2 未设 log_date_format，所有日志行无时间戳（本次排查 402 错误时无法确定首次发生时间即为实害）。out.log 中还有约 1800 行 `Executing (default): SELECT ...` 的 Sequelize SQL 日志，来自历史上以 NODE_ENV=development 启动生产进程的时期。
- **证据**: ls ~/.pm2/modules → 空; cat ~/.pm2/module_conf.json → {}; du -sh ~/.pm2/logs = 18M; awk 统计 out.log 高频行: 518x SELECT User / 468x SELECT Project / 276x '[DB] SQLite 路径' / 212x '数据库连接成功'；error.log 中错误无任何时间戳。
- **影响**: 日志慢性膨胀（当前量小非紧急），且故障回溯时无法定位错误发生时间。
- **修复建议**: pm2 install pm2-logrotate（max_size 10M, retain 14）；pm2 set pm2 log_date_format 'YYYY-MM-DD HH:mm:ss'（需在下次计划内重启时生效，勿现在动进程）。
- **验证结论**(confirmed): 所有证据实查属实：~/.pm2/modules 为空目录且 module_conf.json 为 {}（pm2-logrotate 确未安装）；dump.pm2 中 growth-system 的 log_date_format 为 null，start-prod.sh 的 pm2 start 也未设置，error.log 中 401/402 LLM 错误确实无任何时间戳（所述"无法确定 402 首次发生时间"的实害可直接复现）；logs 目录实测 18M，growth-system-out.log 1.3MB/4999 行，'数据库连接成功' 出现 212 次（start-prod.sh 的 delete+start 不清日志，跨部署追加属实）；leomoney-error.log 12MB、homepage-out.log 2.2MB 属实。SQL 日志实际为 2505 行 'Executing (default): SELECT'（报告说约1800，方向正确且略保守），最后一条在 3032/4999 行处即已停止，与"历史 development 时期"的表述一致，当前进程 NODE_ENV=production，无断章取义。v1.22.4~1.22.6 changelog 全部是 GMV 聚合修复，且本问题属主机级 pm2 配置，未被修过。严重度：磁盘占用 18MB 本身影响很小，但无时间戳已造成一次实际排障失败，且 12MB 的同机日志证明无限追加模式真实存在，medium 恰当。

### #28 refresh_tokens 无限增长：4990 行中 4452 行（89%）已过期，无任何清理逻辑
- **级别**: medium | **维度**: ops-health | **分类**: database
- **位置**: `backend/src/services/refreshTokenService.js:47`
- **详情**: generateRefreshToken 每次登录/轮转都 RefreshToken.create 插入新行；过期 token 只有在被再次使用时才标记 revoked=true（verifyAndRotateRefreshToken 内），全代码库 grep 不到任何 destroy/cleanup/purge。14 个用户约 2.5 个月累积 4990 行（实测 4452 行 expires_at 已过期），按此速度每年 +2 万行。token 列有 UNIQUE 索引所以查询暂不受影响，但表和每份备份都被无意义数据撑大。
- **证据**: 实测 SQL（只读）: SELECT COUNT(*) FROM refresh_tokens → 4990; WHERE expires_at < datetime('now') → 4452。grep -riE 'refreshtoken.*(destroy|delete|cleanup|purge)' backend/src → 无结果。refreshTokenService.js:47-54 只有 create。
- **影响**: 数据慢性膨胀、备份体积虚增；泄露面也更大（虽存的是 sha256 hash，另有 legacy 明文行兼容分支 :60-62 说明库里可能还有明文旧 token）。
- **修复建议**: 在现有 node-cron 里加每日一次 `DELETE FROM refresh_tokens WHERE expires_at < datetime('now','-7 day')`；顺手清掉 legacy 明文行。
- **验证结论**(confirmed): 逐条核实全部属实：refreshTokenService.js:46-55 只有 create，过期/轮转仅 update revoked=true，全 backend/src 无任何 refresh_tokens 的 destroy/DELETE，cronService.js 与 cpsCronService.js 均无 token 清理任务。只读 SQL 实查：4990 行、4453 行已过期（报告 4452，时间推移差 1 行），created_at 跨度 57 天折算约 3.2 万行/年，报告的增速反而保守；dbstat 显示表+唯一索引已占 1.14MB、约全库 11%。changelog v1.22.4~v1.22.6 均与此无关，未修复。唯一瑕疵是"14 个用户"实为表内 12 个 distinct user_id，不影响结论。medium 恰当：无安全/正确性影响但属真实的生产库无界增长问题。

### #29 部署失败自动回滚时不重装后端依赖，依赖变更的发布回滚后可能起不来
- **级别**: medium | **维度**: ops-health | **分类**: deploy
- **位置**: `.github/workflows/auto-deploy.yml:151`
- **详情**: 健康检查失败的回滚路径：git reset --hard 到旧 SHA → `( cd frontend && npm install && npm run build )` → pm2 delete+start。前端有重装重建，但后端没有 `npm install --prefix backend`——回滚后的旧代码将运行在『失败新版本』刚安装的 node_modules 上。若失败的发布正好升级/移除了某个后端依赖（这往往就是它失败的原因），旧代码 require 不到旧依赖，回滚同样起不来，落入工作流自己标注的『回滚后仍不健康，需要人工介入』分支。其余护栏做得不错：concurrency 串行化、构建/迁移全在重启前、predeploy DB 快照保留 20 份、DB 不自动回滚有明确书面理由。
- **证据**: auto-deploy.yml:146-157 回滚块只有 `( cd frontend && npm install && npm run build )`，无 backend npm install；对比正常路径 :81-85 有 `npm install --prefix backend`。
- **影响**: 恰好在最需要自动回滚的场景（依赖变更导致的失败发布）回滚保障失效，延长线上宕机到人工介入。
- **修复建议**: 回滚块中 reset --hard 之后加 `npm install --prefix backend` 再重启 pm2。
- **验证结论**(confirmed): Evidence verified in .github/workflows/auto-deploy.yml: rollback block (lines 146-157) only reinstalls/rebuilds frontend (line 151), while the normal path has `npm install --prefix backend` (line 85). node_modules/ is gitignored, so `git reset --hard prev_sha` restores old backend/package.json but not old node_modules; and since the health-check/rollback step only runs after the new version's backend npm install succeeded, rollback always runs old backend source (pm2 starts backend/src/app.js directly, no build artifact) against the failed version's node_modules. If the failed release removed/downgraded a backend dep (npm v7+ prunes to lockfile), the rolled-back process crashes on require, falling into the workflow's own "rollback still unhealthy, manual intervention" branch. Not fixed in v1.22.4-v1.22.6 — those commits are app-level; the workflow's last change was 28ccdb9 (fetch retry). Severity medium is appropriate: conditional on backend dep changes in the failed release, but it degrades the last automated line of defense on a live production box; mitigations (predeploy DB snapshots, documented manual path) keep it below high.

### #30 AI Action 执行的审计日志因传参类型错误 100% 静默丢失(operator 传了字符串而非对象)
- **级别**: medium | **维度**: live-latency | **分类**: 正确性/审计合规(日志实证)
- **位置**: `backend/src/ai/controllers/aiController.js:461`
- **详情**: aiController.js:461 调用 `logAudit('ai_actions', null, 'execute', currentUser.username || currentUser.id, …)`,第 4 参传的是字符串 username。而 auditLogService.logAudit(backend/src/services/auditLogService.js:28-30)读取 operator.id / operator.name,字符串上这两个属性均为 undefined → AuditLog.operator_name notNull 校验失败 → catch 里仅 console.error,审计记录静默丢弃。pm2 错误日志已出现 11 次'审计日志记录失败: notNull Violation: AuditLog.operator_name cannot be null',即所有 AI 白名单 Action 的执行审计从未成功落库。
- **证据**: aiController.js:461: `await logAudit('ai_actions', null, 'execute', currentUser.username || currentUser.id, null, {...})`;grep -c '审计日志记录失败' ~/.pm2/logs/growth-system-error.log → 11;auditLogService.js:36-37 catch 后仅 console.error
- **影响**: ai_actions 类审计轨迹完全缺失,事后无法追溯谁通过 AI 助手执行了哪些操作
- **修复建议**: 改为 `logAudit('ai_actions', null, 'execute', { id: currentUser.id, name: currentUser.username })`,与同文件 567/614 行的正确写法保持一致
- **验证结论**(confirmed): 全部证据实查属实且未被修复。(1) aiController.js:461 确实以字符串 `currentUser.username || currentUser.id` 作为 operator 传入 logAudit；(2) auditLogService.js:29-30 读取 operator.id/operator.name，模型 models/index.js:249-250 中 operator_id/operator_name 均 allowNull:false，校验必失败，catch(36-38行)仅 console.error 静默吞掉；(3) pm2 错误日志共 11 条'审计日志记录失败'（8 条 operator_name notNull + 3 条 Cannot read properties of undefined (reading 'id')，后者为 username 和 id 均缺失时 operator 为 undefined）；(4) 只读 SELECT 实查：audit_logs 中 table_name='ai_actions' 的记录为 0 条，而其他表有数百条审计记录，'100% 丢失'字面成立；(5) 现行代码(生产运行版)仍含此 bug，changelog v1.22.4~v1.22.6 无相关修复。补充：报告建议的修法仍不完整——record_id=null 违反 allowNull:false，且 action='execute' 不在模型 ENUM('create','update','delete') 内，仅改 operator 参数插入仍会失败，需一并修正。严重度 medium 合理：这是既定安全控制（AI Action 审计）的 100% 静默失效，但受审计的 Action 均为只读/导航类白名单操作，无功能性破坏且量小（历史仅 11 次），故维持不变。

### #31 袁博组(type=manager)数据隔离只在部门列表和周报两处生效，supervisor 角色在项目/KPI/搜索/导出/驾驶舱全量可见
- **级别**: medium | **维度**: critic | **分类**: data-isolation
- **位置**: `backend/src/middleware/auth.js:153`
- **详情**: auth.js:153-155 注释声明「袁博组（type=manager）权限隔离：仅 admin 可见」，且 req.managerDeptIds 声称『运行时填充，供 controller 使用』但全仓库没有任何 controller 填充或读取它（grep 仅命中定义处）。实际隔离只落在两处：departmentController.js:12-16（非 super_admin 不返回 type=manager 部门）和 weeklyReportService.js:222-224（isAdmin=false 时排除）。但 supervisor 角色（生产库现有 zhangyi/zhuhe/fengzhili 3 个账号，dept_id 均为 NULL）的 dataScope 是 'all'（auth.js:82），scopeWhere.js:36-38 对 'all' 不加任何过滤 → /projects、/kpis、/monthly-tasks、/search、/export/:module、/dashboard 全部返回袁博组数据；weeklyReportController.js:39 `const isAdmin = !deptFilter` 把 supervisor（deptFilter=null）当 admin，周报同样不排除。结果是同一个 supervisor 在部门下拉里看不到『袁博』部门，但在项目列表/搜索结果/导出 Excel 里持续看到该部门的 4 个项目、2 条 KPI、6 条月度任务，隔离语义自相矛盾。
- **证据**: auth.js:153-155 `// 袁博组（type=manager）权限隔离：仅 admin 可见` + `req.managerDeptIds = []`（全仓库无第二处引用）；departmentController.js:14-16 仅 `req.access?.role === 'super_admin'` 才放行 manager 部门；weeklyReportController.js:39 `const isAdmin = !deptFilter`；scopeWhere.js case 'all' 直接 return {}。生产库：departments 表 id=3『袁博』type=manager；该部门现有 projects 4 行、kpis 2 行、monthly_tasks 6 行；users 表 3 个 supervisor 账号 dept_id 为空。
- **影响**: 老板个人组(袁博)的项目/指标数据对 supervisor 角色实际全量暴露，与代码声明的『仅 admin 可见』不符；且部门列表隐藏但数据可见，前端按部门渲染时该部门数据出现为无名部门，行为不一致难以排查。
- **修复建议**: 在 injectAccessContext 里真正填充 managerDeptIds（启动时缓存 type=manager 的部门 id），对非 super_admin 的『all』范围统一追加 dept_id NOT IN (managerDeptIds)（可在 buildScopeWhere 收敛）；或明确产品语义 supervisor 可见并删除误导性注释与 departmentController 的不对称过滤。
- **验证结论**(confirmed): 逐项核实全部属实：auth.js:153-155 注释与 req.managerDeptIds=[] 原文存在且全仓库无第二处引用（weeklyReportService.js:223 是同名局部变量，非 req 字段），声明的隔离机制是死代码；auth.js:82 supervisor dataScope='all'、auth.js:151 deptFilter=null，scopeWhere.js:36-38 对 'all' 返回空 where，grep 证实 project/kpi/search/export 控制器均无 type=manager 过滤；departmentController.js:13-16 仅 super_admin 放行 manager 部门（supervisor 被排除出下拉）；weeklyReportController.js:39 `const isAdmin = !deptFilter` 将 supervisor 当 admin，周报不排除袁博组。生产库只读实查：departments id=3 袁博 type=manager，dept 3 有 projects 4 / kpis 2 / monthly_tasks 6 行，zhangyi/zhuhe/fengzhili 三个 supervisor 账号 dept_id 均为 NULL 且 active，与报告完全一致。changelog v1.22.4~1.22.6 只修项目季度可见性/KPI 去重/GMV 汇总行问题，未修此项。唯一小瑕疵：驾驶舱部门 KPI 卡片本身只遍历 type='team'（dashboardController.js:96-99，对 admin 也不显示袁博卡片），「驾驶舱全量可见」略有夸大，但风险项目数等聚合计数确实计入 manager 部门数据，不影响核心结论。隔离语义自相矛盾属实，medium 恰当：影响面限于 3 个高层账号与少量数据，非越权到敏感边界，但确是声明与实现不一致的数据隔离缺口。

### #32 iOS 指标页拉取 /kpis 不带 quarter/year 参数，四个季度 29 行 KPI（GMV 重复 9 次）无区分地混排展示
- **级别**: medium | **维度**: critic | **分类**: ios-contract-drift
- **位置**: `ios/GrowthApp/Sources/Core/Services.swift:38`
- **详情**: Services.swift:38 `request("/kpis", as: [KpiItem].self)` 不传任何过滤参数；后端 getKpis（kpiController.js:16-49）在无 quarter/year 时返回全部 KPI。生产库 kpis 表 29 行横跨 2026 Q1(6)/Q2(11)/Q3(7)/Q4(5)，同名指标大量重复：GMV 9 行、净利润 4 行、学习会员GMV 4 行、私域（语培）GMV 4 行。而 MetricsView.swift 的 kpiList（line 42-66）每行只渲染 indicator_name + 部门名 + 完成率圆环，完全不显示 quarter/year，也没有季度筛选控件。用户在 iOS 上看到 9 张都叫『GMV』的卡片，完成率各不相同（未开始的 Q3/Q4 显示 0% 完成+time_progress 0），无法分辨哪张是当前季度；Web 端 KPI 页始终按 quarter+year 过滤，两端口径不一致。
- **证据**: Services.swift:38 无 query 参数；MetricsView.swift:45-56 行渲染仅 `Text(k.indicator_name)` 与 `Text(k.deptName)`，无 quarter 字段展示。生产库实测：SELECT year,quarter,COUNT(*) FROM kpis GROUP BY year,quarter → 2026|Q1|6, 2026|Q2|11, 2026|Q3|7, 2026|Q4|5；SELECT indicator_name,COUNT(*) FROM kpis GROUP BY indicator_name HAVING c>1 → GMV|9、净利润|4、学习会员GMV|4、私域（语培）GMV|4。
- **影响**: iOS 端指标页对管理层展示误导性经营数据：当前季度完成率与未启动季度的 0% 卡片混排且同名不可区分，易把 Q3/Q4 目标误读为当期严重落后。
- **修复建议**: iOS 请求时计算当前季度并传 query: ["quarter": ..., "year": ...]（与 Web 一致），或在行 UI 上展示 quarter/year 并加分组/筛选。
- **验证结论**(confirmed): All evidence verified against real files and the production DB. ios/GrowthApp/Sources/Core/Services.swift:38-40 kpis() calls request("/kpis") with no query params (while projects() in the same file does pass quarter, so the pattern was just not applied); backend/src/controllers/kpiController.js:16-29 getKpis has no default-quarter fallback and returns all rows when quarter/year absent; MetricsView.swift MetricsVM.load() does no client-side filtering and kpiList (lines 42-66) renders only indicator_name/deptName/ring with no quarter display or filter control — even though KpiItem (MetricsModels.swift:13,30) already decodes quarter, it is never shown. Read-only DB check matches exactly: 29 kpis rows (2026 Q1|6, Q2|11, Q3|7, Q4|5), GMV|9, 净利润|4, 学习会员GMV|4, 私域（语培）GMV|4; backend orders by dept_id+indicator_name so identical-name cards from different quarters render adjacently and indistinguishably. Changelog v1.22.4–1.22.6 fixes (project quarter UX, KPI dedup guard, GMV rollup aggregation) do not touch this path. Web KpiPage.js:25,42 always sends quarter+year params, confirming the cross-platform inconsistency. Severity medium is right: real production display defect on iOS metrics page, but read-only, no data corruption.

## 低危(Low)

### #33 SQLite busy_timeout 只对默认连接生效，事务连接为 0ms，存在 SQLITE_BUSY 风险
- **级别**: low(验证后由 high 调整) | **维度**: ops-health | **分类**: database
- **位置**: `backend/src/app.js:334`
- **详情**: app.js 启动时通过 sequelize.query('PRAGMA busy_timeout=5000') 设置一次，但 Sequelize v6.37.8 的 SQLite dialect（node_modules/sequelize/lib/dialects/sqlite/connection-manager.js:33-54）按 options.uuid || 'default' 缓存连接：普通查询共享 default 连接（拿到 PRAGMA），而每个 sequelize.transaction() 都会 new this.lib.Database() 开一个全新 sqlite3 连接，用完即 close。这些事务连接从未执行过 busy_timeout/synchronous PRAGMA，busy_timeout 为默认 0ms——写锁冲突时立即抛 SQLITE_BUSY 而不是等待 5 秒。config/database.js:20-25 还配置了 pool max:5（对 sqlite 实际无效但说明意图）。
- **证据**: app.js:334 `await sequelize.query('PRAGMA busy_timeout=5000')`（仅执行一次）；sequelize sqlite connection-manager.js:33 `options.uuid = options.uuid || "default"`、:50 `this.connections[...] = new this.lib.Database(options.storage,...)`、:68-71 释放时 delete 事务连接。实测 DB 健康基线：PRAGMA integrity_check=ok、freelist_count=0、journal_mode=wal、WAL 4,190,072 字节≈1023 页（恰在 wal_autocheckpoint=1000 阈值附近，checkpoint 正常）。
- **影响**: 并发场景（cron 任务 09:00 写入 + 用户同时提交周报/KPI 的事务）下事务会立即失败 SQLITE_BUSY，请求 500。用户仅 14 人所以低频，但属于随负载增长必然显形的定时炸弹。
- **修复建议**: 在 Sequelize 初始化处用 dialectOptions 或 hook 确保每个新连接都执行 PRAGMA（如 sequelize.connectionManager 的 afterConnect，或改用 better-sqlite3/在 transaction 前手动 PRAGMA），最简单是给 new Sequelize 传 retry 或在每个 transaction 回调开头 query('PRAGMA busy_timeout=5000')。
- **验证结论**(confirmed): 机制属实但核心影响断言错误，严重度虚高。属实部分：app.js:334 确实只在默认连接上执行一次 PRAGMA busy_timeout=5000；sequelize 6.37.8 sqlite connection-manager 按 uuid||'default' 缓存连接，transaction.js:78-87 每个事务以 uuid=transaction.id 走 getConnection 新开 sqlite3.Database、commit/rollback 后 close，事务连接确实拿不到这条 PRAGMA；代码中仅 app.js:334 一处设置 busy_timeout，v1.22.4~1.22.6 changelog 无相关修复（反而新增了 upsertMetric/逐sheet 事务，扩大了事务使用面）；实际事务调用点 3 处（asoController.js:86、importController.js:49、cpsController.js:176）。被反驳的关键点：'事务连接 busy_timeout 为 0ms、写锁冲突立即抛 SQLITE_BUSY' 不成立——本项目安装的 node-sqlite3 v6.0.1 在 Database::Work_Open（node_modules/sqlite3/src/database.cc:175）对每个新开连接硬编码 sqlite3_busy_timeout(handle, 1000)，即事务连接默认有 1000ms 重试窗口，绝非立即失败。真实差距仅是事务连接 1s vs 预期 5s：只有当另一连接连续持有写锁超过 1 秒（如大 Excel 导入事务）且恰好并发另一事务写入时才会触发 SQLITE_BUSY。单进程内部系统 + WAL 模式下这是很窄的窗口，且 journal_mode=WAL 是库级持久设置事务连接照样生效（synchronous 回退 FULL 只慢不坏）。作为加固建议成立，但 high 严重度基于 0ms 的错误前提，应降为 low。

### #34 /api/dashboard 一次请求串行执行 13+ 个独立查询，全部可 Promise.all 并行，且有一处完全重复的查询
- **级别**: low(验证后由 medium 调整) | **维度**: perf-backend | **分类**: 性能-串行查询
- **位置**: `backend/src/controllers/dashboardController.js:42`
- **详情**: getDashboard 在 quarter 模式（无回退、无部门过滤）下顺序 await 13 个查询：L42 Project.count、L43 Kpi.count、L83 Kpi.findAll、L99 Department.findAll、L154 风险数 count、L160 本周到期 count、L170 状态分布 findAll、L177 Performance.findAll、L193 最近项目、L203 即将到期、L234 AuditLog.findAll、L271 dueThisWeek findAll、L290 stale count。year 模式再加 L217 allKpis；季度回退最多再加 6 个 count（L51-52 循环内逐季 await）；部门过滤再加最多 5 个批量查询（L258）。其中 L160 的 count 与 L271 的 findAll where 条件完全相同（due_date<=weekEnd + status!=完成 + quarter + deptFilter），count 可直接用 findAll 结果的 length 替代。effectiveQuarter 确定后，其余全部查询互相独立，可一次 Promise.all。当前表极小（projects 25 行、kpis 29 行、audit_logs 555 行）单次约几十 ms，但每个查询叠加 ORM/JOIN 开销，且 audit_logs/projects 无任何索引，数据增长后该串行链会线性放大。
- **证据**: L42-43 两个 count 串行；L154-156 riskProjects count；L160-167 dueThisWeekProjects count；L271-279 dueThisWeek findAll（与 L160 同 where）；L290-292 staleProjects count。全部为顺序 await，无 Promise.all。实测 sqlite: projects 25 行 / kpis 29 行 / audit_logs 555 行，业务表无索引（sqlite_master 仅 users/ai_result_cache/refresh_tokens 有 autoindex）。
- **影响**: 仪表盘首屏接口延迟为所有查询之和而非最大值；季度回退场景最多 20+ 次串行往返。
- **修复建议**: effectiveQuarter 解析后把 L83-L290 的独立查询放进一个 Promise.all；删除 L160 count，改用 L271 findAll 的 length；回退探测循环内的 pCount/kCount 也可两两并行。
- **验证结论**(confirmed): 证据全部属实：dashboardController.js getDashboard 中所有引用行号精确匹配，13+ 个查询全为顺序 await，文件内 Promise.all 出现次数为 0；L160 count 与 L271 findAll 的 where 条件逐字相同（due_date<=weekEnd + status!='完成' + quarter=effectiveQuarter + deptFilter），确属完全重复查询；只读 SELECT 实测 projects=25/kpis=29/audit_logs=555 行与报告一致；projects/kpis/audit_logs 确无索引；v1.22.4~v1.22.6 changelog 均为数据正确性修复（GMV 汇总、KPI 去重、季度过滤），未修此问题，当前 1.22.6 代码仍无并行化。但严重度虚高：生产 DB_DIALECT=sqlite，Sequelize sqlite 方言非事务查询共用单一连接（pool.max=5 不生效于 sqlite），SQLite 在该连接上串行执行，Promise.all 只能重叠 ORM/事件循环开销而非真正并行 DB 执行，实际提速远低于暗示；且表极小、单查询亚毫秒级、内部系统用户极少，接口总耗时约几十 ms，无用户可感知影响；另"其余全部查询互相独立"略有夸大（L258 批量查询依赖 L234 结果）。属真实但影响轻微的代码卫生/潜在扩展性问题。

### #35 puppeteer getBrowser 无并发锁：冷启动并发两次导出 PNG 会各自 launch 一个 Chrome，先启动的实例泄漏；浏览器常驻后也无空闲回收
- **级别**: low(验证后由 medium 调整) | **维度**: perf-backend | **分类**: 稳定性-Puppeteer
- **位置**: `backend/src/services/reportScreenshotService.js:16`
- **详情**: getBrowser (L15-37) 用 `if (!browserInstance || !browserInstance.isConnected())` 判断后 `browserInstance = await puppeteer.launch(...)`，检查与赋值之间有 await 窗口：两个并发的 exportReportPng 请求（weeklyReportController.js L350）在浏览器未启动时会同时进入 launch，后完成者覆盖 browserInstance，先启动的 Chrome 进程失去引用、永不 close，成为孤儿进程（每个 headless Chrome 约 100-300MB）。此外：closeBrowser 仅导出从未被任何调用方使用（grep 全仓只有定义处），浏览器一旦启动即常驻直到 pm2 delete；deviceScaleFactor=2 + fullPage 截图（L58、L72-75）对长周报会生成 2400px 宽、可能上万像素高的位图，单次截图内存峰值可达数百 MB；page.evaluate 等待字体/图片（L62-67）无自定义超时，仅靠 CDP 默认 30s 兜底。当前 pm2 130MB 说明本轮进程尚未触发过截图，首次导出请求还要额外承担 1-3s 的 Chrome 启动时间。
- **证据**: L16 `if (!browserInstance || !browserInstance.isConnected()) {` … L34 `browserInstance = await puppeteer.launch(launchOptions);` 无互斥；grep closeBrowser 仅 L430 定义与 L437 导出，无调用方。pm2 实测 growth-system 130MB/0 重启。
- **影响**: 并发导出竞态导致 Chrome 进程泄漏（本机即生产机，内存被无主 Chrome 占用）；单次导出延迟含冷启动 1-3s。
- **修复建议**: 用 launch promise 单飞：`if (!browserLaunchPromise) browserLaunchPromise = puppeteer.launch(...)`，getBrowser 统一 await 同一个 promise；给导出加简单串行队列或并发上限 1-2；加 idle 定时器（如 5 分钟无调用即 closeBrowser）。
- **验证结论**(confirmed): 证据全部属实：backend/src/services/reportScreenshotService.js L16 检查与 L34 `browserInstance = await puppeteer.launch(...)` 之间确有 1-3s await 窗口，无任何互斥/单飞 promise；路由 (routes/index.js L174) 是普通 GET，控制器 (weeklyReportController.js L350) 无队列或并发限制，冷启动并发导出确会各 launch 一个 Chrome 且先启动者泄漏。grep 确认 closeBrowser 仅定义(L430)+导出(L437)无调用方，全仓无 SIGTERM/SIGINT 钩子或并发控制；changelog v1.22.4~v1.22.6 均为 GMV/KPI/项目保存修复，未修此问题。deviceScaleFactor=2+fullPage (L58/L72-75) 与 evaluate 无自定义超时 (L62-67) 也属实。但严重度虚高：两个并发请求各持有效本地 browser 引用，截图均成功，唯一后果是一个孤儿 Chrome 进程(~100-300MB)；puppeteer 注册了 process exit 钩子，node 进程退出(每次发版 pm2 delete+start)即回收，泄漏有界；触发需低频内部工具在 ~2s 冷启动窗口内并发两次导出，概率极低；浏览器常驻不回收是 L12 注释明示的复用设计取舍。建议降为 low。

### #36 refresh_tokens 表无任何过期/已撤销清理：14 个用户堆积 4990 行（97% 已撤销、89% 已过期），随每次 15 分钟令牌轮转无限增长
- **级别**: low(验证后由 medium 调整) | **维度**: perf-backend | **分类**: 数据增长-无清理任务
- **位置**: `backend/src/services/refreshTokenService.js:92`
- **详情**: verifyAndRotateRefreshToken 每次轮转把旧行置 revoked=true（L85）并 create 新行（L92-97），revokeAllUserTokens 也只 update 不删除（L105-110）；全仓 grep 无任何 RefreshToken.destroy，cronService.js 仅有周五周报一个任务，无令牌清理。access token 15 分钟过期（JWT_ACCESS_EXPIRES_IN 默认 '15m'，L5），活跃会话每 15 分钟产生一行死数据。查询路径本身尚可：token 列有 UNIQUE 约束（sqlite_autoindex_refresh_tokens_1，建表 SQL `token VARCHAR(500) NOT NULL UNIQUE`），L59 findOne 走索引不是全表扫；但 L61-63 的『legacy 明文兼容』第二次 findOne 在每个未命中请求（含攻击性乱 token）上都多跑一次。表按当前速率每年新增数万行，9.8MB 库里纯垃圾占比持续升高，也拖慢备份/VACUUM。
- **证据**: sqlite 实测: SELECT COUNT(*)=4990, revoked=4851, expired=4452；建表 SQL 含 `token ... UNIQUE`；grep 'RefreshToken.destroy' 全仓 0 结果；cronService.js L11-46 仅注册周报任务。
- **影响**: 无功能故障但无限增长：DB 膨胀、WAL 变大、全库操作变慢；行数到十万级后非索引维护成本上升。
- **修复建议**: 加每日 cron：`RefreshToken.destroy({ where: { [Op.or]: [{ revoked: true }, { expires_at: { [Op.lt]: new Date() } }] } })`（可保留最近 7 天 revoked 行用于重放检测）；同时可评估删除 L61-63 明文兼容分支（现存行几乎全是新格式）。
- **验证结论**(confirmed): Every cited fact verified: refreshTokenService.js L85 revokes + L92-97 creates on each rotation, revokeAllUserTokens (L105-110) only updates, grep finds zero RefreshToken.destroy in backend/src or scripts, cronService.js has only the Friday weekly-report job, and changelog v1.22.4~v1.22.6 contain no token-related fix. Read-only SQLite check matches the report: 4990 rows / 4851 revoked (97%) / 4453 expired (89%) in a 9.8MB DB, growing 50-140 rows/day (~30k/yr). Minor nits only: distinct users = 12 not 14, and 96 legacy plaintext rows still exist so deleting the L61-63 fallback needs migration care. Severity is overstated though: token lookups (both hashed and legacy fallback) are equality hits on the UNIQUE index, the table is ~675KB (~7% of DB), and growth is ~4MB/year for ~12 internal users — no measurable perf impact for years; this is hygiene debt with a trivial cron fix, so low fits better than medium.

### #37 周报列表/最新周报接口 N+1：循环内每个周报都重新 Department.findByPk 同一个部门，最新周报还一次性捞 50 条完整 content_json 大字段
- **级别**: low(验证后由 medium 调整) | **维度**: perf-backend | **分类**: 性能-N+1
- **位置**: `backend/src/controllers/weeklyReportController.js:457`
- **详情**: filterReportContentForDept 内部 L457 `await Department.findByPk(deptId)` 查部门名。getReports (L86-100) 对最多 20 条周报逐条 await 该函数 → 同一个 deptId 被重复查 20 次；getLatestReport (L114-137) 更是 findAll limit 50 把 50 条周报的完整 content_json（实测平均 9.9KB、最大 20.6KB，合计约 500KB JSON 解析）全部载入内存，再循环逐条 await 过滤，只为找出第一条可见的。部门名在请求生命周期内不变，纯属重复往返；50 次串行 findByPk + 50 次大 JSON 反序列化都发生在部门账号每次进周报页时。
- **证据**: L88 / L131 / L173 / L219 / L228 / L334 共 6 处循环或多次调用 filterReportContentForDept；L457 `const dept = await Department.findByPk(deptId);` 每次调用必查库。sqlite 实测 weekly_reports: 117 行, AVG(LENGTH(content_json))=9905, MAX=20624。
- **影响**: 部门账号访问周报列表/最新周报时产生最多 20-50 次冗余串行查询与约 0.5MB JSON 解析，接口延迟随周报数量线性增长（117 行已超 limit 50，行为稳定但成本固定偏高）。
- **修复建议**: filterReportContentForDept 增加 deptName 参数（或请求级 memo），在 getReports/getLatestReport 入口查一次部门后传入；getLatestReport 可改为 findAll attributes 只取 id/week_start/week_end + 逐条按需取 content_json，或用 SQL json_extract 预筛。
- **验证结论**(confirmed): 代码事实全部属实且未在 v1.22.4~v1.22.6 修复：L457 filterReportContentForDept 每次调用都 Department.findByPk(deptId)，无任何缓存；getReports L88 循环最多 20 次重复查同一部门；getLatestReport L114-117 findAll limit 50 全量载入 content_json（实测 117 行、AVG 9905B、MAX 20624B，与报告一致）；L173/219/228/334 调用点均核实。changelog 1.22.4-1.22.6 只修 GMV/KPI/项目季度，与此无关。但严重度虚高：SQLite 进程内、departments 仅 4 行，PK 查询无网络往返；实测 50 次 ~19KB JSON.parse 仅 2.2ms；且 getLatestReport 循环在首个可见周报即 break，全部门周报通常首条命中，串行 50 次 findByPk 是极端而非典型路径。单请求实际额外开销估计 <30ms，属真实但影响很小的低优先级优化，建议降为 low。

### #38 ai_user_digest_items(+52 行/天)、ai_user_digests、audit_logs、ai_result_cache(103 行全部过期)均无任何清理机制
- **级别**: low(验证后由 medium 调整) | **维度**: data-relations | **分类**: TTL/清理机制缺失
- **位置**: `backend/src/services/aiCacheService.js:14`
- **详情**: 全仓 grep 确认对 AiUserDigestItem/AiUserDigest/AuditLog/AiResultCache 均无 destroy 调用。aiCacheService.getCached 对过期行只 return null 不删除(line 14),setCached 用 upsert 按 cache_key 覆盖,但 cache_key 是 payload 的 sha256——数据每天变则 key 每天新增,过期行永久残留。数字摘要 items 以 ~52 行/天速度增长(14 个用户),没有已读/过期归档策略。
- **证据**: 实查:ai_user_digest_items 2221 行、近 30 天 +1576;ai_user_digests 190 行、+148;audit_logs 555 行、+149;ai_result_cache 103 行且 expires_at<now 的有 103 行(100% 过期仍在库)。代码:aiCacheService.js:14 `if (!row || new Date(row.expires_at) < new Date()) return null;` 无删除分支。
- **影响**: digest_items 年化 ~1.9 万行且逐日加速(用户增多线性放大);ai_result_cache 逻辑上已是纯死数据。
- **修复建议**: 统一加低频清理任务:digest 保留 90 天、ai_result_cache 删 expires_at 过期行、audit_logs 按需保留 1 年。
- **验证结论**(confirmed): 证据全部属实：aiCacheService.js:14 确实对过期行只 return null 无删除分支，setCached 用 sha256(payload) 作 cache_key 的 upsert，payload 变则旧行永久残留；全仓 grep 确认 AiUserDigestItem/AiUserDigest/AuditLog/AiResultCache 四个模型无任何 destroy/清理，cronService.js 与 cpsCronService.js 也无清理任务。只读 SQL 实查与报告完全一致：digest_items 2221 行(近30天+1576，约52行/天)、digests 190、audit_logs 555、ai_result_cache 103 行且 103 行全部过期(100%)。changelog 显示 v1.22.4~v1.22.6 修的是 GMV 重复计入/KPI 重复录入/项目保存，与本问题无关，未修复。但影响被高估：四表合计仅约 2MB(dbstat)，ai_result_cache 建表约一个月仅103行(~2.7行/天)，digest 年增约1.9万行对 SQLite 微不足道，且无功能性 bug(过期缓存正确返回 null)——属于数据卫生债，数年内无实际运行影响，建议降为 low。

### #39 User 模型注释「paranoid: false // 使用 deleted_at 手动管理」失实:users 表根本没有 deleted_at 列,删除=禁用二义
- **级别**: low(验证后由 medium 调整) | **维度**: data-relations | **分类**: 软删语义/模型与库漂移
- **位置**: `backend/src/models/index.js:52`
- **详情**: users 表 schema 实查无 deleted_at 列,实际「软删」机制是 userController.js:141 `user.update({ status: 'disabled', token_version: +1 })` + revokeAllUserTokens——即「删除用户」与「临时禁用用户」(disableUser, line 220)落到完全相同的状态,不可区分,且 enableUser(line 194)可把「已删除」用户一键复活。全仓核查关键路径:登录(authController.js:74-79)、刷新(refreshTokenService.js:88 `user.status !== 'active'`)、每请求鉴权(middleware/auth.js:189-213 校验 status+token_version)、用户下拉(userController.js:238)、CPS 推送(cpsAlertService.js 带 status:'active')均已过滤——无越权漏洞;但 actionItemController.js:25 和 riskRegisterController.js:25 的部门数据范围用 `User.findAll({ where: { dept_id } })` 未过滤 status,禁用用户仍参与 scope 计算(其名下条目对部门可见,尚属合理保留)。
- **证据**: DB schema:CREATE TABLE users(...) 中无 deleted_at 列(实查);users 当前 14 行全部 status='active'。models/index.js:52 注释与实现不符;userController.js:141 与 220 对「删除」「禁用」写入完全相同字段。
- **影响**: 注释误导后续开发者去 where 里加 deleted_at 过滤(该列不存在会直接报错或被当普通属性);删除/禁用不可区分导致审计语义混乱、误复活风险。
- **修复建议**: 修正注释;若需区分,给 users 加真实 deleted_at 或引入 status='deleted' 并在 enableUser 中禁止复活已删用户。
- **验证结论**(confirmed): 全部证据实查属实：models/index.js:52 注释「使用 deleted_at 手动管理」与实际不符——PRAGMA table_info(users) 确认无 deleted_at 列；userController.js:141(deleteUser) 与 220(disableUser) 写入完全相同的 { status:'disabled', token_version+1 }+revokeAllUserTokens，enableUser:194 无守卫可复活「已删除」用户；行号全部准确；authController/refreshTokenService/auth middleware 的过滤描述属实（无越权）；actionItem/riskRegister 的 dept scope 确未过滤 status；v1.22.4~1.22.6 changelog 均为项目季度/KPI去重/GMV汇总修复，此问题未修。但严重度虚高：唯一确实错误的是注释本身；删除=禁用是代码内自我声明的有意设计（userController.js:140 注释「软删除：改为禁用而非物理删除」+返回消息「用户已禁用（软删除）」），且审计日志以 action='delete'+soft_delete:true 区分两种操作；无安全漏洞、仅管理员面、当前 14 用户全部 active 无受影响数据，实际影响限于开发者困惑与理论上的管理员误复活，属文档/设计卫生问题，建议降为 low。

### #40 同一用户双端并发刷新 token 时，第二个请求持有的另一枚有效 token 被无条件拒绝
- **级别**: low(验证后由 medium 调整) | **维度**: correctness | **分类**: 并发竞态
- **位置**: `backend/src/services/refreshTokenService.js:73`
- **详情**: verifyAndRotateRefreshToken 的按用户互斥锁：若同一 user_id 已有轮转进行中，后到请求 `await existing; return null;`（line 73-76）——不区分后到请求持有的是同一枚 token（确已被轮转，返回 null 合理）还是另一枚独立有效的 token（如 Web 端和 iOS 端各自的 refresh token）。两个设备恰好同时刷新时，后到设备的合法 token 被判无效 → 401 → 强制重新登录。
- **证据**: backend/src/services/refreshTokenService.js:72-77 `const existing = refreshLocks.get(userId); if (existing) { await existing; return null; }`。DB 实测当前 27 枚活跃 token 分布在 14 个用户上，同一用户多设备 token 并存是常态。
- **影响**: 多端登录用户偶发被莫名踢下线（表现与曾被 rate limiter 误伤的刷新问题类似，易误判根因）
- **修复建议**: 等锁后不直接 return null，而是重新按本请求的 tokenHash recheck：若该 token 仍 revoked=false 则继续轮转，只有确实已被轮转才返回 null
- **验证结论**(confirmed): 证据属实且未断章取义：refreshTokenService.js:72-77 中后到请求 await 锁后无条件 return null，不按本请求的 tokenHash recheck（recheck 仅存在于持锁分支 line 81）；authController.js:272 将 null 映射为 401。同一用户多 token 并存已实查确认（27 枚活跃未过期 token 分布于 9 个用户，最多单用户 8 枚；报告称 14 用户可能含已过期行，属小误差）。v1.22.4~1.22.6 changelog 均为 GMV/KPI/项目季度修复，与 token 无关，且现行文件仍含此逻辑，未修。因此双端并发刷新时后到设备的独立有效 token 确会被误判 401。但严重度虚高：锁持有窗口仅为数次本地 SQLite 操作（毫秒级），需两设备在该窗口内同时刷新才触发，且被误拒的 token 并未被 revoke（客户端重试即可成功），最坏后果是一次强制重登，无数据/安全损失，建议降为 low。

### #41 KPI 创建与模型层的 year 默认值硬编码 2026，2027 年起漏传年份的数据会静默落入 2026
- **级别**: low(验证后由 medium 调整) | **维度**: correctness | **分类**: 边界/硬编码
- **位置**: `backend/src/controllers/kpiController.js:82`
- **详情**: createKpi 的去重查询和创建都用 `year: year || 2026`（line 74/82），Kpi/Project 模型 defaultValue 也是 2026（models/index.js:60/90，DB schema DEFAULT '2026'）。importKpis 同样 `parseInt(row[2]) || 2026`。2027 年 1 月起任何未显式带 year 的创建/导入（前端漏传、Excel 年份列为空）都会把数据写进 2026 年，在按 year 过滤的列表/驾驶舱中直接不可见，且去重校验查错年份。
- **证据**: backend/src/controllers/kpiController.js:82 `year: year || 2026`；models/index.js:60 `year: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 2026 }`；PRAGMA table_info(kpis) → `year INTEGER NOT NULL DEFAULT '2026'`。
- **影响**: 跨年后新建数据「消失」（落在 2026），与 v1.22.4 修过的『保存后消失』同类现象但根因不同
- **修复建议**: 默认值改为 new Date().getFullYear()（请求处理时求值，不能放模型 defaultValue 的静态常量）；导入同理
- **验证结论**(confirmed): 证据全部属实且未修复：kpiController.js:74/82 确为 `year: year || 2026`，models/index.js:60/90 defaultValue 2026，PRAGMA 证实 kpis.year DEFAULT '2026'，importController.js:98 为 `parseInt(row[2]) || 2026`；v1.22.4~v1.22.6 changelog 均与年份默认值无关（v1.22.5 反而新增了含此硬编码的去重查询）。但严重度虚高：Web 前端 KpiPage.js:95 始终以 `values.year || new Date().getFullYear()` 兜底传年份（表单 initialValue 也是当前年），iOS 只读 /kpis 不创建，当前库中 29 条 KPI 全为 2026 年且现在仍是 2026 年——现实触发面仅剩 2027 年起 Excel 导入年份列为空或第三方直调 API，属于未来生效的隐患而非现行缺陷。

### #42 Dashboard 季度/全年切换会重复请求与 viewMode 无关的 /projects/stale 和 AI 个人摘要
- **级别**: low(验证后由 medium 调整) | **维度**: frontend-perf | **分类**: 重复请求/API 触发
- **位置**: `frontend/src/pages/DashboardPage.js:37`
- **详情**: DashboardPage.js:37-41 `useEffect(() => { fetchDashboard(); fetchStaleProjects(); fetchAiDigest(); }, [viewMode])` 把三个请求都挂在 viewMode 依赖上,但 fetchStaleProjects(/projects/stale?days=7)和 fetchAiDigest(/ai/personal-digest)的参数与结果都不含 viewMode。用户每点一次「季度/全年」Segmented,除必要的 /dashboard 外还会重发这两个请求,AI 提醒卡片同时进入 loading 闪烁。fetchAiDigest 后端有当日缓存(aiPersonalDigestService.js getCached)所以不贵,但仍是纯浪费的网络往返 + UI 闪动,且计入全局 1000/15min 限流额度。
- **证据**: DashboardPage.js:37-41 依赖数组 [viewMode] 包含三个 fetch;fetchStaleProjects(line 60-65)与 fetchAiDigest(line 67-77)均不读取 viewMode。
- **影响**: 每次视图切换多 2 个无效请求 + AI 卡片 loading 闪烁;限流额度浪费。
- **修复建议**: 拆成两个 effect:fetchDashboard 依赖 [viewMode];fetchStaleProjects/fetchAiDigest 依赖 [](仅挂载时执行)。
- **验证结论**(confirmed): 核心事实全部属实：DashboardPage.js:37-41 确将 fetchDashboard/fetchStaleProjects/fetchAiDigest 三个请求挂在 [viewMode] 上，后两者（lines 60-77）不读 viewMode；aiService.js:44-47 的 fetchPersonalDigest 无前端缓存，每次真实发网络请求；Segmented（lines 290/479）切换即重发；backend/src/app.js:64-68 确为 1000/15min 全局限流；v1.22.4~1.22.6 changelog 均为项目季度/KPI/GMV 修复，与此无关，当前生产代码仍含该问题。但报告的「AI 提醒卡片进入 loading 闪烁」被夸大：aiDigestLoading 仅驱动「刷新」小按钮的 spinner（line 262），卡片主体在重取期间保留旧内容不卸载，无骨架/闪烁。实际影响仅为每次手动切换季度/全年多发 2 个轻量 GET（AI 摘要后端有当日缓存，stale 查询很便宜），且该切换是低频操作，对 1000/15min 限流额度影响可忽略。属真实但影响很小的效率清理项，medium 虚高，调为 low。

### #43 homebrew.mxcl.cloudflared 僵尸服务每 ~10 秒崩溃重启一次，已刷出 25 万行/20.7MB 日志且仍在增长
- **级别**: low(验证后由 medium 调整) | **维度**: ops-health | **分类**: infra
- **位置**: `/Users/leo/Library/LaunchAgents/homebrew.mxcl.cloudflared.plist:22`
- **详情**: 机器上有两个 cloudflared LaunchAgent：com.cloudflare.cloudflared（真正的隧道，PID 14435，`cloudflared tunnel --protocol http2 run growth-system`，自 6/26 运行）和 homebrew.mxcl.cloudflared（ProgramArguments 只有裸二进制、无子命令）。后者启动即打印 `use cloudflared tunnel run ...` 退出码 1，KeepAlive.SuccessfulExit=false 使 launchd 无限重启。/opt/homebrew/var/log/cloudflared.log 已积累 253,345 行完全相同的内容、20.7MB，实测 100 秒内又增长 820 字节（≈每 10 秒一次重启）。按行数估算该循环已持续约一个月。
- **证据**: launchctl list | grep cloudflared: `- 1 homebrew.mxcl.cloudflared` + `14435 0 com.cloudflare.cloudflared`；wc -l /opt/homebrew/var/log/cloudflared.log = 253345，sort -u 只有 1 种行；stat 两次: 20774290 bytes @08:12:08 → 20775110 bytes @08:13:48。
- **影响**: 持续的进程 fork 开销和无上限日志增长；更危险的是未来若有人 `brew services` 里“修好”它（补上配置），会出现两个进程争抢同一 tunnel ID 86fc5b44 的混乱局面。
- **修复建议**: launchctl bootout gui/$(id -u)/homebrew.mxcl.cloudflared && brew services stop cloudflared（或删除该 plist），并清理 /opt/homebrew/var/log/cloudflared.log。保留 com.cloudflare.cloudflared 即可。
- **验证结论**(confirmed): 全部证据实测属实：plist 第 22 行确为裸二进制无子命令，KeepAlive.SuccessfulExit=false；launchctl 显示 homebrew.mxcl.cloudflared 上次退出码 1 且无 PID，真隧道 com.cloudflare.cloudflared (PID 14435) 独立健康运行；日志现已 253,409 行/20.78MB、sort -u 仅 1 种行，35 秒实测增长 328 字节（≈每 8.7 秒重启一次，吻合 launchd 默认 10s throttle）。v1.22.4~v1.22.6 changelog 全是应用层修复，与此机器级 launchd 配置无关，未修过。唯一小瑕疵：真隧道启动时间是 6/8 而非报告所称 6/26，不影响结论。但影响面很小：真隧道与 58931 端口（HTTP 200）完全不受影响，CPU 开销可忽略，日志仅约 20MB/月（~240MB/年），纯属运维卫生问题且修法安全简单，medium 偏高，建议降为 low。

### #44 LLM 流式调用建立连接后无 chunk 级空闲超时：上游 SSE 中途停滞时请求无限挂起
- **级别**: low | **维度**: perf-backend | **分类**: 稳定性-超时
- **位置**: `backend/src/ai/services/aiLLMProvider.js:264`
- **详情**: callStream 用 axios `timeout: 60000` + `responseType: 'stream'`（L259-266），但 axios 的 timeout 只覆盖到响应头到达；一旦开始流式传输，L269-300 的 Promise 只监听 data/end/error，没有任何 chunk 间隔计时器或总时长上限。若 DeepSeek 上游在推理中途停止发包但不断开 TCP，`end`/`error` 永不触发，/api/ai/chat-stream 的 HTTP 请求会一直挂着（直到 Cloudflare 边缘或客户端放弃），并持续占用 aiStreamLimiter 10 次/min 配额中的一个长连接。非流式 call 的 30s timeout（L137）没有此问题。
- **证据**: L264 `timeout: 60000, // 流式调用 timeout 更长` + `responseType: 'stream'`；L269-300 Promise 内无 setTimeout/inactivity 计时，无 AbortController。
- **影响**: 上游偶发停滞时用户端 AI 对话永久转圈；多个挂起流占满流式限流额度。
- **修复建议**: 在 stream.on('data') 里重置一个 30-60s 的空闲定时器，超时即 `response.data.destroy()` 并 reject；或对整次流设 5 分钟硬上限（AbortController + signal 传入 axios）。
- **验证结论**(confirmed): 证据属实且未被修复。aiLLMProvider.js L264 确为 timeout:60000 + responseType:'stream'，L269-300 的 Promise 仅监听 data/end/error，无空闲计时器或 AbortController。核对了实际安装的 axios 1.16.0 源码：stream 响应在收到响应头时即 settle 并置 isDone=true（http.js L520-521, L968-969），此后 socket timeout 回调 `if (isDone) return;`（L1117-1120）为空操作——即 60s timeout 只覆盖到响应头，流中途停滞（上游停发包但 TCP 保活）时 end/error 永不触发，请求无限挂起。调用方 streamChat（aiController.js L394）无超时包装、无 req/res close 清理，服务端 app.listen 用 Node 默认 timeout（server.timeout=0），无任何兜底。changelog 显示 v1.22.4-1.22.6 只修 GMV 聚合/KPI 去重/项目季度过滤，与此无关。唯一小瑕疵：aiStreamLimiter 是 express-rate-limit 固定窗口计数器（10次/分），挂起的请求只在其窗口内计一次，并不会"持续占用配额"——该影响被略微夸大，但报告的严重度已是 low，与实际影响（每次事故泄漏一个上游 socket + 挂起的 promise/闭包，罕见且有界）相称，维持 low。

### #45 SPA 回退路由每个请求同步 fs.existsSync 检查 index.html
- **级别**: low | **维度**: perf-backend | **分类**: 性能-同步IO
- **位置**: `backend/src/app.js:212`
- **详情**: `app.get('/')`（L197）和通配回退 `app.get('*')`（L212）在每次命中时执行 `require('fs').existsSync(indexPath)` —— 同步 stat 系统调用发生在事件循环上，且 index.html 构建后路径恒定，存在性在进程生命周期内不变。每次前端路由直达/刷新（index.html 为 no-cache 必回源）都付出一次同步 IO + 一次 require 缓存查找。单次微秒级，属小开销，但它在除 /api、静态命中外的所有 GET 热路径上。
- **证据**: L197 与 L212 `if (require('fs').existsSync(indexPath)) {`，两处均在请求处理函数内部逐请求执行。
- **影响**: 轻微：每个 SPA 页面请求一次同步系统调用；仅在高并发刷新时可测。
- **修复建议**: 启动时检测一次并缓存布尔值（构建产物变更由部署流程重启保证），或直接 res.sendFile 并在 err 回调里返回 404。
- **验证结论**(confirmed): 属实且未修:backend/src/app.js L197/L212 确有逐请求 require('fs').existsSync(indexPath),frontend/build/index.html 存在故结果进程内恒真;v1.22.4~1.22.6 changelog 均为 GMV/KPI/项目季度修复,与此无关。但两处削弱:(1) L195 的 app.get('/') 基本是死代码——L183 express.static 默认 index:'index.html' 会先行服务 '/'(L186 的 setHeaders 正为此设 no-cache),该站点实际不执行;(2) 实测 SPA 回退全程 ~2-3ms,sendFile 本身还要再做一次 stat+读文件,这次热缓存同步 stat 占比 <1%,且 /api 热路径在检查前已被排除,本机为低流量内网工具。发现机制真实、修法合理,维持 low 恰当,不宜再高。

### #46 AI 上下文热路径中 moment 对象重复构造：safeMoment 对同一字段连续构造两次（含正则替换）
- **级别**: low | **维度**: perf-backend | **分类**: 性能-热路径
- **位置**: `backend/src/ai/services/aiContextService.js:243`
- **详情**: computeDerivedSignals 对每个项目执行 `p.updated_at && safeMoment(p.updated_at)?.isValid() ? safeMoment(p.updated_at) : null`（L243）和 `p.due_date && safeMoment(p.due_date)?.isValid() ? safeMoment(p.due_date) : null`（L247），safeMoment 内含 String.replace 正则 + moment 解析（L236-238），即每项目 4 次 moment 构造中有 2 次纯浪费；该函数在每次 /api/ai/panel、/analyze、/chat、/badge-summary 请求都会跑。dashboardController 亦有同类小问题：一次 getDashboard 构造 moment() 6 次（L159/L201/L202/L232/L233/L289），today/weekEnd 等可一次算完复用。当前项目仅 25 个，单请求浪费在亚毫秒级，属规范性改进而非瓶颈。
- **证据**: aiContextService.js L243 `const lastUpdate = p.updated_at && safeMoment(p.updated_at)?.isValid() ? safeMoment(p.updated_at) : null;` 同表达式两次调用 safeMoment；L247 同模式；dashboardController.js L159/L201-202/L232-233/L289 六处独立 moment() 构造。
- **影响**: 当前数据量下可忽略；项目数上百后 AI 面板每次多做数百次正则+日期解析。
- **修复建议**: safeMoment 结果存临时变量复用：`const m = safeMoment(p.updated_at); const lastUpdate = m && m.isValid() ? m : null;`；dashboardController 在函数开头一次性算好 today/weekEnd/staleDate 复用。
- **验证结论**(confirmed): 证据完全属实：aiContextService.js L243/L247 逐字匹配，同一字段连续调用 safeMoment 两次（含正则 replace + moment 解析，L236-238）；且 safeMoment 内部已对 invalid 返回 null，外层 ?.isValid() 判断本身也是冗余，safeMoment 闭包还在 forEach 内每项目重建。该路径无任何缓存（aiContextService/aiOrchestrator 均无 cache），assembleContext 在 panel/analyze/chat/badge-summary 每次请求都执行 computeDerivedSignals。dashboardController.js getDashboard（L23-346）内 L159/L201/L202/L232/L233/L289 六处独立 moment() 构造亦属实。changelog 显示 v1.22.4~v1.22.6 修的是 GMV 聚合/KPI 去重/项目季度过滤，与此无关，未修过。只读 SELECT 确认 projects 表恰好 25 条，单请求约 50 次多余 moment 构造，亚毫秒级——报告者自评准确。这是真实的冗余计算而非纯风格偏好，但影响可忽略，low 定级恰当。

### #47 kpis.owner_user_id 列存在于生产库(含 REFERENCES users)但 Kpi 模型未定义该字段,29 行全 NULL
- **级别**: low | **维度**: data-relations | **分类**: 模型与库 schema 漂移
- **位置**: `backend/src/models/index.js:56`
- **详情**: 生产库 kpis 建表语句末尾有 `owner_user_id INTEGER REFERENCES users(id)`,但 models/index.js 的 Kpi 定义(line 56-72)没有 owner_user_id 字段,migrations/migrations.js 中也无 kpis 加列记录(grep 'kpis' 无命中,owner_user_id 只出现在 projects 的加列列表 line 50)。该列来路不明(疑历史手工 DDL),Sequelize 永远不会读写它。
- **证据**: 实查:.schema kpis → `owner_user_id INTEGER REFERENCES users(id)`;SELECT COUNT(*), SUM(owner_user_id IS NOT NULL) FROM kpis → 29 / 0。
- **影响**: 无当前功能影响,但属于 schema 漂移:未来若有人以为 KPI 支持负责人字段会静默失效;也说明存在绕过迁移体系的手工改库先例。
- **修复建议**: 要么在模型补上该字段并启用,要么记录为废弃列;将手工 DDL 纳入 migrations 管理。
- **验证结论**(confirmed): 全部证据实查属实：生产库 .schema kpis 确有 `owner_user_id INTEGER REFERENCES users(id)`；models/index.js 56-72 的 Kpi 定义无此字段（行号准确）；migrations.js 中 owner_user_id(line 50) 属于 projects 表的 projectCols 加列列表，kpis 无任何加列记录；只读查询 SELECT COUNT(*), SUM(owner_user_id IS NOT NULL) FROM kpis 返回 29|0。且 scopeWhere.js:53 与 aiContextService.js 的注释明确写着「kpi 无 owner 列，仅按 dept_id 过滤」，证明应用层完全不知道/不使用该列——该列确系模型与迁移之外的孤儿列（疑历史手工 DDL），新装环境不会创建它，存在生产与全新部署的 schema 漂移。changelog 至 v1.22.6（GMV 汇总修复）与此无关，未修复。当前无功能影响，low 严重度恰当。

### #48 多处逻辑外键无 association 也无 onDelete,完整性全靠应用层(当前孤儿扫描为 0,但无防护)
- **级别**: low | **维度**: data-relations | **分类**: 关联完整性
- **位置**: `backend/src/models/index.js:45`
- **详情**: 无关联定义、无 references 的逻辑外键包括:users.cps_channel_id→cps_channels(line 45)、ReportAsset.project_id→projects(line 220,注释自称按 project.id 关联但未建 association)、Project.action_owner_user_id/decision_owner_user_id/closed_by(line 96-101)、MonthlyTask/Achievement 的 creator_id/updater_id、CpsDailyMetricSnapshot.metric_id 在 CPS 重导入硬删后指向已不存在的 metric(设计上是留痕可接受)。全部表均无 ON DELETE 行为,SQLite 侧也未见外键强制。
- **证据**: 实测孤儿扫描当前全部为 0:projects.dept_id→departments 0;users.dept_id 0;users.cps_channel_id 0;report_assets.report_id/project_id 0;monthly_tasks.project_id 硬孤儿 0;refresh_tokens.user_id 0;cps/aso 明细表 channel/product/keyword 孤儿 0;ai_user_digest_items.digest_id 0。唯一的悬挂是软删级联问题(已单列)。
- **影响**: 现状干净,但因部门/渠道/产品均为软删(status 标记)且用户删除=禁用,硬孤儿难以出现是「碰巧的设计对齐」而非约束保证;任何一处改成硬删即会产生孤儿。
- **修复建议**: 为主要逻辑外键补 Sequelize association(至少便于 include 与文档化),关键链路加应用层删除前检查(departmentController 已有 User.count 先例)。
- **验证结论**(confirmed): 核心事实属实：index.js 中 users.cps_channel_id(line 45)、ReportAsset.project_id(line 220)、Project.action_owner_user_id/decision_owner_user_id/closed_by(line 96-101)、MonthlyTask/Achievement 的 creator_id/updater_id 均无 references、无 association，实际 SQLite DDL 中这些列也无 FK 约束；只读 SELECT 实测这些列孤儿全为 0，与报告证据一致；cps_snapshots.metric_id 实测 117 条悬挂（与报告"重导入硬删留痕"自述吻合）；v1.22.4~1.22.6 changelog 只修了季度过滤/KPI 去重/GMV 聚合，未修此项。两处小瑕疵不影响结论：(1) CpsDailyMetricSnapshot.metric_id 其实有 association(line 708-709)，只是无 FK；(2) "SQLite 侧未见外键强制"说法过宽——Sequelize 每连接执行 PRAGMA FOREIGN_KEYS=ON，且 users.dept_id、monthly_tasks/achievements.project_id 有 DDL FK，report_assets.report_id 甚至有 ON DELETE CASCADE，但报告所列各列确实均无 DDL FK。实际暴露面比报告还小：CPS 渠道根本没有删除接口，users/projects 均软删，正常 API 流程造不出孤儿。low 定级恰当。

### #49 「今日变化」部门过滤会吞掉删除类审计记录（软删后查不到 dept_id）
- **级别**: low | **维度**: correctness | **分类**: 过滤逻辑缺陷
- **位置**: `backend/src/controllers/dashboardController.js:265`
- **详情**: getDashboard/getTodayChanges 对 dept 用户按 record_id 反查各业务表拿 dept_id 再过滤（line 258-265）。Kpi/Project 等模型 paranoid:true，被删记录 findAll 查不到 → deptMap 无该 key → `deptMap[...] === scopeDeptId` 为 false → action='delete' 的审计记录（以及先改后删的记录）对部门用户全部隐身；admin 无过滤则可见，两种角色看到的「今日变化」数量不一致。
- **证据**: backend/src/controllers/dashboardController.js:258-265 `modelMap[table].findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id','dept_id'] })`（paranoid 默认排除 deleted_at 非空行）→ :265 `filteredTodayChanges = todayChanges.filter(c => deptMap[...] === scopeDeptId)`。DB 中 kpis 已有 3 条软删行（id 3/11/15）可复现。
- **影响**: 部门经理当天删除 KPI/项目后，其「今日变化」看不到这条删除记录，变更审计对齐失败
- **修复建议**: 反查时加 paranoid:false（只取 id/dept_id 不泄露内容），或在 audit_logs 里冗余存 dept_id
- **验证结论**(confirmed): Evidence verified line-by-line: dashboardController.js:258-265 (and the identical pattern at :374-384 in getTodayChanges) reverse-looks-up dept_id on paranoid:true models (Kpi/Project/Performance/MonthlyTask/Achievement, models/index.js:70/108/137/165/194) without paranoid:false. Deletes use .destroy() (soft delete), so the deptMap key is absent for deleted rows and the filter `deptMap[...] === scopeDeptId` (undefined === deptId) silently drops delete-action and updated-then-deleted-same-day audit records for dept-scoped users, while admins see them. DB confirms reproducibility: kpis rows 3/11/15 and projects 13/17/18/19/20 are soft-deleted with matching delete audit_logs (46 total delete actions). Changelog v1.22.4-1.22.6 fixes are unrelated (GMV rollup, KPI dedup, project quarter), and current code contains no fix. Severity low is correct: the defect only under-shows entries in the informational today-changes widget on the day of deletion; no data leak or metric corruption.

### #50 项目列表 severe_warning 用「当前季度时间进度」评判其他季度的项目
- **级别**: low | **维度**: correctness | **分类**: 计算口径错误
- **位置**: `backend/src/controllers/projectController.js:107`
- **详情**: getProjects 只算一次当前季度的 quarterTimeProgress（line 107），然后对结果集中所有项目（包括通过 ?quarter=Q4 查询的未来季度项目、或往季项目）统一用它判 severe_warning/progress_status。Q3 末（时间进度≈95%）查看 Q4 项目时，progress_pct=0 的正常未启动项目全部被标记 behind/严重预警。
- **证据**: backend/src/controllers/projectController.js:104-113：`const currentQuarterForTP = monthForTP <= 3 ? 'Q1' : ...; const quarterTimeProgress = getQuarterTimeProgress(currentQuarterForTP, ...)` 后 `projects.map(p => { const progressStatus = getProgressStatus(data.progress_pct, quarterTimeProgress); ... })`，未使用 p.quarter/p.year。DB 中已存在 Q4 2026 项目数据的前置条件（kpis Q4 行已建，projects 支持 quarter 过滤查询）。
- **影响**: 跨季度查看项目列表时预警标记大面积误报，「严重预警」失去参考价值
- **修复建议**: 按每个项目自身的 (quarter, year) 调用 getQuarterTimeProgress 计算个体时间进度
- **验证结论**(confirmed): 证据属实：projectController.js:104-107 只按当前季度/当前年计算一次 quarterTimeProgress，line 112 对结果集所有项目统一套用，未使用 p.quarter/p.year；line 73 确认支持 ?quarter= 跨季度查询。changelog.json 无相关修复记录，生产文件仍含此逻辑（未在 v1.22.4~v1.22.6 修过）。生产库实查：Q2 2026 有 24 个项目（21 个未完成，均值 57.5%），今天是 Q3 初（时间进度≈2%），用户切到 Q2 视图时本应 behind 的未完项目全部误显 ahead/on_track（预警被抑制）；季度末查看下季项目则会出现报告所述的假 severe_warning。utils/timeProgress.js 的 getQuarterTimeProgress 本身支持按 (quarter, year) 计算，建议修法可行。影响仅限列表展示标志（默认视图为当前季度时结果正确，无下游任务消费 severe_warning），low 严重度恰当。

### #51 html-to-image 成为死依赖:前端源码零引用(PNG 导出已迁移至后端 puppeteer),仍留在 dependencies 拖慢部署 npm install
- **级别**: low | **维度**: frontend-perf | **分类**: 依赖清理
- **位置**: `frontend/package.json:12`
- **详情**: frontend/package.json:12 声明 "html-to-image": "^1.11.11",但 grep 整个 frontend/src 无任何 import(包括动态 import)。周报 PNG 导出现走后端 GET /api/weekly-reports/:id/png(WeeklyReportPage.js:263)由 reportScreenshotService.js 用 puppeteer 常驻浏览器实例渲染,前端截图路径已废弃。因未被 import,Vite 不会打包它(对 bundle 无影响),但部署流程按 memory 记录每次都要 npm install,死依赖增加安装时间与审计面。原任务关心的『2000+行页面全量前端截图性能』问题实际已不存在——后端渲染专用模板,且浏览器实例复用(reportScreenshotService.js:15-36),这是正确做法。
- **证据**: grep -rn 'html-to-image|toPng|toJpeg|html2canvas' frontend/src → 0 结果,仅 package.json:12 命中;WeeklyReportPage.js:263 改为 fetch 后端 /png 接口。
- **影响**: 无运行时影响;仅部署 npm install 时间与供应链面。
- **修复建议**: 下次发版时从 frontend/package.json 移除 html-to-image 并更新 lockfile。
- **验证结论**(confirmed): frontend/package.json:12 (v1.22.6, latest) still declares html-to-image ^1.11.11, yet repo-wide grep (excluding node_modules) finds zero source references — only package.json, the lockfile, and stale README mentions. PNG export is confirmed migrated to backend: WeeklyReportPage.js handleExportPng (~line 263) fetches GET /api/weekly-reports/:id/png, rendered by backend/src/services/reportScreenshotService.js using puppeteer with a reused browser instance (getBrowser, lines 9–37). Not fixed in v1.22.4–1.22.6. It is a genuine dead dependency: no bundle impact (Vite ignores un-imported deps), but it adds npm install time on every deploy (deploy workflow runs npm install) and audit surface, so it is not a zero-impact style nit. Severity low is accurate.

### #52 git reset --hard origin/main 会静默清掉生产机上未提交的本地改动
- **级别**: low | **维度**: ops-health | **分类**: deploy
- **位置**: `.github/workflows/auto-deploy.yml:73`
- **详情**: 本机既是生产机也是日常开发机（backups 目录里大量非整点 predeploy 快照证明经常本机直接部署/改动）。每次 push main，runner 在同一工作区执行 `git reset --hard origin/main`，任何未提交的本地 hotfix/调试改动直接丢失且无提示。.env、*.sqlite、backend/backups/ 均在 .gitignore 中不受影响（已核对），风险面限于被 git 跟踪的源码文件。工作流注释已声明此为设计取舍。
- **证据**: auto-deploy.yml:73 `git reset --hard origin/main`；.gitignore 实测包含 .env / *.sqlite / *.sqlite-shm / *.sqlite-wal / backend/backups/。
- **影响**: 本机改了源码没 commit 时，别处一 push 即丢代码；不损数据但可能丢半天工作量。
- **修复建议**: reset 前加一步 `git stash push -m "pre-deploy $(date)"`（有改动才 stash），既保持工作区干净又留找回余地。
- **验证结论**(confirmed): 证据完全属实：auto-deploy.yml 第 73 行确为 `git reset --hard origin/main`（回滚路径 147-148 行还有第二处），.gitignore 确实覆盖 .env/*.sqlite/*.sqlite-shm/*.sqlite-wal/backend/backups/，风险面界定准确。未在 v1.22.4~v1.22.6 修复——workflow 自 28ccdb9 起未再改动，reflog 显示 22 次 reset，最近一次 2026-06-29，机制仍在线运行。反驳尝试均不成立：(1) 工作流注释虽声明设计取舍，但只论证了 DB 安全，把本地改动一律称作「临时改动」，未覆盖未提交 hotfix 丢失场景；(2)「无实际暴露」不成立——当前工作区就有 2 个未提交的被跟踪文件改动（package-lock.json 1.22.4→1.22.6），下次 push 即被静默清掉，且 stash@{0}（2026-05-30 WIP on main）证明用户确实在此工作区直接开发；未 add 的改动被 reset --hard 后不可恢复，「静默丢失」表述准确。缓解因素（push 通常源自本机、用户已有手动 stash 习惯、22 次 reset 无已知损失事故）已由 low 严重度恰当反映，不虚高不虚低。

### #53 node-cron 定时任务纯进程内、无错过补偿：部署/宕机跨过触发点则当期任务静默跳过
- **级别**: low | **维度**: ops-health | **分类**: monitoring
- **位置**: `backend/src/services/cpsCronService.js:7`
- **详情**: 仅有两个业务定时器：cpsCronService.js:7 每日 09:00 CPS 预警检测、cronService.js:13 每周五 18:00 自动生成周报。node-cron 无持久化/catch-up：若 pm2 进程恰在触发时刻处于 delete→start 间隙（部署高峰常在工作时段）或宕机，该次任务直接不执行，也没有『上次成功运行时间』的记录或告警。周报周五 18:00 一周仅一次机会，跳过影响最直观。
- **证据**: cpsCronService.js:7 `cron.schedule('0 9 * * *', ...)`；cronService.js:13 `cron.schedule('0 18 * * 5', ...)`；grep 全 backend/src 无任何 last-run 持久化或启动时补跑逻辑；部署流程 auto-deploy.yml:117 是 pm2 delete + start（有窗口期）。
- **影响**: 低频但静默：某周五 18:00 前后部署一次，当周周报不生成且无人知晓。
- **修复建议**: 启动时检查『本周期是否已执行』（落一张 cron_runs 表或复用现有表的最新记录时间），缺则补跑。
- **验证结论**(confirmed): 证据全部属实：cpsCronService.js:7 与 cronService.js:13 的 cron 表达式、行号一字不差；全 backend/src 无任何 last-run 持久化或启动补跑逻辑；auto-deploy.yml 确为 pm2 delete+start（存在数秒窗口）；v1.22.4~v1.22.6 changelog 均为无关修复，未修过此问题。反驳点仅能削弱影响而非推翻结论：(1) 部署窗口仅数秒，恰好撞上触发点概率极低；(2) 两个任务都有手动兜底——CPS 预警有 POST /cps/alerts/check（支持任意 date 参数，UI 已接入），周报可从界面手动生成，错过可人工补救；(3) 影响是漏一次通知/草稿，非数据损坏。但『跳过是静默的、无任何记录或告警』这一核心事实成立，且生产机是 Mac，休眠错过触发点的风险比部署窗口更现实。severity=low 与实际影响相称，维持不变。

### #54 备份保留策略只删 .sqlite，遗留孤儿 -shm/-wal 文件；验证临时文件未清干净
- **级别**: low | **维度**: ops-health | **分类**: backup
- **位置**: `backend/backup.sh:79`
- **详情**: 清理用 `find -name "growth_system_daily_*.sqlite" -delete`，不匹配 -shm/-wal 后缀，backups/ 里留有 4-5 月的 12+ 对孤儿 growth_system_daily_*.sqlite-shm/-wal（主文件早被清）。另外验证步骤 :67 只 `rm -f ${TEMP_RESTORE}`，sqlite3 打开验证库时生成的 _verify_restore.sqlite-shm/-wal 留在目录里（实测存在，mtime 今天 02:00）。纯目录卫生问题，不影响备份可用性。
- **证据**: ls backend/backups/: `growth_system_daily_20260426_0200.sqlite-shm`(无主文件) 等 12+ 对；`_verify_restore.sqlite-shm` 32768B mtime Jul 3 02:00、`_verify_restore.sqlite-wal` 0B。backup.sh:79 find 模式、:67 rm -f 单文件。
- **影响**: 目录噪音、盘点备份时易混淆；无数据风险。
- **修复建议**: 清理 pattern 改为 `growth_system_daily_*.sqlite*`；:67 改 `rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"`。
- **验证结论**(confirmed): 证据全部属实且行号精确。backup.sh:79 的 find 模式 `growth_system_daily_*.sqlite` 确实不匹配 -shm/-wal 后缀(:83 weekly、:87 manual 同病)；实测 backups/ 目录有 17 个孤儿 daily *.sqlite-shm(主文件已被清理，比报告的 12+ 还多)，对应 -wal 均为 0 字节。:67 `rm -f "${TEMP_RESTORE}"` 确实只删主文件，_verify_restore.sqlite-shm(32768B, mtime Jul 3 02:00，昨夜 cron 刚重新生成)与 -wal(0B)均在。changelog 中 v1.22.x 仅有 .gitignore 排除 backend/backups/ 的规则，未修脚本本身。缓解因素：所有孤儿 -wal 为 0 字节无数据污染风险，_verify 对每晚原地覆盖不累积，5月14日后未再新增孤儿，备份本体验证与轮转正常——纯目录卫生问题，low 定级恰当。

### #55 SQLITE_READONLY 应急提示教人用 NODE_ENV=development 启动生产进程，与 start-prod.sh 规程冲突
- **级别**: low | **维度**: ops-health | **分类**: deploy
- **位置**: `backend/src/app.js:344`
- **详情**: app.js 检测到数据库只读时打印的运维指引是 `pm2 delete growth-system && cd backend && DB_DIALECT=sqlite NODE_ENV=development pm2 start src/app.js --name growth-system`（:344 与 :353 两处）。以 development 启动生产会打开 Sequelize 全量 SQL 日志（out.log 里实测残留约 1800 行 `Executing (default): SELECT...` 即历史照做的痕迹）并改变 isProduction 相关分支。现行正确规程是仓库根目录 start-prod.sh（默认 NODE_ENV=production、pm2 delete+start、显式导出 AI 环境变量），错误提示文案未同步更新，深夜救火时极易照抄旧命令。
- **证据**: app.js:344 `NODE_ENV=development pm2 start src/app.js`；start-prod.sh:20 `export NODE_ENV=${NODE_ENV:-production}`、:70-72 pm2 delete+start+save；~/.pm2/logs/growth-system-out.log 高频行统计含 518x/468x/358x `Executing (default): SELECT ...`。
- **影响**: 按屏幕提示操作会让生产进程跑在 development 模式：日志噪音暴增、行为分支偏离生产配置。
- **修复建议**: 两处错误文案改为『运行仓库根目录 ./start-prod.sh』。
- **验证结论**(confirmed): 证据全部属实：backend/src/app.js:344 与 :353 确实在 SQLITE_READONLY 致命错误分支中打印 `NODE_ENV=development pm2 start` 作为解决方法（随后 process.exit(1)，正是运维照抄的场景）。行为影响真实存在：backend/config/database.js:16 在 development 下开启 Sequelize 全量 SQL 日志；NODE_ENV 还影响 app.js:117 CORS、:240 错误信息泄露、:290 isProduction 分支；且该命令绕过 start-prod.sh 的 JWT_SECRET 强度校验(:27)、PORT=58931 默认(:24)与 AI 环境变量导出(:66-69)。~/.pm2/logs/growth-system-out.log 实测含 2746 行 `Executing (default):`（位于日志 191-3032 行），证明历史上确实发生过 development 模式启动。changelog 显示 v1.22.4~v1.22.6 仅修 GMV/KPI/项目季度问题，此文案未修，当前文件仍含旧命令。当前进程 NODE_ENV=production、日志尾部无 SQL 行，属潜伏陷阱而非现行事故，low 严重度恰当。

### #56 refresh_tokens 只增不删:4990 行中 4452 行(89%)已过期,代码里没有任何清理路径
- **级别**: low | **维度**: live-latency | **分类**: 数据卫生/无界增长
- **位置**: `backend/src/services/refreshTokenService.js:46`
- **详情**: generateRefreshToken 每次登录/轮换都 RefreshToken.create 新行(line 46-55、~95),过期/轮换只 update revoked=true,全仓库 grep 无 RefreshToken.destroy、无定时清理任务。14 个用户已累积 4990 行,其中 4452 行 expires_at 已过期(实测 SELECT)。token 查询走 unique 自动索引所以当前无性能影响,但表将以约 70 行/天无界增长。
- **证据**: SELECT COUNT(*) FROM refresh_tokens → 4990;WHERE expires_at < datetime('now') → 4452;grep -rn 'RefreshToken.destroy' backend/src → 0 命中,仅 refreshTokenService.js:106 的 update({revoked:true})
- **影响**: 长期无界增长,数据库和备份体积缓慢膨胀;无立即性能风险
- **修复建议**: 在现有 cron(cronService.js)里加每日一次 RefreshToken.destroy({ where: { expires_at: { [Op.lt]: new Date() } } })
- **验证结论**(confirmed): 全部证据实查属实且未被修复。refreshTokenService.js line 48/92 两处 RefreshToken.create（登录+轮换），过期/轮换/revokeAll（line 66/85/106）均只 update revoked=true；grep 全 backend/src 无 RefreshToken.destroy，cronService.js 与 cpsCronService.js 均无 refresh 相关清理，SQLite 也无 trigger。只读实查：COUNT=4990（与报告完全一致），expires_at 过期 4453（报告 4452，时间推移+1，吻合）；users 表 14 人吻合。数据跨度 2026-05-06~07-02 约 58 天，实际增速约 86 行/天，比报告的 70 行/天还略快。v1.22.4~1.22.6 changelog 均为 GMV/KPI/项目季度修复，与 token 无关，未修。token 列 unique 自动索引（sqlite_autoindex_refresh_tokens_1）存在，当前查询走索引、整库仅约 10MB，故无现时延迟影响——报告对影响的定性也准确，severity low 恰当。

### #57 全部 25 个主要 GET 接口实测中位延迟 2~37ms,无一超过 300ms,无慢接口
- **级别**: low | **维度**: live-latency | **分类**: 性能实测基线(本维度主结论)
- **位置**: `backend/src/routes/index.js:45`
- **详情**: 以现签 admin JWT 对 localhost:58931 串行实测(每接口 3 次取中位,间隔 0.4-0.5s,总请求 <80,远低于限流)。中位耗时(ms)/响应体(B): changelog 2.3/42496 · dashboard?quarter 17.5/2293 · dashboard?year 15.6/2810 · kpis?year=2026 5.6/9375 · projects 8.5/24216 · cps/forecast 14.3/7647 · cps/dashboard 15.6/10397 · weekly-reports 11.6/2542 · users 6.0/5241 · departments 7.9/486 · search?q=GMV 14.4/2623 · me/daily-reminders 13.1/692 · dashboard/week-summary 9.7/147 · aso/dashboard 37.0/47479(gzip 5619) · audit-logs 9.5/16824 · monthly-tasks 9.4/27109 · performances 6.2/45 · achievements 8.6/5417 · cps/metrics 16.3/17972 · aso/daily-metrics 25.9/14195 · weekly-reports/latest 25.4/20079 · projects/stale 11.1/19812 · today-changes 7.4/45 · top3 11.3/221 · archives 5.7/45。最慢的 /api/aso/dashboard(37ms)源于多段 Promise.all 聚合(asoDashboardService.js getDashboard)+47KB 原始 payload,gzip 后仅 5.6KB,可接受。数据量小(projects 25 行、audit_logs 555 行),业务表缺索引在当前规模下未体现为延迟问题。pm2 0 重启、内存正常。
- **证据**: curl -w '%{time_total}' 三轮实测原始数据见 detail 中位表;全部 status=200;X-RateLimit-Remaining 全程 >940
- **影响**: 无:接口时延维度当前健康,给后续优化提供基线
- **修复建议**: 无需动作;可将本表留作回归基线,重点盯 aso/dashboard 与 weekly-reports/latest 随数据量增长的走势
- **验证结论**(confirmed): 独立复测完全复现:用现签 admin JWT 对 12 个代表性 GET 接口各测 3 轮,中位延迟 2~39ms,全部 200,无一接近 300ms;响应体字节数与报告逐一精确吻合(如 changelog 42496B、aso/dashboard 47479B、projects 24216B),证明同事测的就是本生产系统。行号锚点正确(index.js:45 为路由工厂导出,25 个 GET 路由均在该文件注册);asoDashboardService.getDashboard 确用 Promise.all 多段聚合;DB 实查 projects=25 行、audit_logs=555 行与报告一致;pm2 growth-system 在线 0 重启、内存 139.6MB。changelog 2ms 源于路由内存缓存,并非断章取义。该发现为无需动作的基线记录,low 严重度恰当。

### #58 全局搜索/项目搜索的 LIKE 通配符转义在 SQLite 下无效：含 % 或 _ 的关键词搜不到结果，通配符也未被真正中和
- **级别**: low | **维度**: critic | **分类**: correctness
- **位置**: `backend/src/controllers/searchController.js:70`
- **详情**: searchController.js:70、projectController.js:82、achievementController.js:24 三处用 `replace(/[%_]/g, '\\$&')` 给关键词加反斜杠转义后拼入 Op.like。但 Sequelize 生成的 SQL 是不带 ESCAPE 子句的裸 LIKE（sequelize/lib 全目录 grep 'ESCAPE' 零命中），而 SQLite 的 LIKE 只有显式 `ESCAPE '\'` 时反斜杠才是转义符——否则 `\` 是普通字符、% 和 _ 仍是通配符。结果双重失效：(1) 搜『50%』生成 `LIKE '%50\%%'`，要求数据里出现字面『50\』，正常数据永远不匹配，搜索静默返回空；(2) 通配符根本没被中和，注释宣称的『防止用户输入 % 和 _ 绕过搜索』完全不成立。
- **证据**: 对生产库实测：`SELECT 'match' WHERE '完成率50%' LIKE '%50\%%'` → 无结果；`... LIKE '%50\%%' ESCAPE '\'` → 命中。sequelize 5.x/6.x 的 query-generator 对 Op.like 不输出 ESCAPE（node_modules/sequelize/lib/dialects 下 grep 'ESCAPE' 无命中）。三处相同写法：searchController.js:70、projectController.js:82、achievementController.js:24。
- **影响**: 含百分号/下划线的搜索词（如指标名『完成率50%』、带 _ 的负责人/项目名）在全局搜索、项目列表搜索、成果负责人过滤中静默返回错误结果；声称的通配符防护形同虚设。
- **修复建议**: SQLite 方言下改用 sequelize.where + literal 附加 ESCAPE 子句（如 Op.like 配合 `ESCAPE '\'` 的 literal），或直接去掉无效转义并接受通配符语义，同时修正误导性注释。
- **验证结论**(confirmed): Live reproduction with the project's own sequelize 6.37.8 confirms both claims: (1) generated SQL is bare `LIKE '%50\%%'` with no ESCAPE clause (grep of node_modules/sequelize/lib for 'ESCAPE' = 0 hits), so searching '50%' against a row containing '完成率50%达成' returns 0 rows — silent empty results for any keyword containing % or _; (2) unescaped `_` still matches as a wildcard, so the escaping neutralizes nothing. Read-only sqlite3 tests confirm SQLite treats backslash as a literal without an explicit ESCAPE clause. All three cited locations (searchController.js:70, projectController.js:82, achievementController.js:24) exist verbatim in current source. Changelog v1.22.1–v1.22.6 contains no search/escape fix. Severity 'low' is fair: functional search miss + misleading comment, no data-scope bypass since buildScopeWhere filtering applies independently.

### #59 importExcel 用单字母 substring 匹配路由 sheet：含 'a'/'e' 等字母的英文 sheet 名会被误判成核心指标/季度成果导入
- **级别**: low | **维度**: critic | **分类**: import-robustness
- **位置**: `backend/src/controllers/importController.js:53`
- **详情**: importController.js:53-62 用 `sheetLower.includes(k)` 对关键词数组做子串匹配，且 KPI 分支的关键词含单字母 'a'、项目 'b'、业绩 'c'、月度 'd'、成果 'e'（本意匹配模板的 A/B/C/D/E 表前缀）。由于是任意位置子串匹配且按顺序短路：sheet 名 'Performance' 含 'a' → 先命中 KPI 分支，按核心指标列序（row[1]=季度、row[4]=目标值）解析业绩数据写入 kpis 表；Excel 默认 sheet 名 'Sheet1' 含 'e' → 走季度成果导入；'Data'/'Summary' 含 'a' → 全部当 KPI 导。误导入的行只要第一列恰好是部门名（拓展组/运营组/广告组）就会真实入库，且 importKpis 本身无去重（已知问题），错误数据无提示地混入统计。
- **证据**: importController.js:53 `matchSheet(sheetLower, ['核心指标','a','kpi','指标'])`，:55 `['重点工作','b','项目','project']`，:61 `['成果','e','季度成果','achievement']`；matchSheet 实现（:21-23）为 `keywords.some(k => sheetLower.includes(k.toLowerCase()))` 纯子串包含。验证：'performance'.includes('a')===true 先于业绩分支命中 KPI；'sheet1'.includes('e')===true 命中成果分支。
- **影响**: 运营同事上传含英文命名 sheet（Sheet1/Data/Performance 等）的工作簿时，整表数据被静默错位导入到错误业务表（列序完全错乱），产生脏 KPI/成果记录且导入结果提示为 success。
- **修复建议**: 把单字母关键词改为前缀锚定匹配（如 /^a[-_表]/ 或 sheet 名以 'A' 开头且长度受限），并在识别歧义时归入 skipped 列表要求人工确认；优先用表头关键词匹配、sheet 名匹配只作兜底。
- **验证结论**(confirmed): 证据完全属实且未被修复。importController.js:21-23 的 matchSheet 确为纯子串 includes 匹配；:53-61 五个分支的关键词数组确含单字母 'a'/'b'/'c'/'d'/'e' 且按 if/else 顺序短路。实测逻辑成立：sheet 名 'Performance' 含 'a'，在到达 :57 业绩分支（该分支明确列有 'performance' 关键词，证明作者本意支持英文名路由）之前即被 :53 KPI 分支截获，按核心指标列序错位写入 kpis 表；'Sheet1' 含 'e' 走季度成果导入；'Data'/'Summary' 含 'a' 全部误判为 KPI。matchHeader 只是 OR 补充，无法纠正 sheet 名误命中。v1.22.4~1.22.6 changelog 均未涉及 sheet 路由；v1.22.5 的 KPI 去重仅加在 kpiController.js:73-76（控制器层 findOne），importKpis(:95) 直接 Kpi.create 完全绕过去重——finding 所述"importKpis 无去重"准确。缓解因素（路由需 import.excel 权限+applyDataScope；行仅在 row[0] 精确匹配部门名时入库；结果摘要会显示模块名）确实存在但 finding 已如实声明，只能降低触发概率、不能阻止错误数据无报错入库。严重度 low 恰当：需特权用户+特定 sheet 名+首列恰为部门名才触发，但一旦触发是静默数据污染，keep。

## 主会话人工补验(工作流之外)

### #8 CPS 渠道导入锁 — 确认属实且更严重
`backend/src/routes/index.js:257` 的 /cps/channel-import 在 **multer 之前**的中间件里设置 `req.body.forced_channel_id = req.dataScope?.value`;multer 解析 multipart 时重建 req.body,该锁被抹掉。而 `cpsController.js:277` 为 `req.body.forced_channel_id || (isCpsChannelScope(req) ? req.dataScope.value : null)`——multipart 表单里客户端自带的 forced_channel_id 字段优先级最高,scope 兜底仅在客户端不传时生效。渠道用户(cps_channel_user)可通过表单字段把数据写入任意其他渠道。修复:删除 multer 前的中间件赋值,在 controller 内改为渠道范围下无条件覆盖(忽略客户端字段),source 同理。

### .env 凭证泄漏疑虑 — 已排除(误报)
git 追踪的只有 `.env.example` 与 `backend/.env.example` 两个模板文件,内容为占位说明,无真实凭证。真实 .env 未入库,符合规范。

### DeepSeek 402 余额 — 2026-07-03 复核仍在发生
growth-system-error.log 最新错误仍是「AI 个人提醒润色失败: LLM API 错误 (402) Insufficient Balance」。需要充值,并建议给 402/401 类致命错误接 Telegram 告警。

## 验证驳回的初始发现(4 条,无需处理)
- **生成周报一次跑约 10 个串行独立查询 + ASO/CPS 两块业务汇总互相串行，各自内部才并行** — 
- **DashboardPage 零 memoization:echarts option、KPI 卡片数组每次 render 全量重建,Drawer 开关/动画都会触发图表 setOption** — 
- **cloudflared 隧道边缘连接持续抖动（错误日志 2.6 万行、近两日 316 条），日志无轮转** — 
- **/api/changelog 响应 42.5KB 且全量返回历史 releases,是除 ASO 看板外最大的接口响应** — 
