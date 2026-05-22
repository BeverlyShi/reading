---
name: mindmap-architecture
description: Current mindmap rendering stack after mind-elixir removal — d3-hierarchy + pure React SVG, top-down layout, file structure and key constraints
metadata:
  type: project
---

## 脑图渲染架构（已完成重写）

mind-elixir 已移除，改用 d3-hierarchy + 纯 React SVG。

### 文件结构
- `MindmapRenderer.tsx` — 主渲染组件，管理 layout、zoom/pan、编辑、右键菜单
- `mindmapLayout.ts` — `flatToHierarchy(nodes, collapsedIds)` + `computeLayout(root, options)`
- `useZoomPan.ts` — scale/translateX/translateY 状态，pointer 事件，wheel 缩放，`resetToCenter()`
- `NodeContextMenu.tsx` — `onBeginEdit` 改为回调（非内嵌状态）
- `index.tsx` (MindmapPanel) — 面板容器，宽度 CSS transition，overlay 模式
- `MindmapToolbar.tsx` — 同步/重试/关闭按钮，root suggestion banner

### 关键常量
- NODE_WIDTH=150, NODE_HEIGHT=34, LEVEL_HEIGHT=60, SIBLING_GAP=10
- PANEL_WIDTH=360, PANEL_MIN=320, READER_MIN=400

### computeLayout 当前逻辑
- d3 `tree().nodeSize([nodeWidth+siblingGap, levelHeight])` — 输出 x=水平(同级间距), y=垂直(深度)
- top-down：x 轴 = 同级分布，y 轴 = 深度
- offsetX 把根节点水平居中到 containerWidth/2
- 连接线：bezier，从父节点底部到子节点顶部（sy = y + NODE_HEIGHT/2，ty = y - NODE_HEIGHT/2）

### MindmapStore 关键字段
- `nodes: MindmapNode[]` — 扁平数组，两个视图共用
- `panelOpen: boolean`
- `meta: MindmapMeta | null` — 含 lastGeneratedAt, generatedChapters

### 数据层完全不动
mindmapStore.ts / mindmapService.ts / mindmapAiService.ts / Rust 后端 —— 本次重构不涉及

**Why:** mind-elixir v5 在 WKWebView 中存在 SVG 事件穿透问题，改用纯 React SVG 可以完全控制事件委托。

**How to apply:** 任何脑图相关方案都必须基于 d3-hierarchy + React SVG，不能引入新的图形库。
