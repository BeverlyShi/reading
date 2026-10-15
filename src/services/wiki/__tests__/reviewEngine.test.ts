/**
 * reviewEngine.test.ts — 逐条保留/撤销与审查态（问题导向知识库 · 批 4a）
 *
 * 方向是这批最容易搞反的地方，所以每种条目的两个方向都单独钉一条；再加一条收敛性质测试：
 * 随机造改动集，逐条以随机顺序、随机方向处理完，快照与当前内容必须逐字节相等。
 * DB 部分照 pageAttribution.test.ts 的做法接真 sqlite 跑生产迁移。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { diffContent } from '../reviewDiff';
import { markUserEdit } from '../pageAttribution';
import {
  acceptChange,
  collectReviewStates,
  countDirtyPages,
  getReviewRow,
  isReviewable,
  listChanges,
  loadReviewRows,
  markReviewed,
  pageReviewState,
  revertChange,
  saveSnapshot,
  type ReviewPorts,
  type ReviewRow,
} from '../reviewEngine';

const ROOT = '/wiki';

/** 按类型 / 旧文本 / 新文本找条目 id——测试里不关心 id 长什么样 */
function idOf(
  snapshot: string,
  current: string,
  match: { kind?: string; oldText?: string; newText?: string },
): string {
  const change = diffContent(snapshot, current).find(
    c => (match.kind === undefined || c.kind === match.kind)
      && (match.oldText === undefined || c.oldText === match.oldText)
      && (match.newText === undefined || c.newText === match.newText),
  );
  if (!change) throw new Error(`没找到条目 ${JSON.stringify(match)}`);
  return change.id;
}

describe('acceptChange ✓ 保留：快照向当前内容靠拢', () => {
  it('改写：快照那一段换成新版本', () => {
    const snapshot = '一\n\n二\n\n三\n';
    const current = '一\n\n二改了\n\n三改了\n';
    const next = acceptChange(snapshot, current, idOf(snapshot, current, { newText: '二改了' }));
    expect(next).toBe('一\n\n二改了\n\n三\n');
  });

  it('新增：新段落插进快照的对应位置', () => {
    const snapshot = '一\n\n三\n';
    const current = '一\n\n二\n\n三\n\n四\n';
    const next = acceptChange(snapshot, current, idOf(snapshot, current, { newText: '二' }));
    expect(next).toBe('一\n\n二\n\n三\n');
  });

  it('删除：快照里那一段也跟着没', () => {
    const snapshot = '一\n\n二\n\n三\n';
    const current = '一\n\n三\n\n四加的\n';
    const next = acceptChange(snapshot, current, idOf(snapshot, current, { kind: 'removed', oldText: '二' }));
    expect(next).toBe('一\n\n三\n');
  });

  it('最后一条处理完，快照逐字节等于当前内容（含空行与文末换行）', () => {
    const snapshot = '一\n\n二\n';
    const current = '一\n\n\n二改了\n\n\n';
    const next = acceptChange(snapshot, current, idOf(snapshot, current, { newText: '二改了' }));
    expect(next).toBe(current);
  });

  it('id 找不到就原样返回', () => {
    expect(acceptChange('一\n', '二\n', '不存在')).toBe('一\n');
  });
});

describe('revertChange ✗ 撤销：产出回滚后的文件全文', () => {
  it('改写：那一段回滚成快照版本，别处的改动不动', () => {
    const snapshot = '一\n\n二\n\n三\n';
    const current = '一\n\n二改了\n\n三改了\n';
    const next = revertChange(current, snapshot, idOf(snapshot, current, { newText: '二改了' }));
    expect(next).toBe('一\n\n二\n\n三改了\n');
  });

  it('新增：把凭空多出来的那段删掉', () => {
    const snapshot = '一\n\n三\n';
    const current = '一\n\n二\n\n三\n\n四\n';
    const next = revertChange(current, snapshot, idOf(snapshot, current, { newText: '二' }));
    expect(next).toBe('一\n\n三\n\n四\n');
  });

  it('删除：把被删掉的那段插回原位', () => {
    const snapshot = '一\n\n二\n\n三\n';
    const current = '一\n\n三\n\n四加的\n';
    const next = revertChange(current, snapshot, idOf(snapshot, current, { kind: 'removed', oldText: '二' }));
    expect(next).toBe('一\n\n二\n\n三\n\n四加的\n');
  });

  it('删 2 增 1 的一处：先配成改写，剩下的那条删除撤销后插在改写段之后', () => {
    const snapshot = '一\n\n二\n\n三\n\n四\n';
    const current = '一\n\n改\n\n四\n';
    const next = revertChange(current, snapshot, idOf(snapshot, current, { kind: 'removed', oldText: '三' }));
    expect(next).toBe('一\n\n改\n\n三\n\n四\n');
  });

  it('页头被改：撤销后页头回到快照版本', () => {
    const snapshot = '---\nstatus: 未解答\n---\n\n正文\n';
    const current = '---\nstatus: 已回答\n---\n\n正文\n';
    const change = diffContent(snapshot, current)[0];
    expect(change.isFrontmatter).toBe(true);
    expect(revertChange(current, snapshot, change.id)).toBe(snapshot);
  });
});

