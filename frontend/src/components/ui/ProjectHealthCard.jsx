import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, message } from 'antd';
import dayjs from 'dayjs';
import { api } from '../../hooks/useAuth';

/**
 * 项目 AI 体检（2026-10 界面改版，方案 demo B 的「AI 体检」卡）
 * ------------------------------------------------------------------
 * 后端由另一条工作流实现，这里按约定的接口写，并且必须在接口不存在时安静退场：
 *   GET  /projects/:id/health-check/latest            → data: null | 体检结果
 *   POST /projects/:id/health-check                   → 立即体检（最长约 60 秒）
 *   POST /projects/:id/health-check/:checkId/feedback → { useful }
 *   POST /projects/:id/health-check/:checkId/actions  → { suggestion_index }，生成行动项
 *
 * 状态：loading → ready（data 可能为 null：还没体检过，给「运行体检」）/ running / error；
 * 404 / 403 / 405（接口没上线或没有权限）→ unavailable：卡片不渲染，调用方可退回旧的「AI 诊断」。
 */
const RUN_TIMEOUT_MS = 90000;
// 路由不存在：Express 回的是 HTML「Cannot GET …」——响应拦截器对非 JSON body 原样 reject 字符串，拿不到 __status
const isRouteMissing = (e) => (typeof e === 'string' && /Cannot (GET|POST)/i.test(e))
  || ([404, 405, 501].includes(Number(e?.__status)) && e?.code == null);
const isUnavailable = (e) => isRouteMissing(e) || [403, 404, 405, 501].includes(Number(e?.__status)) || Number(e?.code) === 403;
// 接口整体没上线：本次会话记住，之后打开别的项目不再白跑一次请求。
// 只认「路由不存在」；业务上的 404（如项目已删，JSON 带 code）不算接口缺失
let endpointMissing = false;
const markMissing = (e) => { if (isRouteMissing(e)) endpointMissing = true; };
const errText = (e, fallback) => (typeof e === 'string' ? fallback : (e?.message || fallback));

