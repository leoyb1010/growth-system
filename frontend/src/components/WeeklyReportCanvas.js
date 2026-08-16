import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Spin, Empty } from 'antd';
import { api } from '../hooks/useAuth';

/**
 * 周报「所见即所得」预览
 * ------------------------------------------------------------------
 * 直接渲染后端 /weekly-reports/:id/preview 返回的 HTML —— 与导出 PNG 用的是
 * 同一个模板、同一份数据，因此页面看到的就是导出的图，不会出现两套版式各自漂移。
 *
 * 用 iframe + srcDoc 承载：模板自带内联样式与渲染脚本，放进 iframe 才能与主站样式
 * 完全隔离（否则 antd 的全局样式会污染版式）。高度按内容自适应。
 */
function WeeklyReportCanvas({ reportId, refreshKey = 0, onLoaded, scale = 'fit' }) {
  const [html, setHtml] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [height, setHeight] = useState(900);
  const iframeRef = useRef(null);
  const wrapRef = useRef(null);
  const [ratio, setRatio] = useState(1);

  useEffect(() => {
    if (!reportId) { setHtml(''); return; }
    let cancelled = false;
    setLoading(true);
    setErr(null);
    api.get(`/weekly-reports/${reportId}/preview`)
      .then(res => {
        if (cancelled) return;
        if (res.code === 0 && res.data?.html) {
          setHtml(res.data.html);
          if (onLoaded) onLoaded(res.data.data);
        } else {
          setErr(res.message || '预览生成失败');
        }
      })
      .catch(e => { if (!cancelled) setErr(e.message || '预览加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reportId, refreshKey, onLoaded]);

  // 模板固定 1200px 逻辑宽度；容器窄于此时整体等比缩放，保证小屏也能看全版式
  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const w = wrap.clientWidth;
    setRatio(scale === 'fit' && w > 0 && w < 1200 ? w / 1200 : 1);
  }, [scale]);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  const handleLoad = () => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return;
      // 模板渲染完成后再量高度（脚本同步执行，onload 时已 ready）
      const h = Math.max(
        doc.body?.scrollHeight || 0,
        doc.documentElement?.scrollHeight || 0,
        600
      );
      setHeight(h);
      measure();
    } catch (e) { /* 跨域不会发生（srcDoc 同源），兜底忽略 */ }
  };

  if (!reportId) return <Empty description="暂无周报" />;
  if (err) return <Empty description={`预览失败：${err}`} />;

  return (
    <div ref={wrapRef} style={{ width: '100%', position: 'relative', minHeight: loading ? 240 : undefined }}>
      {loading && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2, background: 'rgba(255,255,255,.6)' }}>
          <Spin tip="正在渲染周报…" />
        </div>
      )}
      {html && (
        <div style={{ height: height * ratio, overflow: 'hidden' }}>
          <iframe
            ref={iframeRef}
            title="周报预览"
            srcDoc={html}
            onLoad={handleLoad}
            sandbox="allow-same-origin allow-scripts"
            style={{
              width: 1200,
              height,
              border: 0,
              display: 'block',
              transform: `scale(${ratio})`,
              transformOrigin: 'top left',
            }}
          />
        </div>
      )}
    </div>
  );
}

export default WeeklyReportCanvas;
