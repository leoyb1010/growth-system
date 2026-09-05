# 经营主控台「环廊式」升级 —— 设计稿评估与实施方案（2026-09-05）

基线：v1.95.0（生产在跑，工作树干净，`main` 一 push 即自动部署）。
输入：`Growth System 驾驶舱升级设计.zip`（主交付 `驾驶舱1a环廊式·深化.dc.html` + README + 三方案对比稿）。
状态：**评估与方案，未动代码。**

---

## 0. 一句话结论

设计稿可以做，且值得做：它 80% 的区块在当前页面已有真实数据与组件对应，真正新增的只有「3D 项目环廊 + 右侧联动智能栏」和「完成率环形仪表」两件。
但**原样搬运会踩 10 处硬冲突**（壳层重复、定宽 1560 直接击穿横向溢出闸门、滚轮劫持整页滚动、每帧重渲染整页、圆角/字号/动效与令牌契约相悖、Google Fonts 在国内加载、「对账口径」文案不实等）。
最优方案是：**布局、尺寸、色彩、动效曲线与时长按稿逐像素复现；壳层、数据源、无障碍与性能按仓库现有契约落地**，分四期约 6 个工作日，发 v1.96.0。

---

## 1. 设计稿拆解：每个区块对应仓库里的什么

| 设计区块 | 设计规格 | 仓库现状（v1.95.0） | 处理 |
|---|---|---|---|
| 左侧导航 196px | LB 标 + 9 项 + 系统管理 4 项 + 用户 | `Layout.js` 已有顶栏 48 + 侧栏 208（权限过滤、角标、图例） | **不重做**，沿用壳层（见 §3.1） |
| 页头 | 标题 + ⌘K 搜索框 + 季度/全年 + 今日更新/AI 分析/生成周报 + ☾/☀ | `PageHeader` + Segmented + 4 个按钮；⌘K 与主题切换已在顶栏 | 去掉页内搜索框与主题钮（顶栏已有），其余按稿排版 |
| GMV / 利润 双主角 | 40px mono 大数字滚动、环比胶囊、节奏差文案、双细条+时间刻度、8 周描线走势、118px 环形仪表 | `HeroBand.jsx`：36px 数字、双条、`Sparkline2` 像素级走势、`SettleBand` 预测收敛带、达成概率 | 改造 HeroBand；**新建 `RingGauge`**；收敛带保留（§3.7-5） |
| 今天要盯的 176px 竖排三卡 | 风险 / 今日到期 / 超 3 天未更新，左点右数 | `hero-watch-strip` 横带，同三项，带出口与 0 态文案 | 改竖排三卡，保留出口与 0 态 |
| 重点业务指标 6 格 | 标签+环比、20px 数字、20px 迷你走势、3px 完成率条 | `MetricBand.jsx` 4 格（CPS / 学习会员 / 拓展组 / 运营组），有走势与完成率 | 按稿改格内解剖；格数随数据 4–6 自适应 |
| 3D 项目环廊 | 9 卡 152×214，浮点 pos、滚轮跟手、吸附、自动轮播 4.5s、激活卡 accent 底+扫光 | 无 | **新建 `ProjectGallery.jsx`**（§3.6） |
| 右侧智能栏 302px | n/9、项目号、名称+优先级、描述、完成率条、5 行明细、AI 建议 3 条、目标偏差、两按钮 | 无右栏；AI 提醒条、目标偏差已有数据 | **新建 `GalleryDetail.jsx`**，≥1620 侧栏 / 否则内联（§3.3） |
| 项目时间轴 | 14 天刻度、今日红线呼吸、5 条到期条、左缘 3px 色条 | `DueGantt.jsx`：同一 posOf 定位、逾期画到今天线左侧、进度列、窗口回退 | 换皮不换逻辑；逾期与 >5 条必须兼容 |
| 日实收热力 | 7×5 格，up 色 opacity 表值，逐格点亮 | `DailyHeatmap.jsx`：9 周、5 档色、tooltip、本月/近 9 周切换、合计 | 默认改 5 周 35 格，加逐格入场；保留 tooltip/切换/403 隐藏 |
| 数据口径状态条 | 呼吸绿点 + 更新时间 + 口径说明 + `SYNC OK · 42ms` | 顶栏 `Heartbeat`（/health 30s）；`today_changes[0].created_at` 可作更新时间 | 新建薄条；文案改实（§3.7-6） |
| 被设计稿省略的现有区块 | — | AI 提醒条、本周要盯的、经营预测速览、常用入口、季度回退提示 | 见 §3.8 逐项去留 |