describe('空文档边界', () => {
  it('快照为空：逐条保留后快照等于当前内容', () => {
    let snapshot = '';
    const current = '一\n\n二\n';
    for (let guard = 0; guard < 10 && diffContent(snapshot, current).length > 0; guard++) {
      snapshot = acceptChange(snapshot, current, diffContent(snapshot, current)[0].id);
    }
    expect(snapshot).toBe(current);
  });

  it('当前为空：逐条撤销把全文找回来', () => {
    const snapshot = '一\n\n二\n';
    let current = '';
    for (let guard = 0; guard < 10 && diffContent(snapshot, current).length > 0; guard++) {
      current = revertChange(current, snapshot, diffContent(snapshot, current)[0].id);
    }
    expect(current).toBe(snapshot);
  });

  it('当前被清空后逐条保留，快照也变空', () => {
    let snapshot = '一\n\n二\n';
    const current = '';
    for (let guard = 0; guard < 10 && diffContent(snapshot, current).length > 0; guard++) {
      snapshot = acceptChange(snapshot, current, diffContent(snapshot, current)[0].id);
    }
    expect(snapshot).toBe(current);
  });
});

// ── 块 id 不算改动 ────────────────────────────────────────────────────────

describe('行尾块 id 不算未审查改动（复制带出处会往源段落写 ^id）', () => {
  const SNAP = '# 标题\n\n一段话。\n\n二段话。\n';

  it('只多了一个行尾块 id → clean，一条条目都不出', () => {
    const current = '# 标题\n\n一段话。 ^k3f9a2\n\n二段话。\n';
    expect(pageReviewState({ reviewSnapshot: SNAP, editedByUser: true }, current)).toBe('clean');
    expect(listChanges({ reviewSnapshot: SNAP, editedByUser: true }, current)).toEqual([]);
  });

  it('同一段既写了块 id 又改了字 → 还是 dirty，条目列得出来', () => {
    const current = '# 标题\n\n一段话改了。 ^k3f9a2\n\n二段话。\n';
    expect(pageReviewState({ reviewSnapshot: SNAP, editedByUser: true }, current)).toBe('dirty');
    const changes = listChanges({ reviewSnapshot: SNAP, editedByUser: true }, current);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('rewritten');
    expect(changes[0].newText).toBe('一段话改了。');
  });

  it('列表段落的块 id 同样不算正文改动', () => {
    const snapshot = '- 写法是 ^abc123\n';
    const current = '- 写法是 ^def456\n';
    expect(pageReviewState({ reviewSnapshot: snapshot, editedByUser: true }, current)).toBe('clean');
    expect(listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)).toHaveLength(0);
  });

  it('保留：产出的新快照里块 id 还在（丢了正文的出处角标就全废）', () => {
    const current = '# 标题\n\n一段话。 ^k3f9a2\n\n二段话改了。\n';
    const change = listChanges({ reviewSnapshot: SNAP, editedByUser: true }, current)[0];
    const next = acceptChange(SNAP, current, change.id);
    expect(next).toContain('^k3f9a2');
    expect(pageReviewState({ reviewSnapshot: next, editedByUser: true }, current)).toBe('clean');
  });

  it('撤销别处的改动，不许顺手把这一段的块 id 冲掉', () => {
    const current = '# 标题\n\n一段话。 ^k3f9a2\n\n二段话改了。\n';
    const change = listChanges({ reviewSnapshot: SNAP, editedByUser: true }, current)[0];
    const next = revertChange(current, SNAP, change.id);
    expect(next).toContain('^k3f9a2');
    expect(next).toContain('二段话。');
    expect(pageReviewState({ reviewSnapshot: SNAP, editedByUser: true }, next)).toBe('clean');
  });
});

