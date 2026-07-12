# BEV-336 拖动体系 · 阶段 A 勘察方案

**状态**：勘察完成，方案待评审 | **日期**：2026-07-12  
**分支**：feat/BEV-333-canvas-edit-mode（HEAD 0b66145）  

---

## 阶段 A 八问回答

### 1️⃣ 现状：岛内节点行/子簇胶囊的 React Flow 渲染

**答**：岛内簇按**两层 RF 节点**组织：

- **第一层·岛软轮廓**（`IslandRegionNode.tsx:32-104`）
  - 单个 RF node，type `'islandRegion'`，主容器 div 有 `cursor-move` class（仅视觉提示）
  - 交互边界：轮廓本体 `pointer-events:none` 不拦截、不挡 pill 点击；仅左上角 header（岛名 + 角标）`pointer-events:auto` 可编辑岛名
  - 位置与尺寸由 `buildIslandLayout`（canvasIslands.ts）的 `islandLayout.islands` 数组提供（x/y/w/h）

- **第二层·岛内簇**（无容器，布散放）
  - 每个簇对应一个 RF node：
    - 大多数为 type `'clusterGroup'`（包围盒，即 ClusterGroupNode.tsx）
    - 'card' 簇（结论卡统一模型）成员节点各自渲 type `'canvasNode'`（CanvasNode.tsx）
  - 子簇胶囊（`ConclusionCardNode.tsx:capsule 分支`）渲成 type `'clusterGroup'` node，内部两行纵排（归属小行 + 标题行）
  - 位置由 `islandLayout.pos` Map（key=`cluNodeId(clusterId)`）提供绝对坐标框（已含岛内偏移）

**技术约束**：
- RF 节点层次**扁平**（无嵌套容器），所有簇 node 的 parent=null
- 坐标完全来自 `islandLayout.pos` 派生，不走 RF 内部 `getNode(id).position`
- 树形岛干支脉络额外渲 type `'treeStation'`（TreeStationNode.tsx）作站点圆形，`zIndex:3` 与卡同层

### 2️⃣ 事件模型方案

**答**：基于 **React Flow 原生 drag API**（无需 DnD 库）。原因见下：

| 方案对比 | React Flow 原生 | react-dnd | 自定义 pointer event |
|---------|-------------|---------|--------|
| 集成成本 | 零（RF 内置） | 新增库+API 学习 | 高（pointer/touch/wheel 多轨协调） |
| 与 RF 缩放平移兼容性 | ✓ 完美（坐标系统一） | ⚠ 需 hook 换算 | ⚠ 需手工换算 |
| 多选拖动（选中集）支持 | ✓（RF 内置） | ⚠ 需扩展 | ⚠ 自建 |
| 项目既有模式 | ✓（岛已用 RF drag） | ✗（无库） | ⚠ 框选用 pointer |
| 拖动过程命中检测 | ✓（`elementFromPoint` + RF 坐标系） | ✓ | ✓ |

**采用方案**：React Flow `onNodeDrag` + `onNodeDragStop` hook。

**实现步骤**：

1. **拖动起手阈值** → 单独 hook `useDragStart.ts`（<300 行）
   - 监听 `onNodeDragStart`，记录被拖节点 id + 初始位置
   - 锁定目标簇的子树（防拖入自己的子级）  
   - 初始化「幽灵徽章」状态（见下）

2. **拖动过程** → 扩展 `onNodeDrag` callback
   - 每帧获 RF 节点坐标（通过 RF instance 的 `getNode(nodeId).position`）
   - 调 `elementFromPoint(screenX, screenY)` 找命中的 DOM 元素（卡/胶囊）
   - 映射 DOM → 簇 id（via `data-cluster-id` 属性或遍历祖先）
   - 判定落点位置（见问题 1 的五条定义）并更新 UI 高亮 overlay

3. **拖动结束** → `onNodeDragStop` 回调
   - 落库写入（见问题 4）
   - 撤销快照（见问题 5）
   - 清理 UI state

