// Explicit opt-in. Unknown and reserved routes retain the existing visual defaults.
// 2026-10-17 补上 /insights（同一类漏登记；refinedScope.test.js 现在会拦）
// 2026-09-23 补上 /archives：漏在名单外时进归档页顶栏 48→42、侧栏 208→186，整个外壳跳一下
const ROUTES = new Set(['/', '/week', '/today', '/forecast', '/insights', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports', '/data-entry', '/agent-admin', '/departments', '/users', '/audit-logs', '/archives', '/login', '/register']);
export function isRefinedRoute(pathname) {
  return import.meta.env.VITE_UI_REFINED !== 'false'
    && (ROUTES.has(pathname) || pathname === '/cps' || pathname.startsWith('/cps/') || pathname === '/aso' || pathname.startsWith('/aso/'));
}
