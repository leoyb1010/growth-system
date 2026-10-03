import { test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';

test('reduced motion universal rule must not introduce layout transitions into popup measurement', () => {
  const sheet = postcss.parse(fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8'));
  const durations = [];
  sheet.walkAtRules('media', media => {
    if (!media.params.includes('prefers-reduced-motion: reduce')) return;
    media.walkRules(rule => {
      if (!rule.selectors.includes('*')) return;
      rule.walkDecls('transition-duration', declaration => durations.push(declaration.value));
    });
  });
  expect(durations).toEqual(['0s']);
});
