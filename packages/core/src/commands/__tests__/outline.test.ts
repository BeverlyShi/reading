/**
 * 大纲三表（v90）的库级 round-trip：读、写一版、回滚。
 */
import { describe, it, expect } from 'vitest';
import {
  deleteOutline,
  listOutlineVersions,
  prepareOutlineRevision,
  prepareOutlineRollback,
  readOutlineTree,
  rollbackOutline,
  writeOutlineRevision,
} from '../outline.js';
import {
  count,
  makeMigratedDb,
  seedBook,
  seedChapterChunk,
  seedParagraphChunk,
  seedTopic,
  type TestDb,
} from '../../testing/db.js';
import type { OutlineOp, OutlineSnapshot } from '../../outline/types.js';

async function setup(): Promise<TestDb> {
  const db = await makeMigratedDb();
  await seedTopic(db, 't1');
  return db;
}

/** 议题「原因」+ 两个观点，用 temp_id 一批写完。 */
const seedOps: OutlineOp[] = [
  { op: 'add', parent_id: null, text: '原因', temp_id: 'i1' },
  { op: 'add', parent_id: 'i1', text: '观点甲', temp_id: 'c1' },
  { op: 'add', parent_id: 'i1', text: '观点乙' },
];

function textOf(snapshot: OutlineSnapshot, text: string): string {
  const node = snapshot.nodes.find(n => n.text === text);
  if (!node) throw new Error(`快照里没有「${text}」`);
  return node.id;
}

describe('v90 迁移', () => {
  it('三张大纲表都建了出来，schema_version 推到 90 以上', async () => {
    const db = await setup();
    for (const table of ['outline_nodes', 'outline_links', 'outline_versions']) {
      expect(
        await count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?", [
          table,
        ])
      ).toBe(1);
    }
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
    expect(rows[0].version).toBeGreaterThanOrEqual(90);
    db.close();
  });
});

describe('writeOutlineRevision', () => {
  it('写一版落三表，读回来是同一棵树', async () => {
    const db = await setup();
    const { seq, snapshot } = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    expect(seq).toBe(1);

    const tree = await readOutlineTree(db, 't1');
    expect(tree.snapshot.nodes.map(n => n.text)).toEqual(['原因', '观点甲', '观点乙']);
    expect(tree.snapshot.nodes.find(n => n.text === '观点甲')?.kind).toBe('claim');
    expect(tree.latestVersion).toMatchObject({ seq: 1, note: '起个头', author: 'agent' });
    expect(snapshot.nodes).toHaveLength(3);
    db.close();
  });

  it('版本 seq 逐版递增，ops_json / snapshot_json 都落了', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    const second = await writeOutlineRevision(
      db,
      't1',
      [{ op: 'update', node_id: textOf(first.snapshot, '观点甲'), text: '观点甲改' }],
      '改写一个观点',
      'user'
    );
    expect(second.seq).toBe(2);

    const rows = await db.select<Array<{ seq: number; ops_json: string; snapshot_json: string }>>(
      'SELECT seq, ops_json, snapshot_json FROM outline_versions WHERE topic_id = ? ORDER BY seq',
      ['t1']
    );
    expect(rows.map(r => r.seq)).toEqual([1, 2]);
    expect(JSON.parse(rows[1].ops_json)).toHaveLength(1);
    expect(JSON.parse(rows[1].snapshot_json).nodes).toHaveLength(3);
    expect((await readOutlineTree(db, 't1')).latestVersion?.author).toBe('user');
    db.close();
  });

  it('材料带 chunk_id 时现查书名章节生成出处', async () => {
    const db = await setup();
    await seedBook(db, 'b1', 't1');
    await seedChapterChunk(db, 'cc1', 'b1');
    await db.execute("UPDATE chapter_chunks SET chapter_title='第一章' WHERE id='cc1'");
    await seedParagraphChunk(db, 'p1', 'b1', 'cc1', '原文一段');

    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    const { snapshot } = await writeOutlineRevision(
      db,
      't1',
      [
        {
          op: 'add',
          parent_id: textOf(first.snapshot, '观点甲'),
          text: '引文',
          source: { chunk_id: 'p1' },
        },
      ],
      '补材料',
      'agent'
    );
    const material = snapshot.nodes.find(n => n.text === '引文');
    expect(material?.sourceKind).toBe('chunk');
    expect(material?.sourceChunkId).toBe('p1');
    expect(material?.sourceLabel).toBe('《b1》 · 第一章');
    db.close();
  });

  it('一条非法整批不落库（原子性）', async () => {
    const db = await setup();
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');

    await expect(
      writeOutlineRevision(
        db,
        't1',
        [
          { op: 'add', parent_id: null, text: '影响' },
          { op: 'remove', node_id: '不存在' },
        ],
        '想加一块',
        'agent'
      )
    ).rejects.toThrow(/找不到节点/);

    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(3);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_versions WHERE topic_id='t1'")).toBe(1);
    db.close();
  });

  it('重写不碰画布映射：未变节点的 canvas_card_id 原样留着', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    const claimId = textOf(first.snapshot, '观点甲');
    await db.execute('UPDATE outline_nodes SET canvas_card_id = ? WHERE id = ?', ['card1', claimId]);

    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'add', parent_id: null, text: '影响' }],
      '再开一块',
      'agent'
    );
    const tree = await readOutlineTree(db, 't1');
    expect(tree.snapshot.nodes.find(n => n.id === claimId)?.canvasCardId).toBe('card1');
    db.close();
  });

  it('链接与级联删都落到库里', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(
      db,
      't1',
      [
        {
          op: 'link',
          a: textOf(first.snapshot, '观点甲'),
          b: textOf(first.snapshot, '观点乙'),
          kind: 'conflict',
          note: '互斥',
        },
      ],
      '标一处冲突',
      'agent'
    );
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_links WHERE topic_id='t1'")).toBe(1);

    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'remove', node_id: textOf(first.snapshot, '原因') }],
      '整块删掉',
      'agent'
    );
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_links WHERE topic_id='t1'")).toBe(0);
    db.close();
  });
});

