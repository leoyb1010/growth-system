import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('../../hooks/useAuth', () => ({ api: { get: vi.fn(() => Promise.resolve({ code: 0, data: [] })) } }));
vi.mock('../../hooks/useReducedMotion', () => ({ default: () => true }));
import CommandPalette from './CommandPalette';
import { matchCommand, orderCommands, pushRecent, readRecent } from '../../utils/commandPalette';

const COMMANDS = [
  { key: '/', label: '经营主控台', run: () => '/' },
  { key: '/week', label: '本周管理', run: () => '/week' },
  { key: '/forecast', label: '经营预测', run: () => '/forecast' },
  { key: '/kpis', label: '指标与目标', run: () => '/kpis' },
  { key: 'ai', label: '问 AI', keywords: 'ai copilot', run: () => null },
];
const labels = (container) => [...container.querySelectorAll('.cp-item .cp-label')].map((n) => n.textContent);
const kinds = (container) => [...container.querySelectorAll('.cp-item .cp-kind')].map((n) => n.textContent);

describe('命令面板：拼音别名 + 最近使用', () => {
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('拼音首字母 / 全拼都能命中，前缀命中排在前面', () => {
    expect(matchCommand(COMMANDS[2], 'jyyc')).toBe(true);
    expect(matchCommand(COMMANDS[2], 'jingyingyuce')).toBe(true);
    expect(matchCommand(COMMANDS[2], 'xyz')).toBe(false);
    expect(orderCommands(COMMANDS, 'jy').map((c) => c.key)).toEqual(['/', '/forecast']);
    expect(orderCommands(COMMANDS, '预测').map((c) => c.key)).toEqual(['/forecast']);
  });

  it('输入拼音首字母，面板里只剩对应页面', () => {
    const { container, getByRole } = render(<CommandPalette open onClose={() => {}} commands={COMMANDS} />);
    fireEvent.change(getByRole('combobox'), { target: { value: 'zbymb' } });
    expect(labels(container)).toEqual(['指标与目标']);
  });

  it('执行过的命令下次打开置顶并标「最近」', () => {
    const onClose = vi.fn();
    const view = render(<CommandPalette open onClose={onClose} commands={COMMANDS} />);
    fireEvent.change(view.getByRole('combobox'), { target: { value: 'jyyc' } });
    fireEvent.keyDown(view.getByRole('combobox'), { key: 'Enter' });
    expect(onClose).toHaveBeenCalledWith('/forecast');
    expect(readRecent()).toEqual(['/forecast']);
    view.rerender(<CommandPalette open={false} onClose={onClose} commands={COMMANDS} />);
    act(() => { view.rerender(<CommandPalette open onClose={onClose} commands={COMMANDS} />); });
    expect(labels(view.container)[0]).toBe('经营预测');
    expect(kinds(view.container)[0]).toBe('最近');
    expect(labels(view.container).filter((l) => l === '经营预测')).toHaveLength(1);
  });

  it('最近使用最多 5 条、去重、新的在前', () => {
    for (const k of ['a', 'b', 'c', 'a', 'd', 'e', 'f']) pushRecent(k);
    expect(readRecent()).toEqual(['f', 'e', 'd', 'a', 'c']);
  });

  it('存储被禁 / 内容损坏时不抛错，退回原顺序', () => {
    localStorage.setItem('leobms_cp_recent', '{bad json');
    expect(readRecent()).toEqual([]);
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readRecent(broken)).toEqual([]);
    expect(() => pushRecent('/week', broken)).not.toThrow();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const { container } = render(<CommandPalette open onClose={() => {}} commands={COMMANDS} />);
    expect(labels(container)).toEqual(COMMANDS.map((c) => c.label));
  });
});
