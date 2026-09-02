import { describe, it, expect, vi } from 'vitest';
import { notifyFetchError } from './constants';

/**
 * 取数失败提示的分流闸门（2026-09-02 r7 审计 M-18）
 * ------------------------------------------------------------------
 * 拦截器会把「没拿到响应」的失败标成 __kind: timeout / offline / canceled，
 * 这里保证每一类都落到自己的文案上。以前靠正则匹配 axios 的英文 message 分流，
 * 而 message 早被拦截器抹成了「请求失败」，两个分支成了死代码 ——
 * 用户不管超时还是断网都只看到「xx失败：请求失败」。
 */
const stub = () => ({ error: vi.fn() });

describe('notifyFetchError 按可靠字段分流', () => {
  it('超时说超时', () => {
    const m = stub();
    const text = notifyFetchError({ message: '请求超时', __status: 0, __kind: 'timeout' }, '导入失败', m);
    expect(text).toContain('超时');
    expect(text).not.toContain('请求失败：');
    expect(m.error).toHaveBeenCalledWith(text);
  });

  it('断网说断网', () => {
    const m = stub();
    const text = notifyFetchError({ message: '连不上服务器', __status: 0, __kind: 'offline' }, '保存失败', m);
    expect(text).toContain('连不上服务器');
    expect(text).not.toContain('超时');
  });

  it('主动取消不弹提示', () => {
    const m = stub();
    const text = notifyFetchError({ message: '请求已取消', __status: 0, __kind: 'canceled' }, '加载失败', m);
    expect(text).toBe('');
    expect(m.error).not.toHaveBeenCalled();
  });

  it('403 讲权限，401 讲登录态', () => {
    expect(notifyFetchError({ code: 403, message: '需要 cps.admin 权限', __status: 403 }, '加载失败', stub()))
      .toContain('权限');
    expect(notifyFetchError({ code: 1, message: '未授权', __status: 401 }, '加载失败', stub()))
      .toContain('登录状态已过期');
  });

  it('5xx 认 HTTP 状态而不是业务码', () => {
    // 后端 500 的响应体通常是 { code: 1, message: '获取成果列表失败' }，
    // 只看 code 会把服务端故障当成普通业务失败播出去
    const text = notifyFetchError({ code: 1, message: '获取成果列表失败', __status: 500, __kind: 'http' }, '加载失败', stub());
    expect(text).toContain('500');
    expect(text).toContain('服务端出错');
  });

  it('业务错误照旧带出后端文案', () => {
    const text = notifyFetchError({ code: 1, message: '该日期已存在记录', __status: 400, __kind: 'http' }, '保存失败', stub());
    expect(text).toBe('保存失败：该日期已存在记录');
  });
});
