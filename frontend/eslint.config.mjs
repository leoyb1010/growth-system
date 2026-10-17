/**
 * ESLint（2026-09-23 v1.101.0 起接入 CI）
 * ------------------------------------------------------------------
 * 只开「会让页面直接崩」的那一档，不做风格检查：
 *   · react-hooks/rules-of-hooks：v1.98.1 主控台整页崩溃就是 hook 写在条件 return 之后；
 *   · no-use-before-define（同作用域）：渲染期读一个下面才声明的 const = 暂时性死区，整页 ReferenceError；
 *     嵌套函数（事件处理）里的引用不算，那是正常写法；
 *   · no-undef：用了没导入的函数，构建照样通过，运行到那一行才炸。
 *
 * 2026-10-17 防死码复发（只报 warn，不拦 CI）：
 *   · eslint-plugin-react 只开 jsx-uses-vars / jsx-uses-react —— 不开它的话 no-unused-vars 会把 JSX 里用到的组件
 *     全当成未用（实测 800 条误报）；它的其余规则一条不开，不做风格检查；
 *   · no-unused-vars：有意保留的参数 / 变量用 _ 前缀；
 *   · react-hooks/exhaustive-deps：能用 useCallback 稳定的稳定，有意只跑一次的写 eslint-disable 并注明原因。
 *
 * 缺失 ≠ 0（2026-10-17 M4，error）：no-restricted-syntax 拦「把缺失当 0 再展示」的四种写法 ——
 *   Number(x || 0)、模板里直接 `${x || 0}`、JSX 里直接 {x || 0}、(x || 0).toFixed / toLocaleString。
 *   白名单：① 要展示就用 utils/format 的函数（缺失自动写「—」）；② 纯算术（求和、条宽、比较、时间戳）用 num0()；
 *   ③ 确实应当显示 0 的极少数场景，写 `// eslint-disable-next-line no-restricted-syntax -- 原因`。
 *   守卫自证见 src/utils/zeroFallbackLint.test.js。
 */
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import react from 'eslint-plugin-react';

// 缺失当 0 的四种写法（单独导出，供守卫测试自证）
export const ZERO_FALLBACK_RULE = ['error',
  { selector: "CallExpression[callee.name='Number'] > LogicalExpression.arguments[operator='||'][right.type='Literal'][right.value=0]", message: '缺失会被显示成 0：展示用 utils/format（缺失写「—」），算术用 num0()' },
  { selector: "TemplateLiteral > LogicalExpression.expressions[operator='||'][right.type='Literal'][right.value=0]", message: '模板里 `${x || 0}` 会把缺失写成 0：改用 utils/format 的 fmtInt / fmtCount 等' },
  { selector: "JSXExpressionContainer > LogicalExpression.expression[operator='||'][right.type='Literal'][right.value=0]", message: 'JSX 里 {x || 0} 会把缺失显示成 0：改用 utils/format 的函数' },
  { selector: "MemberExpression[property.name=/^(toFixed|toLocaleString)$/] > LogicalExpression.object[operator='||'][right.type='Literal'][right.value=0]", message: '(x || 0).toFixed() 会把缺失显示成 0：改用 utils/format 的函数' },
];

export default [
  { ignores: ['build/**', 'build.*/**', 'node_modules/**', 'public/**', 'scripts/**', 'tools/**', '**/*.test.{js,jsx}'] },
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.es2021, process: 'readonly' },
    },
    plugins: { 'react-hooks': reactHooks, react },
    settings: { react: { version: 'detect' } },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'no-use-before-define': ['error', { functions: false, classes: false, variables: false }],
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-const-assign': 'error',
      'react/jsx-uses-vars': 'error',
      'react/jsx-uses-react': 'error',
      'no-unused-vars': ['warn', { vars: 'all', args: 'after-used', ignoreRestSiblings: true, varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-syntax': ZERO_FALLBACK_RULE,
    },
  },
];
