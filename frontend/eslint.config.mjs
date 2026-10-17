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
 */
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import react from 'eslint-plugin-react';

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
    },
  },
];
