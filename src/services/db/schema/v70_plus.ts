/**
 * v70_plus — schema 迁移分段（从 v36_v50 续写，仅数据，无运行时逻辑）。
 * 迁移为 append-only 历史记录，顺序即版本推进顺序；由 db/migrations.ts 汇总。
 */
export const SCHEMA_V70_PLUS: Array<{ version: number; sql: string }> = [
  {
    // v70: 多 Session 数据层（上下文架构 阶段 3）。Session 就是 conversation——sessionId 直接
    //  复用 agent_conversations.id，不引入第二个 id，于是所有按 conversation_id 分表的数据
    //  （agent_messages / agent_rolling_summaries / agent_tasks / agent_research_sessions /
    //  agent_evidence）天然就是 Session 隔离的，一张表也不用动。这里只补 Session 自己的元数据：
    //    title           会话标题（将来会话列表展示用）
    //    last_active_at  最近活跃时刻（列表按它倒序，"最近聊过的排前面"）
    //  两列都可空：存量行（v68 收敛出来的 'global:main'）由代码侧 ensureDefaultSession() 补齐，
    //  不在迁移里写 UPDATE——migrate() 的「重放场景幂等」保护只认「整条迁移全部由 ALTER TABLE
    //  ADD COLUMN 组成」的批次（见 db.ts parseAddColumnStatements），混进一条 UPDATE 就失去这层
    //  保护。读取侧对 NULL 有兜底（title → '未命名会话'，last_active_at → updated_at），
    //  即便补齐没跑到也不会读出空洞。
    version: 70,
    sql: `
      ALTER TABLE agent_conversations ADD COLUMN title TEXT;
      ALTER TABLE agent_conversations ADD COLUMN last_active_at INTEGER;
    `,
  },
  {
    // v71: 消息上留本轮范围（上下文架构 阶段 4-2）。摘要更新是任务结束后的异步批处理，一批
    //  可能横跨多轮、多个范围，拿「当前这轮的 scope」去盖所有新条目必然张冠李戴——scope 得能
    //  按 sourceMessageId 回查，所以挂在消息上。存 TaskScope 的 JSON（{topicIds,bookIds}）。
    //  可空：v71 之前的消息没有留痕，缺省即「不知道当时什么范围」，摘要条目就不盖章、
    //  落进会话全局桶每轮必注入（§4.2 兜底规则一）。
    version: 71,
    sql: `
      ALTER TABLE agent_messages ADD COLUMN scope TEXT;
    `,
  },
  {
    // v72: Tool Trace 缓存（上下文架构 阶段 5，方案 §4.5）。工具原始结果全量落这张表，
    //  messages 里的旧工具结果压成回执后，模型可经 read_evidence 按 tool_call_id 把原文捞回来。
    //
    //  为什么不复用 agent_evidence：两者的承诺完全不同。agent_evidence 是**引文档案**——
    //  只收被答案引用的内容（引用即晋升），承诺永久可追溯、逐字验真、ev_N 别名稳定；本表是
    //  **草稿纸**——收全量工具原文（含最后没被引用的那些），只承诺任务存续期内可回读，之后
    //  按期限/总量清理。把台账扩成全量缓存，等于让"这条证据支撑了答案"这句话失去意义。
    //
    //  为什么不加 research_session_id 外键：缓存是可丢的草稿纸，研究会话被删（或从没建成）时
    //  它也该能独立清掉；挂上外键，删会话会连带删缓存、清理策略反而要绕开级联去对账。
    //  两条索引各司其职：session 索引供按会话回读（read_evidence 的别名回查），
    //  created_at 索引供清理（过期 / 超量都按时间排序取行）。
    version: 72,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_tool_traces (
        tool_call_id        TEXT PRIMARY KEY,
        research_session_id TEXT NOT NULL,
        tool_name           TEXT NOT NULL,
        args                TEXT NOT NULL,
        result              TEXT NOT NULL,
        evidence_aliases    TEXT NOT NULL,
        created_at          INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tool_traces_session ON agent_tool_traces(research_session_id);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_traces_created ON agent_tool_traces(created_at);
    `,
  },
  {
    // v73: 对话里导入落地的书卡片随消息落库。
    //
    //  卡片原先只活在前端内存里：刷新一次就没了，取消一轮更是连整条回答一起被丢掉——而书
    //  已经进了书架。写操作与取材不同，它**必须留痕**：会话历史里查无此事，用户过两天回来
    //  只会看到书架里莫名多了一本。
    //
    //  存 ImportedBookCard[] 的 JSON，与 citations 同一种口径（可空、宽松解析、坏值当没有）。
    //  不另开一张表：卡片是那条回答的一部分，脱离回答没有单独的语义，也没有第二个读者。
    version: 73,
    sql: `
      ALTER TABLE ai_conversations ADD COLUMN imported_books TEXT;
    `,
  },
];