结论：新建组件 3 个（RingGauge / ProjectGallery / GalleryDetail），改造 4 个（HeroBand / MetricBand / DueGantt / DailyHeatmap），后端加 2 个字段。不引入任何动效库。

---

## 2. 设计稿本身的质量判断

做得好的：
- 令牌基本与仓库同源（深浅两套色值、`--ease` 曲线、Plex Mono），README 明确「不写死深色、用 accentFg 混合」「wheel 要 passive:false」「不要把 props 固化进 state」，说明作者读过仓库。
- 环廊的连续位置模型（浮点 pos → rel 分三段插值）是对的，比整数索引切换顺滑得多，值得照搬公式。
- 语义色规则没破：数字用 ink，语义色只给增量/条/点；交互态用 accent。

需要纠正的（原型层面的取巧，生产不能照搬）：
- 每帧 `setState` 重算全页 `renderVals`，React 里等于 60fps 重渲染 1000 行的页面。
- `onWheel` 里 `preventDefault` 在 React 合成事件上无效（passive），且一旦生效就会劫持整页纵向滚动。
- 走势线用 `preserveAspectRatio="none"` 的 polyline（仓库契约明令禁止，会把线横向拉扁）。
- 卡片数写死 9、项目号 `GS-2026-919`、所属线、「完成复核」按钮、`SYNC OK · 42ms`、「GMV/利润为对账口径」都是示意，仓库里没有对应事实。
- 10 / 10.5px 中文小字、每卡都带 `--shadow`、9 张卡常驻 `sheen` 动画、Google Fonts 外链。

---

## 3. 必须处理的冲突（每条给出处理与是否偏离设计稿）

### 3.1 壳层重复
设计稿自带 196px 导航与页头主题钮，没有顶栏。仓库 `Layout.js` 已提供顶栏（数据条、心跳、⌘K、关注、AI 副驾驶、主题三档、录入）与 208px 侧栏（按角色过滤、角标、语义图例），且 `backend/scripts/lib/ui-shell-contract.js` 锁定了 48/208 尺寸。
**处理**：驾驶舱只实现「主区 + 右栏」，壳层一律沿用；页内不再画搜索框与主题钮（顶栏已有，⌘K 已全局绑定）。外框 16px 圆角边框是画板框，不落地。
**偏离**：视觉上等价（用户看到的仍是「侧栏 | 主区 | 右栏」），只是侧栏由壳层提供。

### 3.2 定宽 1560 + 窄视口横向滚动 击穿验收闸门
`ui-acceptance.js` 在 1440/1280/914 三档要求 `scrollWidth === clientWidth`，`ui-upgrade-motion.js` 在 320–2560 七档查溢出，`.app-main` 有 `max-width:1760` 与 `overflow-x:clip`。
**处理**：主区改为流式 `min-width:0` 网格，各区块比例按稿（`1fr 1fr 176px` / `repeat(6,1fr)` / `1.45fr 1fr`）；环廊容器 `overflow:hidden` 自裁。不做定宽，不做横向滚动。
**偏离**：无（稿内比例全部保留）。