// ── 收敛性质：随机改动集 × 随机顺序 × 随机方向 ────────────────────────────

/** mulberry32：固定种子的伪随机，CI 上不会飘 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POOL = [
  '普通一段话。',
  '# 标题\n下面还有一行',
  '- 列表一\n- 列表二',
  '```js\nconst a = 1;\n\nconst b = 2;\n```',
  ':::note\n提示里还有一段\n\n第二段\n:::',
  '带 emoji 的一段 🚀✅😀',
  '中文段落，标点、括号（都在）。',
  '> 引用行',
];

function buildDoc(pick: () => number, blocks: string[]): string {
  let out = pick() < 0.2 ? '\n' : '';
  blocks.forEach((text, i) => {
    if (i > 0) out += pick() < 0.3 ? '\n\n\n' : '\n\n';
    out += text;
  });
  if (blocks.length > 0) out += pick() < 0.8 ? '\n' : '';
  return out;
}

describe('收敛性质：任意顺序、任意方向处理完都收敛', () => {
  it('200 组随机改动集，处理完快照逐字节等于当前内容', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const pick = rng(seed);
      const hasFrontmatter = pick() < 0.4;

      const base: string[] = [];
      if (hasFrontmatter) base.push(`---\nstatus: 未解答\ncreated_at: 2026-08-${10 + (seed % 20)}\n---`);
      const count = 1 + Math.floor(pick() * 7);
      for (let i = 0; i < count; i++) base.push(POOL[Math.floor(pick() * POOL.length)]);

      // 造当前内容：在快照基础上随机改写 / 插入 / 删除若干处（页头位不动，避开
      // 「首块换人」带来的 markdown 重解析歧义——那不是引擎要管的事）
      const mutated = [...base];
      const floor = hasFrontmatter ? 1 : 0;
      const mutations = 1 + Math.floor(pick() * 5);
      for (let m = 0; m < mutations; m++) {
        const roll = pick();
        if (hasFrontmatter && pick() < 0.2) {
          mutated[0] = `---\nstatus: 已回答\ncreated_at: 2026-08-${10 + (seed % 20)}\n---`;
          continue;
        }
        if (mutated.length <= floor) {
          mutated.push(POOL[Math.floor(pick() * POOL.length)]);
          continue;
        }
        const at = floor + Math.floor(pick() * (mutated.length - floor));
        if (roll < 0.4) mutated[at] = `${mutated[at]}（改过了）`;
        else if (roll < 0.7) mutated.splice(at, 0, `插进来的第 ${m} 段`);
        else mutated.splice(at, 1);
      }

      let snapshot = buildDoc(pick, base);
      let current = buildDoc(pick, mutated);
      const total = diffContent(snapshot, current).length;
      // 随机改动有可能自相抵消（删了又插回同一段），这种只差空行的用例没条目可点，跳过
      if (total === 0) continue;

      let steps = 0;
      const limit = total * 4 + 8;
      while (steps < limit) {
        const changes = diffContent(snapshot, current);
        if (changes.length === 0) break;
        const change = changes[Math.floor(pick() * changes.length)];
        if (pick() < 0.5) snapshot = acceptChange(snapshot, current, change.id);
        else current = revertChange(current, snapshot, change.id);
        steps++;
      }

      expect(diffContent(snapshot, current), `seed ${seed} 没处理完`).toEqual([]);
      expect(snapshot, `seed ${seed} 没逐字节收敛`).toBe(current);
    }
  });
});

// ── 审查态与汇总 ──────────────────────────────────────────────────────────

/** 用户写过的页的审查行 */
const userRow = (reviewSnapshot: string | null) => ({ reviewSnapshot, editedByUser: true });