describe('prepareOutlineRevision / prepareOutlineRollback', () => {
  it('只算不写：语句清单里版本行排最前，一行都没落库', async () => {
    const db = await setup();
    const prepared = await prepareOutlineRevision(db, 't1', seedOps, '起个头', 'agent');

    expect(prepared.seq).toBe(1);
    expect(prepared.snapshot.nodes).toHaveLength(3);
    // (topic_id, seq) 的 UNIQUE 当乐观锁：撞车要在写任何一行大纲之前就败掉
    expect(prepared.statements[0].sql).toContain('INSERT INTO outline_versions');
    expect(prepared.statements.map(s => s.sql.trim().split(/\s+/).slice(0, 3).join(' '))).toEqual([
      'INSERT INTO outline_versions',
      'DELETE FROM outline_links',
      'DELETE FROM outline_nodes',
      'INSERT INTO outline_nodes',
      'INSERT INTO outline_nodes',
      'INSERT INTO outline_nodes',
    ]);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_versions WHERE topic_id='t1'")).toBe(0);
    db.close();
  });

  it('回滚同款：拿到的是下一版的语句清单，执行完等价于 rollbackOutline', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'remove', node_id: textOf(first.snapshot, '观点乙') }],
      '删掉观点乙',
      'agent'
    );

    const prepared = await prepareOutlineRollback(db, 't1', 1);
    expect(prepared.seq).toBe(3);
    expect(prepared.statements[0].sql).toContain('INSERT INTO outline_versions');
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(2);

    for (const s of prepared.statements) await db.execute(s.sql, s.params);
    const tree = await readOutlineTree(db, 't1');
    expect(tree.snapshot.nodes).toHaveLength(3);
    expect(tree.latestVersion).toMatchObject({ seq: 3, author: 'rollback', note: '回滚到版本 1' });
    db.close();
  });
});

describe('listOutlineVersions', () => {
  it('倒序给近几版的元信息，只认本主题', async () => {
    const db = await setup();
    await seedTopic(db, 't2');
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(db, 't1', [{ op: 'add', parent_id: null, text: '结果' }], '再加一议题', 'agent');
    await writeOutlineRevision(db, 't2', seedOps, '别的主题', 'agent');

    const versions = await listOutlineVersions(db, 't1');
    expect(versions.map(v => v.seq)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({ note: '再加一议题', author: 'agent' });
    expect(versions[0].createdAt).toBeGreaterThan(0);
    expect(await listOutlineVersions(db, 't1', 1)).toHaveLength(1);
    db.close();
  });
});

describe('rollbackOutline', () => {
  it('恢复目标版快照，并把这次回滚记成新版本', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'remove', node_id: textOf(first.snapshot, '观点乙') }],
      '删掉观点乙',
      'agent'
    );
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(2);

    const rolled = await rollbackOutline(db, 't1', 1);
    expect(rolled.seq).toBe(3);

    const tree = await readOutlineTree(db, 't1');
    expect(tree.snapshot.nodes.map(n => n.text).sort()).toEqual(['原因', '观点乙', '观点甲'].sort());
    expect(tree.latestVersion).toMatchObject({ seq: 3, author: 'rollback', note: '回滚到版本 1' });
    db.close();
  });

  it('回滚保留当前的画布映射', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    const claimId = textOf(first.snapshot, '观点甲');
    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'update', node_id: claimId, text: '观点甲改' }],
      '改个说法',
      'agent'
    );
    await db.execute('UPDATE outline_nodes SET canvas_card_id = ? WHERE id = ?', ['card1', claimId]);

    await rollbackOutline(db, 't1', 1);
    const tree = await readOutlineTree(db, 't1');
    const claim = tree.snapshot.nodes.find(n => n.id === claimId);
    expect(claim?.text).toBe('观点甲');
    expect(claim?.canvasCardId).toBe('card1');
    db.close();
  });

  it('目标版本不存在时报人话', async () => {
    const db = await setup();
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await expect(rollbackOutline(db, 't1', 9)).rejects.toThrow(/找不到版本 9/);
    db.close();
  });
});

