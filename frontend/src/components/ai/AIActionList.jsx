import React from 'react';
import { Button } from 'antd';
import LedgerIcon from '../ui/LedgerIcon';

const ICON_MAP = {
  view_risk: <LedgerIcon name="alert" />,
  view_closure: <LedgerIcon name="checkCircle" />,
  generate_brief: <LedgerIcon name="report" />,
  view_stale: <LedgerIcon name="bolt" />,
  view_behind: <LedgerIcon name="dashboard" />,
  view_owner_load: <LedgerIcon name="team" />,
  view_high_risk: <LedgerIcon name="alert" />,
  view_stale_3d: <LedgerIcon name="bolt" />,
  generate_agenda: <LedgerIcon name="report" />,
  prepare_meeting: <LedgerIcon name="report" />,
  fill_gaps: <LedgerIcon name="checkCircle" />,
  push_stale: <LedgerIcon name="bolt" />,
  copy_brief: <LedgerIcon name="report" />,
  generate_report: <LedgerIcon name="report" />,
};

/**
 * AI 快捷动作列表
 */
export default function AIActionList({ actions = [], onAction }) {
  if (!actions.length) return null;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 4px' }}>
      {actions.map((action, i) => (
        <Button
          key={action.key || i}
          size="small"
          icon={ICON_MAP[action.key]}
          onClick={() => onAction?.(action)}
          style={{ fontSize: 'var(--fs-5)', borderRadius: 0 }}
         className="ui-control">
          {action.label}
        </Button>
      ))}
    </div>
  );
}