describe('pageReviewState 两态', () => {
  it('没有行 / 快照为 null → clean，不出条目', () => {
    expect(pageReviewState(null, '正文')).toBe('clean');
    expect(pageReviewState(userRow(null), '正文')).toBe('clean');
    expect(listChanges(null, '正文')).toEqual([]);
    expect(listChanges(userRow(null), '正文')).toEqual([]);
  });

  it('用户没写过这一页 → clean，外部怎么改都不出条目', () => {
    const row = { reviewSnapshot: '一\n', editedByUser: false };
    expect(pageReviewState(row, '一改了\n')).toBe('clean');
    expect(listChanges(row, '一改了\n')).toEqual([]);
  });

  it('快照与当前一致 → clean', () => {
    expect(pageReviewState(userRow('正文\n'), '正文\n')).toBe('clean');
  });

  it('只差空行数量也算 clean（没有可点的条目就不该卡在未审查）', () => {
    expect(pageReviewState(userRow('一\n\n二\n'), '一\n\n\n二')).toBe('clean');
  });

  it('正文变了 → dirty，条目列得出来', () => {
    expect(pageReviewState(userRow('一\n'), '一改了\n')).toBe('dirty');
    expect(listChanges(userRow('一\n'), '一改了\n')).toHaveLength(1);
  });

  it('只改页头 → clean，一条条目都不出', () => {
    const snapshot = '---\nstatus: 未解答\nbook_ids: [a]\n---\n\n正文\n';
    const current = '---\nstatus: 已回答\nbook_ids: [a, b]\n---\n\n正文\n';
    expect(pageReviewState(userRow(snapshot), current)).toBe('clean');
    expect(listChanges(userRow(snapshot), current)).toEqual([]);
  });

  it('正文一处改写 + 页头也改 → 只列正文那一条', () => {
    const snapshot = '---\nstatus: 未解答\n---\n\n一\n\n二\n';
    const current = '---\nstatus: 已回答\n---\n\n一\n\n二改了\n';
    expect(pageReviewState(userRow(snapshot), current)).toBe('dirty');
    const changes = listChanges(userRow(snapshot), current);
    expect(changes).toHaveLength(1);
    expect(changes[0].isFrontmatter).toBe(false);
    expect(changes[0].kind).toBe('rewritten');
    expect(changes[0].newText).toBe('二改了');
  });
});

describe('审查范围与汇总', () => {
  it('question / concept / entity / output 参与审查，摘录不审', () => {
    expect(isReviewable('question')).toBe(true);
    expect(isReviewable('concept')).toBe(true);
    expect(isReviewable('entity')).toBe(true);
    expect(isReviewable('output')).toBe(true);
    expect(isReviewable('excerpt')).toBe(false);
  });

  it('countDirtyPages 只数可审查类型、用户写过、正文有改动的页', () => {
    const row = (rel: string, reviewSnapshot: string, editedByUser = true): [string, ReviewRow] =>
      [rel, { rel, reviewSnapshot, reviewedAt: 1, editedByUser }];
    const rows = new Map<string, ReviewRow>([
      row('questions/a.md', '旧'),
      row('concepts/b.md', '同'),
      row('excerpts/s.md', '旧'),
      row('outputs/o.md', '旧'),
      row('concepts/ai.md', '旧', false),
    ]);
    const pages = [
      { rel: 'questions/a.md', type: 'question' as const, content: '新' },
      { rel: 'concepts/b.md', type: 'concept' as const, content: '同' },
      { rel: 'entities/c.md', type: 'entity' as const, content: '库里没有这一行' },
      { rel: 'excerpts/s.md', type: 'excerpt' as const, content: '新' },
      { rel: 'outputs/o.md', type: 'output' as const, content: '新' },
      { rel: 'concepts/ai.md', type: 'concept' as const, content: '新' },
    ];

    expect(countDirtyPages(pages, rows)).toBe(2);
    expect([...collectReviewStates(pages, rows)]).toEqual([
      ['questions/a.md', 'dirty'],
      ['concepts/b.md', 'clean'],
      ['outputs/o.md', 'dirty'],
    ]);
  });
});

// ── DB 层 ────────────────────────────────────────────────────────────────