describe('deleteOutline', () => {
  it('三表一起清空（含版本历史），删完等于从没有过大纲', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(
      db,
      't1',
      [
        {
          op: 'link',
          a: textOf(first.snapshot, '观点甲'),
          b: textOf(first.snapshot, '观点乙'),
          kind: 'conflict',
          note: '互斥',
        },
      ],
      '标一处冲突',
      'agent'
    );

    await deleteOutline(db, 't1');

    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t1'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_links WHERE topic_id='t1'")).toBe(0);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_versions WHERE topic_id='t1'")).toBe(0);

    const tree = await readOutlineTree(db, 't1');
    expect(tree.snapshot.nodes).toHaveLength(0);
    expect(tree.latestVersion).toBeNull();
    db.close();
  });

  it('版本号从 v1 重新起步，别的主题不受牵连', async () => {
    const db = await setup();
    await seedTopic(db, 't2');
    await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await writeOutlineRevision(db, 't2', seedOps, '另一个主题', 'agent');

    await deleteOutline(db, 't1');

    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_nodes WHERE topic_id='t2'")).toBe(3);
    expect(await count(db, "SELECT COUNT(*) AS n FROM outline_versions WHERE topic_id='t2'")).toBe(1);

    const again = await writeOutlineRevision(db, 't1', seedOps, '重新建起', 'agent');
    expect(again.seq).toBe(1);
    db.close();
  });
});

describe('重写时顺带清画布呈现元数据', () => {
  /** 一套 v91 绑定：议题区域、观点卡、卡下的块，各带一条属性基线。 */
  async function seedBindings(db: TestDb, issueId: string, claimId: string, materialId: string) {
    const rows: Array<['region' | 'card' | 'block', string, string | null, string]> = [
      ['region', 'region-1', null, issueId],
      ['card', 'card-1', 'region-1', claimId],
      ['block', 'block-1', 'card-1', materialId],
    ];
    for (const [entityType, entityId, parentId, nodeId] of rows) {
      await db.execute(
        `INSERT INTO canvas_presentation_bindings
          (topic_id, entity_type, entity_id, parent_entity_id, outline_node_ids_json,
           plan_block_key, content_mode, last_outline_version, created_at, updated_at)
         VALUES ('t1', ?, ?, ?, ?, ?, ?, 1, 0, 0)`,
        [
          entityType, entityId, parentId, JSON.stringify([nodeId]),
          entityType === 'block' ? 'main' : null,
          entityType === 'block' ? 'auto' : null,
        ]
      );
      await db.execute(
        `INSERT INTO canvas_presentation_aspects
          (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
         VALUES (?, ?, 'title', 0, 'h', '"v"', 0)`,
        [entityType, entityId]
      );
    }
  }

  it('旧节点没进新快照时绑定被级联清掉，引用仍存活节点的绑定保留', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    const issueId = textOf(first.snapshot, '原因');
    const claimId = textOf(first.snapshot, '观点甲');
    await writeOutlineRevision(
      db,
      't1',
      [{ op: 'add', parent_id: claimId, text: '材料一' }],
      '补材料',
      'agent'
    );
    const materialId = textOf((await readOutlineTree(db, 't1')).snapshot, '材料一');
    await seedBindings(db, issueId, claimId, materialId);

    // 观点甲连同它的材料被删：card/block 绑定成孤儿，议题区域的绑定还指着活着的节点
    await writeOutlineRevision(db, 't1', [{ op: 'remove', node_id: claimId }], '推倒重来', 'agent');

    const bindings = await db.select<Array<{ entity_id: string }>>(
      'SELECT entity_id FROM canvas_presentation_bindings ORDER BY entity_id'
    );
    expect(bindings.map(row => row.entity_id)).toEqual(['region-1']);
    const aspects = await db.select<Array<{ entity_id: string }>>(
      'SELECT entity_id FROM canvas_presentation_aspects ORDER BY entity_id'
    );
    expect(aspects.map(row => row.entity_id)).toEqual(['region-1']);
    db.close();
  });

  it('删整份大纲时该主题的绑定与基线一并清空', async () => {
    const db = await setup();
    const first = await writeOutlineRevision(db, 't1', seedOps, '起个头', 'agent');
    await seedBindings(
      db,
      textOf(first.snapshot, '原因'),
      textOf(first.snapshot, '观点甲'),
      textOf(first.snapshot, '观点乙')
    );

    await deleteOutline(db, 't1');

    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_bindings')).toBe(0);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM canvas_presentation_aspects')).toBe(0);
    db.close();
  });
});
