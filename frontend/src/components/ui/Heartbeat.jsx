import React, { useEffect, useState } from 'react';
import { Tooltip } from 'antd';

/**
 * 数据库心跳点
 * ------------------------------------------------------------------
 * 设计稿 4.12：顶栏常驻一个心跳点，说明"这台机器现在能不能写"。
 * 走已有的 GET /health（不在 /api 限流内），30s 一次。
 * 只读或探测失败都置为落后色，与全局 db-readonly 告警条互为印证。
 */
const PERIOD = 30000;

export default function Heartbeat() {
  const [state, setState] = useState({ ok: true, text: '数据库可写' });

  useEffect(() => {
    let alive = true;
    const ping = () => {
      fetch('/health', { credentials: 'same-origin' })
        .then((r) => r.json())
        .then((j) => {
          if (!alive) return;
          const writable = j?.data?.db_writable !== false;
          setState({ ok: writable, text: writable ? '数据库可写' : '数据库只读，写入不可用' });
        })
        .catch(() => { if (alive) setState({ ok: false, text: '服务探测失败' }); });
    };
    ping();
    const t = setInterval(ping, PERIOD);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <Tooltip title={state.text}>
      <span
        className={state.ok ? 'heartbeat heartbeat-ok' : 'heartbeat'}
        role="status"
        aria-label={state.text}
      />
    </Tooltip>
  );
}
