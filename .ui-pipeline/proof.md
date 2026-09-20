# 本次审计状态：2026-09-20，v1.99.1 基线

**PASS（Web验收）：本次三轮完整矩阵及受影响复验完成。尚未触发部署，iOS全面升级另阶段执行；不得复用下方历史PASS结论。**

用户要求相同完整清单连续检查三轮；Web完成上线后再更新iOS源码，不做真机安装。范围与每轮矩阵见 `.audits/20260920/PLAN.md`。

三轮各含同一完整检查域，R2/R3独立执行12类门禁并全部退出0。最终后端733/733、前端84/84，motion213状态、expanded40状态、supplemental26状态、41视觉状态及专项交互通过；双主题各8328处对比度失败0，键盘8页问题0，8页正式产物性能预算内。ASO排名走势首轮N/A已在后两轮通过真实日期控件补验，最终无补充弹窗跳过。实际XLSX预检仅取消，业务表计数不变，无外发/禁写尝试，无浏览器console error/warning。详见 docs/audit-2026-09-20-web.md 和 .audits/20260920/r2-run.json、r3-run.json。

原端口访问限制已解除：2026-09-20 实测隔离前端3000 HTTP200，后端58941健康检查通过，DB可用，LLM未配置。首批驾驶舱、预测、重点工作1440浅色截图已查看，控制台无error/warning、横向溢出0；原始证据在 `.audits/20260920/r1-baseline/`。这些仅覆盖初始状态，不代替子页签、弹层、双主题和全功能验收。未部署。

以下内容仅保留作历史设计背景，不计入2026-09-20的审计证据。

# growth-system 视觉验证记录（2026-08-18，v1.65.0）

## 结论：PASS（Level 2）

## 契约核对
| 契约项 | 证据 |
|---|---|
| 实际值红实心、无黑色图形 | Bullet / QuarterBars / BulletTable / ForecastGlance 已改；shell.css 无 `background: var(--ink)` 作图形；截图 dash-a / forecast2 |
| 无整块铺色 | AI 提醒条、antd Alert 主题、CPS/成果/用户通知条、预测告警全部白底 + 左 3px |
| 数字带单位、同页同写法 | CPS 全页 fmtMoney/fmtCount；指标表按行单位；顶栏「万元」；数字与「天」留空格 |
| 无「个点」 | grep 为零（仅注释） |
| 无大面积空白 | 主控台重点业务并入部门 GMV；风险/偏差并排；预测速览三量并排；ASO 自动跳最近有数据日；月度/行动项空态写清下一步 |
| 费解符号 | 周节奏条改可点日期格（点选按日看变更） |
| 按钮生效 | 主决策区更新进展→抽屉、查看详情→跳转并展开；情景 Segmented 真实鼠标点击切换生效 |

## 数据/功能缺陷（本轮顺带修掉的既有 bug）
- 预测 `global_growth:null` 被当成 0% → 预测页首屏比主控台乐观 6.6%（后端根因 + 测试锁死）
- 广告组无指标行被判「GMV 落后」（后端 0/0 判 error）
- 周报画布加右栏后被裁切（ResizeObserver）
- 指标表合计把万元与万单混加

## 渲染证据
- 1440：/private/tmp/growth-verify/shots/all-*.png（18 页 fullPage）+ dash-a / week2 / today / forecast2 / cps2 / report2
- 三档宽度横向溢出：scripts/ui-acceptance.js（1440/1280/914 × 18 路由 = 0 溢出）
- 交互：9 条真实点击检查全通过；情景切换/周节奏点日/ASO 自动跳日单独探针通过
- 自动化：backend 228 项测试；API 写链路回归通过（隔离库）

## 接受的偏差
- 检测器「side-tab 3px 左边条」×8：设计方案明确要求（导航选中态、列表选中行、告警块），保留
- antd Progress / Tabs 墨条的 width/left 过渡：组件内部动画，不可改为 transform
- 周报**输出内容**保持前一日版本（用户要求），深蓝页眉与橙色"接近"档不在本轮范围
- 移动端：用户决定不做

## 未做 / 后续
- iOS 端同步（需 Xcode 机器）


---

## 第三轮复审（v1.65.0）：PASS

