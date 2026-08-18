import React, { useEffect, useState } from 'react';

/** 顶栏时间：等宽数字，每 30 秒对齐一次分钟，不做秒级重绘 */
const fmt = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export default function Clock() {
  const [now, setNow] = useState(fmt);
  useEffect(() => {
    const t = setInterval(() => setNow(fmt()), 30000);
    return () => clearInterval(t);
  }, []);
  return <span className="topbar-clock">{now}</span>;
}
