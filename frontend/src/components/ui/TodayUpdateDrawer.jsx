import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Input, Slider, message } from 'antd';
import PanelModal, { useGuardedClose } from './PanelModal';
import { api } from '../../hooks/useAuth';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 今日更新弹层（设计方案 §4.10；2026-08-18 由右侧抽屉改为按钮处弹出）
 * ------------------------------------------------------------------
 * 五步：进度 → 状态 → 本周进展 → 风险与问题 → 同步去向。
 * 底部固定保存回执，写清这一次保存会落到哪几张表、会出现在哪里；
 * updated_at 乐观锁冲突（409）明确提示刷新重试，而不是笼统地报"保存失败"。
 *
 * 关于「周报素材」：周报是从 projects 直接取数的，本次更新必然进周报，
 * 它不是一个可开关的去向。所以这里如实说明，而不是造一个假开关让人以为可以不进。
 */
const STATUSES = ['未启动', '进行中', '合作中', '风险', '完成'];

/**
 * 队列模式（2026-09-04）：调用方传 queue（当前列表顺序）与 onNext，
 * 弹层底部多一个「保存并下一条」—— 补 12 条进展不必关 12 次弹层、找 12 次行。
 * 没改动时同一个按钮变成「跳过，下一条」。队列走完自然关闭。
 *
 * 过账态补全（2026-09-23 v1.101.0）：
 *   · 键盘：⌘/Ctrl+↵ 保存并下一条（输入框里也生效）；焦点不在输入框时 J 下一条、K 上一条、S 跳过；
 *   · 标题旁一个进度环 + 「i / N」：补到第几条一眼可见；
 *   · 草稿不丢：切到别的条目时，这一条没保存的内容先记在内存里，切回来原样还在；
 *     关弹层时如果还有任何一条草稿，先确认；
 *   · 切到新条目自动把光标放进「本周进展」，写完 ⌘↵ 直接下一条 —— 手不用离开键盘。
 */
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
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [risk, setRisk] = useState('');
  const [syncMonthly, setSyncMonthly] = useState(false);
  const [syncAchievement, setSyncAchievement] = useState(false);
  const [fileRisk, setFileRisk] = useState(false);
  const [saving, setSaving] = useState(false);
  // 真正的锁必须是 ref:state 要等下一次渲染才更新,慢网下"等不及再点"会拿到同一个
  // 闭包(saving 都是 false)双双放行 —— 实测双击发两次请求并弹出互相矛盾的提示
  // (2026-08-22 对抗审计 M4)。state 只驱动按钮 loading 态。
  const savingRef = useRef(false);
  const [conflict, setConflict] = useState(false);
  // 各条目的未保存草稿（切走时存、切回时取）；draftCount 只用来驱动重渲染与关弹层确认
  const draftsRef = useRef(new Map());
  const [draftCount, setDraftCount] = useState(0);
  const noteRef = useRef(null);
  // 本次打开期间已保存过的条目：服务器返回的最新版本号 / 进度 / 状态（2026-09-23）。
  // 队列是调用方的快照（本周管理页不会随保存更新），按 K 回到刚存过的条目时，拿快照里的旧 updated_at
  // 再存必然 409，原值也显示成旧的。回到这些条目时以这里为准。
  const savedRef = useRef(new Map());
  const base = item ? { ...item, ...(savedRef.current.get(item.id) || {}) } : null;

  useEffect(() => {
    if (!open) { draftsRef.current.clear(); setDraftCount(0); savedRef.current.clear(); return; }
    if (!item) return;
    const d = draftsRef.current.get(item.id);
    const b = { ...item, ...(savedRef.current.get(item.id) || {}) };
    setProgress(d ? d.progress : (b.progress_pct ?? 0));
    setStatus(d ? d.status : (b.status || '进行中'));
    setNote(d ? d.note : '');
    setRisk(d ? d.risk : '');
    setSyncMonthly(d ? d.syncMonthly : false);
    setSyncAchievement(d ? d.syncAchievement : false);
    setFileRisk(d ? d.fileRisk : false);
    setConflict(false);
    if (d) { draftsRef.current.delete(item.id); setDraftCount(draftsRef.current.size); }
    // 光标直接放进「本周进展」：写完 ⌘↵ 就到下一条
    const t = setTimeout(() => { try { noteRef.current?.focus({ preventScroll: true }); } catch (e) { /* 已卸载 */ } }, 90);
    return () => clearTimeout(t);
  }, [open, item]);

  const origProgress = base?.progress_pct ?? 0;
  const origStatus = base?.status || '';
  const delta = progress - origProgress;

  const receipt = useMemo(() => {
    const targets = ['projects（项目主数据）', 'project_update_logs（推进记录）', 'audit_logs（操作留痕）'];
    if (syncMonthly) targets.push('monthly_tasks（月度工作）');
    if (syncAchievement) targets.push('achievements（季度成果草稿）');
    if (fileRisk && risk.trim()) targets.push('risk_register（风险台账）');
    return targets;
  }, [syncMonthly, syncAchievement, fileRisk, risk]);

  const dirty = !!(progress !== origProgress || status !== origStatus || note.trim() || risk.trim());
  // 关弹层的守卫要把「别的条目里存着的草稿」也算上
  const anyUnsaved = (dirty || draftCount > 0) && !saving;
  // 取消 / 遮罩 / Esc 都走同一个守卫：写了一半的进展不会被一次误点清空（2026-09-23）
  const requestClose = useGuardedClose(anyUnsaved, onClose);

  const queueIdx = Array.isArray(queue) && item ? queue.findIndex((q) => q && q.id === item.id) : -1;
  const nextItem = queueIdx >= 0 ? (queue[queueIdx + 1] || null) : null;
  const prevItem = queueIdx > 0 ? (queue[queueIdx - 1] || null) : null;
  const goNext = () => {
    if (nextItem && onNext) onNext(nextItem);
    else onClose();
  };
  // 切到队列里别的条目：这一条若有改动，先存成草稿（不丢、不提交）
  const switchTo = (target) => {
    if (!target || !onNext || !item) return;
    if (dirty) {
      draftsRef.current.set(item.id, { progress, status, note, risk, syncMonthly, syncAchievement, fileRisk });
      setDraftCount(draftsRef.current.size);
    }
    onNext(target);
  };

  const save = async (andNext = false) => {
    if (!item || !dirty || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setConflict(false);
    try {
      const payload = { updated_at: base.updated_at };
      if (progress !== origProgress) payload.progress_pct = progress;
      if (status !== origStatus) payload.status = status;
      if (note.trim()) payload.weekly_progress = note.trim();
      if (risk.trim()) payload.risk_desc = risk.trim();
      payload.sync_to_monthly = syncMonthly;
      payload.sync_to_achievement = syncAchievement;

      const res = await api.put(`/projects/${item.id}/quick-update`, payload);
      // 以服务器读回的那一行为准（版本号必须是服务器的，前端时间戳对不上乐观锁）
      const fresh = res && res.data && res.data.updated_at ? res.data : null;
      if (fresh) savedRef.current.set(item.id, { progress_pct: fresh.progress_pct, status: fresh.status, updated_at: fresh.updated_at });

      // 风险台账是独立一张表，主更新成功后再登记；失败不回滚主更新，
      // 但要如实告诉用户"进展已存、风险未登记"，不能笼统报成功。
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
          message.warning('进展已保存，但风险登记失败：请在该项目详情的「风险与行动」里补登');
        }
      }

      draftsRef.current.delete(item.id);
      setDraftCount(draftsRef.current.size);
      message.success(andNext && nextItem ? `已保存 · 下一条：${nextItem.name}` : '已保存并留痕');
      // 把这次改了什么一并交给调用方：列表先就地改好（进度条、状态点立刻到位），再静默重拉对账
      onSaved && onSaved(item, {
        ...(progress !== origProgress ? { progress_pct: progress } : {}),
        ...(status !== origStatus ? { status } : {}),
        ...(fresh ? { updated_at: fresh.updated_at } : {}),
      });
      // 别的条目里还存着草稿：不能随弹层一起关掉（关弹层会清空草稿，而这条路不经过「放弃未保存」确认）。
      // 切到第一条有草稿的，让人看见它。
      const pendingDrafts = draftsRef.current.size;
      if (andNext && nextItem) goNext();
      else if (pendingDrafts > 0) {
        const firstId = draftsRef.current.keys().next().value;
        const target = Array.isArray(queue) ? queue.find((q) => q && q.id === firstId) : null;
        if (target && onNext) {
          message.info(`还有 ${pendingDrafts} 条草稿没保存，已切到「${target.name}」`);
          onNext(target);
        } else onClose();
      } else onClose();
    } catch (err) {
      // 注意：axios 响应拦截器 reject 的是 error.response.data 本身，
      // 不是 axios 的 error 对象——所以这里读 err.code，读 err.response.status 永远拿不到。
      const code = err?.code ?? err?.status ?? err?.response?.status;
      const msg = err?.message || '';
      if (Number(code) === 409 || /已被他人修改|请刷新页面/.test(msg)) {
        setConflict(true);
      } else {
        message.error(msg || '保存失败');
      }
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  };

  // 键盘（过账态）：处理函数每次渲染更新到 ref，监听只挂一次，永远读到最新的状态
  const keyRef = useRef(null);
  keyRef.current = (e) => {
    if (!open || !item || savingRef.current) return;
    // 「放弃未保存的修改？」等确认框开着时，快捷键一律不动
    if (document.querySelector('.ant-modal-confirm')) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (dirty) save(!!nextItem);
      else if (nextItem) goNext();
      return;
    }
    const el = e.target;
    const editing = el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable);
    if (editing || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if ((k === 'j' || k === 's') && nextItem) { e.preventDefault(); switchTo(nextItem); }
    else if (k === 'k' && prevItem) { e.preventDefault(); switchTo(prevItem); }
  };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => keyRef.current && keyRef.current(e);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!item) return null;
  const st = STATUS_COLORS[status] || {};
  const inQueue = queueIdx >= 0 && Array.isArray(queue) && queue.length > 1;

  return (
    <PanelModal
      title={<span className="tu-title">{inQueue && <QueueRing index={queueIdx} total={queue.length} />}<span>今日更新 · {item.name}</span></span>}
      subtitle={`${item.owner_name || '未指派'}${item.Department?.name ? ` · ${item.Department.name}` : ''} · 当前 ${origProgress}% / ${origStatus || '进行中'}${draftCount ? ` · 另有 ${draftCount} 条草稿未保存` : ''}`}
      open={open}
      onClose={onClose}
      dirty={anyUnsaved}
      width={560}
      footer={
        <div className="pm-foot">
          {conflict && (
            <div className="tu-conflict">
              这条记录在你编辑期间被其他人改过（updated_at 已变）。
              直接保存会覆盖对方的修改，请先刷新页面拿到最新版本再改一次。
            </div>
          )}
          {/* 回执压成一行：弹层里它是脚注不是主体，原来的竖排列表在 560px 宽里
              把弹层又拉高了 90px，而信息量并没有增加。 */}
          <div className="pm-foot-note">
            保存后写入 <b>{receipt.join(' / ')}</b>，并出现在主控台「今日变更」与本周管理的变更时间轴
            {inQueue && <span className="tu-keys"><kbd>⌘↵</kbd> 保存并下一条 · <kbd>J</kbd>/<kbd>K</kbd> 下一条/上一条 · <kbd>S</kbd> 跳过</span>}
          </div>
          <button type="button" className="tu-btn" onClick={requestClose}>取消</button>
          <button type="button" className={nextItem ? 'tu-btn' : 'tu-btn tu-btn-primary'}
            disabled={!dirty || saving} onClick={() => save(false)}>
            {saving ? '保存中…' : '保存并留痕'}
          </button>
          {nextItem && (
            <button type="button" className="tu-btn tu-btn-primary" disabled={saving}
              onClick={() => (dirty ? save(true) : goNext())}
              title={`下一条：${nextItem.name}`}>
              {dirty ? '保存并下一条' : '跳过，下一条'}
            </button>
          )}
        </div>
      }
    >
      <div className="tu-swap" key={item.id}>
      {/* ① 进度 */}
      <div className="tu-step">
        <div className="tu-step-h"><b>1</b>进度</div>
        <div className="tu-cmp">
          <span className="tu-old">{origProgress}%</span>
          <i>→</i>
          <span className="tu-new" style={{ color: delta === 0 ? 'var(--dim)' : delta > 0 ? 'var(--up)' : 'var(--down)' }}>
            {progress}%
          </span>
          {delta !== 0 && (
            <em style={{ color: delta > 0 ? 'var(--up)' : 'var(--down)' }}>
              {delta > 0 ? `+${delta}` : delta}%
            </em>
          )}
        </div>
        <Slider min={0} max={100} step={5} value={progress} onChange={setProgress} />
      </div>

      {/* ② 状态 */}
      <div className="tu-step">
        <div className="tu-step-h"><b>2</b>状态</div>
        <div className="tu-status">
          {STATUSES.map((s) => (
            <button type="button" key={s}
              className={status === s ? 'tu-st tu-st-on' : 'tu-st'}
              onClick={() => setStatus(s)}>
              <i style={{ background: (STATUS_COLORS[s] || {}).dot || 'var(--mute)' }} />{s}
            </button>
          ))}
        </div>
        {status !== origStatus && (
          <div className="tu-hint">
            由「{origStatus || '—'}」改为「<span style={{ color: st.dot }}>{status}</span>」
          </div>
        )}
      </div>

      {/* ③ 本周进展 */}
      <div className="tu-step">
        <div className="tu-step-h"><b>3</b>本周进展</div>
        <Input.TextArea ref={noteRef} rows={4} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="今天推进了什么、卡在哪、下一步做什么"  className="ui-field"/>
        <div className="tu-hint">保存时自动追加 [{`${String(new Date().getMonth() + 1).padStart(2, '0')}/${String(new Date().getDate()).padStart(2, '0')}`}] 日期标记，同日多次更新会替换当天那段，不会越积越长</div>
      </div>

      {/* ④ 风险与问题 */}
      <div className="tu-step">
        <div className="tu-step-h"><b>4</b>风险与问题</div>
        <Input.TextArea rows={3} value={risk} onChange={(e) => setRisk(e.target.value)}
          placeholder="有阻塞、依赖或不确定性就写在这里；没有可留空"  className="ui-field"/>
        <label className={risk.trim() ? 'tu-check' : 'tu-check tu-check-off'}>
          <input type="checkbox" checked={fileRisk} disabled={!risk.trim()}
            onChange={(e) => setFileRisk(e.target.checked)} />
          同时登记到风险台账（填写风险后可选）
        </label>
      </div>

      {/* ⑤ 同步去向 */}
      <div className="tu-step">
        <div className="tu-step-h"><b>5</b>同步去向</div>
        <label className="tu-check">
          <input type="checkbox" checked={syncMonthly} onChange={(e) => setSyncMonthly(e.target.checked)} />
          追加到本月「月度工作」的实际完成情况
        </label>
        <label className="tu-check">
          <input type="checkbox" checked={syncAchievement} onChange={(e) => setSyncAchievement(e.target.checked)} />
          存为本季「季度成果」草稿
        </label>
        <div className="tu-hint">
          周报直接从项目数据取数，本次更新必然进入本周周报，无需勾选。
        </div>
      </div>
      </div>
    </PanelModal>
  );
}
