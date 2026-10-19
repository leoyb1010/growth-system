import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * 今日更新弹层
 *  队列边界（2026-09-23 复审）：
 *  ① 按 K 回到刚保存过的条目：必须用服务器返回的新版本号再存（旧版用前端时间戳 → 必然 409）
 *  ② 保存最后一条时别的条目还有草稿：不许随弹层一起关掉，切到有草稿的那条
 *  2026-10 改版：
 *  ③ 单条打开（不传队列）只有「保存」，没有「保存并下一条」
 *  ④ 三项输入 + 「更多」；状态含「阻塞中」；手抄的 [MM/DD] 去掉；下一步写进 next_action；回执不出现表名
 *  ⑤ 409 显示冲突提示，不报「保存失败」
 */
const h = vi.hoisted(() => ({ put: null, info: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ api: { put: (...a) => h.put(...a), post: vi.fn(() => Promise.resolve({ code: 0 })) } }));
vi.mock('./PanelModal', () => ({
  default: ({ open, title, subtitle, children, footer }) => (open ? <div><div>{title}</div><div data-testid="sub">{subtitle}</div>{children}{footer}</div> : null),
  useGuardedClose: (_dirty, onClose) => onClose,
}));
vi.mock('antd', () => {
  const TextArea = React.forwardRef(({ value, onChange, placeholder, id }, ref) => <textarea ref={ref} id={id} value={value} onChange={onChange} placeholder={placeholder} />);
  return {
    Input: { TextArea },
    Slider: () => null,
    InputNumber: ({ value, onChange, 'aria-label': label }) => <input aria-label={label || '进度数值'} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />,
    DatePicker: ({ id, value, onChange }) => <input type="date" id={id} value={value ? value.format('YYYY-MM-DD') : ''} onChange={(e) => onChange(e.target.value ? dayjs(e.target.value) : null)} />,
    message: { success: (...a) => h.success(...a), info: (...a) => h.info(...a), warning: vi.fn(), error: (...a) => h.error(...a) },
  };
});
import TodayUpdateDrawer from './TodayUpdateDrawer';
import dayjs from 'dayjs';

const A = { id: 1, name: 'A 项目', progress_pct: 10, status: '进行中', updated_at: 'v1' };
const B = { id: 2, name: 'B 项目', progress_pct: 50, status: '进行中', updated_at: 'w1' };

