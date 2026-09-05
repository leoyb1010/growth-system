import React from 'react';
import { Tooltip } from 'antd';
import useHealth from '../../hooks/useHealth';

/**
 * 数据库心跳点
 * ------------------------------------------------------------------
 * 设计稿 4.12：顶栏常驻一个心跳点，说明"这台机器现在能不能写"。
 * 走已有的 GET /health（不在 /api 限流内），30s 一次。
 * 只读或探测失败都置为落后色，与全局 db-readonly 告警条互为印证。
 * 2026-09-06：探针收成全站单例（hooks/useHealth），主控台状态条与这里共用同一次请求。
 */
export default function Heartbeat() {
  const state = useHealth();

  return (
    <Tooltip title={state.ms != null ? `${state.text} · 往返 ${state.ms}ms` : state.text}>
      <span
        className={state.ok ? 'heartbeat heartbeat-ok' : 'heartbeat'}
        role="status"
        aria-label={state.text}
      />
    </Tooltip>
  );
}
