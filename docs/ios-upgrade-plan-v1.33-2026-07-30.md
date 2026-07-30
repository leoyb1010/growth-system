# iOS 端全面更新计划 v1.33（追平 web/后端 v1.32）

> 2026-07-30 制定。iOS 端停在 v1.29.7，web/后端已到 v1.32.0，差 3 个版本。
> 本计划覆盖：能力对齐（v1.30 渠道只读角色、v1.31 经营预测升级）+ 动效体系全量落位（v1.32 leotexiao 融合的 SwiftUI 等价实现）。

## 一、差距诊断（依据已核实的代码）

### 1. 版本差距

| 版本 | 内容 | iOS 现状 |
|------|------|---------|
| v1.30.0/1 | 新角色 `cps_channel_viewer`（渠道只读观察者）：产品白名单 `cps_product_ids`、金额脱敏（后端按 `AMOUNT_KEY_RE` 直接**删除**金额字段）、部分端点对 viewer 整体拒绝（`denyCountOnly`） | `Ability.swift` 的 `cpsOverlay` 表无此角色 → viewer 登录 iOS 拿不到任何 CPS 能力；金额字段缺失时 UI 无"仅计数"降级形态 |
| v1.31.0 | 预测接口新增 `achievement.{current_quarter,full_year}.{prob_pct,gap}`；web 新增：预测页达成概率 Hero、四季度置信区间图、驾驶舱速览卡 `ForecastGlance`、KPI 页"预计收官"微标签（`dept_id\|\|indicator_name` → `{close, confidence}`，仅当前季度视图） | `DashboardForecastModels.swift` 只解码 `confidence`，无 `achievement`；四个 UI 均缺失。后端预测引擎 5 处修复 iOS 自动受益，无需改动 |
| v1.32.0 | leotexiao 动效全量融合：StatusButton 三态 / useSettleNumber 过冲落定 / StepProgress / content-resolve / ledger 进场 / pulse-dot / sheen / value-commit / Tabs glide / 按压回弹，全部遵守 prefers-reduced-motion | 全 app 仅 5 处动画调用。已有：`PressableStyle`（按压回弹）、`Segmented`（matchedGeometryEffect glide）、`CountUpText`（单调 easeOut）。其余全缺，且全 app 无 `accessibilityReduceMotion` 适配 |

### 2. iOS 技术底座（不变）
Swift 5.9 / SwiftUI / 最低 iOS 16 / 零第三方依赖 / XcodeGen（新文件放进 `Sources/` 即自动纳入，无需改 `project.yml`）。

---

## 二、Phase 0 — 动效原子层 `Sources/Design/Motion.swift`（新文件，1 个）

与 web `components/ui/motion/` 一一对应的 SwiftUI 词汇表，全部 transform/opacity 实现、零依赖、**不抬最低版本**（不用 iOS 17 的 keyframeAnimator，用 Animatable modifier + 两段 withAnimation 实现过冲）。

| 原子 | 对应 web | 实现要点 |
|------|---------|---------|
| `Motion` tokens | index.css motion 段 | 统一 spring 参数（快控件 `.spring(response:0.3, damping:0.75)`、大过渡 `.spring(response:0.5, damping:0.8)`）与时长；内置 `Motion.reduced`（读 `accessibilityReduceMotion`）供所有原子统一降级为直达终值 |
| `SettleNumberText` | `useSettleNumber`（087 Confidence Settle） | 两段式：easeOut 冲到目标 +4% → easeInOut 回落；替代/升级 `CountUpText`（保留旧签名，内部走新曲线）；`onAppear` 触发即等价 in-view（LazyVStack 按需构建） |
| `StatusButton` | `StatusButton.js`（057+066） | idle→loading→success/error 三态；对勾用 `Path.trim(from:to:)` 描线；定时回 idle，Task 取消安全 |
| `StepProgress` | `StepProgress.js`（064） | 节点弹性放大 + 连接线 scaleX 填充，steps/current 同构 |
| `SkeletonView` + `.shimmer()` | 072 shimmer-skeleton | 渐变高光 offset 循环；替换 `LoadStateView` 的裸 ProgressView |
| `.contentResolve()` | `.content-resolve` | loading→内容交接帧：opacity+轻微 scale/blur 过渡 |
| `.ledgerEnter(index:)` | `.ledger-item-enter`（090） | 新条目滑入 + 逐条 stagger 延迟 |
| `PulseDot` | `.pulse-dot` | 扩散环 repeatForever（reduce-motion 时静态圆点） |
| `.sheen()` | `.sheen-card`（102 shine-sweep） | 白色斜向渐变 mask 扫过，仅驾驶舱大卡，低频触发（onAppear 一次） |
| `.valueCommit(trigger:)` | `.value-commit` | 数值变化时 scale bump + 前景色闪落 |
| `.staggerIn(index:)` | 048 stagger-entrance | 首屏卡片依次上浮进场 |