自动扫描 17 路由（1440）：0 控制台报错、0 横向溢出、0 圆角、0 阴影（inset 3px 左边条属契约允许）、
0 深色图形填充（唯一保留：主控台「时间进度」参考条，石墨=目标线语义）。

本轮修掉的实质缺陷：
- 预测全年判断口径错配（1 季目标比 4 季预测）→ 目标不全的指标不判，MODEL_VERSION v5，测试锁死
- CPS 下季度投影与全年口径不一致 → 统一日模型
- CPS 趋势图柱系列被静默丢弃（未注册 BarChart）
- 今日更新「已更新 N 个」把已删项目算进去
- 季度成果优先级「高」显示成深绿（antd 预设名 error 被主题映成绿）
- 更新说明弹窗 1300 个硬编码灰（暗色主题黑底黑字）

视觉：登录页黑底 → 浅底红锚点；蓝色 logo → 红底 L；甘特/走势/标签全面去黑；动效老层并入三档令牌。
信息架构：/week 页签壳撤掉；5 个死页面删除。

---

## 视觉升级 v2（一至三期）：PASS

- 主控台首屏：主角带成型（30/40px 大数字、双条、8 周走势），右侧利润 + 今天要盯的三件事；截图 v2-home / v2-dark-home。
- 今日更新：统计横带 + 表 L2；本周：决策卡 L2；预测/CPS：主角 L2；其余 L1。
- 字号种类 24 → 6（CSS + JSX + index.css 全部映射，300+ 处）；间距全部落在七档。
- 副驾驶入顶栏胶囊，点击在按钮处弹出（PanelModal 560×640，锚定点击点）；关注中心 = 未读 + 待处理；侧栏圆点。
- ⌘K：唤起 / 12 条页面命令 / 搜索「支付」返回结果 / ↓+Enter 跳转 /projects 实测通过。
- View Transitions：`document.startViewTransition` 可用，160ms crossfade；reduced-motion 关闭。
- 图表：tooltip 统一 L3 玻璃、轴/网格/图例统一皮肤（resolveChartColors 注入缺省）。
- 契约测试 v2：圆角只允许令牌、阴影只允许两枚令牌、渐变仅 mask/skeleton/texture；229 项通过。
- 溢出：2560/1920/1440/1366/1280 × 17 路由零溢出、零 nowrap 撑破。

---

## 2026-08-23 审计落地 v1.82.0：PASS（授权范围）

### 安全与数据可信
- CPS 读写、局部 PATCH、快照、导入、告警确认与字典下拉统一消费 `scopeWhere`；损坏产品白名单 403；成本字段集中授权与脱敏。
- 新哨兵、情报与预测摘要只解析唯一目标账号；旧版角色广播/通用 receiver 守卫已证明会红。
- 年度指标改后端 bulk 单事务；ASO 导入改为预检零写入 → 用户确认 → 单事务提交，内存库测试证明失败整批回滚。
- 预测统一写明 `P25–P75 · 推算 · 非对账数字`；季度语义只走 `paceTokenName`。

### 视觉、动效与移动端
- Web/iOS/JSON 令牌恢复完整同源（38/38），文字、圆角与 120/200/320/480ms 动效一致。
- Corporate 动效：无过冲、无弹跳；按钮 1px 按压；步骤 active/done 两主题 AA；reduced-motion 直达终值。
- ASO 页签深链、可见“更多”、44px 图标热区、必填优先弹窗、sticky footer；移动导入预检改纵向摘要。
- 数据录入移动端改单行模块选择器，390×844 首屏可见首个字段与提交动作。
- 周报应用预览跟随深色，PNG 仍保持固定浅色输出面；旧插画、旧品牌位图、无人引用 CSS/PWA 图标已清理。

