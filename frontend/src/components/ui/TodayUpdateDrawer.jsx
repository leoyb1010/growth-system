import React, { useState, useLayoutEffect, useRef } from 'react';
import { Input, InputNumber, Slider, DatePicker, message } from 'antd';
import dayjs from 'dayjs';
import PanelModal, { useGuardedClose } from './PanelModal';
import { useHotkeys, useHotkeyScope } from '../../utils/hotkeys';
import { api } from '../../hooks/useAuth';
import { isContinuous, goalPeriodOf, projectMetricText } from '../../utils/projectManagement';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 今日更新弹层（2026-10 界面改版，方案 demo C）
 * ------------------------------------------------------------------
 * 只留三项必填感的输入：进度（滑块与数字联动，精确到 1%）/ 状态（含「阻塞中」）/ 今天的进展。
 * 风险、下一步、同步去向收进「更多」，默认折叠。底部一行回执「保存后进入本周周报」——
 * 不再列数据库表名，也不再写三段长说明。
 *
 * 主按钮：
 *   · 从某一行 / 详情页打开（不传 queue）→ 只有「保存」；
 *   · 从「开始补更新」进入（传 queue，且多于 1 条）→ 「保存并下一条」是主按钮，「保存」退为次按钮。
 * updated_at 乐观锁冲突（409）明确提示刷新重试，而不是笼统地报"保存失败"。
 *
 * 队列模式（2026-09-04 起）保留：⌘/Ctrl+↵ 保存并下一条；焦点不在输入框时 J 下一条、K 上一条、S 跳过；
 * 切到别的条目时这一条没保存的内容先记在内存里（草稿），切回来原样还在；关弹层前有草稿先确认。
 */
const STATUSES = ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'];
const todayToken = () => `[${dayjs().format('MM/DD')}]`;
// 后端会自己挂当天的 [MM/DD]：用户手抄了一遍也去掉，避免一段进展两个日期
const stripToken = (t) => String(t || '').replace(/^\s*\[\d{2}\/\d{2}\]\s*/, '').trim();

function QueueRing({ index, total }) {
  if (!(total > 1) || index < 0) return null;
  const r = 7; const c = 2 * Math.PI * r;
  const frac = Math.min(1, (index + 1) / total);
  return (
    <span className="tu-ring" role="img" aria-label={`第 ${index + 1} 条，共 ${total} 条`}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={r} className="tu-ring-bg" />
        <circle cx="9" cy="9" r={r} className="tu-ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} transform="rotate(-90 9 9)" />
      </svg>
      <b>{index + 1}</b><i>/ {total}</i>
    </span>
  );
}

