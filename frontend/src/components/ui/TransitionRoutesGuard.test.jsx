import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, useNavigate, useLocation } from 'react-router-dom';

/**
 * 切页前的未保存守卫（2026-09-23 v1.101.0）
 * 旧行为：换页直接卸载当前页，填了一半的弹层 / 就地编辑静默丢失。
 * 现在：有登记的脏内容时先确认；取消 = 留在原页、地址栏换回；确认 = 照常换页。
 */
let answer;
vi.mock('../../utils/unsavedGuard', () => ({
  pendingUnsaved: () => (globalThis.__dirty ? '周报有 2 处修改未保存' : null),
  confirmDiscard: vi.fn(() => new Promise((resolve) => { answer = resolve; })),
}));

// eslint-disable-next-line import/first
import TransitionRoutes from './TransitionRoutes';
// eslint-disable-next-line import/first
import { confirmDiscard } from '../../utils/unsavedGuard';

let nav = null;
let lastPath = null;
function Probe({ label }) {
  nav = useNavigate();
  lastPath = useLocation().pathname;
  return <div data-testid="page">{label}</div>;
}

function mount() {
  delete document.startViewTransition;
  return render(
    <MemoryRouter initialEntries={['/a']}>
      <TransitionRoutes>
        <Route path="/a" element={<Probe label="A" />} />
        <Route path="/b" element={<Probe label="B" />} />
      </TransitionRoutes>
    </MemoryRouter>,
  );
}

describe('TransitionRoutes 未保存守卫', () => {
  beforeEach(() => { globalThis.__dirty = false; confirmDiscard.mockClear(); answer = null; });
  afterEach(() => cleanup());

  it('没有脏内容时照常换页，不弹确认', async () => {
    const { getByTestId } = mount();
    await act(async () => { nav('/b'); });
    expect(getByTestId('page').textContent).toBe('B');
    expect(confirmDiscard).not.toHaveBeenCalled();
  });

  it('有脏内容时先确认；选「继续编辑」留在原页且地址回到原页', async () => {
    globalThis.__dirty = true;
    const { getByTestId } = mount();
    await act(async () => { nav('/b'); });
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(getByTestId('page').textContent).toBe('A'); // 旧页仍挂着，内容还在
    await act(async () => { answer(false); });
    expect(getByTestId('page').textContent).toBe('A');
    expect(lastPath).toBe('/a');
  });

  it('有脏内容时选「放弃修改」才真正换页', async () => {
    globalThis.__dirty = true;
    const { getByTestId } = mount();
    await act(async () => { nav('/b'); });
    await act(async () => { answer(true); });
    expect(getByTestId('page').textContent).toBe('B');
  });
});
