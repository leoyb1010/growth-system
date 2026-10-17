import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import DeltaPill from './DeltaPill';

function pill(value, inverse = false) {
  const { container } = render(<DeltaPill value={value} inverse={inverse} suffix="%" />);
  return container.firstElementChild;
}

describe('DeltaPill semantic direction', () => {
  it('uses achievement red for a favorable increase', () => {
    const node = pill(5);
    expect(node.style.color).toBe('var(--up)');
    expect(node.style.background).toBe('var(--upWash)');
  });

  it('uses risk green for an unfavorable decrease', () => {
    const node = pill(-5);
    expect(node.style.color).toBe('var(--down)');
    expect(node.style.background).toBe('var(--downWash)');
  });

  it('reverses business meaning for lower-is-better metrics without reversing the arrow', () => {
    const node = pill(5, true);
    expect(node.style.color).toBe('var(--down)');
    expect(node.textContent).toContain('5%');
  });

  it('缺失不是持平：null / undefined / 空串显示「—」，不显示「持平」；真 0 才是持平', () => {
    for (const v of [null, undefined, '']) {
      const node = pill(v);
      expect(node.textContent).toBe('—');
      expect(node.textContent).not.toContain('持平');
    }
    expect(pill(0).textContent).toContain('持平');
  });
});