export default function TodayUpdateDrawer({ open, item, onClose, onSaved, queue = null, onNext }) {
  const [progress, setProgress] = useState(0);
  const [actual, setActual] = useState(null);
  const [actionDue, setActionDue] = useState(null);
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [risk, setRisk] = useState('');
  const [nextAction, setNextAction] = useState('');
  const [syncMonthly, setSyncMonthly] = useState(false);
  const [syncAchievement, setSyncAchievement] = useState(false);
  const [fileRisk, setFileRisk] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // 真正的锁必须是 ref：state 要等下一次渲染才更新，慢网下"等不及再点"会拿到同一个
  // 闭包（saving 都是 false）双双放行（2026-08-22 对抗审计 M4）。state 只驱动按钮 loading 态。
  const savingRef = useRef(false);
  const session = useRef(0);
  const [conflict, setConflict] = useState(false);
  // 各条目的未保存草稿（切走时存、切回时取）；draftCount 只用来驱动重渲染与关弹层确认
  const draftsRef = useRef(new Map());
  const [draftCount, setDraftCount] = useState(0);
  const noteRef = useRef(null);
  // 本次打开期间已保存过的条目：服务器返回的最新版本号 / 进度 / 状态（2026-09-23）。
  // 队列是调用方的快照，按 K 回到刚存过的条目时，拿快照里的旧 updated_at 再存必然 409。
  const savedRef = useRef(new Map());
  const base = item ? { ...item, ...(savedRef.current.get(item.id) || {}) } : null;

  const continuous = isContinuous(base);
  // 相同项目的父组件重渲染不能重置正在写的草稿。关闭、切条或卸载使旧请求失效。
  useLayoutEffect(() => {
    session.current += 1;
    savingRef.current = false;
    setSaving(false);
    if (!open) { draftsRef.current.clear(); setDraftCount(0); savedRef.current.clear(); return; }
    if (!item) return;
    const d = draftsRef.current.get(item.id);
    const b = { ...item, ...(savedRef.current.get(item.id) || {}) };
    setProgress(d ? d.progress : (b.progress_pct ?? 0));
    setActual(d ? d.actual : (b.cycle_goal?.actual_value ?? null));
    setActionDue(d ? d.actionDue : (b.action_due_date ? dayjs(b.action_due_date) : null));
    setStatus(d ? d.status : (b.status || '进行中'));
    setNote(d ? d.note : '');
    setRisk(d ? d.risk : '');
    setNextAction(d ? d.nextAction : (isContinuous(b) ? b.next_action || '' : ''));
    setSyncMonthly(d ? d.syncMonthly : false);
    setSyncAchievement(d ? d.syncAchievement : false);
    setFileRisk(d ? d.fileRisk : false);
    setMoreOpen(d ? !!d.moreOpen : isContinuous(b));
    setConflict(false);
    setDraftCount(draftsRef.current.size - (d ? 1 : 0));
    // 光标直接放进「今天的进展」：写完 ⌘↵ 就到下一条
    const t = setTimeout(() => { try { noteRef.current?.focus({ preventScroll: true }); } catch (e) { /* 已卸载 */ } }, 90);
    return () => { session.current += 1; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只按弹层与项目身份初始化
  }, [open, item?.id]);

  const origProgress = base?.progress_pct ?? 0;
  const origStatus = base?.status || '';
  const delta = progress - origProgress;

  const actualChanged = continuous && actual !== (base?.cycle_goal?.actual_value ?? null);
  const dueChanged = (actionDue ? actionDue.format('YYYY-MM-DD') : null) !== (base?.action_due_date || null);
  const dirty = !!((!continuous && progress !== origProgress) || actualChanged || dueChanged || status !== origStatus || stripToken(note) || risk.trim() || (continuous ? nextAction.trim() !== String(base?.next_action || '').trim() : nextAction.trim()));
  const anyUnsaved = dirty || draftCount > 0;
  const closeWhenIdle = () => {
    if (savingRef.current) { message.info('正在保存，请稍候'); return; }
    onClose();
  };
  const requestClose = useGuardedClose(anyUnsaved, closeWhenIdle);

  // 只有调用方明确给了队列（「开始补更新」）才进入队列模式
  const inQueue = Array.isArray(queue) && queue.length > 1;
  const queueIdx = inQueue && item ? queue.findIndex((q) => q && q.id === item.id) : -1;
  const nextItem = queueIdx >= 0 ? (queue[queueIdx + 1] || null) : null;
  const prevItem = queueIdx > 0 ? (queue[queueIdx - 1] || null) : null;
  const switchTo = (target) => {
    if (savingRef.current || !target || !onNext || !item) return;
    if (dirty) {
      draftsRef.current.set(item.id, { progress, actual, actionDue, status, note, risk, nextAction, syncMonthly, syncAchievement, fileRisk, moreOpen });
    } else {
      draftsRef.current.delete(item.id);
    }
    setDraftCount(draftsRef.current.size);
    onNext(target);
  };

  const save = async (andNext = false) => {
    if (!item || !dirty || savingRef.current) return;
    if (continuous && actualChanged && actual == null) { message.error('请填写实际值；暂未核实时保留原值'); return; }
    if (continuous && ['风险', '阻塞中'].includes(status) && !risk.trim() && !base?.risk_desc) { message.error('请说明当前卡点或风险'); return; }
    const saveSession = session.current;
    savingRef.current = true;
    setSaving(true);
    setConflict(false);
    try {
      const payload = { updated_at: base.updated_at };
      if (!continuous && progress !== origProgress) payload.progress_pct = progress;
      if (continuous) { payload.goal_period = goalPeriodOf(base); if (actualChanged && base.cycle_goal) payload.cycle_goal = { ...goalPeriodOf(base), actual_value: actual }; }
      if (dueChanged) payload.action_due_date = actionDue ? actionDue.format('YYYY-MM-DD') : null;
      if (status !== origStatus) payload.status = status;
      const text = stripToken(note);
      if (text) payload.weekly_progress = text;
      if (risk.trim()) payload.risk_desc = risk.trim();
      if (nextAction.trim()) payload.next_action = nextAction.trim();
      payload.sync_to_monthly = syncMonthly;
      payload.sync_to_achievement = syncAchievement;

      const res = await api.put(`/projects/${item.id}/quick-update`, payload);
      if (saveSession !== session.current) return;
      if (res?.code !== 0) throw res;
      // 以服务器读回的那一行为准（版本号必须是服务器的，前端时间戳对不上乐观锁）
      const fresh = res && res.data && res.data.updated_at ? res.data : null;
      if (fresh) savedRef.current.set(item.id, fresh);

      // 风险台账是独立一张表，主更新成功后再登记；失败不回滚主更新，但要如实说「进展已存、风险未登记」
      if (fileRisk && risk.trim()) {
        try {
          await api.post('/risk-register', {
            project_id: item.id,
            title: `${item.name} · 推进受阻`,
            description: risk.trim(),
            risk_level: status === '风险' ? 'high' : 'medium',
            status: 'open',
            detected_by: 'human',
            source_type: 'project_update',
            source_id: item.id,
          });
        } catch (e) {
          if (saveSession !== session.current) return;
          message.warning('进展已保存，但风险登记失败：请在该项目详情的「风险与行动」里补登');
        }
      }

      if (saveSession !== session.current) return;
      draftsRef.current.delete(item.id);
      setDraftCount(draftsRef.current.size);
      message.success(andNext && nextItem ? `已保存 · 下一条：${nextItem.name}` : '已保存');
      onSaved && onSaved(item, {
        ...(!continuous && progress !== origProgress ? { progress_pct: progress } : {}),
        ...(fresh || {}),
        ...(status !== origStatus ? { status } : {}),
        ...(fresh ? { updated_at: fresh.updated_at } : {}),
      });
      // 别的条目里还存着草稿：不能随弹层一起关掉，切到第一条有草稿的，让人看见它
      const pendingDrafts = draftsRef.current.size;
      if (andNext && nextItem && onNext) onNext(nextItem);
      else if (pendingDrafts > 0) {
        const firstId = draftsRef.current.keys().next().value;
        const target = Array.isArray(queue) ? queue.find((q) => q && q.id === firstId) : null;
        if (target && onNext) {
          message.info(`还有 ${pendingDrafts} 条草稿没保存，已切到「${target.name}」`);
          onNext(target);
        } else message.info('还有草稿未保存，请核对后再退出');
      } else onClose();
    } catch (err) {
      if (saveSession !== session.current) return;
      // axios 响应拦截器 reject 的是 error.response.data 本身：读 err.code，不是 err.response.status
      const code = err?.code ?? err?.status ?? err?.__status ?? err?.response?.status;
      const msg = err?.message || '';
      if (Number(code) === 409 || Number(err?.__status) === 409 || /已被他人修改|请刷新页面/.test(msg)) {
        setConflict(true);
      } else {
        message.error(msg || '保存失败');
      }
    } finally {
      if (saveSession === session.current) {
        setSaving(false);
        savingRef.current = false;
      }
    }
  };

  // 键盘（过账态）：处理函数每次渲染更新到 ref，监听只挂一次，永远读到最新的状态
  const keyRef = useRef(null);
  keyRef.current = (e) => {
    if (!open || !item || savingRef.current) return;
    if (document.querySelector('.ant-modal-confirm')) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (dirty) save(!!nextItem);
      else if (nextItem) switchTo(nextItem);
      return;
    }
    if (!inQueue) return;
    const el = e.target;
    const editing = el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
    if (editing || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if ((k === 'j' || k === 's') && nextItem) { e.preventDefault(); switchTo(nextItem); }
    else if (k === 'k' && prevItem) { e.preventDefault(); switchTo(prevItem); }
  };
  // 收口到 utils/hotkeys（2026-10）：打开时压「今日更新」作用域，页面级快捷键（⌘\\ / ⌥W）随之停用；
  // 按键判定仍在 keyRef 里（草稿、队列、确认框等状态都要读最新值），这里只负责登记与分发，? 面板里可见。
  useHotkeyScope('today-update', open);
  const runKey = (e) => keyRef.current && keyRef.current(e);
  useHotkeys([
    { scope: 'today-update', group: '今日更新', keys: '⌘↵', desc: '保存（没有改动时跳到下一条）', allowInInput: true,
      match: (e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter', handler: runKey },
    { scope: 'today-update', group: '今日更新', keys: 'J / S', desc: '下一条（队列中）',
      match: (e) => !e.metaKey && !e.ctrlKey && !e.altKey && ['j', 's'].includes(String(e.key).toLowerCase()), handler: runKey },
    { scope: 'today-update', group: '今日更新', keys: 'K', desc: '上一条（队列中）',
      match: (e) => !e.metaKey && !e.ctrlKey && !e.altKey && String(e.key).toLowerCase() === 'k', handler: runKey },
  ], open);

  if (!item) return null;
  const lastDate = base?.updated_at && dayjs(base.updated_at).isValid() ? dayjs(base.updated_at).format('MM/DD') : null;
  const setPct = (v) => {
    const n = Math.round(Number(v));
    if (Number.isFinite(n)) setProgress(Math.max(0, Math.min(100, n)));
  };
  const moreCount = (risk.trim() ? 1 : 0) + (nextAction.trim() ? 1 : 0) + (syncMonthly ? 1 : 0) + (syncAchievement ? 1 : 0);

  return (
    <PanelModal
      title={<span className="tu-title">{inQueue && <QueueRing index={queueIdx} total={queue.length} />}<span>今日更新</span></span>}
      subtitle={`${item.name} · ${continuous ? projectMetricText(base) : `上次 ${origProgress}%`}${lastDate ? `（${lastDate}）` : ''}${draftCount ? ` · 另有 ${draftCount} 条草稿未保存` : ''}`}
      open={open}
      onClose={closeWhenIdle}
      keyboard={!saving}
      closable={!saving}
      maskClosable={!saving}
      dirty={anyUnsaved}
      width={480}
      className="tu-modal"
      footer={
        <div className="pm-foot">
          {conflict && (
            <div className="tu-conflict" role="alert">
              这条记录在你编辑期间被别人改过。直接保存会覆盖对方的修改，请刷新页面拿到最新版本再改一次。
            </div>
          )}
          <div className="pm-foot-note">
            保存后进入本周周报
            {inQueue && <span className="tu-keys"><kbd>⌘↵</kbd> 保存并下一条 · <kbd>J</kbd>/<kbd>K</kbd> 切换 · <kbd>S</kbd> 跳过</span>}
          </div>
          <button type="button" className="tu-btn" disabled={saving} onClick={requestClose}>取消</button>
          <button type="button" className={nextItem ? 'tu-btn' : 'tu-btn tu-btn-primary'}
            disabled={!dirty || saving} onClick={() => save(false)}>
            {saving ? '保存中…' : '保存'}
          </button>
          {nextItem && (
            <button type="button" className="tu-btn tu-btn-primary" disabled={saving}
              onClick={() => (dirty ? save(true) : switchTo(nextItem))}
              title={`下一条：${nextItem.name}`}>
              {dirty ? '保存并下一条' : '跳过，下一条'}
            </button>
          )}
        </div>
      }
    >
      <div className="tu-swap tu-v2" key={item.id} inert={saving ? '' : undefined}>
        {continuous ? <div className="tu-field op-update-goal"><div className="tu-label">{goalPeriodOf(base).year} {goalPeriodOf(base).quarter} · 周期实际值</div>{base.cycle_goal ? <><p>{base.cycle_goal.metric_name} · 目标 {base.cycle_goal.target_value} {base.cycle_goal.unit}</p><InputNumber min={0} value={actual} onChange={setActual} aria-label="本季实际值" className="ui-field" /></> : <p>尚未设置周期目标。本次可记录进展，目标请在「编辑项目」中明确填写。</p>}<small>长期项目不填写总体完成百分比。目标实际值与进展记录一同保存。</small></div> : <div className="tu-field">
          <div className="tu-label" id={`tu-pg-${item.id}`}>
            进度
            {delta !== 0 && (
              <em className={delta > 0 ? 'tu-delta tu-delta-up' : 'tu-delta tu-delta-down'}>{delta > 0 ? `+${delta}` : delta}</em>
            )}
          </div>
          <div className="tu-pg">
            <Slider min={0} max={100} step={1} value={progress} onChange={setPct}
              tooltip={{ open: false }} aria-labelledby={`tu-pg-${item.id}`} className="tu-slider" />
            <span className="tu-num">
              <InputNumber min={0} max={100} step={1} precision={0} value={progress}
                onChange={(v) => { if (v != null) setPct(v); }} aria-label="进度数值" className="ui-field" />
              <span aria-hidden="true">%</span>
            </span>
          </div>
        </div>}

        <div className="tu-field">
          <div className="tu-label">{continuous ? '业务状态 / 卡点' : '状态'}</div>
          <div className="tu-status" role="group" aria-label="状态">
            {STATUSES.map((s) => (
              <button type="button" key={s} aria-pressed={status === s}
                className={status === s ? 'tu-st tu-st-on' : 'tu-st'}
                onClick={() => setStatus(s)}>
                <i style={{ background: (STATUS_COLORS[s] || {}).dot || 'var(--mute)' }} />{continuous ? ({ 进行中: '正常推进', 合作中: '合作推进', 风险: '需关注', 完成: '终止运营' }[s] || s) : s}
              </button>
            ))}
          </div>
        </div>

        <div className="tu-field">
          <label className="tu-label" htmlFor={`tu-note-${item.id}`}>今天的进展</label>
          <div className="tu-ta">
            <span className="tu-dt" aria-hidden="true">{todayToken()}</span>
            <Input.TextArea id={`tu-note-${item.id}`} ref={noteRef} autoSize={{ minRows: 3, maxRows: 8 }} value={note}
              onChange={(e) => setNote(e.target.value)} variant="borderless"
              placeholder="今天推进了什么、卡在哪" />
          </div>
        </div>

        <button type="button" className="tu-more" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
          <span className="tu-more-car" aria-hidden="true">{moreOpen ? '▾' : '▸'}</span>
          更多：风险、下一步、同步{!moreOpen && moreCount ? <b>{moreCount}</b> : null}
        </button>
        {moreOpen && (
          <div className="tu-more-body">
            <div className="tu-field">
              <label className="tu-label" htmlFor={`tu-risk-${item.id}`}>风险与问题</label>
              <Input.TextArea id={`tu-risk-${item.id}`} autoSize={{ minRows: 2, maxRows: 6 }} value={risk}
                onChange={(e) => setRisk(e.target.value)} placeholder="有阻塞、依赖或不确定性就写；没有留空" className="ui-field" />
              <label className={risk.trim() ? 'tu-check' : 'tu-check tu-check-off'}>
                <input type="checkbox" checked={fileRisk} disabled={!risk.trim()}
                  onChange={(e) => setFileRisk(e.target.checked)} />
                同时登记到风险台账
              </label>
            </div>
            <div className="tu-field">
              <label className="tu-label" htmlFor={`tu-next-${item.id}`}>下一步</label>
              <Input.TextArea id={`tu-next-${item.id}`} autoSize={{ minRows: 1, maxRows: 4 }} value={nextAction}
                onChange={(e) => setNextAction(e.target.value)} placeholder="下一步谁做什么" className="ui-field" />
            </div>
            <div className="tu-field"><label className="tu-label" htmlFor={`tu-due-${item.id}`}>动作截止日</label><DatePicker id={`tu-due-${item.id}`} value={actionDue} onChange={setActionDue} className="ui-field" /></div>
            <div className="tu-field">
              <div className="tu-label">同步</div>
              <label className="tu-check">
                <input type="checkbox" checked={syncMonthly} onChange={(e) => setSyncMonthly(e.target.checked)} />
                追加到本月「月度重点」
              </label>
              <label className="tu-check">
                <input type="checkbox" checked={syncAchievement} onChange={(e) => setSyncAchievement(e.target.checked)} />
                存为本季「季度成果」草稿
              </label>
            </div>
          </div>
        )}
      </div>
    </PanelModal>
  );
}
