import React, { Suspense, useState, useEffect } from 'react';
import { BrowserRouter as Router, Route, Navigate } from 'react-router-dom';
import TransitionRoutes from './components/ui/TransitionRoutes';
import { Alert, Spin } from 'antd';
import { AuthProvider } from './hooks/useAuth';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import PrivateRoute from './components/PrivateRoute';
import RequireMenu from './components/RequireMenu';
import ErrorBoundary from './components/ErrorBoundary';

// 懒加载 + 版本失配自愈：发新版后旧 chunk 被删，仍开着旧标签页的用户点进懒加载路由会
// 报「Failed to fetch dynamically imported module」。此时自动刷新一次(index.html 为 no-store，
// 刷新即拿到最新 chunk hash)；10 秒内已刷过还失败则交给 ErrorBoundary，避免真·网络故障时无限刷新。
//
// 与 ErrorBoundary 的分工（2026-09-02 r7 复核，两者不打架）：
//   这里只负责「自动重来一次」，10s 防抖用完就把原错误抛出去；
//   ErrorBoundary 接住后会识别出这是 chunk 加载失败，只给「刷新页面」一个按钮 ——
//   因为 React.lazy 缓存了 rejected 的 promise，重置 hasError 原地必然再抛，
//   所谓「恢复」对它无效。两边都不会再触发自动刷新，不存在循环。
function lazyWithReload(factory) {
  return React.lazy(() =>
    factory().catch((err) => {
      const KEY = 'chunk_reload_at';
      // 隐私模式下 sessionStorage 可能直接抛：读写都要兜住，
      // 否则防抖本身变成新的报错，反而盖掉真正的 chunk 错误。
      let last = 0;
      try { last = Number(sessionStorage.getItem(KEY) || 0); } catch (e) { last = 0; }
      if (Date.now() - last > 10000) {
        let marked = false;
        try { sessionStorage.setItem(KEY, String(Date.now())); marked = true; } catch (e) { marked = false; }
        // 标记写不进去（隐私模式/存储禁用）就**不要**自动刷新：
        // 没有防抖记录的刷新会一次次重来，直接变成无限刷新。宁可交给 ErrorBoundary 让用户手动刷。
        if (!marked) throw err;
        window.location.reload();
        return new Promise(() => {}); // 挂起，等待 reload 接管
      }
      throw err;
    })
  );
}

// 代码分割：懒加载页面组件
const DashboardPage = lazyWithReload(() => import('./pages/DashboardPage'));
const TodayPage = lazyWithReload(() => import('./pages/TodayPage'));
const WeekPage = lazyWithReload(() => import('./pages/WeekPage'));
const ForecastPage = lazyWithReload(() => import('./pages/ForecastPage'));
const KpiPage = lazyWithReload(() => import('./pages/KpiPage'));
const ProjectPage = lazyWithReload(() => import('./pages/ProjectPage'));
const MonthlyTaskPage = lazyWithReload(() => import('./pages/MonthlyTaskPage'));
const AchievementPage = lazyWithReload(() => import('./pages/AchievementPage'));
const WeeklyReportPage = lazyWithReload(() => import('./pages/WeeklyReportPage'));
const DataEntryPage = lazyWithReload(() => import('./pages/DataEntryPage'));
const UserPage = lazyWithReload(() => import('./pages/UserPage'));
const DepartmentPage = lazyWithReload(() => import('./pages/DepartmentPage'));
const AuditLogPage = lazyWithReload(() => import('./pages/AuditLogPage'));
const ArchivePage = lazyWithReload(() => import('./pages/ArchivePage'));
const CpsPage = lazyWithReload(() => import('./pages/CpsPage'));
const AsoPage = lazyWithReload(() => import('./pages/AsoPage'));
const AgentAdminPage = lazyWithReload(() => import('./pages/AgentAdminPage'));
const InsightsPage = lazyWithReload(() => import('./pages/InsightsPage'));

// 页面加载 Spinner
const PageLoading = () => (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '50vh' }}>
    <Spin />
  </div>
);

