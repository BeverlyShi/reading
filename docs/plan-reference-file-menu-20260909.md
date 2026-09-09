# 主题与资料文件引用菜单开发方案

日期：2026-09-09
分支：`codex/reference-file-menu`
基线：`origin/main`（72b6d0c）
状态：已完成（2026-09-09 方案修订）

## 已对齐的功能

- `[[` 打开引用选择器。根面板分为「主题」「资料库」两组，以分隔线区分。
- 主题直接选择；资料库展示每份资料的文件夹入口，通过右侧 submenu 展开具体文件。文件夹仅导航，不可引用。
- 子菜单按原书、来源页、概念页分组；沿用现有知识关联中的实体页支持，不额外扩展功能。空分组不展示，原书展示实际标题。
- 输入关键词后，主题仍按主题标题直接选择；资料库结果始终是资料文件夹，同一资料只出现一次。资料书名或其来源／概念／实体标题命中时显示该文件夹，展开后展示该资料全部现有文件，文件夹本身不可引用，不搜索正文。
- 命中资料文件夹后，submenu 仅对标题匹配的原书或文件做轻量关键词高亮；不匹配的原书和文件仍保留。共享知识命中时可出现在各所属资料文件夹中，按资料身份去重。
- 鼠标悬停/点击展开 submenu，移入子菜单保持展开。上下选择、右进入、左返回、Enter 确认、Escape 分层退出；菜单保持编辑器输入焦点并避让视口边缘。
- 引用显示目标标题，保留现有完整路径 / book ID / 书籍上下文与保存保护契约。
- 点击引用沿用当前页内面板展示目标；不能把来源页或概念页错误解析成原书。核实当前预览链路，必要时最小修复。

## 实施步骤与验收

1. 精准读取引用候选、知识收集和页面预览链路，核实为何实际界面只有原书。使用现有资料空间的数据关系；有真实关联的来源和概念必须出现在正确 submenu，无关联时不虚构文件。
2. 修改候选和菜单展示，保留现有 shadcn/Base UI 组件及编辑器焦点管理。验收：空查询分层，非空查询主题直接选、资料按书级去重并展开完整 submenu，当前页排除，命中项高亮，同名文件完整路径区分，共享知识保留可靠归属。
3. 用针对性测试验证上述行为、原书/来源/概念引用属性、键盘与预览行为；执行相关 vitest、TypeScript 和相关文件 ESLint。
4. 检查 diff；仅更新被本次变更推翻的架构陈述及最后核实日期。在本文记录结果和已知验证限制。

## 上一轮实施结果（2026-09-09，已被本轮方案替代）

- 根面板只显示「主题／资料库」两组，并以分隔线区分；空查询时资料库是按书名展开的文件夹，子菜单只渲染非空的原书、来源页、概念页、实体页分组，原书叶项显示资料实际标题。
- 非空查询按标题直接返回主题、原书叶项和具体 wiki 文件；书籍文件夹不混入结果。文件结果显示类型与所属资料，完整 rel 仍在 `title` 提示中；共享知识只在归属唯一时写入书籍上下文，多归属仍保留页面身份。
- 当前页面从资料文件夹和搜索结果中排除；子菜单选择仍使用完整 wiki rel、`book:<id>` 与已有保存保护。新增真实 `buildWikiIndex` fixture，验证来源页到概念／实体一跳关系进入候选。
- 验证通过：`pnpm exec vitest run src/components/wiki/__tests__/wikiLinkSuggestion.test.tsx`（8 tests）；`pnpm exec vitest run tests/wikiLinkSuggestion.test.ts src/services/wiki/__tests__/bookReference.test.ts src/services/wiki/__tests__/wikiIndex.test.ts src/pages/__tests__/FullScreenReaderPage.test.tsx src/pages/__tests__/BookSpacePage.test.tsx`（52 tests）；`pnpm tsc`。
- 相关 ESLint 命令已执行，但仓库没有 `eslint.config.{js,mjs,cjs}`，ESLint 10 无法加载配置；未凭此宣称 lint 通过。未启动 Tauri／preview，未做真实 macOS 视口定位实测；jsdom 中的键盘、焦点、鼠标子菜单与引用插入已覆盖。

本轮修订移除上一轮的 `book-page` 直接原书搜索叶项和扁平资料归属辅助；最终结果以本方案顶部规则和新的验证记录为准。

## 本轮实施结果（2026-09-09）

- 资料库查询始终返回按书级去重的文件夹；书名或来源／概念／实体标题命中即可出现，展开后保留完整资料文件，文件夹不可直接引用。当前页面在资料文件夹中排除。
- 命中资料文件和原书标题时，submenu 与文件夹标题使用普通字符串轻量高亮；未命中项仍显示，active 背景与文字高亮分开。无查询时不显示高亮。
- 移除了上一轮临时的 `book-page` 候选和扁平搜索归属辅助；主题仍按主题标题直接选择，完整路径、bookId、保存保护和当前页内打开行为保持不变。
- 验证通过：`pnpm exec vitest run src/components/wiki/__tests__/wikiLinkSuggestion.test.tsx tests/wikiLinkSuggestion.test.ts`（13 tests）；`pnpm tsc`；`git diff --check`。测试覆盖书名／文件标题命中、无匹配资料隐藏、共享知识多资料出现、完整 submenu、当前页排除、关键词高亮、主题选择和分层键盘退出。
- 未启动 Tauri／preview；按已知限制未重复尝试无配置的 ESLint。jsdom 验证了组件行为，未宣称真实 macOS 视口定位实测。

## 修改范围

优先：`src/components/wiki/wikiLinkCandidates.ts`、`wikiLinkSuggestion.tsx` 与对应测试。
按证据扩展：`src/services/wiki/bookKnowledge.ts`、引用预览集成、`docs/architecture/state-navigation.md`。
不改 schema，不重构无关模块，不合并 main，不发布。

交互参考：https://ui.shadcn.com/docs/components/base/dropdown-menu