**命中检测方案**：
```typescript
// 伪代码
const findTargetCluster = (screenX: number, screenY: number, draggedNodeId: string) => {
  const el = elementFromPoint(screenX, screenY);
  // 向上遍历 DOM 树找最近的卡/胶囊（has data-cluster-id）
  let curr = el;
  while (curr && curr !== document.body) {
    const clusterId = curr.getAttribute('data-cluster-id');
    if (clusterId && clusterId !== draggedNodeId) return clusterId;
    curr = curr.parentElement;
  }
  return null;
};
```

**缩放/平移下的坐标对齐**：
- RF 负责所有坐标系变换（zoom/pan），`elementFromPoint` 直接用屏幕坐标
- 后端落库用逻辑坐标（sort_key/parent_cluster_id），与 RF 屏幕坐标无关
- 拖动过程中视觉高亮（插入线/卡面高亮）用屏幕坐标直接定位 overlay，不需坐标系换算

---

### 3️⃣ 视觉层方案

**答**：分三层渲染，都在 **RF viewport 内** fixed 相对 RF wrapper：

| 元素 | 渲染位置 | 实现方式 | 缩放/平移适配 |
|-----|--------|--------|---------|
| 插入线（蓝色） | RF viewport 内，target 卡边缘 | SVG `<line>` 元素，绝对定位 | RF transform 自动包含 |
| 卡面高亮（半透明）| target 卡背景上 | CSS filter/opacity 修改 RF node 样式 | RF 坐标系自动处理 |
| 幽灵徽章（拖拽跟手） | 屏幕坐标跟鼠标 | fixed 定位，screen 坐标；UI portal 到 RF wrapper 内层 | 屏幕坐标独立 |
| 原卡变淡 | RF node 本身 | CSS opacity/filter 当前拖动态 | RF 坐标系 |

**详细设计**：

1. **插入线 overlay**（新组件 `DragInsertLineOverlay.tsx`，<50 行）
   - RF viewport 内 SVG 绘两条蓝色 1px 线（上/下边缘各一，具体位置由 targetClusterId + position 决定）
   - 仅在进入「插入」落点区时渲（其他区不画）
   - 与原 `CanvasOverlays` 浮层同 z 层但后渲（SVG 遮底）

2. **卡面高亮**（改 `CanvasNode.tsx` + `ConclusionCardNode.tsx`）
   - data prop 传 `isDropTarget` 布尔值（由 `useDragState` 派生）
   - JSX：`className={isDropTarget ? 'bg-canvas-accent/8' : ''}`（原背景上加淡钴蓝底）

3. **幽灵徽章**（新组件 `DragGhostBadge.tsx`，<80 行）  
   - 原卡卡头标题 + 简约后果文案（「成为子级」/「排到此处」/「提为顶层」/「加入该簇」）
   - fixed 定位 `position: fixed; left: ${cursorX}px; top: ${cursorY}px`（鼠标跟踪）
   - React portal 到 RF wrapper 内，CSS `pointer-events:none` 不挡下层点击
   - 3px 虚线框、钴蓝文案、14px 字号

4. **原卡变淡**（改 `CanvasNode.tsx`）
   - 拖动态 `isDragging` prop：`opacity: isDragging ? 0.4 : 1`（淡不透）

**缩放/平移协调**：
- 插入线 SVG 嵌在 RF `<svg class="react-flow__svg">` 内部，自动参与 RF transform
- 徽章 fixed 用 screen 坐标，`viewport.transform` 对其无影响（独立跟踪）
- RF 缩放时幽灵徽章字号不变（屏幕空间固定大小）、插入线宽度不变（1px 逻辑坐标）

---

### 4️⃣ 数据落库方案

**答**：三种落点各自的 DB 写序列（复用+新增函数）：