已有的 `PressableStyle`、`Segmented` 保留，spring 参数统一到 `Motion` tokens。

**验收**：所有原子在 Reduce Motion 开启时直达终值（无动画但状态正确）；快速重复触发/中途卸载不崩溃、不残留定时器。

---

## 三、Phase 1 — 能力对齐 v1.30：渠道只读观察者

改动集中在 3 个文件：

1. **`Core/Ability.swift`**：`cpsOverlay` 增加 `"cps_channel_viewer": [.cpsRead, .cpsChannelReadOwn]`（无 upload/write）。对照后端 `auth.js` 的 `cps_channel_viewer: ['cps.read', 'cps.channel_read_own']`。
2. **`Models/AuthModels.swift`**：解码 `cps_product_ids`（产品白名单，可空数组→null 表示不限制）。
3. **CPS 相关视图**（`Business/BusinessView.swift`、`ChannelEntryView.swift`、`ForecastView.swift`）：
   - 金额脱敏容错：后端对 viewer 直接**删除**金额键（`_amount$/price/revenue/gmv` 等），所有金额字段解码必须可选（现有 `Flexible` 容错基本满足，逐字段核对）；金额缺失时显示「仅计数」占位而非 0 或空白。
   - 渠道日报录入（写入口）对无 `.cpsChannelUpload` 能力者隐藏——现有 Ability 门控应已生效，补 viewer 角色用例验证。
   - viewer 被 `denyCountOnly` 拒绝的端点：确认 403 时 UI 走友好降级（隐藏入口优先于报错）。
4. **可选（P2）**：`AdminViews.swift` 用户管理支持配置该角色与产品白名单（对齐 web 1.30.1）。管理员主要在 web 操作，默认不做，需要时单独排期。

**验收**：`AbilityTests` 增加 viewer 角色断言（能读、不能写、无金额）；用 viewer 账号真机/模拟器登录跑通 CPS 看板全链路。

---

## 四、Phase 2 — 能力对齐 v1.31：经营预测三件套

1. **`Models/DashboardForecastModels.swift`**：新增解码
   `achievement: { current_quarter: {prob_pct, gap}, full_year: {prob_pct, gap} }`（全部可选，旧后端兼容）。
2. **预测页 `Features/Forecast/DashboardForecastView.swift`**：
   - **达成概率 Hero**：`SettleNumberText` 大号过冲落定数字；颜色阈值与 web 一致（≥70 绿 / ≥40 黄 / 其余红）；副行「本季 X% · 缺口/富余 ¥Y」（gap>0 缺口红、gap<0 富余绿）。
   - **四季度置信区间图**：Swift Charts（iOS 16 可用）——`AreaMark` 画 p25–p75 置信带 + `LineMark` 实际（实线）/预测（虚线）+ `RuleMark` 目标线。与 web ECharts 同构。
3. **驾驶舱 `Features/Dashboard/DashboardView.swift`**：经营预测速览卡（对应 `ForecastGlance.js`）：全年达成概率（SettleNumber）+ 缺口/富余 + 低概率（<40）时 `PulseDot` 预警；点击跳预测页。
4. **KPI/指标页 `Features/Metrics/MetricsView.swift`**：「预计收官」微标签——`POST /dashboard/forecast` 建 `dept_id||indicator_name → {close, confidence}` 映射，仅当前季度视图展示，与 web KpiPage 同逻辑。
5. **CPS 预测页**：情景模拟数值更新处挂 `.valueCommit`（后端周内效应/修复自动生效，无接口改动）。

**验收**：`DecodingTests` 加 `achievement` 有/无两组 fixture；概率色阶与 web 阈值一致；旧后端（无 achievement 字段）不崩、UI 隐藏该模块。