### 3.3 右栏在 1440 放不下
1440 视口可用主区 = 1440 − 208 − 64 = 1168px；设计主区 1062 + 右栏 302 + 间距 = 1376px。
**处理**：媒体查询 `≥1620px` 右栏侧置（302px，粘顶）；`<1620px` 同一个 `GalleryDetail` 组件改渲染在环廊正下方、时间轴之上的整宽横排（左：项目信息+明细，右：AI 建议+目标偏差+按钮）。联动逻辑一份，只换插槽。
**偏离**：仅在 1440 及以下的插槽位置；1680/1920 与稿一致。

### 3.4 圆角 / 阴影 / 字号与令牌契约
- 圆角：稿用 16/12/9/5–7；契约只认 `--r-ctl 4 / --r-card 6 / --r-float 10 / --r-data 0`，`shell.css:1867` 用 `!important` 把 `.l1/.l2/.gantt/.hm` 等全部钉到令牌值。
  **处理**：新增两枚**驾驶舱专用令牌** `--r-cockpit-card:12px`、`--r-cockpit-ctl:9px`，写进 `tokens.js` + `design-tokens.json`；`.ui-page-dashboard` 作用域内覆盖。不把全站改成 12。
- 阴影：稿的 `--shadow` 与仓库 `--shadow-float`（暗）/`--shadow-raise`（亮）值几乎相同，直接用令牌。但稿里 2 主角 + 3 盯办 + 9 环廊卡都带阴影，违反「同屏 L2 ≤ 3」，浅色下 9 张叠影会糊成一片灰。
  **处理**：双主角 `--shadow-raise`；盯办三卡只用 `--card` 渐变 + 发丝线；环廊只有激活卡带 `--shadow-float`，堆叠卡只留 1px 描边。
- 字号：稿大量 10 / 10.5px 中文；契约字阶最小 11.5，手机地板 12.5。
  **处理**：中文说明文字地板 11px（到期、负责人、副标签）；10.5px 只允许 mono 数字（环内「时间 71%」、时间轴刻度、n/9）。
- `color-mix()` 激活卡次要文字：改为两枚预混令牌 `--accent-fg-soft`（68%）与 `--accent-fg-track`（22%），深浅各一套 rgba 值。理由：`contrast-audit.js` 只能核合成后的 rgba，`color-mix` 在检测器里是盲区（memory：对比度检测器必须合成 alpha）。

### 3.5 动效预算与守卫
仓库契约：120/200/320/480 四档、单一 `--ease`、不做入场瀑布、不做 hover 抬升；`ui-upgrade-motion.js` 只对 `refined*` 命名的动画强制四档时长与 iteration=1，并在 reduced-motion 下要求全部 ≤ .001s（全局 `*` 一刀切已覆盖）。
稿：fadeUp 交错 0.5–0.55s（延迟 0–.3s）、数字滚动 1.2s、growX 1s、gaugeIn 1.4s、dashDraw 1.6–1.8s、sheen 3.2s 循环、pulse 2.2–2.6s 循环、blinkLine 2.4s、hover 上浮 2px、环廊吸附 460ms、轮播 4.5s。
**处理**（用户已明确要按稿的动效，这一条是对 9/3 方案「反默认」的有意覆盖）：
- 一次性入场动效按稿时长与延迟，动画名前缀 `ck-`（不叫 `refined*`，守卫的四档规则不误伤）；**只在挂载时播一次**，季度/全年切换与数据刷新走现有 320ms CountUp，不重播瀑布。
- 循环动画（pulse / blink / sheen）按仓库例外规则用 ease-in-out；sheen 只挂在激活卡（稿里 9 张都在跑、只是 opacity 0）。
- reduced-motion：全局规则已让所有 CSS 动画直达终值；环廊自身要额外做——不自动轮播、吸附直接落位、数字不滚。
- hover 上浮 2px 按稿做，只在双主角卡；契约文档加一行例外说明。

