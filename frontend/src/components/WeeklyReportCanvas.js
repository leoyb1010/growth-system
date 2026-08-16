import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Spin, Empty } from 'antd';
import { api } from '../hooks/useAuth';

/**
 * 周报「所见即所得」画布
 * ------------------------------------------------------------------
 * 直接渲染后端 /weekly-reports/:id/preview 返回的 HTML —— 与导出 PNG 是同一个模板、
 * 同一份数据、同一份产物，页面看到的就是导出的图。
 *
 * 就地编辑：模板已给可改文案打上 data-edit="<数据路径>"。开启编辑后，由页面（iframe 外部）
 * 把这些节点设为 contentEditable 并挂监听 —— 全程不往 iframe 里注入脚本，因此不受站点
 * CSP(script-src 'self') 限制。改动按路径回传，最终写入 content_json.png_overrides。
 *
 * 用 iframe 承载是为了让模板的内联样式与主站 antd 样式完全隔离，避免版式被污染。
 */
function WeeklyReportCanvas({ reportId, refreshKey = 0, editing = false, onLoaded, onEdit, scale = 'fit' }) {
  const [html, setHtml] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [height, setHeight] = useState(900);
  const [ratio, setRatio] = useState(1);
  const iframeRef = useRef(null);
  const wrapRef = useRef(null);
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;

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

  // 模板固定 1200px 逻辑宽度；容器更窄时整体等比缩放，保证小屏也能看全版式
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

  const syncHeight = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    setHeight(Math.max(doc.body?.scrollHeight || 0, doc.documentElement?.scrollHeight || 0, 600));
  }, []);

  // 开启/关闭就地编辑：从 iframe 外部操作其 DOM（srcDoc 同源，无需注入脚本）
  const applyEditMode = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc || !doc.body) return;

    // 编辑态的视觉提示样式（每次重建，避免重复插入）
    const STYLE_ID = '__edit_style__';
    const old = doc.getElementById(STYLE_ID);
    if (old) old.remove();
    if (editing) {
      const st = doc.createElement('style');
      st.id = STYLE_ID;
      st.textContent = `
        [data-edit]{ outline:1px dashed rgba(59,90,251,.45); outline-offset:2px; border-radius:3px; cursor:text; transition:background .15s }
        [data-edit]:hover{ background:rgba(59,90,251,.07) }
        [data-edit]:focus{ outline:2px solid #3B5AFB; background:#fff; }
      `;
      doc.head.appendChild(st);
    }

    doc.querySelectorAll('[data-edit]').forEach(el => {
      el.contentEditable = editing ? 'true' : 'false';
      if (editing) el.setAttribute('spellcheck', 'false');
    });
  }, [editing]);

  // 事件挂在 body 上做委托：内容重渲染后依然有效
  const bindEditHandlers = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc || !doc.body || doc.body.__editBound) return;
    doc.body.__editBound = true;

    const commit = (el) => {
      const path = el.getAttribute('data-edit');
      if (!path) return;
      const text = (el.innerText || '').replace(/ /g, ' ').trim();
      if (onEditRef.current) onEditRef.current(path, text);
    };
    doc.body.addEventListener('blur', (e) => {
      const el = e.target?.closest?.('[data-edit]');
      if (el) { commit(el); syncHeight(); }
    }, true);
    // 单行字段回车即提交，不产生换行
    doc.body.addEventListener('keydown', (e) => {
      const el = e.target?.closest?.('[data-edit]');
      if (el && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
    }, true);
    doc.body.addEventListener('input', syncHeight, true);
  }, [syncHeight]);

  const handleLoad = () => {
    try {
      syncHeight();
      bindEditHandlers();
      applyEditMode();
      measure();
    } catch (e) { /* srcDoc 同源，理论不会失败；兜底忽略 */ }
  };

  // 切换编辑态时即时生效，无需重新加载
  useEffect(() => { applyEditMode(); }, [applyEditMode, html]);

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
            title="周报"
            srcDoc={html}
            onLoad={handleLoad}
            sandbox="allow-same-origin"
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
