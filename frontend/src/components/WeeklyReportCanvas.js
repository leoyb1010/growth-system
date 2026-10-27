import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Spin } from 'antd';
import EmptyState from './EmptyState';
import { api } from '../hooks/useAuth';
import { useHotkeys } from '../utils/hotkeys';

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
const REPORT_W = 1080;

function WeeklyReportCanvas({ reportId, refreshKey = 0, editing = false, onLoaded, onEdit, onHide, onHideSection, scale = 'fit' }) {
  const [html, setHtml] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [height, setHeight] = useState(900);
  const [ratio, setRatio] = useState(1);
  const iframeRef = useRef(null);
  const wrapRef = useRef(null);
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const onHideRef = useRef(onHide);
  onHideRef.current = onHide;
  const onHideSecRef = useRef(onHideSection);
  onHideSecRef.current = onHideSection;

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

  // 模板固定 REPORT_W 逻辑宽度（与 weekly-report.html 的 #report、截图视口一致）；容器更窄时整体等比缩放
  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const w = wrap.clientWidth;
    setRatio(scale === 'fit' && w > 0 && w < REPORT_W ? w / REPORT_W : 1);
  }, [scale]);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    // 容器宽度会因为旁边的栏位（导出与分发右栏）挂载/隐藏而变化，这不触发 window resize；
    // 不盯容器本身的话缩放比停在首帧的 1，报告会被右侧裁掉一截。
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && wrapRef.current) {
      ro = new ResizeObserver(() => measure());
      ro.observe(wrapRef.current);
    }
    return () => { window.removeEventListener('resize', measure); if (ro) ro.disconnect(); };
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
      // ⚠️ 这段样式注入的是 iframe（srcdoc 承载周报模板），**主站令牌在里面并不存在**。
      // 原来写的 var(--upWash) / var(--up) / var(--upSoft) 在模板的 :root 里全无定义，
      // 整条声明会因 invalid at computed-value time 被丢弃 —— 结果是横幅写着
      // 「点带虚线框的文字可直接修改」，而虚线框一个都没有、悬停也零反馈。
      // 模板自己定义的是 --ahead（= 产品 --up）/ --behind / --line / --ink，
      // 洗色与浅红档模板没有，直接写字面值（报告纸张恒为白底，与主题无关）。
      // 从父文档把令牌的**实际值**读出来再注入 —— 既不写死色值（违反令牌唯一出处），
      // iframe 里也拿得到正确的颜色。取不到时退回模板自带的 --ahead。
      const rootCS = getComputedStyle(document.documentElement);
      const token = (name, fallback) => (rootCS.getPropertyValue(name) || '').trim() || fallback;
      const EDIT_WASH = token('--upWash', 'var(--ahead)');
      const EDIT_SOFT = token('--upSoft', 'var(--ahead)');
      st.textContent = `
        [data-edit]{ outline:1px dashed ${EDIT_WASH}; outline-offset:2px; cursor:text; transition:background .15s }
        [data-edit]:hover{ background:${EDIT_WASH} }
        [data-edit]:focus{ outline:2px solid var(--ahead); background:#fff; }
        [data-item]{ position:relative }
        [data-item]:hover{ background:${EDIT_WASH} }
        .__hidebtn{ position:absolute; right:-2px; top:6px; z-index:9;
          font:600 12px/1 -apple-system,sans-serif; color:var(--ahead); background:${EDIT_WASH};
          border:1px solid ${EDIT_SOFT}; padding:5px 9px; cursor:pointer; opacity:0; transition:opacity .15s }
        [data-item]:hover .__hidebtn{ opacity:1 }
        [data-item].__hidden{ opacity:.38 }
        [data-item].__hidden .__hidebtn{ opacity:1; color:${EDIT_SOFT}; background:${EDIT_WASH}; border-color:${EDIT_WASH} }
        [data-section]{ position:relative }
        [data-section]:hover{ outline:1px dashed ${EDIT_WASH}; outline-offset:6px }
        .__secbtn{ position:absolute; right:56px; top:10px; z-index:10;
          font:600 12px/1 -apple-system,sans-serif; color:var(--ink); background:#fff;
          border:1px solid var(--line); padding:6px 11px; cursor:pointer;
          opacity:0; transition:opacity .15s }
        [data-section]:hover > .__secbtn{ opacity:1 }
        [data-section].__sechidden{ opacity:.32 }
        [data-section].__sechidden > .__secbtn{ opacity:1; color:${EDIT_SOFT}; background:${EDIT_WASH}; border-color:${EDIT_WASH} }
      `;
      doc.head.appendChild(st);
    }

    doc.querySelectorAll('[data-edit]').forEach(el => {
      el.contentEditable = editing ? 'true' : 'false';
      if (editing) el.setAttribute('spellcheck', 'false');
    });

    // 每个栏目挂「隐藏本栏」按钮：整栏不进导出图（写回 png_sections）
    doc.querySelectorAll('[data-section]').forEach(sec => {
      const existing = sec.querySelector(':scope > .__secbtn');
      if (!editing) { if (existing) existing.remove(); sec.classList.remove('__sechidden'); return; }
      if (existing) return;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = '__secbtn';
      btn.textContent = '隐藏本栏';
      sec.appendChild(btn);
    });

    // 每个条目挂一个「隐藏」按钮（仅编辑态可见，不会进导出图——导出走服务端渲染，没有这些按钮）
    doc.querySelectorAll('[data-item]').forEach(row => {
      const existing = row.querySelector(':scope > .__hidebtn');
      if (!editing) { if (existing) existing.remove(); row.classList.remove('__hidden'); return; }
      if (existing) return;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = '__hidebtn';
      btn.textContent = '隐藏';
      row.appendChild(btn);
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

    // 「隐藏 / 恢复」这一条：只切换视觉与标记，真正写回在保存时统一提交
    // 「隐藏本栏 / 显示本栏」：整栏开关
    doc.body.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('.__secbtn');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const sec = btn.closest('[data-section]');
      if (!sec) return;
      const key = sec.getAttribute('data-section');
      const nowHidden = !sec.classList.contains('__sechidden');
      sec.classList.toggle('__sechidden', nowHidden);
      btn.textContent = nowHidden ? '显示本栏' : '隐藏本栏';
      if (onHideSecRef.current) onHideSecRef.current(key, nowHidden);
      syncHeight();
    }, true);

    doc.body.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('.__hidebtn');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const row = btn.closest('[data-item]');
      if (!row) return;
      const key = row.getAttribute('data-item');
      const nowHidden = !row.classList.contains('__hidden');
      row.classList.toggle('__hidden', nowHidden);
      btn.textContent = nowHidden ? '恢复显示' : '隐藏';
      if (onHideRef.current) onHideRef.current(key, nowHidden);
      syncHeight();
    }, true);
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
  // 画布里的回车由 iframe 内的监听处理（事件不冒泡到主文档）；这里只把它登记进快捷键表，? 面板里可见。
  useHotkeys([{ group: '周报画布', scope: 'weekly-canvas', keys: '↵', desc: '提交当前单行文字（Shift+↵ 换行）' }], editing);

  if (!reportId) return <EmptyState compact variant="report" title="暂无可展示的版面" reason="这份周报还没有保存成文件（部门口径的预览不落库）。" />;
  if (err) return <EmptyState compact variant="error" title="版面预览没能加载出来" reason={err} />;

  return (
    <div ref={wrapRef} style={{ width: '100%', position: 'relative', minHeight: loading ? 240 : undefined }} className="ui-page-weeklyreportcanvas">
      {loading && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2, background: 'var(--glass-bg)' }}>
          <div style={{ textAlign: 'center' }}>
            <Spin />
            <div style={{ marginTop: 10, fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>正在渲染周报…</div>
          </div>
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
              width: REPORT_W,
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
