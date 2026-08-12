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
];
