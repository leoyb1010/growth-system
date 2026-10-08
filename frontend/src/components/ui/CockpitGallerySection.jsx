import React, { useState } from 'react';
import ProjectGallery from './ProjectGallery';
import GalleryDetail from './GalleryDetail';
import TodayUpdateDrawer from './TodayUpdateDrawer';
import MobileFold from './MobileFold';

/**
 * 环廊 + 智能详情 + 更新弹层（驾驶舱环廊式升级 · 2026-09-05）
 * ------------------------------------------------------------------
 * 选中槽位、弹层开关、右栏悬停这三个每几秒就变一次的状态**只住在这里**：
 * 放在 DashboardPage 里的话，环廊每 4.5s 轮播一张就让整页（主角卡、指标带、甘特、热力）
 * 跟着重渲染一遍。这里返回的是一个 Fragment，几块内容直接成为 .ck-body 网格的子项：
 *   环廊（列 1）→ [<1620 内联详情（列 1）] → [≥1620 右栏（列 2，跨所有行）] → 更新弹层
 */
export default function CockpitGallerySection({
  items, wide, mobile, timeProgress, aiDigest, deviation, canUpdate, pausedExternal = false,
  onUpdated, onOpenProject, onEmptyAction,
}) {
  const [sel, setSel] = useState(0);
  const [editItem, setEditItem] = useState(null);
  const [railHover, setRailHover] = useState(false);
  // 轮播开关（2026-09-06 用户要求）：本机记住；reduced-motion 下组件自己不转。
  // 2026-09-23 用户拍板：默认不自动轮播 —— 只有本人明确打开过（记为 '1'）才自动转。
  const [autoRotate, setAutoRotate] = useState(() => { try { return localStorage.getItem('leobms_cockpit_autorotate') === '1'; } catch (e) { return false; } });
  const toggleAutoRotate = () => setAutoRotate((v) => { const n = !v; try { localStorage.setItem('leobms_cockpit_autorotate', n ? '1' : '0'); } catch (e) { /* 隐私模式 */ } return n; });

  const selIdx = items.length ? Math.max(0, Math.min(sel, items.length - 1)) : 0;
  const selProject = items[selIdx] || null;

  // 右栏 AI 提醒：只用已取到的个人摘要，按项目匹配；匹配不到给全局前 3 条并如实标注（换卡不发 LLM 请求）
  const aiAll = aiDigest?.items || [];
  const aiMine = selProject
    ? aiAll.filter((i) => (i.source_type === 'project' && Number(i.source_id) === Number(selProject.id)) || i.title === selProject.name)
    : [];
  const aiItems = (aiMine.length ? aiMine : aiAll).slice(0, 3);

  // 弹层里的滑块只认 0–100：库里偶有 250 / −20 这类脏值（R2 敌意数据复现），先夹到范围内再交给滑块，
  // 展示侧（卡片 / 右栏）仍照实显示原值
  const openUpdate = (p) => setEditItem({
    ...p,
    progress_pct: Math.max(0, Math.min(100, Math.round(Number(p.progress_pct)) || 0)),
    Department: { name: p.dept_name || '' },
  });

  const detail = (
    <GalleryDetail
      project={selProject} index={selIdx} total={items.length}
      timeProgress={timeProgress}
      aiItems={aiItems} aiScoped={aiMine.length > 0} aiEnabled={aiDigest ? !!aiDigest.enabled : true}
      deviation={deviation}
      onUpdate={openUpdate} onOpen={onOpenProject} onHoverChange={setRailHover}
      canUpdate={canUpdate}
      inline={!wide}
    />
  );

  const gallery = (
    <ProjectGallery
      title="当前重点项目档案"
      items={items} sel={selIdx} onSelect={setSel}
      // 再点当前卡 / Enter：打开重点工作里的项目详情（弹出更新弹层曾让人以为点错了——2026-09-06 用户反馈）
      onOpen={onOpenProject}
      autoRotate={autoRotate} onToggleAutoRotate={toggleAutoRotate}
      paused={railHover || pausedExternal || !!editItem}
      flat={mobile}
      onEmptyAction={onEmptyAction}
    />
  );

  return (
    <>
      {mobile
        ? <div className="ck-block"><MobileFold title="当前重点项目档案" hint={`${items.length} 项`} defaultOpen>{gallery}</MobileFold></div>
        : <div className="ck-block">{gallery}</div>}
      {!wide && detail}
      {wide && detail}
      {/* 更新进展：复用今日更新弹层（乐观锁 / 留痕 / 同步去向一字不改） */}
      <TodayUpdateDrawer
        open={!!editItem}
        item={editItem}
        onClose={() => setEditItem(null)}
        onSaved={() => { if (onUpdated) onUpdated(); }}
      />
    </>
  );
}
