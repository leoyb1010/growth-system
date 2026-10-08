import React, { useEffect, useState } from 'react';
import { Button, Input, Segmented, Select, Space } from 'antd';

export default function ReportingPeriodPicker({ year, quarter, mode, onChange, onCurrent, allowAllQuarters = false }) {
  const [draft, setDraft] = useState(year);
  useEffect(() => { setDraft(year); }, [year]);
  const commitYear = () => {
    const value = Number(draft);
    if (!Number.isInteger(value) || value < 2000 || value > 2199) { setDraft(year); return; }
    if (value !== year) onChange({ year: value });
  };
  return <Space wrap size={8} className="reporting-period-picker">
    <Input aria-label="年份" inputMode="numeric" value={draft} onChange={event => setDraft(event.target.value)} onBlur={commitYear}
      onPressEnter={event => event.currentTarget.blur()} style={{ width: 100 }} className="ui-field" />
    <Select aria-label="季度" value={quarter || ''} disabled={mode === 'year'} onChange={value => onChange({ quarter: value })}
      style={{ width: 110 }} className="ui-field" options={[
        ...(allowAllQuarters ? [{ value: '', label: '全部季度' }] : []),
        ...['Q1', 'Q2', 'Q3', 'Q4'].map(value => ({ value, label: value })),
      ]} />
    {mode !== undefined && <Segmented aria-label="统计口径" value={mode} onChange={value => onChange({ mode: value })}
      options={[{ label: '季度', value: 'quarter' }, { label: '全年累计', value: 'year' }]} className="ui-field" />}
    {onCurrent && <Button onClick={onCurrent} className="ui-control">回到当前季度</Button>}
  </Space>;
}