### 3.6 环廊实现陷阱（这是「做粗糙」最容易发生的地方）
1. **每帧重渲染**：原型 rAF 里 `setState({pos})`。生产做法：`pos` 放 `useRef`，rAF 里直接写 9 张卡的 `style.transform/opacity/zIndex`；只有 `round(pos)` 变化时才 `setState(sel)`，右栏与指示点只在换槽时更新。整页其它区块零重渲染。
2. **滚轮劫持**：容器 286px 高横跨主区，纵向滚轮被 `preventDefault` 后用户滚到这里页面就「卡住」。生产做法：用原生 `addEventListener('wheel', h, {passive:false})`（React `onWheel` 是 passive，`preventDefault` 无效）；**只接管横向分量**（`|deltaX| > |deltaY|`，即触控板横滑）与 Shift+滚轮，纵向滚轮放行给页面。这是对稿的一处必要偏离。
3. **文字发虚**：激活卡 `scale(1.06)` 会让合成层按 1× 栅格化再放大，Plex Mono 27% 大数字发虚。做法：激活卡布局尺寸直接给 161×227，`scale(1)`；所有卡 `backface-visibility:hidden`。
4. **N ≠ 9**：真实数据 0–14 条。取模按 N；N ≤ 2 不做环廊，渲染静态两卡；N = 0 一行空态「当前季度没有进行中的重点工作 · 去重点工作新增」，不留 286px 空舞台。
5. **自动轮播 5 个暂停条件**：容器悬停、右栏悬停（否则用户正在读详情，4.5s 后文字换掉）、手动操作后 12s、`document.hidden`、环廊不在视口（IntersectionObserver）；reduced-motion 直接关闭。轮播开关沿用稿的 `autoRotate` 配置，默认开。
6. **键盘与无障碍**：容器 `role=listbox`、卡 `role=option` + `aria-selected`，←/→ 换槽，Enter 打开详情；指示点是 `button` 带 `aria-label`。`keyboard-audit.js` 会查焦点可见性。
7. **移动端 ≤640**：不渲染 3D（`touch-action:none` + 滚轮在触屏上都是死路），退化为竖排紧凑列表（复用 `.dl`），放进 `MobileFold`。`mobile-acceptance.js` 三档必须绿。

### 3.7 数据映射缺口（不编数字、不编字段）
1. **项目号 `GS-2026-919`**：`Project` 模型没有 `code` 字段。推荐 mono 槽位显示 `{部门} · {类型}`；若你要编号，另加真实 `code` 列，不由前端拼 id 冒充。
2. **所属线**：无此字段。映射为 `type`（项目类型），次选 `dept_name`。
3. **描述**：`goal`（工作目标），空则退 `weekly_progress`。
4. **完成率条上的「时间 71%」刻度**：对项目应当用**项目自身窗口**的时间进度（`days_running / (days_running + days_until)`），而不是季度时间进度；条色沿用后端 `progress_status`。
5. **预测收敛带**：稿的状态条自己写着「预测收敛带为推算」，说明作者预期收敛带仍在。收敛带是产品签名，不能丢。放在主角卡走势线下方（卡高约 +50px），达成概率并入卡脚一行。主页的「经营预测速览」整块撤下（有独立页 + 页头按钮）。
6. **状态条文案**：「GMV / 利润为对账口径」不实——GMV 总计是手工录入的拓展组 + 运营组（memory 铁律）。改为「GMV / 利润为录入口径（指标与目标）· 预测为推算、非对账数字」。「数据更新至」取 `today_changes[0].created_at`，无变更时取 trend 接口的最后录入时间；`SYNC OK · 42ms` 取 `/health` 实测往返（与顶栏 Heartbeat 共用一次探测，不新开轮询）。
7. **AI 助手建议 3 条**：只用已取到的 `fetchPersonalDigest` 结果，按项目名匹配当前卡，匹配不到就给全局前 3 条并标「经营提醒」。**换卡不触发任何 LLM 调用**（DeepSeek 配额，memory 有 402 记录）。
8. **右栏按钮**：「完成复核」后端无此动作。改为主按钮「更新进展」（打开现有 `TodayUpdateDrawer`，走乐观锁的真实写入）+ 幽灵按钮「在重点工作中打开」。
9. **环廊数据源**：`gantt_projects` 只含逾期 + 14 天内到期，偏「临期」不是「重点」。后端 `/dashboard` 新增 `focus_projects`：状态 ∈ {风险, 阻塞中, 进行中, 合作中}，排序 风险 → 优先级高 → 到期近，取 9，字段 `id/name/type/dept_name/owner_name/priority/status/progress_pct/progress_status/goal/due_date/days_until/days_running/updated_at`，**必须过 `deptFilter`/scopeWhere**（部门账号只见本部门）。
10. **环比胶囊 `↑6.4%`**：现有 Delta 是 `↑196万元`；trend 序列可算周环比百分比。按稿显示百分比，悬停给绝对值。
11. **完成率 > 100%**（运营组 GMV 313%）：环形仪表视觉封顶 100%，中心数字照实显示。
12. 部门负责人无利润指标：`HeroBand.hasContent` 单卡模式保留，网格退为 `1fr 176px`。