export function useProjectHealthCheck(projectId, enabled = true) {
  const [state, setState] = useState(enabled ? 'loading' : 'unavailable');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [startedAt, setStartedAt] = useState(null);
  const pidRef = useRef(projectId);
  pidRef.current = projectId;
  const alive = (pid) => pidRef.current === pid;

  const load = useCallback(async () => {
    const pid = projectId;
    if (!enabled || pid == null || endpointMissing) { setState('unavailable'); setData(null); return; }
    setState('loading'); setError(null); setData(null);
    try {
      const r = await api.get(`/projects/${pid}/health-check/latest`);
      if (!alive(pid)) return;
      if (r && r.code === 0) { setData(r.data || null); setState('ready'); }
      else { setState('unavailable'); }
    } catch (e) {
      if (!alive(pid)) return;
      if (isUnavailable(e)) { markMissing(e); setState('unavailable'); }
      else { setError(errText(e, '没能读取体检结果')); setState('error'); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, enabled]);

  useEffect(() => { load(); }, [load]);

  const run = useCallback(async () => {
    const pid = projectId;
    if (pid == null || state === 'running' || state === 'unavailable') return;
    setState('running'); setError(null); setStartedAt(Date.now());
    try {
      const r = await api.post(`/projects/${pid}/health-check`, {}, { timeout: RUN_TIMEOUT_MS });
      if (!alive(pid)) return;
      if (r && r.code === 0 && r.data && typeof r.data === 'object' && r.data.id != null) {
        setData(r.data); setState('ready');
      } else if (r && r.code === 0) {
        // 返回体不带结果（异步落库）：再读一次最新
        await load();
      } else {
        setError(r?.message || '体检没跑成'); setState(data ? 'ready' : 'error');
      }
    } catch (e) {
      if (!alive(pid)) return;
      if (isUnavailable(e)) { markMissing(e); setState('unavailable'); return; }
      const timedOut = e?.__kind === 'timeout';
      if (timedOut) {
        // 超时多半后端已经跑完并落库：读一次最新，别让人以为白等了
        message.warning('体检响应超时，正在重新读取结果…');
        await load();
        return;
      }
      setError(errText(e, '体检没跑成')); setState(data ? 'ready' : 'error');
    }
  }, [projectId, state, data, load]);

  const feedback = useCallback(async (useful) => {
    if (!data?.id) return;
    const pid = projectId;
    const prev = data.feedback;
    setData((d) => (d ? { ...d, feedback: useful ? 'useful' : 'not_useful' } : d));
    try {
      await api.post(`/projects/${pid}/health-check/${data.id}/feedback`, { useful: !!useful });
    } catch (e) {
      if (alive(pid)) setData((d) => (d ? { ...d, feedback: prev } : d));
      message.error('反馈没能提交，请稍后再试');
    }
  }, [projectId, data]);

  const toAction = useCallback(async (index) => {
    if (!data?.id) return false;
    try {
      const r = await api.post(`/projects/${projectId}/health-check/${data.id}/actions`, { suggestion_index: index });
      if (r && r.code === 0) { message.success('已生成行动项，见「风险与行动」'); return true; }
      message.error(r?.message || '没能生成行动项');
    } catch (e) {
      message.error(e?.message ? `没能生成行动项：${e.message}` : '没能生成行动项');
    }
    return false;
  }, [projectId, data]);

  return { state, data, error, startedAt, run, reload: load, feedback, toAction, available: state !== 'unavailable' };
}

function whenText(v) {
  const d = v ? dayjs(v) : null;
  if (!d || !d.isValid()) return '';
  if (d.isSame(dayjs(), 'day')) return `今天 ${d.format('HH:mm')}`;
  if (d.isSame(dayjs().subtract(1, 'day'), 'day')) return `昨天 ${d.format('HH:mm')}`;
  return d.format('MM/DD HH:mm');
}
const joinList = (arr) => (Array.isArray(arr) ? arr.filter(Boolean).map((x) => (typeof x === 'string' ? x : x?.title || x?.text || '')).filter(Boolean).join('；') : '');

// 体检进行中：每秒走一次的计时 + 一根按「约 60 秒」推进的条（封顶 95%，不做无限循环动效）
function RunProgress({ since }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = since ? Math.max(0, Math.round((Date.now() - since) / 1000)) : 0;
  const frac = Math.min(0.95, s / 60);
  return (
    <>
      <div className="hc-hd"><b>AI 体检</b><span>体检中 · 已 {s} 秒 · 通常 30–60 秒</span></div>
      <div className="hc-run" aria-hidden="true"><i style={{ transform: `scaleX(${frac})` }} /></div>
    </>
  );
}

/**
 * 卡片本体。health = useProjectHealthCheck 的返回值（详情弹层持有它：「···」里的「重新体检」与卡片共用一份状态）。
 */
export default function ProjectHealthCard({ health, canRun = true, canAdopt = true, onActionCreated }) {
  const [adopted, setAdopted] = useState(() => new Set());
  const [busyIdx, setBusyIdx] = useState(null);
  const checkId = health?.data?.id;
  useEffect(() => { setAdopted(new Set()); }, [checkId]);
  if (!health || health.state === 'unavailable') return null;
  const { state, data, error } = health;

  if (state === 'loading') {
    return <div className="hc hc-quiet" aria-busy="true"><div className="hc-hd"><b>AI 体检</b><span>读取中…</span></div></div>;
  }
  if (state === 'running') {
    return (
      <div className="hc" aria-busy="true" role="status">
        <RunProgress since={health.startedAt} />
      </div>
    );
  }
  if (state === 'error' && !data) {
    return (
      <div className="hc hc-quiet">
        <div className="hc-hd"><b>AI 体检</b><span>{error || '没能读取'}</span></div>
        {canRun && <div className="hc-acts"><Button size="small" className="ui-control" onClick={health.run}>重试</Button></div>}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="hc hc-quiet">
        <div className="hc-hd"><b>AI 体检</b><span>还没有体检过</span></div>
        <p className="hc-empty">看根因、上次「下一步」有没有兑现、对季度缺口的影响和下一步建议。</p>
        {canRun && <div className="hc-acts"><Button size="small" className="ui-control" onClick={health.run}>运行体检</Button></div>}
      </div>
    );
  }

  const meta = [whenText(data.created_at), data.model, data.confidence ? `置信 ${data.confidence}` : ''].filter(Boolean).join(' · ');
  const ft = data.followthrough || {};
  const ext = data.extension || {};
  const extText = [joinList(ext.next_steps), joinList(ext.knock_on)].filter(Boolean).join('；');
  const depText = joinList(ext.dependencies);
  const riskText = joinList(ext.risks);
  const sugs = Array.isArray(data.suggestions) ? data.suggestions : [];
  const sugLine = (s) => [s.title, s.owner_name ? `（${s.owner_name}${s.due_date ? ` · ${dayjs(s.due_date).isValid() ? dayjs(s.due_date).format('MM/DD') : s.due_date}` : ''}）` : ''].join('');
  const adopt = async (i) => {
    if (busyIdx != null) return;
    setBusyIdx(i);
    const ok = await health.toAction(i);
    setBusyIdx(null);
    if (ok) {
      setAdopted((prev) => new Set(prev).add(i));
      if (onActionCreated) onActionCreated();
    }
  };
  const single = sugs.length === 1;

  return (
    <div className="hc">
      <div className="hc-hd"><b>AI 体检</b><span>{meta}</span></div>
      {data.stale && <div className="hc-stale">项目有新更新，结论可能过时{canRun ? '，可在「···」里重新体检' : ''}</div>}
      {error && <div className="hc-stale">上次重新体检没跑成：{error}</div>}
      <ul className="hc-list">
        {data.root_cause && <li><b>根因</b>{data.root_cause}</li>}
        {ft.last_next_action && (
          <li><b>兑现</b>上次「{ft.last_next_action}」{ft.fulfilled === true ? '已兑现' : ft.fulfilled === false ? '没有兑现' : '看不出是否兑现'}{ft.note ? `：${ft.note}` : ''}</li>
        )}
        {extText && <li><b>延展</b>{extText}</li>}
        {depText && <li><b>依赖</b>{depText}</li>}
        {riskText && <li><b>风险</b>{riskText}</li>}
        {sugs.length > 0 && (
          <li><b>建议</b>
            {single ? sugLine(sugs[0]) : (
              <ol className="hc-sugs">
                {sugs.map((s, i) => (
                  <li key={i}>
                    <span>{sugLine(s)}</span>
                    {canAdopt && (adopted.has(i)
                      ? <em className="hc-done">已转行动项</em>
                      : <button type="button" className="link-btn" disabled={busyIdx != null} onClick={() => adopt(i)}>转成行动项</button>)}
                  </li>
                ))}
              </ol>
            )}
          </li>
        )}
      </ul>
      <div className="hc-acts">
        {single && canAdopt && (adopted.has(0)
          ? <span className="hc-done">已转行动项</span>
          : <Button size="small" className="ui-control" loading={busyIdx === 0} onClick={() => adopt(0)}>转成行动项</Button>)}
        <Button size="small" type="text" className={data.feedback === 'useful' ? 'ui-control hc-fb hc-fb-on' : 'ui-control hc-fb'}
          aria-pressed={data.feedback === 'useful'} onClick={() => health.feedback(true)}>有用</Button>
        <Button size="small" type="text" className={data.feedback === 'not_useful' ? 'ui-control hc-fb hc-fb-on' : 'ui-control hc-fb'}
          aria-pressed={data.feedback === 'not_useful'} onClick={() => health.feedback(false)}>没用</Button>
      </div>
    </div>
  );
}