| 落点类型 | 行为 | 必要的 DB 操作 | 复用现有函数 | 新增函数 |
|---------|-----|-------------|----------|--------|
| **卡面中段** | 成为 target 子级 | 1. 改 parent_cluster_id / 2. 重排 sort_key | `updateClusterParent` / `updateClusterSortKey` | - |
| **上/下边缘** | 插入到 sort_key 位置 | 1. 改 parent_cluster_id / 2. 重排 sort_key + 相邻姐妹 | `updateClusterParent` / `updateClusterSortKey` | `insertClusterBeforeAfter`* |
| **簇底板空白** | 提为 parent 顶层 | 1. 改 parent_cluster_id=null / 2. 重排 sort_key | `updateClusterParent` / `updateClusterSortKey` | - |
| **跨簇迁移** | 同时改 island_id | 1-3 + 4. 批量改 island_id | `assignClusterToIsland` | 复用 `updateClusterAndChildrenIslandId`** |

*`insertClusterBeforeAfter(draggedId, targetId, position:'before'|'after')`：改 parent + 计算新 sort_key（见下）  
**canvasDeleteService.ts 已有 `updateClusterAndChildrenIslandId(clusterId, newIslandId)` 递归批改，可导出复用

**sort_key 插入语义**（按 BEV-305 惯例）：
```
子簇按 sortKey ?? createdAt 升序排序（见 canvasSpine.ts:104）。
插入算法：

1. 读当前 parent 的子簇列表（按 sortKey/createdAt 排序）
2. 找 targetCluster 位置，设相邻为 prevCluster 和 nextCluster
3. 新 sortKey = (prevCluster.sortKey + nextCluster.sortKey) / 2
   - prevCluster 缺 → sortKey = nextCluster.sortKey - SORT_KEY_STEP（STEP=256）
   - nextCluster 缺 → sortKey = prevCluster.sortKey + STEP
   - 都缺（插空表）→ sortKey = prevCluster.sortKey + STEP（兜底）
4. 重排逻辑（可选）：若 sortKey 碰撞或分数过密，统一 rekey 该 parent 的全部子簇（用递增步长）
```

**跨簇迁移子树岛 id 批改**：
```typescript
// 新增函数（在 canvasService.ts）
export async function moveClusterToCluster(
  draggedClusterId: string,
  targetParentId: string | null,  // null = 顶层
  targetIslandId: string | null,
): Promise<void> {
  // 1. 读 draggedCluster 及其全部后代
  const allClusters = await loadClustersInScope(scope);
  const toMove = [draggedClusterId, ...getDescendantIds(draggedClusterId, allClusters)];
  
  // 2. 计算新 sort_key（仅 draggedCluster，后代不动）
  const newSortKey = await calculateSortKey(targetParentId, allClusters);
  
  // 3. 批量更新（三个 UPDATE）
  await updateClusterParent(draggedClusterId, targetParentId);
  await updateClusterSortKey(draggedClusterId, newSortKey);
  for (const cid of toMove) {
    await assignClusterToIsland(cid, targetIslandId);  // 子树跟随新岛
  }
  
  // 4. 收工：岛可能变空，回收孤儿岛
  await deleteEmptyIslands(scope);
}
```

**禁区检测**（防拖入自己子树）：
```typescript
const isDescendant = (targetId: string, draggedId: string, clusterById: Map) => {
  let curr = clusterById.get(targetId)?.parentClusterId;
  while (curr) {
    if (curr === draggedId) return true;
    curr = clusterById.get(curr)?.parentClusterId;
  }
  return false;
};
```

---

### 5️⃣ 撤销方案

**答**：每种拖动的快照最小集与撤销序列。

**当前现状**：BEV-335 已实现删除体系的撤销（canvasDeleteService.ts），但通用拖动撤销栈框架尚在 BEV-334 规划。本方案采用**临时简化方案**（直接快照→撤销，后续重构可吸纳入 BEV-334 框架）。

**快照结构** （新增 `DragUndoSnapshot` interface）：
```typescript
interface DragUndoSnapshot {
  draggedClusterId: string;
  // 改动前的旧值
  oldParentId: string | null;
  oldSortKey: number | null;
  oldIslandId: string | null;
  // 若触发岛变化，快照它
  affectedIslands?: CanvasIsland[];  // 被删/被改的岛
  affectedClusters?: {
    id: string;
    oldIslandId: string | null;
  }[];  // 跨簇迁移时其他子级的岛变化
}
```