### 3.8 现有区块去留
- AI 提醒条（chips）→ 撤下，内容进右栏 AI 卡。
- 「本周要盯的」列表 → 撤下：今日到期/风险/断更在盯办三卡，7 日到期在时间轴，`week_focus` 文本进右栏 AI 卡。
- 「目标偏差」→ 进右栏（数据逻辑不变）。
- 经营预测速览 → 撤下（§3.7-5）。
- 常用入口 quick-grid → 撤下（侧栏 + ⌘K 覆盖）。
- 季度回退提示（`quarter_fallback`）→ 保留，作为主角带上方一行薄条（数据诚实优先）。
- 骨架屏 → 新增 `cockpit` 变体，占位与新版式逐块对齐（CLS ≤ 0.1）。
- 成员角色「我的工作台」→ 不动。
- `DashboardPage.js` 里未被渲染的 ECharts 饼图（`statusChartOption`）与 echarts 引入 → 顺手删掉。

### 3.9 字体
`--font-mono` 声明了 IBM Plex Mono 但全站从未加载，现在实际渲染的是 SFMono/Menlo。稿的 40px 大数字完全依赖 Plex Mono，且走 Google Fonts 外链——国内不可用，会先闪回退字体再换字。
**处理**：自托管 `@fontsource/ibm-plex-mono` 400/500/600 latin 子集（3 个 woff2 约 90KB），`font-display:swap`，CSP `'self'` 与 PWA 离线均满足。

### 3.10 主题默认
稿默认深色、页内两档切换；仓库 2026-08-29 用户拍板默认浅色、三档（light/dark/auto）。**不改默认**，沿用 `useTheme`。稿的 `--card` 渐变、`--vig` 提亮、`--railBg` 作为 3 枚新令牌补进 LIGHT/DARK（浅色下分别为纯白 / none / #F8F9FA，与稿一致），并同步 `design-tokens.json` 与 iOS 令牌同源检查（新增键需标 web-only 或补齐 iOS 侧）。

### 3.11 页面底色
v1.95 的 `.ui-refined .app-main` 是面板白底；稿是 `--bg` 灰底 + 白卡。驾驶舱根节点用负外边距吃掉 `app-main` 内边距并自铺 `--bg` + `--vig`，不用 `:has()`，不改壳层。

---

## 4. 最优方案：四期，每期可独立发版验收

