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
 */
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

  useEffect(() => {
    if (!open || !item) return;
    setProgress(item.progress_pct ?? 0);
    setStatus(item.status || '进行中');
    setNote('');
    setRisk('');
    setSyncMonthly(false);
    setSyncAchievement(false);
    setFileRisk(false);
    setConflict(false);
  }, [open, item]);

  const origProgress = item?.progress_pct ?? 0;
  const origStatus = item?.status || '';
  const delta = progress - origProgress;

  const receipt = useMemo(() => {
    const targets = ['projects（项目主数据）', 'project_update_logs（推进记录）', 'audit_logs（操作留痕）'];
    if (syncMonthly) targets.push('monthly_tasks（月度工作）');
    if (syncAchievement) targets.push('achievements（季度成果草稿）');
    if (fileRisk && risk.trim()) targets.push('risk_register（风险台账）');
    return targets;
  }, [syncMonthly, syncAchievement, fileRisk, risk]);

  const dirty = !!(progress !== origProgress || status !== origStatus || note.trim() || risk.trim());
  // 取消 / 遮罩 / Esc 都走同一个守卫：写了一半的进展不会被一次误点清空（2026-09-23）
  const requestClose = useGuardedClose(dirty && !saving, onClose);

  const queueIdx = Array.isArray(queue) && item ? queue.findIndex((q) => q && q.id === item.id) : -1;
  const nextItem = queueIdx >= 0 ? (queue[queueIdx + 1] || null) : null;
  const goNext = () => {
    if (nextItem && onNext) onNext(nextItem);
    else onClose();
  };

  const save = async (andNext = false) => {
    if (!item || !dirty || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setConflict(false);
    try {
      const payload = { updated_at: item.updated_at };
      if (progress !== origProgress) payload.progress_pct = progress;
      if (status !== origStatus) payload.status = status;
      if (note.trim()) payload.weekly_progress = note.trim();
      if (risk.trim()) payload.risk_desc = risk.trim();
      payload.sync_to_monthly = syncMonthly;
      payload.sync_to_achievement = syncAchievement;

      await api.put(`/projects/${item.id}/quick-update`, payload);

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

      message.success(andNext && nextItem ? `已保存 · 下一条：${nextItem.name}` : '已保存并留痕');
      // 把这次改了什么一并交给调用方：列表先就地改好（进度条、状态点立刻到位），再静默重拉对账
      onSaved && onSaved(item, {
        ...(progress !== origProgress ? { progress_pct: progress } : {}),
        ...(status !== origStatus ? { status } : {}),
        updated_at: new Date().toISOString(),
      });
      if (andNext) goNext();
      else onClose();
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

  if (!item) return null;
  const st = STATUS_COLORS[status] || {};

  return (
    <PanelModal
      title={`今日更新 · ${item.name}`}
      subtitle={`${item.owner_name || '未指派'}${item.Department?.name ? ` · ${item.Department.name}` : ''} · 当前 ${origProgress}% / ${item.status || '进行中'}${queueIdx >= 0 ? ` · 队列 ${queueIdx + 1}/${queue.length}` : ''}`}
      open={open}
      onClose={onClose}
      dirty={dirty && !saving}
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
        <Input.TextArea rows={4} value={note} onChange={(e) => setNote(e.target.value)}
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
