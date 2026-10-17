/**
 * Ant Design 主题：全部取自设计令牌（theme/tokens.js）
 * ------------------------------------------------------------------
 * 2026-08 界面重构：
 *  · 语义色收敛为「红=达成/增长、绿=落后/风险」，不再有蓝/黄/紫
 *  · 零圆角，唯一分隔是 1px 发丝线，不用阴影做层次（弹层/抽屉除外）
 *  · 中文字体优先，字号整体上调
 * antd 的 colorPrimary 指向交互墨色 --accent（方案 A，2026-08 起交互色与语义色分家）：
 * 按钮 / 选中 / 聚焦一律用墨，达成红 --up 只留给数据（增量、进度条、浅底标签），不做交互态。
 */
import { LIGHT, DARK, FONT_TEXT } from './tokens';

const FONT_STACK = FONT_TEXT;

/**
 * 动效令牌（2026-09-23 v1.101.0）：与 index.css 的 --t-fast/--t-base/--t-slow 与 --ease 同一套。
 * antd 组件内部动效此前全用它自己的默认值 —— 100/200/300ms，且 Badge、Checkbox、表单反馈图标
 * 走 EaseOutBack（过冲 1.46），与契约「无过冲、无弹跳」冲突。这里把所有 motionEase* 指向同一条缓动，
 * 一处改动收编全部 antd 动效。值与 CSS 必须逐字一致：test/themeMotion.test.js 锁死。
 */
export const MOTION = {
  fast: '0.12s',
  mid: '0.2s',
  slow: '0.32s',
  ease: 'cubic-bezier(.22, .61, .36, 1)',
};
const MOTION_TOKENS = {
  motionDurationFast: MOTION.fast,
  motionDurationMid: MOTION.mid,
  motionDurationSlow: MOTION.slow,
  motionEaseOut: MOTION.ease,
  motionEaseInOut: MOTION.ease,
  motionEaseOutBack: MOTION.ease,
  motionEaseInBack: MOTION.ease,
  motionEaseInQuint: MOTION.ease,
  motionEaseOutQuint: MOTION.ease,
  motionEaseOutCirc: MOTION.ease,
  motionEaseInOutCirc: MOTION.ease,
};

/** 由一套令牌生成 antd 主题（浅色/深色共用同一份映射，只换令牌源） */
function buildTheme(T, { dark = false } = {}) {
  return {
    token: {
      colorPrimary: T.accent,
      // primary 按钮文字色。antd 默认恒白;深色主题的 accent 是浅灰,
      // 白字对比只剩 ~1.5:1(2026-08-22 设计审计 Top1)。必须跟随 accent-fg。
      colorTextLightSolid: T['accent-fg'],
      colorLink: T.ink, colorLinkHover: T.accent, colorLinkActive: T.accent,
      colorSuccess: T.up,      // 达成 = 红（与全站语义一致）
      colorError: T.down,      // 风险/落后 = 绿
      colorWarning: T.downSoft,
      colorInfo: T.graphite,

      colorText: T.ink,
      colorTextSecondary: T.dim,
      colorTextTertiary: T.faint,
      // 占位符默认是 25% 透明的四级文字，暗色下几乎看不见；钉到 faint
      colorTextQuaternary: T.faint,
      colorTextPlaceholder: T.faint,
      colorBorder: T.line,
      colorBorderSecondary: T.line,
      colorBgLayout: T.bg,
      colorBgContainer: T.panel,
      colorBgElevated: T.panel,
      colorFillSecondary: T.sunk,
      colorFillTertiary: T.hover,

      fontFamily: FONT_STACK,
      // 零圆角：设计稿的唯一分隔手段是发丝线
      // 用户拍板：交互控件 2px 圆角，数据面（Card/Table/Modal 大容器）保持 0
      borderRadius: 4,
      borderRadiusLG: 6,
      borderRadiusSM: 4,
      borderRadiusXS: 4,
      fontSize: 14.5,
      fontSizeSM: 13,
      fontSizeLG: 17,
      controlHeight: 34,
      controlHeightSM: 28,
      lineWidth: 1,
      wireframe: false,
      boxShadow: 'none',
      // Segmented 选中项默认吃 boxShadowTertiary，设计契约零阴影
      boxShadowTertiary: 'none',
      boxShadowSecondary: dark
        ? '0 8px 24px rgba(0,0,0,.5)'
        : '0 8px 24px rgba(21,23,26,.12)',
      ...MOTION_TOKENS,
    },
    components: {
      Layout: { bodyBg: T.bg, headerBg: T.panel, siderBg: T.panel },
      Card: { colorBgContainer: T.panel, boxShadowTertiary: 'none' },
      Table: {
        headerBg: T.panel,
        headerColor: T.dim,
        rowHoverBg: T.hover,
        borderColor: T.line,
        headerSplitColor: 'transparent',
      },
      Button: { defaultBorderColor: T.line, primaryShadow: 'none', defaultShadow: 'none' },
      Tabs: { itemSelectedColor: T.ink, inkBarColor: T.accent, itemHoverColor: T.ink },
      Segmented: { itemSelectedBg: T.sel, itemSelectedColor: T.ink, boxShadowTertiary: 'none' },
      Modal: { contentBg: T.panel, headerBg: T.panel, borderRadiusLG: 10 },   // 与 --r-float 同步(v3 上调),别让配置源与 CSS 各说各话
      Drawer: { colorBgElevated: T.panel },
      Tooltip: { colorBgSpotlight: T.ink, colorTextLightSolid: T.panel },
      Menu: {
        itemSelectedBg: T.sel,
        itemSelectedColor: T.ink,
        itemHoverBg: T.hover,
        itemBorderRadius: 0,
        subMenuItemBorderRadius: 0,
      },
      Progress: { defaultColor: T.up, remainingColor: T.sunk },
      Input: { activeBorderColor: T.accent, hoverBorderColor: T.graphite },
      Select: { optionSelectedBg: T.sel },
      Switch: { colorPrimary: T.accent },
      // 未读数是「需要你注意」，不是「落后/风险」：走注意色而非 colorError(落后绿)
      Badge: { colorError: T.up, colorBgContainer: T.panel },
      // Alert 全站统一：白底 + 发丝线，语义色只落在左侧 3px 条与图标上，不整块铺底
      // （用户反馈：大面积红/绿底"很不严谨"）；具体左边条由 index.css 里的 .ant-alert 规则给
      Alert: {
        colorErrorBg: T.panel, colorErrorBorder: T.line,
        colorWarningBg: T.panel, colorWarningBorder: T.line,
        colorSuccessBg: T.panel, colorSuccessBorder: T.line,
        colorInfoBg: T.panel, colorInfoBorder: T.line,
        borderRadiusLG: 0,
      },
      Tag: { defaultBg: T.sunk, defaultColor: T.dim, borderRadiusSM: 4 },
    },
  };
}

export const appTheme = buildTheme(LIGHT);
export const appThemeDark = buildTheme(DARK, { dark: true });
export { LIGHT, DARK };
export default appTheme;