**撤销序列**（hook `useDragUndo.ts`，<100 行）：
```typescript
const handleDragEnd = async (draggedId: string, targetId: string | null, position: DragPosition) => {
  // 1. 新增快照
  const snapshot = captureCurrentState(draggedId, dragAfter);  // 拖后状态
  
  // 2. 执行落库
  await moveClusterToCluster(draggedId, newParentId, newIslandId);
  
  // 3. 推撤销栈
  canvasStore.undoStack.push({
    action: 'cluster-drag',
    snapshot,
    undo: async () => {
      // 恢复原状：改 parent / sort_key / island_id
      await updateClusterParent(draggedId, snapshot.oldParentId);
      await updateClusterSortKey(draggedId, snapshot.oldSortKey);
      for (const cid of getAllDescendants(draggedId)) {
        await assignClusterToIsland(cid, snapshot.oldIslandId);
      }
      // 岛回收
      await deleteEmptyIslands(scope);
    },
  });
  
  // 4. 弹 toast（可选）
  toast(`排布已改动，6s 内可撤销`, { action: handleUndo });
};
```

**限制**：
- 一次拖动 = 一条撤销记录（不支持细粒度撤销中间状态）
- 后续拖动会覆盖前一次撤销栈（滚动窗口，不同于 Excel 无限撤销）
- 跨簇迁移涉及岛变化时，撤销会按快照还原**全部岛的状态**（含顺序）

---

### 6️⃣ 拆文件计划

**答**：新增 4 个文件 + 改 CanvasInner（净增 ≤10 行）。

**新增文件**（都在 `src/components/ConversationCanvas/`）：

| 文件 | 行数 | 职责 |
|-----|-----|------|
| `hooks/useDragState.ts` | ~200 | 拖动状态管理（draggedId/targetId/position/禁区判定）+ 派生渲 state |
| `hooks/useDragInsert.ts` | ~150 | 插入线/卡面高亮/幽灵徽章视觉逻辑 + 后果文案生成 |
| `DragInsertLineOverlay.tsx` | ~50 | 插入线 SVG 渲染 |
| `DragGhostBadge.tsx` | ~80 | 幽灵徽章跟手组件 |

**改动现有文件**：

| 文件 | 增量 | 改动内容 |
|-----|-----|---------|
| `CanvasInner.tsx` | +8~10 行 | 1. 新增 `dragState` 选择器（引入 `useDragState`）；2. onNodeDrag/onNodeDragStop callback（调用 `useDragInsert` + 落库）；3. 删除时检查禁区；4. 传 dragState 给 useCanvasNodes（供卡渲 isDragging） |
| `hooks/useCanvasNodes.ts` | +5 行 | 接 dragState 参数，在卡/胶囊 data 中装 `isDragging`/`isDropTarget`、`data-cluster-id` 属性 |
| `CanvasNode.tsx` | +3 行 | 根据 `data.isDragging` 改 opacity、根据 `data.isDropTarget` 改背景色 |
| `ConclusionCardNode.tsx` | +2 行 | 胶囊分支同上 |
| `CanvasOverlays.tsx` | +10 行 | 新增 `<DragInsertLineOverlay />` 和 `<DragGhostBadge />` 两个浮层 |
| `canvasService.ts` | +30 行 | 新增 `moveClusterToCluster` + `insertClusterBeforeAfter` 两函数 |

**CanvasInner 净增保证**：
- 旧框选/成簇逻辑已有~50 行，无删除
- 新拖动逻辑**仅插入** onNodeDrag/onNodeDragStop callback（~8 行 + 分别委托给 `useDragInsert`）
- dragState hook 虽然自己 ~200 行，但不占 CanvasInner 行数（hook 分离）
- CanvasInner 本身 590→598 行（净增 ≤8 行）✓

**关键设计**：单职能 hook 分离所有拖动逻辑，CanvasInner 仅保留调用入口。

---

### 7️⃣ 风险清单

