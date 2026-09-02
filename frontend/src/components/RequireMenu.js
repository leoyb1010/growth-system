import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { canSeeMenu, homeRouteFor } from '../permissions/ability';

/**
 * 路由级菜单守卫（2026-09-02 第七轮审计 S-5 收口）
 * ------------------------------------------------------------------
 * 侧栏与 ⌘K 已经按 canSeeMenu 收窄，页内写按钮也逐个挂上了权限点，但**直接敲地址**
 * 仍会把页面渲染出来 —— 督导访问 /users 看到的是一张真实的用户表格（后端的只读
 * 接口对他是通的），只是按钮都没了。这不是「被拒绝」，是「看起来能进」。
 *
 * 三层防护各司其职，缺一不可：
 *   · 侧栏/命令面板：不引导用户去点
 *   · 本组件：不让路由渲染出来
 *   · 页内按钮 + 后端权限：真正的判据
 *
 * 判据复用 canSeeMenu，与侧栏同一份事实源——两边分叉正是 FE-N4 被误判为「已修」的原因：
 * 当时改的是一份没人渲染的菜单数组，而真正的侧栏走的是另一条路。
 *
 * 越权访问不弹错、直接送回该账号自己的首页：地址栏里的路径多半来自旧书签或
 * 别人转发的链接，对当事人来说不是「操作失败」，只是「这页不归你看」。
 */
function RequireMenu({ menuKey, children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  // 认证态未就绪时不做判定，否则刷新页面会先把有权限的人踢走一次
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;

  if (!canSeeMenu(user.role, menuKey, user.cps_role, user.aso_role)) {
    const home = homeRouteFor(user.role, user.cps_role, user.aso_role);
    // 防重定向环：homeRouteFor 在「一个菜单都看不到」时会兜底返回 /cps，
    // 而 /cps 自己也挂着这道守卫 —— 两边一撞就是无限跳转，页面直接白屏。
    // 落点就是当前页时改为放行，让页面自己去显示后端的 403 文案：
    // 「进来看到一句『需要 X 权限』」远好过「白屏 + 浏览器卡在跳转里」。
    if (home !== location.pathname) return <Navigate to={home} replace />;
  }
  return children;
}

export default RequireMenu;
