import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input, Select } from 'antd';
import {
  goalPctOf,
  isContinuous,
  operatingStatusOf,
  projectMetricText,
} from '../../utils/projectManagement';
import { finite, numberText } from './homeData';
import { projectPresentationTone } from './heatPresentation';

export default function HomeProjectList({
  projects = [],
  period,
  availability = 'ready',
  onOpen,
}) {
  const [search, setSearch] = useState('');
  const [type, setType] = useState('all');
  const [attentionFilter, setAttentionFilter] = useState('all');
  const [scrollState, setScrollState] = useState({
    overflow: false,
    atEnd: false,
  });
  const listRef = useRef(null);
  const previousScroll = useRef(scrollState);
  const measureScroll = useCallback((node) => {
    const overflow = node.scrollHeight > node.clientHeight + 2;
    const atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
    if (previousScroll.current.overflow === overflow && previousScroll.current.atEnd === atEnd) return;
    previousScroll.current = { overflow, atEnd };
    setScrollState(previousScroll.current);
  }, []);
  const visible = useMemo(() => projects.filter((project) => {
    const matchingType = type === 'all' || project.management_mode === type;
    const ongoing = isContinuous(project);
    const dispStatus = ongoing ? operatingStatusOf(project) : project.status;
    const needsAttn = ['风险', '阻塞中', '阻塞', '需关注', '关注'].includes(dispStatus);
    const isStale = project.status !== '完成' && finite(project.days_since_update) !== null && Number(project.days_since_update) >= 3;
    const matchingAttn =
      attentionFilter === 'all' ||
      (attentionFilter === 'attention' && needsAttn) ||
      (attentionFilter === 'stale' && isStale);
    return (
      matchingType &&
      matchingAttn &&
      `${project.name || ''} ${project.owner_name || ''} ${project.type || ''}`.includes(
        search.trim(),
      )
    );
  }), [projects, type, attentionFilter, search]);
  useEffect(() => {
    const node = listRef.current;
    if (!node) return undefined;
    const update = () => measureScroll(node);
    node.scrollTop = 0;
    update();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [visible.length, search, type, attentionFilter, period.year, period.quarter, period.mode, availability, measureScroll]);
  const unavailable =
    availability === 'forbidden'
      ? '当前账号暂无项目查看权限'
      : availability === 'error'
        ? '项目读取失败，请重试'
        : '正在读取项目…';
  return (
    <>
      {availability === 'ready' && (
        <div className="mh-project-tools">
          <Input
            aria-label="搜索项目"
            placeholder="搜索项目 / 负责人"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="ui-field"
          />
          <Select
            aria-label="项目类型"
            value={type}
            onChange={setType}
            options={[
              { value: 'all', label: '全部类型' },
              { value: 'delivery', label: '一次性交付' },
              { value: 'continuous', label: '持续运营' },
            ]}
            className="ui-field"
          />
          <Select
            aria-label="关注筛选"
            value={attentionFilter}
            onChange={setAttentionFilter}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'attention', label: '风险 / 需关注' },
              { value: 'stale', label: '超3天未更新' },
            ]}
            className="ui-field"
          />
        </div>
      )}
      <div className="mh-project-count" aria-live="polite">
        {availability === 'ready'
          ? `展示 ${visible.length} 项 · 共 ${projects.length} 项`
          : '项目范围待确认'}
      </div>
      <div
        id="home-project-list"
        className="mh-project-scroll"
        ref={listRef}
        role="region"
        aria-label="项目列表"
        tabIndex={0}
        onScroll={(event) => measureScroll(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          const node = event.currentTarget,
            page = node.clientHeight;
          const offsets = {
            ArrowDown: 72,
            ArrowUp: -72,
            PageDown: page,
            PageUp: -page,
          };
          if (
            event.key === 'End' ||
            event.key === 'Home' ||
            event.key in offsets
          ) {
            event.preventDefault();
            node.scrollTop =
              event.key === 'End'
                ? node.scrollHeight - node.clientHeight
                : event.key === 'Home'
                  ? 0
                  : node.scrollTop + offsets[event.key];
          }
        }}
      >
        {availability !== 'ready' ? (
          <div className="mh-project-empty-state">{unavailable}</div>
        ) : !visible.length ? (
          <div className="mh-project-empty-state">
            {projects.length ? '没有匹配的项目' : '所选期间暂无项目'}
          </div>
        ) : (
          visible.map((project, index) => {
            const ongoing = isContinuous(project);
            const rate = ongoing
              ? goalPctOf(project)
              : finite(project.progress_pct);
            const status = ongoing
              ? operatingStatusOf(project)
              : project.status || '状态未设置';
            const management = ongoing
              ? '持续运营'
              : project.management_mode === 'delivery'
                ? '一次性交付'
                : '类型未设置';
            return (
              <button
                type="button"
                className="mh-project-row"
                key={project.id}
                data-project-id={project.id}
                onClick={() => onOpen?.(project)}
              >
                <div className="mh-project-main">
                  <span className="mh-project-index">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div>
                    <div className="mh-project-title">
                      <strong>{project.name}</strong>
                      <span
                        className={`mh-project-type ${ongoing ? 'ongoing' : 'delivery'}`}
                      >
                        {management}
                      </span>
                    </div>
                    <div className="mh-project-meta">
                      {project.type ? `${project.type} · ` : ''}
                      {project.owner_name || '负责人未设置'}
                      {!ongoing
                        ? ` · 截止 ${project.due_date || '未设置'}`
                        : ''}
                      {project.status !== '完成' &&
                      finite(project.days_since_update) !== null &&
                      Number(project.days_since_update) >= 3 ? (
                        <span className="mh-stale-tag">
                          {Number(project.days_since_update)}天未更
                        </span>
                      ) : null}
                    </div>
                    {project.next_action && (
                      <div className="mh-project-next">
                        下一步：{project.next_action}
                      </div>
                    )}
                    <div className="mh-project-goal">
                      {ongoing
                        ? `${project.cycle_goal?.metric_name ? project.cycle_goal.metric_name + ' · ' : ''}${projectMetricText(project)}`
                        : rate === null
                          ? '进度未录入'
                          : `交付进度 ${numberText(rate, 0)}%`}
                      {ongoing && period.mode === 'year'
                        ? ` · 目标期 ${project.goal_period?.year || project.cycle_goal?.year || '—'} ${project.goal_period?.quarter || project.cycle_goal?.quarter || ''}`
                        : ''}
                    </div>
                    {rate !== null && (
                      <div
                        className={`mh-project-track tone-${projectPresentationTone(status, rate)}`}
                      >
                        <i
                          style={{
                            width: `${Math.min(100, Math.max(0, rate))}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className={`mh-project-status tone-${projectPresentationTone(status, rate)}`}
                >
                  {status}
                  <small>
                    {rate === null ? '未设可比进度' : `${numberText(rate, 0)}%`}
                  </small>
                </span>
              </button>
            );
          })
        )}
      </div>
      <div className="mh-project-scroll-hint">
        {availability === 'ready' && visible.length
          ? scrollState.overflow
            ? scrollState.atEnd
              ? '已到列表末尾 · 全部项目均已载入'
              : '继续向下查看 ↓ · 支持 ↑ ↓ / PageDown / End'
            : '全部项目已展示 · 支持键盘浏览'
          : '仅显示当前权限与所选期间的数据'}
      </div>
    </>
  );
}
