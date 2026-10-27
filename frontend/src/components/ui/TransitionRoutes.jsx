import React, { useEffect, useRef, useState } from 'react';
import { Routes, useLocation, useNavigate } from 'react-router-dom';
import { flushSync } from 'react-dom';
import { pendingUnsaved, confirmDiscard } from '../../utils/unsavedGuard';

/**
 * 路由切换 crossfade（动效预算 ①）
 * ------------------------------------------------------------------
 * 用 View Transitions API：新旧页面 200ms 交叉淡入淡出，消除切页"闪白"。
 * 做法：Routes 渲染的是 displayLocation 而不是当前 location；location 变化时，
 * 在 document.startViewTransition 的回调里 flushSync 切换 displayLocation，
 * 浏览器就会给新旧两帧做交叉过渡。
 * 不支持的浏览器（或 reduced-motion）直接切换，零成本降级。
 * 只做淡切、不做位移——数据页切页是"换一张纸"，不是"翻页"。
 *
 * 【过渡窗口里的 location 一致性 —— 2026-09-02 r7 审计 M-17 的核对结论】
 * 审计怀疑：过渡这一帧里旧页仍挂载，而它的 useSearchParams() 读的是路由器的**新**
 * location，于是跨页深链 `?entry=new` 会被旧页先消费掉、摘掉参数，目标页再也弹不出表单。
 * 实测（react-router-dom 6.30.3，嵌套 Outlet + Suspense 结构，见同目录 .test.jsx）：
 * **不成立**。`<Routes location={x}>` 会给匹配出来的整棵子树再套一层自己的
 * LocationContext.Provider（react-router 源码 useRoutesImpl 末尾的
 * `if (locationArg && renderedMatches)` 分支），所以子页的 useLocation /
 * useSearchParams 拿到的是 displayLocation，也就是它自己那一页的 URL：
 *   导航发生、过渡未完成时旧页读到的是 ["/a", "", entry=null]；
 *   过渡回调 flushSync 之后才轮到新页读到 ["/b", "?entry=new", entry="new"]。
 * 这条「渲染哪一页就只看得见哪一页的 URL」是本组件的承载性保证，页面侧一切
 * entry 深链逻辑都建立在它之上；它是路由库内部实现，升级可能变——因此用同目录的
 * TransitionRoutes.test.jsx 把它钉死。测试一旦变红，修法是在这里自己套一层
 * UNSAFE_LocationContext.Provider 下发 displayLocation，而不是去改各个页面。
 */
export default function TransitionRoutes({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [displayLocation, setDisplayLocation] = useState(location);
  // 正在等「放弃未保存的修改？」确认时，同一次导航不重复询问
  const askingRef = useRef(null);
  const activeVtRef = useRef(null);

  useEffect(() => {
    if (location === displayLocation) return;
    // 只在路径变化时做过渡；同页只改 query/hash（筛选、页签）不淡切，否则每点一次筛选就闪一下
    const samePath = location.pathname === displayLocation.pathname;

    const commit = () => {
      const reduce = typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (samePath || reduce || typeof document.startViewTransition !== 'function') {
        setDisplayLocation(location);
        return;
      }
      // 只在切页过渡进行中挂 html.vt-route：CSS 据此给主区/顶栏/侧栏命名，只让主区淡切、顶栏侧栏不动。
      // 连点两次导航时后一次会跳过前一次：只由「最新那一次」负责摘掉标记，避免前一次提前摘掉。
      const root = document.documentElement;
      root.classList.add('vt-route');
      try {
        const vt = document.startViewTransition(() => {
          flushSync(() => setDisplayLocation(location));
        });
        activeVtRef.current = vt;
        const done = () => { if (activeVtRef.current === vt) { root.classList.remove('vt-route'); activeVtRef.current = null; } };
        // 过渡被浏览器中止（页面隐藏、连点导航）时 ready/finished 会 reject；切页本身已在回调里完成，吞掉即可，
        // 否则每次都是一条 unhandledrejection 上报
        vt?.ready?.catch?.(() => {});
        if (vt && vt.finished && typeof vt.finished.finally === 'function') vt.finished.finally(done).catch(() => {});
        else done();
      } catch (e) {
        root.classList.remove('vt-route');
        // 兜底：startViewTransition 在个别实现里可能抛（文档被卸载 / 实验开关关掉）。
        // 一旦抛出而这里不接住，displayLocation 就永远停在旧页——URL 已经换了、
        // 屏幕还是上一页，用户只能刷新。宁可不要动效也不能卡在半路。
        setDisplayLocation(location);
      }
    };

    // 未保存改动守卫（2026-09-23 v1.101.0）：换页会卸载当前页，填了一半的弹层/就地编辑随之丢失。
    // Routes 渲染的是 displayLocation，所以在这里先问一句：旧页此刻仍然挂着，内容还在。
    // 取消 = 把地址栏换回旧页（replace，不多留历史），页面原封不动。
    const pending = samePath ? null : pendingUnsaved();
    if (!pending) { commit(); return; }
    if (askingRef.current === location.key) return;
    askingRef.current = location.key;
    let alive = true;
    confirmDiscard({ content: pending }).then((leave) => {
      askingRef.current = null;
      if (!alive) return;
      if (leave) commit();
      else navigate(displayLocation, { replace: true, state: displayLocation.state });
    });
    return () => { alive = false; };
    // navigate 在同一 Router 内身份稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, displayLocation]);

  return <Routes location={displayLocation}>{children}</Routes>;
}