function makePorts() {
  const sqlite = new DatabaseSync(':memory:');
  const exec = {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
  const ports: ReviewPorts = {
    select: exec.select,
    executeBatch: async (statements: BatchStatement[]) => {
      for (const s of statements) await exec.execute(s.sql, s.params);
    },
  };
  return { ports, exec };
}

describe('审查快照的读写', () => {
  let ports: ReviewPorts;
  let exec: ReturnType<typeof makePorts>['exec'];

  beforeEach(async () => {
    ({ ports, exec } = makePorts());
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);
  });

  it('库里没有的页面读不到行', async () => {
    expect(await getReviewRow(ROOT, 'questions/a.md', ports)).toBeNull();
  });

  it('读出 edited_by_user：用户写过的页外部改了正文才 dirty', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '正文\n', ports);
    const row = await getReviewRow(ROOT, 'questions/a.md', ports);

    expect(row?.editedByUser).toBe(true);
    expect(row?.reviewSnapshot).toBe('正文\n');
    expect(pageReviewState(row, '正文\n')).toBe('clean');
    expect(pageReviewState(row, '正文改了\n')).toBe('dirty');
    expect((await loadReviewRows(ROOT, ports)).get('questions/a.md')?.editedByUser).toBe(true);
  });

  it('markReviewed（全部保留）：快照对齐到当前全文，页面随即变 clean', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '正文\n', ports);
    expect(pageReviewState(await getReviewRow(ROOT, 'questions/a.md', ports), '正文改了\n')).toBe('dirty');

    await markReviewed(ROOT, 'questions/a.md', '正文改了\n', ports);
    const row = await getReviewRow(ROOT, 'questions/a.md', ports);
    expect(row?.reviewSnapshot).toBe('正文改了\n');
    expect(row?.reviewedAt).toBeGreaterThan(0);
    expect(pageReviewState(row, '正文改了\n')).toBe('clean');
  });

  it('AI 新建、用户没写过的页：有快照也不审', async () => {
    await markReviewed(ROOT, 'questions/a.md', '正文\n', ports);
    const row = await getReviewRow(ROOT, 'questions/a.md', ports);
    expect(row?.editedByUser).toBe(false);
    expect(pageReviewState(row, '正文改了\n')).toBe('clean');
  });

  it('已有行只更新快照，指纹与编辑者标位不动', async () => {
    await exec.execute(
      `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at)
       VALUES (?, ?, ?, 1, 1, ?)`,
      [ROOT, 'questions/a.md', 'hash-原样', 1],
    );
    await saveSnapshot(ROOT, 'questions/a.md', '新快照\n', 12345, ports);

    const rows = await exec.select<Array<{ last_seen_hash: string; edited_by_user: number; edited_by_ai: number; review_snapshot: string; reviewed_at: number }>>(
      'SELECT last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at FROM wiki_page_state',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].last_seen_hash).toBe('hash-原样');
    expect(rows[0].edited_by_user).toBe(1);
    expect(rows[0].edited_by_ai).toBe(1);
    expect(rows[0].review_snapshot).toBe('新快照\n');
    expect(rows[0].reviewed_at).toBe(12345);
  });

  it('loadReviewRows 只拿当前根的行', async () => {
    await saveSnapshot(ROOT, 'questions/a.md', 'A', 1, ports);
    await saveSnapshot('/other', 'questions/a.md', '别处的', 1, ports);

    const rows = await loadReviewRows(ROOT, ports);
    expect([...rows.keys()]).toEqual(['questions/a.md']);
    expect(rows.get('questions/a.md')?.reviewSnapshot).toBe('A');
  });

  it('一整轮：agent 改写 → 保留一条 + 撤销一条 → 落库后页面 clean', async () => {
    const first = '一\n\n二\n\n三\n';
    await markUserEdit(ROOT, 'questions/a.md', first, ports);

    let current = '一改了\n\n二\n\n三改了\n';
    let snapshot = (await getReviewRow(ROOT, 'questions/a.md', ports))!.reviewSnapshot!;

    snapshot = acceptChange(snapshot, current, idOf(snapshot, current, { newText: '一改了' }));
    current = revertChange(current, snapshot, idOf(snapshot, current, { newText: '三改了' }));
    await saveSnapshot(ROOT, 'questions/a.md', snapshot, Date.now(), ports);

    expect(current).toBe('一改了\n\n二\n\n三\n');
    const row = await getReviewRow(ROOT, 'questions/a.md', ports);
    expect(row?.editedByUser).toBe(true);
    expect(pageReviewState(row, current)).toBe('clean');
  });
});
