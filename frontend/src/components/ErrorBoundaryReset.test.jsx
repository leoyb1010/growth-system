import React from 'react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import ErrorBoundary from './ErrorBoundary';

// 页面崩了之后：换地址（路由或查询参数）自动恢复；同一地址不自己反复重试；路由外的顶层边界照常工作
let shouldThrow = true;
function Boom() {
  if (shouldThrow) throw new Error('boom');
  return <div>页面正常</div>;
}
let nav;
function NavGrab() { nav = useNavigate(); return null; }

// React 开发版会把边界接住的错误再派发成 window error 事件，jsdom 照单打印整段堆栈 —— 测试里吞掉，只看断言
const swallow = (e) => e.preventDefault();
beforeAll(() => window.addEventListener('error', swallow));
afterAll(() => window.removeEventListener('error', swallow));
afterEach(() => { cleanup(); shouldThrow = true; vi.restoreAllMocks(); });

function mountAt(url) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return render(
    <MemoryRouter initialEntries={[url]}>
      <NavGrab />
      <Routes>
        <Route path="/cps" element={<ErrorBoundary><Boom /></ErrorBoundary>} />
        <Route path="/week" element={<ErrorBoundary><Boom /></ErrorBoundary>} />
      </Routes>
    </MemoryRouter>,
  );
}

test('换查询参数后自动恢复', () => {
  mountAt('/cps?tab=a');
  expect(screen.getByText('页面出了点问题')).toBeTruthy();
  shouldThrow = false;
  act(() => nav('/cps?tab=b'));
  expect(screen.getByText('页面正常')).toBeTruthy();
});

test('地址没变就停在错误态（不因无关重渲染反复重试）', () => {
  const { rerender } = mountAt('/cps?tab=a');
  shouldThrow = false;
  rerender(
    <MemoryRouter initialEntries={['/cps?tab=a']}>
      <NavGrab />
      <Routes><Route path="/cps" element={<ErrorBoundary><Boom /></ErrorBoundary>} /></Routes>
    </MemoryRouter>,
  );
  expect(screen.getByText('页面出了点问题')).toBeTruthy();
});

test('换地址后仍然出错：显示错误态，不死循环', () => {
  mountAt('/cps?tab=a');
  act(() => nav('/cps?tab=b'));
  expect(screen.getByText('页面出了点问题')).toBeTruthy();
});

test('路由外（App 顶层）照常可用', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<ErrorBoundary><Boom /></ErrorBoundary>);
  expect(screen.getByText('页面出了点问题')).toBeTruthy();
});