**答**：最可能翻车的三处 + 规避手段。

#### **风险 1：RF 缩放下 elementFromPoint 命中偏差** ⚠️ 高

- **现象**：放大 200% 时拖卡，松手才发现命中的目标错位（往上偏或偏左）
- **根因**：elementFromPoint 用屏幕绝对坐标，RF zoom 变换后，同一屏幕点对应的逻辑卡会漂移
- **规避手段**：
  1. 不用 RF 内部坐标系，**直接用屏幕坐标 elementFromPoint** 即可（浏览器处理了缩放）
  2. **命中检测用 DOM 祖先遍历**（鲁棒于 CSS transform），不要靠坐标计算
  3. **单测：**编写 `elementFromPoint` 在 zoom=200%/pan 状态下的打点单测（mock DOM+getBoundingClientRect）
  4. **真机验收**：在放大/缩小状态下逐个拖完所有落点组合

#### **风险 2：拖动与现有点击/双击/框选手势冲突** ⚠️ 中

- **现象 A**：点卡想改名（双击），结果被拖动起来了
- **现象 B**：框选中途偶尔被拖动打断
- **现象 C**：点「编辑」按钮，松手时碰巧在另一卡上了，被当成拖到该卡
- **规避手段**：
  1. **拖动起手加阈值**（pointerDown → pointerMove 偏移 ≥8px 才激活拖动）
  2. **RF onNodeDrag 不要阻止默认**（让原点击/双击逻辑正常走）
  3. **禁止在编辑态拖动**（data.isEditing=true 时 onNodeDrag 直接 return）
  4. **框选与拖动互斥**（boxSelectionRef.current.size > 0 时禁拖）
  5. **单测**：simulated event 序列（down→move 5px→up，验证无拖）、（down→move 10px→up，验证有拖）

#### **风险 3：Spine 布局重算抖动（岛内多级簇）** ⚠️ 中

- **现象**：拖子簇到另一 parent，岛内所有下级簇都闪烁重排（特别是有隐藏后代+「+N」徽章的）
- **根因**：`updateClusterParent` 改 DB 后，store 读取变化 → `buildClusterForest` 重组树 → `layoutSpineTree` 重算全岛 position → RF 所有 node 重渲、连线重算
- **规避手段**：
  1. **乐观 UI**：拖放结束前，先更新本地 store state（不等 DB 回调）
  2. **防排泄**：updateClusterParent 应是 await 同步，确保 DB 与 store 同步
  3. **细粒度 memo**：useCanvasNodes 第一层 baseNodes 仅依赖数据不依赖选中态（已有，保持）
  4. **限帧**：若实在抖动，可用 `requestAnimationFrame` 批处理多个拖动（属过度优化，先验 benchmark）
  5. **单测**：测拖多次不卡、拖后布局稳定

---

### 8️⃣ 验收清单

**阶段 B 完成时对照定稿五条逐条勾**（黑盒验收）：

- [ ] **定稿条 1：落点定含义**
  - [ ] 卡面中段（垂直 28%~72%）拖在上面 → 高亮蓝底、无插入线
  - [ ] 卡上边缘（~28%）→ 蓝色上插入线、高亮消退
  - [ ] 卡下边缘（~72%）→ 蓝色下插入线、高亮消退
  - [ ] 若目标子级展开，下插入线画在子树末尾（不是卡下方）
  - [ ] 簇底板空白（无他卡）拖在上→ 无线无高亮（视觉确认）

- [ ] **定稿条 2：三种来源**
  - [ ] 簇内节点拖到另一节点 → 成为其子级（parent 改、sort_key 改）
  - [ ] 跨簇节点（A 岛移到 B 岛）→ island_id 整棵子树跟随迁移
  - [ ] 游离卡（clusterId=null）拖进某簇 → 成为该簇成员（改 clusterId + sort_key）

- [ ] **定稿条 3：禁区无反应**
  - [ ] 拖簇往它自己子簇上放 → 松手无事发生（无插入线/无高亮）
  - [ ] 拖三层深的孙簇往其父父簇→ 无反应
  - [ ] 环检测边界（自引用/悬空父）走现有 buildClusterForest 逻辑

