import React, { Suspense } from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { MemoryRouter, Route, Outlet, useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import TransitionRoutes from './TransitionRoutes';

/**
 * 过渡层的 location 一致性闸门（2026-09-02 r7 审计 M-17）
 * ------------------------------------------------------------------
 * 承载性保证：Routes 渲染哪一页，那一页的 useLocation/useSearchParams 就只能看见
 * 哪一页的 URL。跨页深链（如「录入 → 录入项目」的 ?entry=new）全靠它——
 * 旧页若能在过渡这一帧读到新 URL，就会抢先消费并摘掉 entry，目标页永远弹不出表单。
 * 这条保证来自 react-router 内部（<Routes location> 会再套一层 LocationContext），
 * 升级路由库可能悄悄失效，所以钉在这里。
 */
const seen = [];

function Shell() {
  const loc = useLocation();
  seen.push({ who: 'shell', url: loc.pathname + loc.search });
  return <Outlet />;
}
function PageA({ onNav }) {
  const [sp] = useSearchParams();
  const loc = useLocation();
  const navigate = useNavigate();
  onNav(navigate);
  seen.push({ who: 'A', pathname: loc.pathname, search: loc.search, entry: sp.get('entry') });
  return <div>A</div>;
}
function PageB() {
  const [sp] = useSearchParams();
  const loc = useLocation();
  seen.push({ who: 'B', pathname: loc.pathname, search: loc.search, entry: sp.get('entry') });
  return <div>B</div>;
}

describe('TransitionRoutes 过渡期间的 location 归属', () => {
  beforeEach(() => { seen.length = 0; });

  it('过渡未完成时旧页读不到新 URL 的 query，完成后新页才读到', async () => {
    let runTransition = null;
    // jsdom 没有 View Transitions API；手动桩一个「回调受控」的实现，
    // 把「导航已发生、过渡还没落地」这一帧定格住，正是要检查的那一帧。
    document.startViewTransition = (cb) => {
      runTransition = cb;
      return {
        finished: Promise.resolve(),
        ready: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
        skipTransition() {},
      };
    };
    let navigate = null;
    render(
      <MemoryRouter initialEntries={['/a']}>
        <TransitionRoutes>
          {/* 与 App.js 同构：外层 Layout 壳 + Suspense 包住的懒加载页 */}
          <Route path="/" element={<Shell />}>
            <Route path="a" element={<Suspense fallback={<i />}><PageA onNav={(n) => { navigate = n; }} /></Suspense>} />
            <Route path="b" element={<Suspense fallback={<i />}><PageB /></Suspense>} />
          </Route>
        </TransitionRoutes>
      </MemoryRouter>
    );

    seen.length = 0;
    await act(async () => { navigate('/b?entry=new'); });
    // 过渡挂起中：仍然只有旧页在渲染，且它看到的是自己那一页的 URL
    expect(seen.some((r) => r.who === 'B')).toBe(false);
    seen.filter((r) => r.who === 'A').forEach((r) => {
      expect(r.pathname).toBe('/a');
      expect(r.search).toBe('');
      expect(r.entry).toBeNull();   // 关键：旧页绝不能看见 entry=new
    });

    seen.length = 0;
    await act(async () => { runTransition(); });
    const b = seen.find((r) => r.who === 'B');
    expect(b).toBeTruthy();
    expect(b.search).toBe('?entry=new');
    expect(b.entry).toBe('new');    // 深链参数完整地交给目标页
  });

  it('startViewTransition 抛错时降级为直接切页，不会卡在旧页', async () => {
    document.startViewTransition = () => { throw new Error('boom'); };
    let navigate = null;
    render(
      <MemoryRouter initialEntries={['/a']}>
        <TransitionRoutes>
          <Route path="/" element={<Shell />}>
            <Route path="a" element={<PageA onNav={(n) => { navigate = n; }} />} />
            <Route path="b" element={<PageB />} />
          </Route>
        </TransitionRoutes>
      </MemoryRouter>
    );
    seen.length = 0;
    await act(async () => { navigate('/b?entry=new'); });
    expect(seen.some((r) => r.who === 'B' && r.entry === 'new')).toBe(true);
  });
});
