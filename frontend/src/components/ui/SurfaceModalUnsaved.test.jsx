import React, { useState } from 'react';
import { render, cleanup, act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Form, Input, Modal } from 'antd';
import SurfaceModal from './SurfaceModal';
import { pendingUnsaved } from '../../utils/unsavedGuard';

/**
 * 表单弹层的未保存保护（2026-10-17 H4）
 * 旧行为：41 个 SurfaceModal 里只有 2 个传了 dirty，写了一半点遮罩 / Esc / × 就静默丢掉。
 * 现在：外壳自己听内含 antd Form 的「用户改过字段」事件（本次打开以来），
 * 脏时遮罩不关、关闭先问「放弃未保存的修改？」、切页守卫能查到；干净时零打扰；提交关闭后不再拦。
 */
let confirmSpy;
beforeEach(() => {
  confirmSpy = vi.spyOn(Modal, 'confirm');
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { confirmSpy.mockRestore(); Modal.destroyAll(); cleanup(); document.body.innerHTML = ''; });

const wrap = (ui) => render(<MemoryRouter initialEntries={['/kpis']}>{ui}</MemoryRouter>);

function Harness({ onCancel, keepOpenOnCancel = false, onSaved }) {
  const [open, setOpen] = useState(true);
  const [form] = Form.useForm();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>reopen</button>
      <SurfaceModal
        title="编辑"
        open={open}
        forceRender
        onCancel={() => { onCancel(); if (!keepOpenOnCancel) setOpen(false); }}
        onOk={() => form.submit()}
      >
        <Form form={form} onFinish={() => { onSaved?.(); setOpen(false); }}>
          <Form.Item name="name"><Input aria-label="名称" /></Form.Item>
        </Form>
      </SurfaceModal>
    </>
  );
}

const closeX = () => document.querySelector('.ant-modal-close');
const asked = () => confirmSpy.mock.calls.filter(([cfg]) => cfg && cfg.title === '放弃未保存的修改？').length;
// 确认框收起有动效，jsdom 里旧框节点可能还在：总是点最后弹出的那个
const clickLast = (text) => { const all = screen.getAllByText(text); fireEvent.click(all[all.length - 1]); };

test('干净时：点 × 直接关，不弹确认，切页守卫为空', async () => {
  const onCancel = vi.fn();
  wrap(<Harness onCancel={onCancel} />);
  expect(pendingUnsaved()).toBeNull();
  await act(async () => { fireEvent.click(closeX()); });
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(asked()).toBe(0);
});

test('改过字段后：× / Esc 先确认，「继续编辑」不关，「放弃修改」才关；遮罩不关；切页守卫能查到', async () => {
  const onCancel = vi.fn();
  wrap(<Harness onCancel={onCancel} />);
  await act(async () => { fireEvent.change(screen.getByLabelText('名称'), { target: { value: '写了一半' } }); });
  expect(pendingUnsaved()).toBeTruthy();

  // 遮罩：maskClosable 已关，点了不触发关闭
  const wrapEl = document.querySelector('.ant-modal-wrap');
  await act(async () => { fireEvent.mouseDown(wrapEl); fireEvent.mouseUp(wrapEl); fireEvent.click(wrapEl); });
  expect(onCancel).not.toHaveBeenCalled();

  expect(asked()).toBe(0);

  await act(async () => { fireEvent.click(closeX()); });
  await waitFor(() => expect(asked()).toBe(1));
  expect(onCancel).not.toHaveBeenCalled();
  await act(async () => { clickLast('继续编辑'); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(onCancel).not.toHaveBeenCalled();

  await act(async () => { fireEvent.keyDown(document.querySelector('.ant-modal-wrap'), { key: 'Escape', keyCode: 27 }); });
  await waitFor(() => expect(asked()).toBe(2));
  await act(async () => { clickLast('放弃修改'); });
  await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
});

test('提交成功关闭后：守卫撤销；再打开直接关不再询问', async () => {
  const onCancel = vi.fn();
  const onSaved = vi.fn();
  wrap(<Harness onCancel={onCancel} onSaved={onSaved} />);
  await act(async () => { fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新名称' } }); });
  expect(pendingUnsaved()).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByText(/确\s*定|OK/)); });
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(pendingUnsaved()).toBeNull());
  await act(async () => { fireEvent.click(screen.getByText('reopen')); });
  await act(async () => { fireEvent.click(closeX()); });
  expect(asked()).toBe(0);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('调用方显式 dirty={false}（自管守卫的弹层）：不接管', async () => {
  const onCancel = vi.fn();
  function SelfManaged() {
    return (
      <SurfaceModal title="x" open onCancel={onCancel} dirty={false}>
        <Form><Form.Item name="a"><Input aria-label="字段" /></Form.Item></Form>
      </SurfaceModal>
    );
  }
  wrap(<SelfManaged />);
  await act(async () => { fireEvent.change(screen.getByLabelText('字段'), { target: { value: 'v' } }); });
  await act(async () => { fireEvent.click(closeX()); });
  expect(asked()).toBe(0);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test('嵌套弹层：内层表单的改动不算外层的脏', async () => {
  const outerCancel = vi.fn();
  function Nested() {
    const [inner, setInner] = useState(true);
    return (
      <SurfaceModal title="外层" open onCancel={outerCancel} footer={null} wrapClassName="outer-wrap">
        <SurfaceModal title="内层" open={inner} onCancel={() => setInner(false)} wrapClassName="inner-wrap">
          <Form><Form.Item name="a"><Input aria-label="内层字段" /></Form.Item></Form>
        </SurfaceModal>
      </SurfaceModal>
    );
  }
  wrap(<Nested />);
  await act(async () => { fireEvent.change(screen.getByLabelText('内层字段'), { target: { value: 'v' } }); });
  // 内层是脏的
  await act(async () => { fireEvent.click(document.querySelector('.inner-wrap .ant-modal-close')); });
  await waitFor(() => expect(asked()).toBe(1));
  await act(async () => { clickLast('放弃修改'); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  // 外层不脏：直接关
  await act(async () => { fireEvent.click(document.querySelector('.outer-wrap .ant-modal-close')); });
  expect(asked()).toBe(1);
  expect(outerCancel).toHaveBeenCalledTimes(1);
});
