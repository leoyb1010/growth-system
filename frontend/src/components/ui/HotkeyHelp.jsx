import React, { lazy, Suspense, useEffect, useState } from 'react';
import { useHotkeys } from '../../utils/hotkeys';

const OPEN_EVENT = 'leobms:hotkey-help';
/** 命令面板「快捷键」等入口调用：不必拿到组件实例 */
export function openHotkeyHelp() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_EVENT));
}

const Panel = lazy(() => import('./HotkeyHelpPanel').catch(() => ({ default: () => null })));

/**
 * 「快捷键」帮助（? 键 / ⌘K「快捷键」，居中弹层）。
 * 入口包里只留按键登记与开关；面板本体第一次打开时才加载。
 */
export default function HotkeyHelp() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const onOpen = () => { setMounted(true); setOpen(true); };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);
  useHotkeys([{
    keys: '?', desc: '打开本面板', group: '全局',
    match: (e) => e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey,
    handler: (e) => { e.preventDefault(); setMounted(true); setOpen(true); },
  }]);
  if (!mounted) return null;
  return <Suspense fallback={null}><Panel open={open} onClose={() => setOpen(false)} /></Suspense>;
}
