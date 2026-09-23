/**
 * ESLint（2026-09-23 v1.101.0 起接入 CI）
 * ------------------------------------------------------------------
 * 只开「会让页面直接崩」的那一档，不做风格检查：
 *   · react-hooks/rules-of-hooks：v1.98.1 主控台整页崩溃就是 hook 写在条件 return 之后；
 *   · no-use-before-define（同作用域）：渲染期读一个下面才声明的 const = 暂时性死区，整页 ReferenceError；
 *     嵌套函数（事件处理）里的引用不算，那是正常写法；
 *   · no-undef：用了没导入的函数，构建照样通过，运行到那一行才炸。
 */
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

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
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'no-use-before-define': ['error', { functions: false, classes: false, variables: false }],
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-const-assign': 'error',
    },
  },
];
