// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Linter } from 'eslint';
import { ZERO_FALLBACK_RULE } from '../../eslint.config.mjs';

/**
 * 「缺失 ≠ 0」守卫自证（2026-10-17 M4）
 * 旧代码：预测页 Number(v || 0)、达标路径 `Number(v) || 0`、导入回执 `${x || 0}` 都把没拿到的数显示成 0。
 * 规则在 eslint.config.mjs（error 级，CI 跑 npm run lint）；这里确认它对四种写法都报、对白名单写法不报。
 */
const linter = new Linter({ configType: 'flat' });
const lint = (code) => linter.verify(code, [{
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
  rules: { 'no-restricted-syntax': ZERO_FALLBACK_RULE },
}]).filter((m) => m.ruleId === 'no-restricted-syntax');

describe('ESLint：展示层禁止把缺失当 0', () => {
  it.each([
    ['Number(x || 0)', 'const s = Number(v || 0).toFixed(1);'],
    ['模板 ${x || 0}', 'const s = `成功 ${r.success || 0} 条`;'],
    ['JSX {x || 0}', 'const el = <b>{row.count || 0}</b>;'],
    ['(x || 0).toFixed', 'const s = (rate || 0).toFixed(2);'],
  ])('报错：%s', (_name, code) => {
    expect(lint(code)).toHaveLength(1);
  });

  it.each([
    ['utils/format 展示', 'const s = fmtInt(r.success);'],
    ['num0 算术', 'const w = num0(a) / max * 100;'],
    ['非 0 兜底', 'const name = r.name || "未命名";'],
    ['算术里的 Number(x) || 0（不直接展示）', 'const total = list.reduce((s, x) => s + (Number(x.v) || 0), 0);'],
    ['写明原因的豁免', '// eslint-disable-next-line no-restricted-syntax -- 回执里 0 就是 0\nconst s = `成功 ${r.success || 0} 条`;'],
  ])('不报：%s', (_name, code) => {
    expect(lint(code)).toHaveLength(0);
  });
});