function App() {
  const [dbReadOnly, setDbReadOnly] = useState(false);
  const [dbReadonlyMsg, setDbReadonlyMsg] = useState('');

  useEffect(() => {
    let timer = null;
    const handler = (e) => {
      setDbReadOnly(true);
      setDbReadonlyMsg(e.detail?.message || '数据库暂时无法写入，系统正在自动恢复中');
      // 30 秒内没有新的只读事件才自动收起（可能已恢复）；每次新事件重新计时
      clearTimeout(timer);
      timer = setTimeout(() => setDbReadOnly(false), 30000);
    };
    window.addEventListener('db-readonly', handler);
    return () => { clearTimeout(timer); window.removeEventListener('db-readonly', handler); };
  }, []);

  return (
    <AuthProvider>
      {dbReadOnly && (
        <Alert
          message="⚠️ 数据库写入异常"
          description={dbReadonlyMsg}
          type="error"
          showIcon
          closable
          style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 10000, borderRadius: 0 }}
          onClose={() => setDbReadOnly(false)}
        />
      )}
      <ErrorBoundary>
        <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <TransitionRoutes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<PrivateRoute><Layout /></PrivateRoute>}>
            <Route index element={<RequireMenu menuKey="/"><ErrorBoundary><Suspense fallback={<PageLoading />}><DashboardPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="today" element={<RequireMenu menuKey="/today"><ErrorBoundary><Suspense fallback={<PageLoading />}><TodayPage /></Suspense></ErrorBoundary></RequireMenu>} />
            {/* /week 曾套一层「周 / 月度 / 季度」Tabs 壳（WorkPage），月度、季度两个 tab 渲染的
                就是导航里已有的月度重点、季度成果 —— 与已撤掉的月度复盘同一种重复。直接渲染本周管理。 */}
            <Route path="week" element={<RequireMenu menuKey="/week"><ErrorBoundary><Suspense fallback={<PageLoading />}><WeekPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="forecast" element={<RequireMenu menuKey="/forecast"><ErrorBoundary><Suspense fallback={<PageLoading />}><ForecastPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="insights" element={<RequireMenu menuKey="/insights"><ErrorBoundary><Suspense fallback={<PageLoading />}><InsightsPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="kpis" element={<RequireMenu menuKey="/kpis"><ErrorBoundary><Suspense fallback={<PageLoading />}><KpiPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="projects" element={<RequireMenu menuKey="/projects"><ErrorBoundary><Suspense fallback={<PageLoading />}><ProjectPage /></Suspense></ErrorBoundary></RequireMenu>} />
            {/* 业务线业绩已并入「指标与目标」的页签，这里只留老直链的去处（同 settlement / action-items / risks） */}
            <Route path="performances" element={<Navigate to="/kpis?tab=performance" replace />} />
            <Route path="monthly-tasks" element={<RequireMenu menuKey="/monthly-tasks"><ErrorBoundary><Suspense fallback={<PageLoading />}><MonthlyTaskPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="achievements" element={<RequireMenu menuKey="/achievements"><ErrorBoundary><Suspense fallback={<PageLoading />}><AchievementPage /></Suspense></ErrorBoundary></RequireMenu>} />
            {/* 月度复盘只是「月度重点 + 季度成果」的 Tabs 外壳，两个页面本身就在导航里，
                属于纯重复入口。路由保留做重定向，旧书签与历史链接不会 404。 */}
            <Route path="settlement" element={<Navigate to="/monthly-tasks" replace />} />
            <Route path="weekly-reports" element={<RequireMenu menuKey="/weekly-reports"><ErrorBoundary><Suspense fallback={<PageLoading />}><WeeklyReportPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="data-entry" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><DataEntryPage /></Suspense></ErrorBoundary>} />
            <Route path="users" element={<RequireMenu menuKey="/users"><ErrorBoundary><Suspense fallback={<PageLoading />}><UserPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="departments" element={<RequireMenu menuKey="/departments"><ErrorBoundary><Suspense fallback={<PageLoading />}><DepartmentPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="audit-logs" element={<RequireMenu menuKey="/audit-logs"><ErrorBoundary><Suspense fallback={<PageLoading />}><AuditLogPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="archives" element={<RequireMenu menuKey="/archives"><ErrorBoundary><Suspense fallback={<PageLoading />}><ArchivePage /></Suspense></ErrorBoundary></RequireMenu>} />
            {/* 行动项与风险台账收进「重点工作」的项目详情（风险与行动 页签）：
                它们本来就是某一项工作的附属，脱离项目单独看没有上下文。
                跨项目汇总在主控台风险区。路由保留重定向。 */}
            <Route path="action-items" element={<Navigate to="/projects" replace />} />
            <Route path="risks" element={<Navigate to="/projects" replace />} />
            <Route path="cps/*" element={<RequireMenu menuKey="/cps"><ErrorBoundary><Suspense fallback={<PageLoading />}><CpsPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="aso/*" element={<RequireMenu menuKey="/aso"><ErrorBoundary><Suspense fallback={<PageLoading />}><AsoPage /></Suspense></ErrorBoundary></RequireMenu>} />
            <Route path="agent-admin" element={<RequireMenu menuKey="/agent-admin"><ErrorBoundary><Suspense fallback={<PageLoading />}><AgentAdminPage /></Suspense></ErrorBoundary></RequireMenu>} />
          </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </TransitionRoutes>
        </Router>
      </ErrorBoundary>
    </AuthProvider>
  );
}

export default App;
