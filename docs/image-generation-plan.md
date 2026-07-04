# LeoBms 生图清单与嵌入规格（image2 生成 → 系统嵌入）

> 2026-07-04 · 基于对 growth-system 全产品(Web + iOS)的多智能体扫描 + 人工核验。
> 结论:**只有 6 张图值得生成**(3 个品牌标 + 3 张克制线性插画);其余空态/登录背景/错误页一律用现有 antd/SF Symbol 默认,契合「去 AI 感」的克制方向。

## 背景:两个已核验的品牌问题

1. **Web 端整套 app 图标 = 网易「有道 youdao」的商标**(favicon.ico + `frontend/public/icons/*` 全尺寸)。第三方商标占位,有合规风险。(已用 Read 直接查看 icon-512 / apple-touch / maskable-512 确认)
2. **iOS AppIcon 与 AILogo = AI slop**:黑底圆形 + 动漫男性头像 + 天秤座符号 + 电路板走线 + 军衔人字纹 + 蓝色发光。与「去 AI 感」正面冲突。(已用 Read 直接查看 icon-1024 确认)

---

## 风格统一说明(所有图共用的 art-direction,偏离即不合格)

- **气质**:editorial infographic / 极简线性图标 / 冷静专业 B2B 数据后台。参照物 = 财经杂志信息图 + Ant Design 线性图标,不是插画站/dribbble shot。
- **形式**:flat vector,thin uniform strokes(1.5–2px),几何精准,大留白。空态类 = 单色线性描边;品牌 mark 类 = 扁平实底 + 反白几何符号。
- **调色板(锁死)**:主色 `#3B5AFB`(深 `#2B4AE0`,浅 `#EEF2FF`);中性 `#9CA3AF`/`#6B7280`/`#D1D5DB`;深底 `#0F172A`;语义色仅在含状态语义时用:绿 `#16A34A`/琥珀 `#F59E0B`/红 `#DC2626`/紫 `#722ED1`。空态插画双色为主(蓝 + 一档灰)。
- **底**:透明 PNG 或极浅 `#F9FAFB`/`#F5F7FB`;品牌图标底可用 `#3B5AFB` 或 `#0F172A` 实底。
- **一致性锚点**:三处品牌 mark(web favicon / iOS AppIcon / iOS AILogo)必须是**同一个几何符号**,只是底色/尺寸不同;三张空态/错误插画必须同一线条粗细、同一主色、同一 round-cap,像同一位插画师所画。
- **全局禁令(每条 prompt 末尾都带)**:no cartoon, no mascot, no character, no human figure, no face, no 3D, no glow, no neon, no gradient mesh, no drop shadow, no bevel, no photorealism, no generic "AI illustration", no text, no watermark, no emoji.

---

## 清单(6 项)

