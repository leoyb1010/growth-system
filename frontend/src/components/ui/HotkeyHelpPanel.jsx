import React, { useEffect, useState } from 'react';
import SurfaceModal from './SurfaceModal';
import { listHotkeys, subscribeHotkeys, useHotkeyScope } from '../../utils/hotkeys';

/** 「快捷键」帮助面板本体（按需加载，见 HotkeyHelp）。列出的是此刻注册表里真实存在的快捷键。 */
export default function HotkeyHelpPanel({ open, onClose }) {
  const [groups, setGroups] = useState(() => listHotkeys());
  useEffect(() => subscribeHotkeys(() => setGroups(listHotkeys())), []);
  useHotkeyScope('hotkey-help', open);
  return (
    <SurfaceModal title="快捷键" open={open} onCancel={onClose} footer={null} width={460} destroyOnHidden>
      <div className="hk-help" role="list" aria-label="已注册的快捷键">
        {groups.map(({ group, items }) => (
          <section key={group} className="hk-group" aria-label={group}>
            <h3 className="hk-group-t">{group}</h3>
            {items.map((it) => (
              <div key={it.keys} className="hk-row" role="listitem">
                <span className="hk-desc">{it.desc}</span>
                <kbd className="hk-keys">{it.keys}</kbd>
              </div>
            ))}
          </section>
        ))}
        <p className="hk-note">弹层打开时页面快捷键自动停用；输入框内不响应单键快捷键。</p>
      </div>
    </SurfaceModal>
  );
}
