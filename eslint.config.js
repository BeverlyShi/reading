/**
 * ESLint：目前只开本地规则（eslint-rules/），不开全套推荐规则——仓库从没跑过 lint，一下子全开会有上千条存量。
 * 以后要加规则就往这里加，并确认 `pnpm lint` 在 main 上是零报错再合入（CI 跑这一步）。
 */
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import noLayoutTransition from './eslint-rules/no-layout-transition.js';

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/dist-electron/**', '**/.vite-cache/**', '**/.claude/**', '_preview/**', 'perf-lag/**', 'src-tauri/**'] },
  {
    files: ['src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    // react-hooks / @typescript-eslint 只登记不开规则：源码里已有的 eslint-disable 注释点名了它们，不登记会报「找不到规则」
    plugins: { local: { rules: { 'no-layout-transition': noLayoutTransition } }, 'react-hooks': reactHooks, '@typescript-eslint': tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'local/no-layout-transition': 'error' },
  },
  {
    // 存量白名单（2026-12 任务 8 加规则时已有的写法）：不是本任务独占的文件，先放过，任务 18 收口时清零。
    // 逐条：
    // - ui/sidebar.tsx：shadcn 全局侧栏的宽度 / 位置过渡（transition-[width]、[left,right,width]、[width,height,padding]）
    // - wiki/RailPanel.tsx：右侧面板开合 transition-[width]
    // - wiki/DocCard.tsx：卡片展开 transition-[max-width]
    // - wiki/ReviewMargin.tsx：批注跟随 transition-[top]
    // - TranscriptReaderPage.tsx、InboxPage/FeedEbookPane.tsx：进度条用 width 表示进度值，可改 transform: scaleX
    // - agent/AgentMessages.tsx：问答卡片 Motion 动 height
    // - InboxPage/index.tsx：「回到顶部」按钮避让浮条 transition-[bottom]，可改 translate-y
    files: [
      'src/components/ui/sidebar.tsx',
      'src/components/wiki/RailPanel.tsx',
      'src/components/wiki/DocCard.tsx',
      'src/components/wiki/ReviewMargin.tsx',
      'src/pages/TranscriptReaderPage.tsx',
      'src/pages/InboxPage/FeedEbookPane.tsx',
      'src/components/agent/AgentMessages.tsx',
      'src/pages/InboxPage/index.tsx',
    ],
    rules: { 'local/no-layout-transition': 'off' },
  },
];
