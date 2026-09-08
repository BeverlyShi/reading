# 主题详情页视觉与组件改版

日期：2026-09-08。工作区：`.claude/worktrees/learning-topics`，分支 `codex/learning-topics`。基线 `b08f1a4`，开始时工作区干净。

## 范围与成功标准

1. 补齐当前 base-nova / Base UI 配置的官方 Attachment、Collapsible、Card，仅创建缺失组件；不覆盖顶部导航或全局主题。
2. 主题资料改成默认展开的一层文件夹，真实数量，Attachment sm 显示元信息；预览、原文、引用、关联操作独立且可用。
3. 左栏浅灰、文档和关系区明亮，中央一张克制的 Card，编辑器和保存逻辑保持原有所有权；保留窄屏和多栏行为。
4. 执行相关回归测试、类型检查、局部 lint 和浏览器视觉验证；按差异同步架构说明。

## 已发现的基线差异

参考图是交互原型。当前生产页面尚无文档目录或专注模式；提出选项并等待后未收到补充，按批准目标补齐正文标题目录；专注模式未新增。学习状态从右栏移到页头；简介沿用索引从正文提取的 page.summary，不新增字段。

常驻预览脚本拒绝在分支 worktree 执行，且要求从主仓库执行；本任务限定所有项目操作在分支 worktree，不能擅自改主目录或启动第二个 App。现有 Vite allow list 拒绝跨 worktree 访问，改用本 worktree 的临时静态构建（真实页面组件与编辑器、虚构数据），通过独立静态 HTTP 服务验证；没有新开 Tauri / Vite 开发实例。

## 验证结果

- 完成 Attachment、Collapsible、Card；官方 registry 源码仅适配已有 cn / Button 导入，无 package.json 或 lockfile 变更。来源：[Attachment](https://ui.shadcn.com/docs/components/base/attachment)、[Collapsible](https://ui.shadcn.com/docs/components/base/collapsible)、[Card](https://ui.shadcn.com/docs/components/base/card)。
- 前端全量回归 126 文件 / 1304 测试通过；针对 wiki、WikiPage.topic、useWikiDocument 的定向回归 21 文件 / 163 测试通过。补充目录动态更新与精确定位、资料数量与独立操作、开关预览不重挂编辑器等覆盖。
- 修复添加面板打开后折叠，再点击 + 未展示添加列表的边界；资料栏 7/7 回归通过。
- 浏览器静态验证：1280px、1024px、768px 视觉检查；后两者 document scrollWidth 与 viewport 一致，无横向溢出。DOM 中嵌套按钮数为 0。展开收起后目录仍在、+ 展开添加、添加后真实计数更新、阅读原文只调用独立动作、目录滚动定位、真实 Tiptap 输入后回调与目录文本更新均通过。
- 视觉走查修正编辑器重复内边距；仅增加 data-slot 标记，由主题 CardContent 定向覆盖。
- ESLint 无法运行：仓库缺少 eslint.config.* 配置；未新增或猜测 lint 配置。未做真实资料删除、原生 App 或真实磁盘自动保存的端到端测试；自动保存由已有 useWikiDocument 回归覆盖。未验证原生深色窗口，新增样式均使用既有语义变量。
- 最终 `pnpm tsc --noEmit` 通过，包含前端、全部新增测试与 core / mcp 子包；最后变更后的资料栏/目录/页面外壳 3 文件 / 24 测试通过。`git diff --check` 通过。
- 首轮交付时：临时静态构建与服务已清理；改动保留在当前 worktree，未提交、推送或切换常驻 App 预览。

## 本地接续

用户随后明确要求提交并让本地 App 显示新版。按项目常驻预览机制提交到 `codex/learning-topics` 后切换 `_preview`；不切换或修改主目录的 main 工作区，不推送远端。
