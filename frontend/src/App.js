import React, { Suspense, useState, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Alert, Spin } from 'antd';
import { AuthProvider } from './hooks/useAuth';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import PrivateRoute from './components/PrivateRoute';
import ErrorBoundary from './components/ErrorBoundary';

// 懒加载 + 版本失配自愈：发新版后旧 chunk 被删，仍开着旧标签页的用户点进懒加载路由会
// 报「Failed to fetch dynamically imported module」。此时自动刷新一次(index.html 为 no-store，
// 刷新即拿到最新 chunk hash)；10 秒内已刷过还失败则交给 ErrorBoundary，避免真·网络故障时无限刷新。
function lazyWithReload(factory) {
  return React.lazy(() =>
    factory().catch((err) => {
      const KEY = 'chunk_reload_at';
      const last = Number(sessionStorage.getItem(KEY) || 0);
      if (Date.now() - last > 10000) {
        sessionStorage.setItem(KEY, String(Date.now()));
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
const WorkPage = lazyWithReload(() => import('./pages/WorkPage'));
const ForecastPage = lazyWithReload(() => import('./pages/ForecastPage'));
const KpiPage = lazyWithReload(() => import('./pages/KpiPage'));
const ProjectPage = lazyWithReload(() => import('./pages/ProjectPage'));
const PerformancePage = lazyWithReload(() => import('./pages/PerformancePage'));
const MonthlyTaskPage = lazyWithReload(() => import('./pages/MonthlyTaskPage'));
const AchievementPage = lazyWithReload(() => import('./pages/AchievementPage'));
const SettlementPage = lazyWithReload(() => import('./pages/SettlementPage'));
const WeeklyReportPage = lazyWithReload(() => import('./pages/WeeklyReportPage'));
const DataEntryPage = lazyWithReload(() => import('./pages/DataEntryPage'));
const UserPage = lazyWithReload(() => import('./pages/UserPage'));
const DepartmentPage = lazyWithReload(() => import('./pages/DepartmentPage'));
const AuditLogPage = lazyWithReload(() => import('./pages/AuditLogPage'));
const ArchivePage = lazyWithReload(() => import('./pages/ArchivePage'));
const ActionItemsPage = lazyWithReload(() => import('./pages/ActionItemsPage'));
const RiskRegisterPage = lazyWithReload(() => import('./pages/RiskRegisterPage'));
const CpsPage = lazyWithReload(() => import('./pages/CpsPage'));
const AsoPage = lazyWithReload(() => import('./pages/AsoPage'));
const AgentAdminPage = lazyWithReload(() => import('./pages/AgentAdminPage'));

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
    const handler = (e) => {
      setDbReadOnly(true);
      setDbReadonlyMsg(e.detail?.message || '数据库暂时无法写入，系统正在自动恢复中');
      // 30秒后自动清除（可能已恢复）
      setTimeout(() => setDbReadOnly(false), 30000);
    };
    window.addEventListener('db-readonly', handler);
    return () => window.removeEventListener('db-readonly', handler);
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
        <Router>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<PrivateRoute><Layout /></PrivateRoute>}>
            <Route index element={<ErrorBoundary><Suspense fallback={<PageLoading />}><DashboardPage /></Suspense></ErrorBoundary>} />
            <Route path="today" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><TodayPage /></Suspense></ErrorBoundary>} />
            <Route path="week" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><WorkPage /></Suspense></ErrorBoundary>} />
            <Route path="forecast" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><ForecastPage /></Suspense></ErrorBoundary>} />
            <Route path="kpis" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><KpiPage /></Suspense></ErrorBoundary>} />
            <Route path="projects" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><ProjectPage /></Suspense></ErrorBoundary>} />
            <Route path="performances" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><PerformancePage /></Suspense></ErrorBoundary>} />
            <Route path="monthly-tasks" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><MonthlyTaskPage /></Suspense></ErrorBoundary>} />
            <Route path="achievements" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><AchievementPage /></Suspense></ErrorBoundary>} />
            <Route path="settlement" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><SettlementPage /></Suspense></ErrorBoundary>} />
            <Route path="weekly-reports" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><WeeklyReportPage /></Suspense></ErrorBoundary>} />
            <Route path="data-entry" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><DataEntryPage /></Suspense></ErrorBoundary>} />
            <Route path="users" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><UserPage /></Suspense></ErrorBoundary>} />
            <Route path="departments" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><DepartmentPage /></Suspense></ErrorBoundary>} />
            <Route path="audit-logs" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><AuditLogPage /></Suspense></ErrorBoundary>} />
            <Route path="archives" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><ArchivePage /></Suspense></ErrorBoundary>} />
            <Route path="action-items" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><ActionItemsPage /></Suspense></ErrorBoundary>} />
            <Route path="risks" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><RiskRegisterPage /></Suspense></ErrorBoundary>} />
            <Route path="cps/*" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><CpsPage /></Suspense></ErrorBoundary>} />
            <Route path="aso/*" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><AsoPage /></Suspense></ErrorBoundary>} />
            <Route path="agent-admin" element={<ErrorBoundary><Suspense fallback={<PageLoading />}><AgentAdminPage /></Suspense></ErrorBoundary>} />
          </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </ErrorBoundary>
    </AuthProvider>
  );
}

export default App;
