/**
 * agentRetireMigration.test.ts — v99 内置 agent 退役迁移回归。
 *
 * 光有 DROP TABLE 不够：migrate() 末尾的 healCreateDrift() 会把「纯 CREATE IF NOT EXISTS」
 * 的迁移（v50/v51/v72 正是这形态）在建表目标缺失时整段重放，drop 完的 agent_* 当场被建回来。
 * 所以这里断言的是**跑完全量迁移之后**库里一张都不剩，同时守住自愈本身还活着。
 */
import { describe, expect, it } from 'vitest';
import { parseDropTableStatements } from '../migrate.js';
import { makeMigratedDb } from '../../testing/db.js';

/** v99 退役的全部表：agent_* 十四张 + V1 对话三表。 */
const RETIRED_TABLES = [
  'agent_conversations',
  'agent_evidence',
  'agent_messages',
  'agent_operations',
  'agent_pending_decisions',
  'agent_research_sessions',
  'agent_research_state',
  'agent_research_transcript',
  'agent_rolling_summaries',
  'agent_search_attempts',
  'agent_search_candidates',
  'agent_tasks',
  'agent_terminal_states',
  'agent_tool_traces',
  'ai_conversations',
  'chat_evidence',
  'chat_evidence_conflicts',
];

describe('agent 退役迁移 v99', () => {
  it('跑完全量迁移后，退役的十七张表一张都不剩', async () => {
    const db = await makeMigratedDb();
    const placeholders = RETIRED_TABLES.map(() => '?').join(', ');
    const rows = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`,
      RETIRED_TABLES,
    );
    expect(rows.map(row => row.name)).toEqual([]);
    db.close();
  });

  it('退役表上的索引也随 DROP TABLE 一并消失', async () => {
    const db = await makeMigratedDb();
    const rows = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master
        WHERE type = 'index'
          AND (name LIKE 'idx_agent_%' OR name = 'idx_ai_conv_conv' OR name = 'idx_chat_evidence_conv')`,
    );
    expect(rows.map(row => row.name)).toEqual([]);
    db.close();
  });

  it('结构漂移自愈仍会补建没被退役的表', async () => {
    const db = await makeMigratedDb();
    await db.execute('DROP TABLE wiki_page_state');
    const { migrate } = await import('../migrate.js');
    await migrate(db);
    const rows = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wiki_page_state'`,
    );
    expect(rows).toHaveLength(1);
    db.close();
  });

  it('DROP TABLE 解析吃得下 IF EXISTS、引号包名与缺尾分号', () => {
    expect(
      parseDropTableStatements(`
        -- 注释里的 DROP TABLE ignored_by_comment 不算
        DROP TABLE IF EXISTS a;
        DROP TABLE b;
        DROP TABLE IF EXISTS \`c\`;
        DROP TABLE "d";
        CREATE TABLE IF NOT EXISTS e (x INTEGER);
        DROP TABLE f
      `),
    ).toEqual(['a', 'b', 'c', 'd', 'f']);
  });
});
