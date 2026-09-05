import React, { useSyncExternalStore } from 'react';
import { Modal } from 'antd';
import { useLocation } from 'react-router-dom';
import { isRefinedRoute } from './refinedScope';

const reducedQuery = '(prefers-reduced-motion: reduce)';
const getReduced = () => typeof window !== 'undefined' && !!window.matchMedia?.(reducedQuery).matches;
const subscribeReduced = (notify) => {
  const media = window.matchMedia?.(reducedQuery);
  if (!media) return () => {};
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

// Presentation only: keep the same Modal instance, props, focus/close rules and event handlers.
export default function SurfaceModal({ rootClassName = '', ...props }) {
  const { pathname } = useLocation();
  const refined = isRefinedRoute(pathname);
  const reduced = useSyncExternalStore(subscribeReduced, getReduced, () => false);
  // CSS animation:none alone prevents rc-motion's end event and can leave an invisible scroll lock.
  const motionProps = refined && reduced ? { transitionName: '', maskTransitionName: '' } : {};
  return <Modal {...props} {...motionProps} rootClassName={`${rootClassName}${refined ? ' ui-refined ui-modal' : ''}`.trim()} />;
}
