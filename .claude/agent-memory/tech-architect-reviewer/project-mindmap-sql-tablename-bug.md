---
name: mindmap-sql-tablename-bug
description: getNodeIdsWithSentences 中 JOIN mind_map_nodes（废弃 v2 表）而非 mm_nodes（当前 v5 表），导致空心圆点显示错误或整个 loadMindmap 崩溃
metadata:
  type: project
---

## Bug：`getNodeIdsWithSentences` SQL 表名错误（2026-05-25 确认）

### 位置

`src/services/mindmapServiceV2.ts`，第 175 行

### 错误

```sql
JOIN mind_map_nodes n ON ns.node_id = n.id   -- 废弃旧表（v2 migration）
```

### 正确

```sql
JOIN mm_nodes n ON ns.node_id = n.id   -- 当前实际使用的表（v5 migration）
```

### 历史背景

- `mind_map_nodes`：v2 migration 创建，V1 脑图系统使用，V2 重写后已废弃但仍然存在（未删除）
- `mm_nodes`：v5 migration 创建，V2 脑图系统实际使用

两个表**都存在**于数据库中，所以 JOIN `mind_map_nodes` 不报"表不存在"错误，只是 JOIN 结果为空，`nodeIdsWithSentences` 永远是空 Set。

### 影响

1. 所有节点的空心圆点显示错误（视觉 bug）
2. 若 `mind_map_nodes` 在某些设备因迁移时机问题不存在，`getNodeIdsWithSentences` 抛 SQLite 异常，连带 `Promise.all` 失败，`nodes` 数组也是空，导致整个大纲为空，点击完全无响应

### 连带修复

`mindmapStore.ts` 的 `loadMindmap` 需要把 `getNodeIdsWithSentences` 从 `Promise.all` 中拆出来，用独立的 try/catch 包裹，避免它的失败连带丢失 `nodes` 数据。