### 自动化与渲染证据
- 后端：320/320；前端：5/5；iOS 全模块 typecheck 通过。
- `frontend/build-preview.sh` 成功，产物仅写 `/private/tmp/growth-ui-preview`。
- `ui-acceptance`：15 路由 × 1440/1280/914 + 关键弹层/交互 + 深色，全部通过。
- `contrast-audit`：light 5,851 / dark 5,851，0 不达标。
- `keyboard-audit`：8 路由，焦点不可见 0、离屏 0。
- `mobile-acceptance`：375/390/430 × 14 路由全部通过（12.5px、44px 新闸门）。
- `perf-budget`：最慢 TTI 814ms、长任务 0、最终 CLS 最高 0.002；CPS 首屏以匹配骨架消除一次 0.113 抖动。
- Product Design 当前轮截图与 `evidence.json`：`outputs/growth-implementation-v1.82/`，控制台 error/warning 0。
- Impeccable finish detector：仅剩 side-tab 与进度 width/height 动画建议；前者是 Ledger 选择/告警语法，后者为数据轨道与 antd 内部过渡，按现有设计合同接受。

### 边界
- 用户明确排除的数据来源未读取、未修改；对应 Q3 聚合问题仍等待单独授权，不包含在本次发布代码中。

---

## 2026-08-23 Q3 聚合修复 v1.82.1：PASS

- 用户已单独授权 Q3 部门 GMV 聚合；范围仅限「拓展组 GMV + 私域组 GMV」，未扩展到其它受限数据。
- 根因：`isDeptInGmvTotal` 使用空排除列表，任何新增团队都会默认计入总计，属于失败敞开的业务口径。
- 修复：改为部门 ID 白名单 `[1, 2]`，新增团队默认不计入；驾驶舱、周报、预测、趋势与回测继续共享该唯一入口。
- 守卫自证：旧实现加入第 3 个团队夹具后算出目标 2,315，测试按预期失败；修复后 Q3 夹具锁定目标 2,216、实际 1,583、完成率 71.44%。
- 隔离栈接口：源精度目标 2,216.15、实际 1,583、完成率 71.43%；页面按万元显示目标 2,216、实际 1,583、完成率 71.4%，控制台 error/warning 0。
- 自动化：后端 320/320、前端 5/5、严格预览构建、iOS typecheck、全站 UI 验收、两主题对比度、键盘与性能预算全部通过。
- 截图：`outputs/growth-implementation-v1.82/07-q3-gmv-aggregate.png`。

## 2026-09-04 三页去堆叠（本周管理 / 今日更新 / 重点工作）· Level 2

范围：只做这三页，不铺开（用户否决了 9/3 的全站方案「太过广泛」）。
- 本周管理：空区块压成一行（今日变更 / 未来 7 天到期）；四个计量并成 L1 横带；主决策卡主角在上、同级队列在下、右侧事实格；右栏只留未闭环 + 未来 7 天竖排清单；下周重点/其他进行中走统一列表 .dl；更新弹层与重点工作页同一个。
- 今日更新：按负责人分组，组头带待更新数；无变更的行单行 44px；「开始补更新 · N 条」+ 弹层「保存并下一条 / 跳过，下一条」；保存回执行淡出达成红。
- 重点工作：部门/搜索并入视角行（少一层）；视角行粘顶（top 42px，.app-main overflow-x 改 clip）；指示条滑移 200ms；换视角整表 120ms 淡切；行操作按钮悬停才描边。
- 动效仅三式，全走 --t-* 与 --ease，reduced-motion 由全局规则直达终值。

证据（隔离栈 :3100 → :58941，1440×900，admin）：
- 视角指示条 left 8px → 301px（滑移）；滚动 600 后 .pfb top=42（粘顶生效）；第二筛选行不存在。
- 今日更新：4 组 / 12 行 / 12 单行；弹层副标题「队列 1/12」，点「跳过，下一条」→「队列 2/12」。
- 本周管理：横带 4 格、同级队列 10 行、空区块两条一行注脚、无横向溢出、控制台零错误；深色主题同样通过。
- 截图：/private/tmp/growth-verify/after-{week,today,projects}-{light,dark}.png、after-projects-scrolled-light.png、after-today-modal-light.png。
- 测试：vitest 34/34；uiTokens/uiFlowGuard 49/49；build-preview 通过。

结论：PASS（移动端不在范围）。

## 2026-09-05 经营主控台「环廊式」驾驶舱 v1.96.0 · Level 2

范围：仅经营主控台管理员/部门负责人分支（成员「我的工作台」不动）；壳层、数据口径、权限范围、预测收敛带一字不改。
方案与偏离表：docs/upgrade-plan-2026-09-cockpit-gallery.md（§7）。

