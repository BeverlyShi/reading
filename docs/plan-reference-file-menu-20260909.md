# 主题与资料文件引用菜单开发方案

日期：2026-09-09
分支：`codex/reference-file-menu`
基线：`origin/main`（72b6d0c）
状态：已完成（代码与定向验证完成）

## 已对齐的功能

- `[[` 打开引用选择器。根面板分为「主题」「资料库」两组，以分隔线区分。
- 主题直接选择；资料库展示每份资料的文件夹入口，通过右侧 submenu 展开具体文件。文件夹仅导航，不可引用。
- 子菜单按原书、来源页、概念页分组；沿用现有知识关联中的实体页支持，不额外扩展功能。空分组不展示，原书展示实际标题。
- 输入关键词后，同时按主题名称和具体文件标题搜索；只显示可直接引用的结果，不再混入文件夹候选，不搜索正文。结果仍分「主题 / 资料库」，文件附类型与所属资料以区分同名文件。
- 搜索仅以标题为依据；不增加尚未明确确认的「命中书名自动带出全书文件」规则。
- 鼠标悬停/点击展开 submenu，移入子菜单保持展开。上下选择、右进入、左返回、Enter 确认、Escape 分层退出；菜单保持编辑器输入焦点并避让视口边缘。
- 引用显示目标标题，保留现有完整路径 / book ID / 书籍上下文与保存保护契约。
- 点击引用沿用当前页内面板展示目标；不能把来源页或概念页错误解析成原书。核实当前预览链路，必要时最小修复。

## 实施步骤与验收

1. 精准读取引用候选、知识收集和页面预览链路，核实为何实际界面只有原书。使用现有资料空间的数据关系；有真实关联的来源和概念必须出现在正确 submenu，无关联时不虚构文件。
2. 修改候选和菜单展示，保留现有 shadcn/Base UI 组件及编辑器焦点管理。验收：空查询分层，非空查询直接选择主题/文件，当前页排除，同名文件完整路径区分，共享知识保留可靠归属。
3. 用针对性测试验证上述行为、原书/来源/概念引用属性、键盘与预览行为；执行相关 vitest、TypeScript 和相关文件 ESLint。
4. 检查 diff；仅更新被本次变更推翻的架构陈述及最后核实日期。在本文记录结果和已知验证限制。

## 实施结果（2026-09-09）

- 根面板只显示「主题／资料库」两组，并以分隔线区分；空查询时资料库是按书名展开的文件夹，子菜单只渲染非空的原书、来源页、概念页、实体页分组，原书叶项显示资料实际标题。
- 非空查询按标题直接返回主题、原书叶项和具体 wiki 文件；书籍文件夹不混入结果。文件结果显示类型与所属资料，完整 rel 仍在 `title` 提示中；共享知识只在归属唯一时写入书籍上下文，多归属仍保留页面身份。
- 当前页面从资料文件夹和搜索结果中排除；子菜单选择仍使用完整 wiki rel、`book:<id>` 与已有保存保护。新增真实 `buildWikiIndex` fixture，验证来源页到概念／实体一跳关系进入候选。
- 验证通过：`pnpm exec vitest run src/components/wiki/__tests__/wikiLinkSuggestion.test.tsx`（8 tests）；`pnpm exec vitest run tests/wikiLinkSuggestion.test.ts src/services/wiki/__tests__/bookReference.test.ts src/services/wiki/__tests__/wikiIndex.test.ts src/pages/__tests__/FullScreenReaderPage.test.tsx src/pages/__tests__/BookSpacePage.test.tsx`（52 tests）；`pnpm tsc`。
- 相关 ESLint 命令已执行，但仓库没有 `eslint.config.{js,mjs,cjs}`，ESLint 10 无法加载配置；未凭此宣称 lint 通过。未启动 Tauri／preview，未做真实 macOS 视口定位实测；jsdom 中的键盘、焦点、鼠标子菜单与引用插入已覆盖。

## 修改范围

优先：`src/components/wiki/wikiLinkCandidates.ts`、`wikiLinkSuggestion.tsx` 与对应测试。
按证据扩展：`src/services/wiki/bookKnowledge.ts`、引用预览集成、`docs/architecture/state-navigation.md`。
不改 schema，不重构无关模块，不合并 main，不发布。

交互参考：https://ui.shadcn.com/docs/components/base/dropdown-menu