| 期 | 天 | 内容 | 验收门 |
|---|---|---|---|
| 0 准备 | 0.5 | 分支 `feat/cockpit-gallery`；令牌 +5（card / vig / railBg / accent-fg-soft / accent-fg-track）+2 圆角；自托管 Plex Mono；`CountUp` 加 `fromZero` + 可配时长；`useReducedMotion` hook；骨架 `cockpit` 变体；后端 `focus_projects` + `data_as_of` | 后端测试全绿；令牌导出与 iOS 同源检查通过 |
| 1 首屏 | 1.5 | HeroBand v3（RingGauge、双条+刻度、Sparkline2 加 `pathLength` 描线动画、收敛带压缩）；盯办三卡；MetricBand v3；`ck-` 入场交错 | 1440/1280/914 溢出 0；两主题对比度 0 失败；CLS ≤ 0.1 |
| 2 环廊+右栏 | 2 | `ProjectGallery`（ref 驱动 rAF、横向滚轮、键盘、指示点、5 条暂停、N 泛化、空态）；`GalleryDetail`（≥1620 侧置 / 否则内联）；接 `TodayUpdateDrawer` | perf-budget 长任务 0；motion 守卫通过；keyboard-audit 0；reduced-motion 下静态 |
| 3 底部 | 1 | DueGantt 换皮（14 天轴、今日红线呼吸、左缘色条、逾期画左侧）；DailyHeatmap 换皮（35 格默认、逐格点亮）；状态条；撤下 §3.8 各块；季度回退薄条 | 无 CPS 权限时热力整块隐藏、时间轴整宽 |
| 4 验收发版 | 1 | 6 档宽度 × 2 主题截图；全部守卫；≤640 退化；版本三件套 + changelog；PR 待你在 :3000 → :58941 预览手测后再合 | 不 push main（自动部署） |

**新建文件**：`ui/RingGauge.jsx`、`ui/ProjectGallery.jsx`、`ui/GalleryDetail.jsx`、`styles/cockpit.css`（所有 `ck-*` 规则集中一处，作用域 `.ui-page-dashboard`）。
**改造文件**：`pages/DashboardPage.js`（管理员分支重排，成员分支不动）、`ui/HeroBand.jsx`、`ui/MetricBand.jsx`、`ui/DueGantt.jsx`、`ui/DailyHeatmap.jsx`、`ui/CountUp.jsx`、`ui/PageSkeleton.jsx`、`theme/tokens.js`、`index.css`（字体）。
**后端**：`controllers/dashboardController.js` 加 `focus_projects`、`data_as_of`；对应单测。
**不新增依赖**：动效全部 CSS + rAF；只加 `@fontsource/ibm-plex-mono`（静态资源）。

---

## 5. 需要你拍板的 12 项（括号内是我的推荐）

1. 壳层沿用顶栏 + 侧栏，稿内导航/搜索框/主题钮不落地（**推荐：是**）
2. 右栏 ≥1620 侧置、以下内联到环廊下方（**推荐：是**）
3. 滚轮只接横向，纵向放行给页面（**推荐：是，这是唯一必须偏离的交互**）
4. 圆角 12/9 作为驾驶舱专用令牌，不改全站（**推荐：专用**）
5. 收敛带 + 达成概率保留在主角卡内，主页撤「经营预测速览」（**推荐：是**）
6. 中文小字地板 11px，10.5 只给 mono 数字（**推荐：是**）
7. 项目号槽位显示「部门 · 类型」，不拼假编号（**推荐：是**）
8. 右栏按钮改「更新进展 / 在重点工作中打开」（**推荐：是**）
9. 环廊数据源 = 新增 `focus_projects`（风险 → 高优 → 到期近，取 9）（**推荐：是**）
10. 状态条文案改「录入口径」，不写「对账口径」（**推荐：必须**）
11. 自动轮播默认开（含 5 条暂停）（**推荐：开**）
12. 入场瀑布、hover 上浮按稿做，覆盖 9/3 方案的「反默认」（**推荐：按稿**）

全部按推荐的话，直接回「按推荐」即可开工。

---

## 6. 明确不做

- 不改壳层尺寸、不改主题默认、不改语义色、不改任何数据口径与权限过滤。
- 不引入动效库、不用 `color-mix`、不用 `preserveAspectRatio="none"`、不外链 Google Fonts。
- 不为右栏 AI 卡新发 LLM 请求。
- 不做移动端 3D；不动 iOS。
- 1b 指挥台式 / 1c 双轨式 仅作后续参考，本期不实现。