function Harness({ onSaved, onClose, queue = [A, B] }) {
  const [item, setItem] = useState(A);
  return <TodayUpdateDrawer open item={item} queue={queue} onNext={setItem} onSaved={onSaved} onClose={onClose} />;
}
const noteBox = () => screen.getByPlaceholderText(/今天推进了什么/);
const typeNote = (text) => fireEvent.change(noteBox(), { target: { value: text } });
const press = (key, extra = {}) => act(() => { fireEvent.keyDown(document.body, { key, ...extra }); });
const sub = () => screen.getByTestId('sub').textContent;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  h.info.mockClear(); h.success.mockClear(); h.error.mockClear();
  h.put = vi.fn((url) => Promise.resolve({ code: 0, data: url.includes('/1/') ? { id: 1, progress_pct: 10, status: '进行中', updated_at: 'v2' } : { id: 2, progress_pct: 50, status: '进行中', updated_at: 'w2' } }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('① 存完 A 去 B，再按 K 回 A 重存：带服务器的新版本号 v2', async () => {
  const onSaved = vi.fn();
  render(<Harness onSaved={onSaved} onClose={vi.fn()} />);
  typeNote('第一次');
  await act(async () => { fireEvent.click(screen.getByText('保存并下一条')); });
  expect(h.put.mock.calls[0][1].updated_at).toBe('v1');
  expect(onSaved.mock.calls[0][1].updated_at).toBe('v2');
  expect(sub()).toMatch(/B 项目/);
  press('k');
  expect(sub()).toMatch(/A 项目/);
  typeNote('第二次');
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  expect(h.put.mock.calls[1][1].updated_at).toBe('v2');
});

test('② A 写了草稿按 J 去 B，B 保存：不关弹层，切回有草稿的 A，草稿还在', async () => {
  const onClose = vi.fn();
  render(<Harness onSaved={vi.fn()} onClose={onClose} />);
  typeNote('A 的草稿');
  fireEvent.blur(noteBox());
  press('j');
  expect(sub()).toMatch(/B 项目/);
  typeNote('B 的进展');
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  expect(onClose).not.toHaveBeenCalled();
  expect(sub()).toMatch(/A 项目/);
  expect(noteBox().value).toBe('A 的草稿');
  expect(h.info).toHaveBeenCalledWith(expect.stringMatching(/还有 1 条草稿没保存/));
});

test('③ 单条打开：只有「保存」，没有「保存并下一条」；J/K 不切条', async () => {
  const onClose = vi.fn();
  render(<TodayUpdateDrawer open item={A} onClose={onClose} onSaved={vi.fn()} />);
  expect(screen.queryByText('保存并下一条')).toBeNull();
  expect(screen.queryByText('跳过，下一条')).toBeNull();
  const save = screen.getByText('保存');
  expect(save.className).toMatch(/tu-btn-primary/);
  expect(save.disabled).toBe(true);
  typeNote('写了点');
  expect(save.disabled).toBe(false);
  await act(async () => { fireEvent.click(save); });
  expect(h.put).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('③b 队列只有 1 条时也按单条处理', () => {
  render(<TodayUpdateDrawer open item={A} queue={[A]} onNext={vi.fn()} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.queryByText('保存并下一条')).toBeNull();
  expect(screen.queryByRole('img', { name: /共 1 条/ })).toBeNull();
});

test('④ 状态含阻塞中；手抄的日期去掉；「更多」里的下一步与风险随保存提交；回执不出现表名', async () => {
  const { container } = render(<TodayUpdateDrawer open item={A} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getByRole('button', { name: /阻塞中/ })).toBeTruthy();
  expect(container.textContent).toMatch(/保存后进入本周周报/);
  expect(container.textContent).not.toMatch(/project_update_logs|audit_logs|projects（/);
  // 风险 / 下一步默认折叠
  expect(screen.queryByPlaceholderText(/下一步谁做什么/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /阻塞中/ }));
  typeNote('[10/12] 法务约了周三');
  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  fireEvent.change(screen.getByPlaceholderText(/下一步谁做什么/), { target: { value: '周三过合同' } });
  fireEvent.change(screen.getByPlaceholderText(/有阻塞/), { target: { value: '法务排队' } });
  fireEvent.change(screen.getByLabelText('进度数值'), { target: { value: '42' } });
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  const payload = h.put.mock.calls[0][1];
  expect(payload).toMatchObject({ status: '阻塞中', weekly_progress: '法务约了周三', next_action: '周三过合同', risk_desc: '法务排队', progress_pct: 42, updated_at: 'v1' });
});

test('⑤ 409：显示冲突提示，不弹「保存失败」，弹层不关', async () => {
  const onClose = vi.fn();
  h.put = vi.fn(() => Promise.reject({ code: 409, __status: 409, message: '数据已被他人修改，请刷新页面后重试' }));
  render(<TodayUpdateDrawer open item={A} onClose={onClose} onSaved={vi.fn()} />);
  typeNote('写了点');
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  expect(screen.getByRole('alert').textContent).toMatch(/被别人改过/);
  expect(h.error).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

const OPS = { ...A, management_mode: 'continuous', goal_period: { year: 2027, quarter: 'Q1' }, next_action: '保留原动作', action_due_date: '2027-01-15', cycle_goal: { year: 2027, quarter: 'Q1', metric_name: '有效渠道', target_value: 20, actual_value: 5, unit: '家' } };

test('持续运营更新真实结果：保留历史percent，只提交所选周期实际值和动作日期', async () => {
  render(<TodayUpdateDrawer open item={OPS} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.queryByLabelText('进度数值')).toBeNull();
  expect(screen.getByPlaceholderText(/下一步谁做什么/).value).toBe('保留原动作');
  expect(screen.getByLabelText('动作截止日').value).toBe('2027-01-15');
  expect(screen.getByText('保存').disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('本季实际值'), { target: { value: '8' } });
  typeNote('新增三家，实际结果已核验');
  fireEvent.change(screen.getByLabelText('动作截止日'), { target: { value: '2027-01-20' } });
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  const payload = h.put.mock.calls[0][1];
  expect(payload.cycle_goal).toEqual({ year: 2027, quarter: 'Q1', actual_value: 8 });
  expect(payload.action_due_date).toBe('2027-01-20');
  expect(payload).not.toHaveProperty('progress_pct');
  expect(payload.next_action).toBe('保留原动作');
});

test('新季度没有目标也能记录进展，不把历史percent换算成新目标', async () => {
  render(<TodayUpdateDrawer open item={{ ...OPS, cycle_goal: null, goal_period: { year: 2027, quarter: 'Q2' } }} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.queryByLabelText('本季实际值')).toBeNull();
  typeNote('开始第二季度运营复盘');
  await act(async () => { fireEvent.click(screen.getByText('保存')); });
  expect(h.put.mock.calls[0][1]).toMatchObject({ goal_period: { year: 2027, quarter: 'Q2' }, weekly_progress: '开始第二季度运营复盘' });
  expect(h.put.mock.calls[0][1]).not.toHaveProperty('cycle_goal');
  expect(h.put.mock.calls[0][1]).not.toHaveProperty('progress_pct');
});
