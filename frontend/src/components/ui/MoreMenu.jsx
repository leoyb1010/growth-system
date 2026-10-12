import React from 'react';
import { Dropdown, Button } from 'antd';
import LedgerIcon from './LedgerIcon';

/**
 * 「···」更多操作（2026-10 界面改版：页头与详情页脚共用）
 * ------------------------------------------------------------------
 * 页头只留一个主按钮，低频操作都收进这里；详情页脚同理，删除永远排最后、用风险色（antd danger = --down）。
 *   items: [{ key, label, onClick, danger, disabled, hidden }]
 * hidden 的项不渲染；全部隐藏时整个按钮不渲染（不留一个点开是空的菜单）。
 */
export default function MoreMenu({ items = [], label = '更多操作', placement = 'bottomRight', className = '' }) {
  const visible = items.filter((it) => it && !it.hidden);
  if (!visible.length) return null;
  const menuItems = [];
  visible.forEach((it, i) => {
    // 危险操作前加一道分隔线，和普通操作分开
    if (it.danger && i > 0) menuItems.push({ type: 'divider', key: `d-${it.key}` });
    menuItems.push({ key: it.key, label: it.label, danger: !!it.danger, disabled: !!it.disabled });
  });
  const onClick = ({ key, domEvent }) => {
    if (domEvent && domEvent.stopPropagation) domEvent.stopPropagation();
    const hit = visible.find((it) => it.key === key);
    if (hit && hit.onClick) hit.onClick();
  };
  return (
    <Dropdown menu={{ items: menuItems, onClick }} trigger={['click']} placement={placement}>
      <Button className={`ui-control more-btn ${className}`.trim()} aria-label={label} title={label}
        icon={<LedgerIcon name="more" />} />
    </Dropdown>
  );
}
