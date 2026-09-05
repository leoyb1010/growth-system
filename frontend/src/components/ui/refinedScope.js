// Explicit opt-in. Unknown and reserved routes retain the existing visual defaults.
const ROUTES = new Set(['/', '/week', '/today', '/forecast', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports', '/data-entry', '/agent-admin', '/departments', '/users', '/audit-logs', '/login', '/register']);
export function isRefinedRoute(pathname) {
  return import.meta.env.VITE_UI_REFINED !== 'false'
    && (ROUTES.has(pathname) || pathname === '/cps' || pathname.startsWith('/cps/') || pathname === '/aso' || pathname.startsWith('/aso/'));
}
