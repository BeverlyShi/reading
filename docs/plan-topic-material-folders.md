# 主题资料文件夹

> 2026-09-08 · 实现与验证完成

已确认：主题资料根目录不计层级，最多两层文件夹；根和每层都可放资料。根／文件夹的「＋」菜单提供导入资料、新建文件夹（二级无新建入口）；关联已有资料不在此处提供。支持重命名、资料移动及删除文件夹，删除时内容移至上一层，原资料保留。新导入资料进入资料库并关联当前主题及指定目录。

1. 基于 shadcn sidebar-11 的 SidebarMenu / Collapsible 接真实资料，菜单、输入弹窗使用现有 shadcn 组件。验证折叠、两层限制、菜单目标与键盘操作。
2. 在原生主题 envelope 添加可选 materials（folders 与 placements），条目身份为 book:<id> / wiki:<rel>，缺省全部在根。复用 useWikiDocument 的草稿、自动保存和审查保护，不新增 SQLite 分组。验证往返保存、旧文档兼容、删除内容上移。
3. 导入事件携带 folderId，保留原有 root / rel 隔离；目标目录已删除则落根。验证导入准确归位、失败与迟到事件，执行相关测试、类型检查和构建，同步发生变化的架构陈述。

保留工作区已有交互模块等修改，不推送、不切换预览。

## 验证结果

- 全套 `pnpm test`：167 文件、1588 项通过。保存竞态修复后再次运行受影响的 native 测试，8/8 通过。
- `pnpm tsc --noEmit`（app/core/mcp）与 `pnpm build` 通过；构建保留既有大 chunk 提示。
- 使用真实 TopicMaterialsRail 组件与构建 CSS、示例资料，在浏览器检查缩进、单行省略、按钮位置；鼠标和键盘打开添加菜单，输入名称并按 Enter 后新文件夹出现。未使用真实资料执行导入，也未切换常驻 Tauri 预览。
- 保存中再次修改文件夹并导入资料时，旧保存结果仅清理与其版本一致的页头与目录覆盖值，不覆盖较新的 book_ids / placements。
- 同步 bookshelf-import / data-model / state-navigation 架构描述。
