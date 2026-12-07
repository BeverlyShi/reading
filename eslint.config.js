/**
 * ESLint：目前只开本地规则（eslint-rules/），不开全套推荐规则——仓库从没跑过 lint，一下子全开会有上千条存量。
 * 以后要加规则就往这里加，并确认 `pnpm lint` 在 main 上是零报错再合入（CI 跑这一步）。
 */
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import noLayoutTransition from './eslint-rules/no-layout-transition.js';
import noRawSql from './eslint-rules/no-raw-sql.js';

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/dist-electron/**', '**/.vite-cache/**', '**/.claude/**', '_preview/**', 'perf-lag/**', 'src-tauri/**'] },
  {
    files: ['src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    // react-hooks / @typescript-eslint 只登记不开规则：源码里已有的 eslint-disable 注释点名了它们，不登记会报「找不到规则」
    plugins: { local: { rules: { 'no-layout-transition': noLayoutTransition, 'no-raw-sql': noRawSql } }, 'react-hooks': reactHooks, '@typescript-eslint': tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'local/no-layout-transition': 'error' },
  },
  {
    // 界面不许新增裸 SQL（架构方案 v2 任务 A4）：数据读写走知识库服务接口。测试文件不管（要 mock getDb）。
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/test-setup.ts'],
    rules: { 'local/no-raw-sql': 'error' },
  },
  {
    // 裸 SQL 存量白名单（2026-12-07 main 33a16ec 时还直接拿连接的 28 个文件，加上连接本身与平台层）。
    // 只减不加：文件整份搬进服务后从这里删掉（B2 订阅、B3 后台流水线、B4 书库零散读写），B5 白名单清零、规则改全禁。
    // 新代码要读写数据，在契约里加操作、服务里实现，不要往这里加文件。
    files: [
      // 连接本身与平台层（getDb / executeBatchAtomic 的定义，openDatabase 的分发）
      'src/services/db.ts',
      'src/platform/index.ts',
      // 过渡桥与开发工具
      'src/services/api/index.ts',
      'src/services/api/legacySettingsRows.ts',
      'src/devtools/rechunk.ts',
      // 订阅（B2）
      'src/services/feed/feedRepo.ts',
      // 后台流水线（B3）
      'src/services/indexingService.ts',
      'src/services/embeddingService.ts',
      'src/services/semanticSearchService.ts',
      'src/services/bookAnalysisService.ts',
      'src/services/photoService.ts',
      // 书库与其余零散读写（B4）
      'src/services/bookService.ts',
      'src/services/bookLocationService.ts',
      'src/services/bookTextService.ts',
      'src/services/contentRawService.ts',
      'src/services/contextAnnotationService.ts',
      'src/services/deepParse/chapterExtractor.ts',
      'src/services/lightweightAiService.ts',
      'src/services/pdfPagesBackfill.ts',
      'src/services/readSectionService.ts',
      'src/services/readingStatsService.ts',
      'src/services/search/coverageBooks.ts',
      'src/services/sources/sourceFiles.ts',
      'src/services/transcriptIndexService.ts',
      'src/services/transcriptReadService.ts',
      'src/services/transcriptionService.ts',
      'src/services/translationService.ts',
      'src/services/wiki/pageAttribution.ts',
      'src/services/youtubeArticleRepair.ts',
    ],
    rules: { 'local/no-raw-sql': 'off' },
  },
  {
    // React Compiler 的规则（eslint-plugin-react-hooks 7 的 recommended 里编译器那几条）：违反的组件 / hook 编译器会整个跳过，
    // 不出错但也不优化。只管界面（src/），测试文件不管。
    // 不开的：exhaustive-deps（存量手写依赖表大量有意省略，另议）；set-state-in-effect（是写法建议，不影响编译器，
    // 存量 78 处，任务 18 收口时再清）。
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/test-setup.ts'],
    rules: {
      ...Object.fromEntries(
        Object.entries(reactHooks.configs.flat.recommended.rules)
          .filter(([rule]) => rule !== 'react-hooks/exhaustive-deps' && rule !== 'react-hooks/set-state-in-effect'),
      ),
    },
  },
  {
    // 编译器规则存量白名单（2026-12 任务 12 接入 React Compiler 时已有的写法），这些文件里违规的组件编译器照旧跳过。
    // 大头是「渲染中读写 ref」（拿最新值的老写法可换 hooks/useLatest；读 ref 决定渲染内容的要改成 state），
    // 少量是渲染中调 Date.now、改 props / hook 参数、手写 useMemo 依赖与编译器推断不一致。
    // - 编辑器与页面外壳（任务 4c 独占，那边改完一并清）：WikiEditor、WikiDocCard、WikiPageShell、useWikiDocument、
    //   useWikiAutoSave、wikiEditorExtensions、WikiPage、DocCard、DigestDocument
    // - 阅读器（EPUB / 非 EPUB / 转写稿 / 外刊电子书，命令式对接 epub.js 等）：ReaderPage/**、useEpub、useChapterReadTimer、
    //   TranscriptReaderPage、FeedEbookPane、FeedItemReaderPane、FeedItemsWorkspace
    // - 知识地图与交互模块：KnowledgeMap、useKnowledgeMapLayout、InteractiveModuleFrame、modulePlanKit、reactModuleSandbox
    // - 其余零散：AgentMessages、reui/stepper、TopicFileTree（导入进度环读当前时间）、CiteSourceDialog、
    //   订阅页的 AddSourcePanel / FeedFilterBar / FeedManageTable / FeedStreamList（按当前时间分组）
    // 任务 18 收口时清零。
    files: [
      'src/components/agent/AgentMessages.tsx',
      'src/components/reui/stepper.tsx',
      'src/components/topics/TopicFileTree.tsx',
      'src/components/wiki/CiteSourceDialog.tsx',
      'src/components/wiki/DocCard.tsx',
      'src/components/wiki/InteractiveModuleFrame.tsx',
      'src/components/wiki/KnowledgeMap.tsx',
      'src/components/wiki/WikiDocCard.tsx',
      'src/components/wiki/WikiEditor.tsx',
      'src/components/wiki/WikiPageShell.tsx',
      'src/components/wiki/modulePlanKit.tsx',
      'src/components/wiki/reactModuleSandbox.tsx',
      'src/components/wiki/useKnowledgeMapLayout.ts',
      'src/components/wiki/useWikiAutoSave.ts',
      'src/components/wiki/useWikiDocument.ts',
      'src/components/wiki/wikiEditorExtensions.tsx',
      'src/hooks/useChapterReadTimer.ts',
      'src/hooks/useEpub.ts',
      'src/pages/InboxPage/AddSourcePanel.tsx',
      'src/pages/InboxPage/DigestDocument.tsx',
      'src/pages/InboxPage/FeedEbookPane.tsx',
      'src/pages/InboxPage/FeedFilterBar.tsx',
      'src/pages/InboxPage/FeedItemReaderPane.tsx',
      'src/pages/InboxPage/FeedItemsWorkspace.tsx',
      'src/pages/InboxPage/FeedManageTable.tsx',
      'src/pages/InboxPage/FeedStreamList.tsx',
      'src/pages/ReaderPage/**',
      'src/pages/TranscriptReaderPage.tsx',
      'src/pages/WikiPage.tsx',
    ],
    rules: {
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
    },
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