- [ ] **定稿条 4：幽灵拖动**
  - [ ] 原卡原地变淡（opacity 0.4 或类似）
  - [ ] 幽灵徽章跟鼠标（屏幕坐标实时跟踪）
  - [ ] 徽章渲「卡标题 + 后果」：「成为子级」/ 「排到此处」/ 「提为顶层」/ 「加入该簇」
  - [ ] 拖动过程无法选中/编辑原卡（淡化 + pointer-events:none）

- [ ] **定稿条 5：撤销集成**
  - [ ] 拖放结束落库 + 推撤销栈（store 有 undo action）
  - [ ] Cmd+Z 或撤销 toast 点击 → 恢复原 parent/sortKey/islandId
  - [ ] 撤销后岛可能被回收（若原岛变空）
  - [ ] 再做 Cmd+Y redo → 重新落库并回滚岛

---

## 决议与后续

### 分支方案的两处「定稿与架构的张力」

#### 📌 问题 1：BEV-334 撤销栈框架与本任务的关系

当前 BEV-333 分支上**没有通用撤销栈框架**（useUndoableCanvasOp + createUndoEntry），只有删除体系专用的撤销。本方案采用**临时简化方案**（快照 → 回滚），待 BEV-334 合并后再重构吸纳。

**可接受理由**：
- 删除体系已有撤销框架，拖动系统复用同一框架会有优先级等待
- 临时方案（快照直接回滚）虽不优雅，但功能完整、单独测试无碰撞
- BEV-334 合并后改一个 hook 即可升级为统一框架

#### 📌 问题 2：跨簇迁移时岛 id 的批量更新

方案复用 canvasDeleteService.ts 的 `updateClusterAndChildrenIslandId()`（递归改子树），但该函数当前是内部函数。

**建议**：
- 导出 `updateClusterAndChildrenIslandId` 从 canvasDeleteService，增加一个 canvasService re-export（保持 API 单一入口）
- 或新增 `moveClusterToCluster()` 内部调用它（见问题 4 的代码示例）

#### 📌 方案有效期与后续调整点

- 若 BEV-334 在本方案实施前合并，直接改用 `useUndoableCanvasOp` + `createUndoEntry`（改动点同上快照 → 框架调用）
- 若 RF 升级版本改了 drag API，需检查 onNodeDrag/onNodeDragStop 签名是否变更
- 若项目后续加多选拖动（选中集全部拖），本方案的单 draggedId 改为 Set<string>（命中检测/禁区判定复杂度增）

---

## 总结

**方案已就位，阶段 A 勘察完成。待主会话：**

1. ✅ 回答八问：现状→事件→视觉→数据→撤销→文件→风险→验收
2. ✅ 风险识别：三大翻车点 + 规避手段
3. ✅ 工程约束遵守：CanvasInner 净增 ≤10 行、文件 ≤300 行、热区改动集中
4. ✅ 后续依赖标记：BEV-334 撤销栈框架、canvasDeleteService 导出

**进入阶段 B 前的关键决议**：
- [ ] 主会话评审方案技术可行性
- [ ] 确认撤销栈方案（临时 vs 等 BEV-334）
- [ ] 确认 sort_key 插入算法（中点 vs 步长重排）
- [ ] 确认拖动跨岛时是否需要「选岛」交互（现方案：拖到空白区自动选）

---

**生成于**：worktree feat/BEV-333-canvas-edit-mode  
**依据代码**：
- `src/components/ConversationCanvas/CanvasInner.tsx:590 行`
- `src/components/ConversationCanvas/canvasIslands.ts` 岛布局
- `src/components/ConversationCanvas/canvasSpine.ts` 树形布局
- `src/services/canvasService.ts` 数据操作 updateClusterParent/updateClusterSortKey/assignClusterToIsland
- `src/services/canvasDeleteService.ts` 删除+撤销模式参考
- React Flow @xyflow/react 原生 drag API
