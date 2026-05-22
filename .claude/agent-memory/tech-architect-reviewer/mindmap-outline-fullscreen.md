---
name: mindmap-outline-fullscreen
description: 侧边栏大纲视图 + 全屏知识图谱功能的技术方案（已完成评审，待实现）
metadata:
  type: project
---

## 功能：脑图样式优化——侧边栏大纲视图 + 全屏知识图谱

### 核心设计决策
- 两视图共用同一份 `nodes[]`（来自 MindmapStore），不增加额外数据层
- 折叠状态隔离：大纲折叠 `collapsedIds` 存在 MindmapOutline 内部 state，全屏折叠状态存在 MindmapRenderer 内部（各自独立）
- 全屏状态通过 MindmapPanel 的局部 state 管理（`isFullscreen` + `targetNodeId`），不放入全局 Store
- 布局方向通过给 MindmapRenderer 传 `direction` prop 实现：'top-down' | 'left-right'
- 全屏覆盖层用 React Portal 挂载到 document.body，z-index: 9999，解决 WKWebView stacking context 问题

### 关键文件改动
- `mindmapLayout.ts`：`computeLayout` 增加 `direction` 参数，left-right 时交换 x/y 赋值
- `MindmapRenderer.tsx`：接收 `direction` prop，传给 computeLayout；接收 `initialTargetNodeId` prop 用于全屏自动定位
- `MindmapPanel/index.tsx`：改动最大，增加 isFullscreen/targetNodeId 状态，渲染 MindmapOutline + MindmapFullscreen
- 新建 `MindmapOutline.tsx`：纯 React 列表，无 d3，自有折叠状态
- 新建 `MindmapFullscreen.tsx`：Portal 覆盖层，包裹 MindmapRenderer（left-right 模式）

### 自动定位算法
打开全屏并需要定位到 targetNodeId 时：在 layout 计算完成后（useEffect），找到目标节点的 left-right 坐标，计算使其居中所需的 translateX/translateY，通过 useZoomPan 的 `goToNode(x, y)` 方法跳转。

**Why:** 产品需求是侧边栏常驻大纲（节省空间）+ 按需全屏图谱（利用宽屏），两者信息完全一致。

**How to apply:** 实现时遵循此方案，不要把 isFullscreen 放入 mindmapStore（会污染全局状态）。