---

## 五、Phase 3 — 动效全量落位（对齐 v1.32 的接入点映射）

| web 落点（v1.32 实际改动） | iOS 落点 | 用的原子 |
|---------------------------|---------|---------|
| 生成周报 / ASO 导入 StatusButton 三态 | `WeeklyReportView.swift` 生成按钮（现为普通 Button+generating 标志） | `StatusButton` |
| 周报生成 StepProgress（汇总数据→整理内容→排版输出） | 同上，生成期间展示；iOS 是单次 async 调用，阶段按「请求发出→内容返回→渲染完成」推进（与 web genStep 同为演出型进度） | `StepProgress` |
| AsyncState loading→内容 resolve | `LoadStateView`（全 app 复用点，一处改全局生效）：ProgressView → `SkeletonView`，内容出现走 `.contentResolve()` | `SkeletonView` `.contentResolve()` |
| 今日变更流 ledger 进场 | `DashboardView.todayChanges`（今日动态列表） | `.ledgerEnter(index:)` |
| 达成概率/完成率数字 Confidence Settle | `HeroMetric`/`StatTile`/新 Hero 的数字全部换 `SettleNumberText` | `SettleNumberText` |
| 预测数值 value-commit | CPS 情景模拟、预测页数值刷新 | `.valueCommit` |
| 风险横幅 pulse-dot | 驾驶舱预警条、速览卡低概率态 | `PulseDot` |
| 驾驶舱大卡 sheen 扫光 | `HeroMetric`（进场一次） | `.sheen()` |
| Tabs/Segmented glide、Switch 弹性、按压回弹 | `Segmented` 已有 glide、`PressableStyle` 已有回弹 → 参数统一到 `Motion` tokens；Toggle 用系统默认（原生已弹性） | tokens |
| 列表 stagger（v1.31 卡片 stagger） | 驾驶舱首屏卡片、项目列表首屏（仅首次进场，滚动复用不重播） | `.staggerIn` |

**红线**：动效不阻塞输入、不引起布局抖动（LazyVStack 行高不因动画变化）；长列表只对首屏 stagger；所有原子过 Reduce Motion 降级。

---

## 六、Phase 4 — 验证与发布

1. **单测**：`AbilityTests`（viewer 角色）、`DecodingTests`（achievement、金额脱敏缺字段 fixture）。
2. **构建**：`xcodegen generate` → `xcodebuild` 对 iphonesimulator 与 iphoneos(arm64) 双 SDK BUILD SUCCEEDED。
3. **模拟器人工核对**：驾驶舱（sheen/速览卡/今日动态）、预测页（Hero+置信带图）、周报（三态按钮+步骤条）、CPS viewer 账号（脱敏形态）四条路径截图留档。
4. **Reduce Motion 实测**：设置→辅助功能→动态效果 开启后全路径复查（web 侧已实测降级，iOS 同标准）。
5. **提交节奏**：4 个 commit 对应 4 个 Phase，版本合并为 **v1.33.0**，commit 规范沿用 `feat(ios): … (v1.33.0)`；README「已实现」段与 changelog.json 补录。

## 七、工作量与顺序

Phase 0 → 1 → 2 → 3 → 4 串行（0 是 2/3 的地基；1 独立可并行）。总规模约 4 个工作日：
- Phase 0 动效原子层：~1 天（新增 1 文件 ~400 行 + Components 微调）
- Phase 1 viewer 角色：~0.5 天（3 文件小改 + 测试）
- Phase 2 预测三件套：~1 天（模型 + 3 个视图 + 图表）
- Phase 3 动效落位：~1 天（10 个接入点，多为单行挂 modifier）
- Phase 4 验证发布：~0.5 天

## 八、风险与前置确认

- **iOS 16 底线**：不用 keyframeAnimator/PhaseAnimator（iOS 17+）；Swift Charts 的 AreaMark/RuleMark iOS 16 均可用。✅ 已核
- **脱敏真实形态**：后端删除键而非置 null。✅ 已核（`cpsController.js` `maskAmounts`）
- **KPI 微标签数据源**：`POST /dashboard/forecast` 复用，无新端点。✅ 已核
- 待执行时确认：viewer 账号实际返回的 CPS 看板各接口字段清单（跑一遍真实响应，防漏网金额键）。