### 1. Web App 图标全套 · HIGH · 合规优先
- **文件名**:`icon-master.svg`(母版)→ 导出 `favicon-16/32/48.png`、`icon-96/128/192/256/384/512.png`、`icon-maskable-192/512.png`、`apple-touch-icon.png`(180)、`favicon.ico`
- **存档路径**:导出全套 → `frontend/public/icons/`;母版 SVG → `frontend/src/assets/brand/icon-master.svg`
- **嵌入位置**:覆盖 `frontend/public/icons/*` 与 `frontend/public/favicon.ico`(manifest / index.html 已是 LeoBms + #3B5AFB,无需改)
- **maskable 规格**:mark 居中占比 ~66–72% 安全区,四周 `#3B5AFB` 实底出血,任意 mask 不裁切
- **Prompt**:
  > A minimalist flat vector app icon for an internal B2B data-management dashboard. Solid rounded-square tile, corner radius ~22% of the tile, filled with brand blue #3B5AFB. Centered, a single pure-white geometric mark that reads as both an upward growth line and a bar-chart ascent: three or four clean rectangular bars stepping upward, or an abstract rising polyline with one node, precise and symmetric. Flat white on flat blue. No gradient, no glow, no shadow, no bevel, no 3D, no text, no letters, no watermark, no cartoon, no mascot, no human figure, no face, no circuit board, no photorealism. Iconic, scalable to 16px; the blue fills the whole tile.

### 2. iOS App 图标 · HIGH · 纠偏 AI slop,与 #1 同源
- **文件名**:`icon-1024.png`(1024×1024, hasAlpha:no)
- **存档/嵌入**:`ios/GrowthApp/Resources/Assets.xcassets/AppIcon.appiconset/icon-1024.png`(Contents.json 已配单图标)
- **要求**:与 #1 完全相同的几何 mark,iOS 不做 maskable、无透明通道
- **Prompt**:
  > A 1024×1024 iOS app icon for an internal B2B business-analytics workstation. Fully opaque, no alpha. Solid brand-blue #3B5AFB background filling the whole square. Centered, one pure-white flat geometric mark of upward growth — ascending bar-chart steps or a clean rising polyline — identical symbol to the product's web favicon. Flat, editorial, corporate-minimal. No gradient, no glow, no neon, no 3D, no bevel, no shadow. No human figure, no face, no portrait, no cartoon, no anime, no circuit board, no zodiac, no chevron. No text, no lettering, no watermark.

### 3. iOS AI 副驾入口标记 · HIGH · 去 AI 感纠偏,高曝光
- **文件名**:`ailogo.png`(512×512,可另导 @2x/@3x)
- **存档/嵌入**:`ios/GrowthApp/Resources/Assets.xcassets/AILogo.imageset/ailogo.png`;引用处 `Features/Auth/LoginView.swift:18`、`Features/AI/FloatingAI.swift:49`
- **配套代码收敛(换图后一起做)**:去掉 `FloatingAI.swift:49-60` 的蓝色发光描边 + 双层阴影,改克制实心圆底
- **决策**:登录页头像直接复用 #1/#2 的同一增长 mark;若要区分「AI 入口」,悬浮球用独立极简线性符号(见下),但不得拟人/发光
- **Prompt(AI 入口专属线性符号,可选)**:
  > A minimal flat vector mark for an AI assistant entry point in a restrained B2B dashboard. A single pure-white line-art symbol on a solid #3B5AFB circular fill: a thin four-point sparkle, or a simple rounded analysis bubble containing a tiny ascending line, uniform thin strokes, round caps. Flat, geometric, calm. No glow, no neon, no gradient, no 3D, no shadow, no robot, no face, no character, no mascot. No text, no watermark. Should feel like an Ant Design line icon, not an AI illustration.

### 4. 空态插画 · variant `projects` · HIGH
- **文件名**:`empty-projects.svg`
- **存档路径**:`frontend/src/assets/illustrations/empty-projects.svg`(内联 SVG,描边用 currentColor 便于随主题变色)
- **嵌入位置**:`frontend/src/pages/ProjectPage.js:322`(`data.length===0` 分支);经统一 `<EmptyState variant="projects">` 组件承载(见文末落地要点)
- **Prompt**:
  > A restrained editorial line-art illustration for an empty "projects" state in a B2B dashboard, transparent or very light #F9FAFB background. Thin uniform 2px strokes, round caps. An empty structured kanban/gantt skeleton: two or three vertical column outlines with a couple of empty rounded-rectangle card placeholders and a faint horizontal timeline baseline. Line color mid-neutral gray #9CA3AF, with a single subtle brand-blue #3B5AFB accent (one card outline or node). Generous whitespace, calm, geometric. Flat 2D line art only — no fill, no cartoon, no mascot, no character, no 3D, no glow, no gradient, no shadow, no text, no watermark. Like a minimal Ant Design line icon scaled up.

### 5. 空态插画 · variant `report` · HIGH
- **文件名**:`empty-report.svg`
- **存档路径**:`frontend/src/assets/illustrations/empty-report.svg`
- **嵌入位置**:`frontend/src/pages/WeeklyReportPage.js:2018`(currentReport 为空、非生成中);经 `<EmptyState variant="report">`。仅此「引导生成」态用,同页数据异常兜底 / 历史周报 tab 不放图
- **Prompt**:
  > A restrained editorial line-art illustration for an empty "weekly report not yet generated" state, transparent or very light #F9FAFB background. Thin uniform 2px strokes, round caps. A stacked report/document skeleton: two overlapping rounded document sheets, one showing a faint table outline (a few horizontal rules and a tiny 2-bar mini-chart placeholder). Line color neutral gray #9CA3AF with a single brand-blue #3B5AFB accent. Lots of whitespace, geometric, calm. Flat 2D line art only — no cartoon, no mascot, no character, no 3D, no glow, no gradient, no shadow, no text, no watermark. Same stroke weight and language as empty-projects, as if by the same illustrator.

### 6. 全局崩溃兜底插画 · MEDIUM
- **文件名**:`error-crash.svg`
- **存档路径**:`frontend/src/assets/illustrations/error-crash.svg`
- **嵌入位置**:`frontend/src/components/ErrorBoundary.js:42-63`(替换 `<Result status="error">` 的红色叹号 icon 区,保留下方堆栈框)。内联轻量 SVG(崩溃页禁外链)。AsyncState.js:39 的局部错误态不放图,保持稀缺
- **Prompt**:
  > A calm editorial line-art illustration for a full-page application error/crash state, transparent or very light background. Thin uniform 2px strokes, round caps. A structured data grid with one broken element: a clean grid or chart frame where a single line segment is disconnected/broken, or one cell is missing — quietly signaling a fault without alarm. Line color neutral gray #9CA3AF, the broken segment picked out in one muted red #DC2626 or brand-blue #3B5AFB accent (one accent only). Composed, "under control". Flat 2D line art only — no cartoon, no mascot, no sad face, no 3D, no glow, no gradient, no shadow, no text, no watermark. Same stroke language as the other empty states.

---

## 主动否决(常见但不合适)

- 登录页背景 hero / 侧栏大图(Web + iOS)——深色渐变+线性图标已达标,叠图必脏、必显营销站。
- AI 助手抽屉插画(`components/ai/AIEmptyState.jsx`)——正踩「去 AI 感」反方向,应更去拟人化。
- iOS 数据表空态 / 周报空态插画——已是 SF Symbol 线性单色,塞图重新引入 slop。
- 「本周概览」多分区逐个配图、「今日无变更/无风险」良性高频空态——放图=过度设计/制造焦虑。
- 404 / 403 / 无权限插画页——内部后台走静默重定向,这些页面架构上不存在。
- loading / 面板级加载失败插画——高频局部,放图=噪音 + 拖慢。
- KPI / AgentAdmin / 月度任务 / CPS·ASO 子模块空态——低频后台,ROI 低,默认 Empty 足够。
- iOS 启动屏 logo/插画——Apple HIG 反对,空白启动屏最专业。
- 通用吉祥物 / 3D 图标 / 发光渐变品牌图——与去 AI 感正面冲突(正是现 iOS 图标的病)。

---

## 落地要点(非生图,但决定图能否生效)

- **先建统一 `<EmptyState>` 组件**:`frontend/src/components/AsyncState.js` 全仓仅 1 处引用、几乎无人用。#4/#5 若只改图不推高频页接入,等于白改。在 AsyncState 空态分支(:52)加 `illustration`/`variant` 属性,或新建 `<EmptyState>`,集中一处控风格。
- **新建目录**:`frontend/src/assets/illustrations/`、`frontend/src/assets/brand/`(当前 `frontend/src/assets/` 不存在)。
- **附带修的小问题(复用 #1 mark,不单独生图)**:`RegisterPage.js:44-50` 空 div 破损占位 → 填品牌 mark;`LoginPage.js:77/:137`、`Layout.js:277` 的 `SafetyCertificateOutlined`/纯文字 → 换统一 mark 的 SVG,消除三处品牌不一致。
- **命名不一致(文案,非生图)**:manifest「LeoBms」/登录页「增长业务管理系统」/周报「增长组业务周报」,建议统一。

## 交付顺序建议

1. 先做 **#1+#2+#3 品牌 mark**(同一符号,一次定稿三处复用)——解决有道商标 + iOS slop,价值最高、无依赖。
2. 再做 **#4+#5+#6 线性插画**——需先落 `<EmptyState>` 组件,属体验打磨,可选。
