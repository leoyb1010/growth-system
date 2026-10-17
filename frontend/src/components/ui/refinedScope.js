// 2026-10 收编：精修层（styles/refined.css）已并入基础层，不再靠 .ui-refined 类 + 路由白名单逐页开启 ——
// 白名单漏过 /archives、/insights（外壳跳一下），新页面也总要记得来这里登记。VITE_UI_REFINED 开关一并删除。
// 导出保留给旧调用方（Layout / SurfaceModal / Sparkline），恒为 true；调用方可在各自改动时顺手去掉。
export function isRefinedRoute() {
  return true;
}