---

## 7. 实施记录（2026-09-05 · v1.96.0）

按 §5 推荐全部落地。与设计稿的最终偏离（均为守卫或事实所迫，逐条记录）：

| # | 偏离 | 原因 |
|---|---|---|
| 1 | 全部字号落在字阶 11.5 / 13 / 14.5 / 17 / 22 / 26 / 30 / 36 / 40（稿：10 / 10.5 / 11 / 12 / 12.5 / 16 / 20 / 21 / 23 / 27） | `uiTokens` 守卫「字号只允许字阶值」是部署门禁；10px 中文小字本身不可读 |
| 2 | 圆角 12 / 9 走 `--r-cockpit-card` / `--r-cockpit-ctl`；条与胶囊 3px→4px、5–7px→6px；不做非对称圆角 | 圆角守卫只认令牌值与 0/4/6/8/50% |
| 3 | 深色卡面 tint 5.5%→4% | 5.5% 叠在 #14161A 上 faint 文字只剩 4.45:1，4% 保 4.66:1（AA） |
| 4 | 环廊只有激活卡带阴影；盯办小卡无阴影 | 同屏 L2 ≤ 3；浅色下 9 张叠影糊成一片 |
| 5 | 滚轮只接横向分量（触控板横滑 / Shift+滚轮），纵向放行；不写 `overscroll-behavior: contain` | 286px 横带吞纵向滚轮 = 页面滚动卡死（实测复现，已修） |
| 6 | 状态条 OK 点用达成红 `--up`（稿：绿点） | 全站语义红=正常/达成、绿=风险（顶栏心跳同一规则） |
| 7 | 「GMV / 利润为录入口径」（稿：对账口径） | GMV 总计是手工录入的拓展组 + 运营组，不是对账 |
| 8 | 项目号槽位显示「部门 · 类型」；「完成复核」→「更新进展」（复用今日更新弹层）+「在重点工作中打开」 | 项目表无编号字段；后端无「复核」动作 |
| 9 | 收敛带 + 达成概率保留在主角卡内；主页撤「经营预测速览」 | 产品签名不能丢；独立页有完整预测 |
| 10 | 自动轮播增加两个暂停条件：右栏悬停 / 弹层打开、不在视口 | 用户正在读的详情不能在 4.5s 后被换掉 |
| 11 | 环廊 x 位移按容器宽度缩放 k = clamp(W/1062, .6, 1.15) | 914 宽下激活卡不被裁；1920 下左侧不空一大块 |

实施中抓到并修掉的真回归：
- `HeroCard` 定义在 `HeroBand` 渲染函数内部 → 每次父级重渲染都换组件类型 → 环廊每 4.5s 轮播一次，主角卡就整体卸载重挂（数字从 0 重滚、条重长）。已提升到模块级；环廊选中态收进 `CockpitGallerySection`，整页其它区块不再随选中变化重渲染。
- 手机字号地板 `max(12.5px, 1em)` 把 40px 大数字压成 14.5px；已按既有做法显式豁免。
- 手机列表模式下环廊的定时器仍在跑，选中项每 4.5s 自己跳；已按 `flat` 门禁全部效果。
- 后端 `focus_projects` 排序用裸 `status` 与 departments 表列名歧义（SQLite ambiguous column）；已带表别名。

新增：`focus_projects`（风险→高优→到期近，≤9，走 deptFilter）、`data_as_of`、`/dashboard/trend` 的 `by_indicator` / `by_dept_gmv`（业务指标带走势与主角卡同源）；`@fontsource/ibm-plex-mono` latin 400/500/600 自托管；令牌 +5；测试 `dashboardFocusProjects.test.js`；契约基线 `ui-contract-v194.json` 已按本次后端改动重生成。
