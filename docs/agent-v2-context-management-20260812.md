# Agent V2 上下文管理现状

> 最后核实：2026-08-12

## 1. 会话摘要与主题切换

**状态：跨主题清理缺口已修复。**

当前所有书、主题和书架页共用 `global:main`。Agent 起始上下文由滚动摘要、近期原文和末尾的本轮
user message 组成。消息使用 `topic:<名称>`、`book:<书名>` 或 `shelf` 标记环境。

此前摘要的 `coveredThroughMessageId` 经常指向 assistant，而旧 assistant 没有 `env`，导致切换主题
后仍可能注入旧目标和旧指代。现在：

- 新 user / assistant 都写入发送时冻结的环境；恢复任务也使用原任务环境。
- 旧 NULL-env assistant 只继承严格相邻且带 `env` 的前一条 user；否则环境视为未知。
- 确认跨环境时，摘要移除旧 `historicalGoal` 和 `referents`，保留已验证约束与 `priorAnswers`。

### 当前摘要生成逻辑

```text
assistant 落库
  -> 最近消息超过约 2400 token
  -> 保留最新约 2000 token 原文
  -> 将更早消息分批生成 SummaryPatch
  -> 代码校验、合并并裁到约 1000 token
  -> CAS 写回 rolling summary
```

- 每次最多读取 60 条消息；单条摘要输入最多约 800 token，单批最多约 3000 token，每轮最多 3 批。
- 摘要保存的是历史目标、用户上下文/约束/决定、长距离指代、旧回答、纠正和未完成问题，不保存证据
  原文、工具结果或思考过程。
- 模型使用 `summary` 路由，`thinking=false`、JSON 输出、`temperature=0`；生成失败不阻断回答交付。

摘要器目前**没有单独的 system role message**，全部指令放在一条 user message 中。核心提示词是：

> 你是对话状态摘要器。基于旧摘要与移出的已完成对话轮，输出严格 JSON 的 SummaryPatch；只记录
> 可延续的会话状态，不把历史目标当成当前目标，不猜测可信度，不输出证据原文、工具结果或思考
> 过程，所有引用必须使用输入中的真实 messageId。

该消息还会附带 SummaryPatch schema、一个 few-shot 示例、旧摘要 JSON 和本次移出的原始消息。

仍需关注：环境目前使用展示名，主题改名会产生新边界，同名主题无法区分；若未来要求严格隔离，
应改用稳定 ID 或按主题创建独立 conversation。

## 2. Agent Loop 工具上下文

**状态：问题已确认，压缩尚未实现。**

当前每轮模型调用都会携带此前全部 tool call / tool result。搜索摘要、网页正文和后续工具结果会持续
累积；现有轮次、工具次数和 200k token 护栏只能限制总消耗，不会缩短下一轮 prompt。结果是成本
上升，并可能因上下文污染降低模型对关键证据的关注。

可以把 Agent 上下文看成工作台、Evidence Ledger 看成档案柜：工作台只放正在使用的材料，完整原件
长期收在档案柜里，需要时再按 `src_N` 找回。

建议采用轻量压缩：

```text
完整工具结果 ──> Evidence Ledger 持久保留
             └─> Agent 上下文：保留最近 3 组原文
                              更早结果替换为 src_N 证据回执
```

实现约束：

- 达到输入 token 阈值后再压缩，不在每次工具调用后立即删除。
- 保持 tool call / tool result 配对，回执保留来源编号、结论和未解决问题。
- 只裁剪工作上下文，不删除 Evidence Ledger 中的完整证据。
- 上线前比较输入 token、重复搜索率、引用正确率和答案质量，再确定阈值与保留数量。