证据（隔离栈 :3000 → :58941，admin 自签 token，只读浏览；截图 /private/tmp/growth-verify/cockpit/）：
- 布局：1920 右栏侧置（`.ck-rail` 粘顶）；1440 / 1280 / 914 详情内联在环廊下方；390 环廊退化为列表。五档 × 两主题 `scrollWidth − clientWidth = 0`，控制台 error/warning 0。
- 环廊交互（真实鼠标 / 键盘事件，弹窗已压掉）：点第 3 张卡 → 详情 3/9、指示点第 3 个亮；→ 键 → 4/9；触控板横滑 deltaX 260 → 换一槽；纵向滚轮在环廊上滚动 → 页面 scrollY 0→300（放行）；4.5s 自动轮播后主角卡大数字仍是 1,930（不再重挂载重滚）；不在视口 / 列表模式不轮播。
- 字体：`document.fonts` 中 IBM Plex Mono 400/500/600 三个 face 均 loaded，大数字 computed font-family 为 Plex Mono。
- ui-acceptance：15 路由 × 1440/1280/914 + 交互检查 + 深色，全部通过。
- contrast-audit：light 7,953 / dark 7,953 处文字，不达标 0（首轮深色 2 处胶囊红字落在红底 4.1:1，改用 `--up-900` 后清零）。
- keyboard-audit：8 路由，焦点不可见 0、离屏 0。
- mobile-acceptance：`/` 三档通过（首轮 37 处小字：cockpit.css 后加载盖过壳层地板，已显式抬到 12.5）；/today、/forecast、/data-entry 的「小触点」直达加载（不含 cockpit.css）同样复现，属既有问题，不在本次范围。
- 测试：backend node:test 622/622；frontend vitest 42/42；uiTokens / uiFlowGuard / crossPlatformTokens（+5 令牌 → 43）/ uiUpgradeContract（基线按本次后端改动重生成）全绿；build-preview 通过，产物只写 /private/tmp/growth-ui-preview。
- perf-budget：`/` TTI 847ms、长任务 0、CLS 0、DOM 824 节点（预算 3000 / 800 / 0.1 / 4000），8 页无超预算。
- ui-upgrade-motion：914 / 1440 / 1920 × light / dark，169 态 PASS —— 无控制台、无溢出、reduced-motion 直达终值、焦点无逃逸；隔离栈零写入、零外发。

结论：PASS（移动端 /today、/forecast、/data-entry 的既有小触点问题另开单）。

## 2026-09-06 驾驶舱三轮全方位审计 v1.96.1 · Level 2

三轮（对抗 + 压力 + 动效 + 系统）共 14 处，全部修复并复验；报告 docs/audit-2026-09-06-cockpit-r1-r3.md。
门禁：backend 622/622、vitest 42/42、ui-acceptance 全过、contrast light/dark 7,938 处 0 不达标、keyboard 0、perf `/` TTI 867ms/长任务 0/CLS 0、motion 169 态 PASS、浏览器压力与 API 负载回归零错误；mobile 仅既有三路由小触点。
结论：PASS。

## 2026-09-06 用户实测反馈 9 条修复 v1.97.0 · Level 2

修复清单见 docs/audit-2026-09-06-cockpit-r1-r3.md「第四轮」。浏览器复验（隔离栈，1440）：主角卡季度视图写「预计季末 / 本季目标 / 本季达成概率」、全年视图写全年三件套、走势末点数字已去；环廊「轮播中 / 已停」开关生效且本机记住、点当前卡跳到 /projects?focus=；更新弹层与项目详情弹层页脚单线、按钮不再被挤压/裁切（放不下换行）；时间轴四列、条底可见；热力环比 10 种色阶 / 金额 7 种；本周管理点日期后时间轴在节奏条下 16px；预测告警收起后 50px、主角卡从 931px 提到 526px。
门禁：ui-acceptance 全过；contrast light/dark 7,908 处 0 不达标；keyboard 0；perf `/` TTI 863ms / 长任务 0 / CLS 0；motion 169 态 PASS；backend 622/622；vitest 42/42；build-preview 通过；mobile 仅既有 /today、/data-entry 小触点。
结论：PASS。
