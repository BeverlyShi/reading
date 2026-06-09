# BEV-169 · A-1 技术 Spike 结论（scope 化最小闭环）

> 日期：2026-06-09 ｜ 分支：`feat/BEV-157-data-foundation` ｜ 载体：`src/services/__tests__/spike.bev157-scope.test.ts`（可丢弃）
> 运行：`pnpm test src/services/__tests__/spike.bev157-scope.test.ts` → **5 passed**；`pnpm tsc --noEmit` → **0 错**。

## 一、结论：推荐模型可行 ✅

BEV-157 技术评审的推荐数据模型（R1 book 粒度成员 + R2 范围化坐标 + R3 软删降级 + R4 多态锚点）在**真实 SQLite（node:sqlite）+ 真实迁移链 v1–v19** 上端到端跑通，4 个核心场景全部成立。**不需要回写/推翻 A-0 推荐方案**，但暴露 3 个 A-2 必须照做的实现约束（见三）。

## 二、4 场景验证结果

| 场景 | 验证点 | 结果 |
| -- | -- | -- |
| **1 live 引用合并视图** | `SELECT WHERE project_id=P OR book_id IN (成员书)`；原书加节点后重查全景自动包含 | ✅ live、非快照、零拷贝 |
| **2 多态锚点 + CHECK** | project 锚归纳节点（book_id 空）插入成功；双锚/无锚被 `CHECK` 拒绝 | ✅ 锚点恰好一个，DB 层兜底 |
| **3 范围化坐标** | 同一节点 a1 在 `(book:A)` 与 `(project:P)` 两套独立坐标互不干扰 | ✅ 两镜头坐标解耦 |
| **4 删书降级（议题2）** | 归纳节点出处 {C,D}：删 C → 部分缺失仍接地；删 D → 出处全失降级未接地，**行不被物理删** | ✅ 思考永远留下 |

## 三、A-2 必须照做的实现约束（spike 踩到的坑）

1. **`book_id NOT NULL` 放松 = 三表重建**。SQLite 不支持 drop NOT NULL，须 `RENAME→CREATE→INSERT→DROP`。spike 已验证：**post-v19 没有任何表用 FK 指向 `canvas_nodes`**（v19 已去掉 canvas_edges→canvas_nodes 的列级 FK），故 `foreign_keys=ON` 下重建安全。A-2 重建 `canvas_clusters`/`canvas_edges` 时须再核对同一点（谁 FK 指向它、重建顺序）。
2. **多态锚点 CHECK 写法**：SQLite 无 `XOR`，用 `((book_id IS NOT NULL)+(project_id IS NOT NULL))=1`，已验证生效。
3. **CHECK 违例在 `db.execute` 抛错**：A-3/A-4 的"引用节点只读 / 锚点合法性"应在**服务层捕获并转友好错误**，不能裸抛到 UI。

### 待 A-0 顺带定的 1 个设计点
- **综合区是否需要 project 锚的 cluster**：现 `canvas_clusters` 是 book 锚、`canvas_nodes.cluster_id` 可空。归纳节点可暂走 cluster-less；若"综合区"要作为一个容器簇，则 `canvas_clusters` 也要多态化（与 canvas_nodes 同构）。建议 A-0 拍一下：综合区 = 逻辑分区（cluster-less）还是实体簇。

## 四、A-2~A-5 工时估（dev-days，含测试，不含 A-0/A-1）

| 子任务 | 估时 | 备注 |
| -- | -- | -- |
| **A-2 迁移 vXX** | 2–3 | 三表重建 + 新表 + 数据搬运 + 幂等 + 回归测试；最险 |
| **A-3 读写层 scope 化** | 3–4 | store/service 去单书化 + ~18 文件 keying + 现有单测回归；面积最大 |
| **A-4 引用+派生** | 2–3 | live 成员 / 只读约束 / fork + override / 可撤销 |
| **A-5 来源降级** | 1.5–2 | 移除可逆 + 删书影响预览/降级（可与 A-4 并行） |
| **合计** | **≈ 9–12** | A-3 是面积大头、A-2 是风险大头 |

## 五、给排期的两句话
- **A-2、A-3 是关键路径**（A-2 风险、A-3 面积），建议主力先攻；A-4/A-5 可在 A-3 后并行。
- spike 代码可丢弃，**不并入 A-2 主体**；A-2 落生产迁移时以本结论的三条约束为准。
