/**
 * applyOps —— 8 个原语的合法路径与关键非法路径。
 * 纯函数，不开库：快照进、快照出，非法的整批拒绝。
 */
import { describe, it, expect } from 'vitest';
import { applyOps } from '../ops.js';
import type { OutlineNode, OutlineOp, OutlineOpsContext, OutlineSnapshot } from '../types.js';

let idSeq = 0;

function ctx(labels: Record<string, string> = {}): OutlineOpsContext {
  return {
    genId: kind => `${kind === 'node' ? 'n' : 'l'}${(idSeq += 1)}`,
    now: () => 1000,
    topicId: 't1',
    resolveChunkLabel: chunkId => (labels[chunkId] ? { label: labels[chunkId] } : null),
  };
}

const EMPTY: OutlineSnapshot = { nodes: [], links: [] };

/** 应用一批必须成功的 op，直接拿新快照（失败即测试失败）。 */
function ok(
  snapshot: OutlineSnapshot,
  ops: OutlineOp[],
  labels?: Record<string, string>
): OutlineSnapshot {
  const r = applyOps(snapshot, ops, ctx(labels));
  if (r.errors) throw new Error(`预期成功却被拒：${r.errors.join('；')}`);
  return r.snapshot;
}

/** 应用一批必须失败的 op，拿到人话报错。 */
function rejected(snapshot: OutlineSnapshot, ops: OutlineOp[]): string {
  const r = applyOps(snapshot, ops, ctx());
  expect(r.snapshot).toBeNull();
  expect(r.errors).not.toBeNull();
  return (r.errors as string[]).join('；');
}

function byText(snapshot: OutlineSnapshot, text: string): OutlineNode {
  const node = snapshot.nodes.find(n => n.text === text);
  if (!node) throw new Error(`快照里没有「${text}」`);
  return node;
}

function children(snapshot: OutlineSnapshot, parentId: string | null): OutlineNode[] {
  return snapshot.nodes.filter(n => n.parentId === parentId).sort((a, b) => a.position - b.position);
}

/** 一份常用底子：议题「原因」下挂两个观点，第一个观点下一条材料。 */
function fixture(): OutlineSnapshot {
  return ok(
    EMPTY,
    [
      { op: 'add', parent_id: null, text: '原因', temp_id: 'i1' },
      { op: 'add', parent_id: 'i1', text: '观点甲', temp_id: 'c1' },
      { op: 'add', parent_id: 'i1', text: '观点乙', temp_id: 'c2' },
      { op: 'add', parent_id: 'c1', text: '引文一', source: { label: '《某书》第一章' } },
    ]
  );
}

describe('add', () => {
  it('层级由父节点推出，根下是议题、议题下是观点、观点下是材料', () => {
    const s = fixture();
    expect(byText(s, '原因').kind).toBe('issue');
    expect(byText(s, '观点甲').kind).toBe('claim');
    expect(byText(s, '引文一').kind).toBe('material');
  });

  it('temp_id 可被同批后续 op 引用（新议题下直接挂新观点）', () => {
    const s = fixture();
    expect(byText(s, '观点甲').parentId).toBe(byText(s, '原因').id);
    expect(children(s, byText(s, '原因').id).map(n => n.text)).toEqual(['观点甲', '观点乙']);
  });

  it('after_id 定同层位置，缺省排末尾，position 重排为 0..n-1', () => {
    const base = fixture();
    const issue = byText(base, '原因').id;
    const first = byText(base, '观点甲').id;
    const s = ok(base, [{ op: 'add', parent_id: issue, after_id: first, text: '观点丙' }]);
    expect(children(s, issue).map(n => n.text)).toEqual(['观点甲', '观点丙', '观点乙']);
    expect(children(s, issue).map(n => n.position)).toEqual([0, 1, 2]);
  });

  it('材料带 chunk_id 时用注入的解析器生成人话出处', () => {
    const base = fixture();
    const claim = byText(base, '观点甲').id;
    const s = ok(
      base,
      [{ op: 'add', parent_id: claim, text: '引文二', source: { chunk_id: 'p1' } }],
      { p1: '《测试书》· 第二章' }
    );
    const node = byText(s, '引文二');
    expect(node.sourceKind).toBe('chunk');
    expect(node.sourceChunkId).toBe('p1');
    expect(node.sourceLabel).toBe('《测试书》· 第二章');
  });

  it('材料可以不带出处', () => {
    const base = fixture();
    const claim = byText(base, '观点甲').id;
    const s = ok(base, [{ op: 'add', parent_id: claim, text: '具体机制说明' }]);
    const material = byText(s, '具体机制说明');
    expect(material.sourceKind).toBeNull();
    expect(material.sourceChunkId).toBeNull();
    expect(material.sourceLabel).toBe('');
  });

  it('chunk_id 查不到出处被拒', () => {
    const base = fixture();
    const claim = byText(base, '观点甲').id;
    const r = applyOps(
      base,
      [{ op: 'add', parent_id: claim, text: '引文', source: { chunk_id: '不存在' } }],
      ctx()
    );
    expect(r.errors?.join('')).toContain('找不到原文片段');
  });

  it('观点也能带出处：chunk_id 解析成人话出处', () => {
    const base = fixture();
    const issue = byText(base, '原因').id;
    const s = ok(
      base,
      [{ op: 'add', parent_id: issue, text: '一句话说完的观点', source: { chunk_id: 'p2' } }],
      { p2: '《测试书》· 第三章' }
    );
    const claim = byText(s, '一句话说完的观点');
    expect(claim.kind).toBe('claim');
    expect(claim.sourceKind).toBe('chunk');
    expect(claim.sourceChunkId).toBe('p2');
    expect(claim.sourceLabel).toBe('《测试书》· 第三章');
  });

  it('观点带自由出处 label', () => {
    const base = fixture();
    const issue = byText(base, '原因').id;
    const s = ok(base, [
      { op: 'add', parent_id: issue, text: '带自由出处的观点', source: { label: '某访谈' } },
    ]);
    const claim = byText(s, '带自由出处的观点');
    expect(claim.sourceKind).toBe('free');
    expect(claim.sourceChunkId).toBeNull();
    expect(claim.sourceLabel).toBe('某访谈');
  });

  it('议题带出处被拒——只有观点和材料能带', () => {
    const base = fixture();
    expect(
      rejected(base, [{ op: 'add', parent_id: null, text: '新议题', source: { label: '某书' } }])
    ).toContain('只有观点和材料能带出处');
  });

  it('材料下面不能再加东西', () => {
    const base = fixture();
    const material = byText(base, '引文一').id;
    expect(rejected(base, [{ op: 'add', parent_id: material, text: '再来一层' }])).toContain(
      '材料下面不能再挂东西'
    );
  });
});

describe('remove', () => {
  it('级联删整棵子树，连带删掉相关链接', () => {
    const start = fixture();
    const linked = ok(start, [
      { op: 'link', a: byText(start, '观点甲').id, b: byText(start, '观点乙').id, kind: 'conflict' },
    ]);
    expect(linked.links).toHaveLength(1);

    const s = ok(linked, [{ op: 'remove', node_id: byText(linked, '观点甲').id }]);
    expect(s.nodes.map(n => n.text)).toEqual(['原因', '观点乙']);
    expect(s.links).toHaveLength(0);
  });

  it('找不到节点被拒', () => {
    expect(rejected(fixture(), [{ op: 'remove', node_id: '不存在' }])).toContain('找不到节点');
  });
});

describe('update', () => {
  it('改 text / body / attrs（attrs 与原值浅合并）', () => {
    const start = fixture();
    const claimId = byText(start, '观点甲').id;
    const issueId = byText(start, '原因').id;
    const s = ok(start, [
      { op: 'update', node_id: issueId, attrs: { template: 'grid' } },
      { op: 'update', node_id: issueId, attrs: { skin: 'plain' } },
      { op: 'update', node_id: claimId, text: '观点甲改', body: '正文' },
    ]);
    expect(s.nodes.find(n => n.id === issueId)?.attrs).toEqual({
      template: 'grid',
      skin: 'plain',
    });
    const claim = s.nodes.find(n => n.id === claimId) as OutlineNode;
    expect(claim.text).toBe('观点甲改');
    expect(claim.body).toBe('正文');
  });

  it('改出处锚点被拒', () => {
    const start = fixture();
    const material = byText(start, '引文一').id;
    expect(rejected(start, [{ op: 'update', node_id: material, source_label: '换个出处' }])).toContain(
      '出处锚点不可改'
    );
    expect(
      rejected(start, [{ op: 'update', node_id: material, source: { chunk_id: 'p9' } }])
    ).toContain('出处锚点不可改');
    // 观点也能带出处了，但同样改不得
    const claim = byText(start, '观点甲').id;
    expect(
      rejected(start, [{ op: 'update', node_id: claim, source: { label: '换个出处' } }])
    ).toContain('出处锚点不可改');
  });

  it('body 只认观点', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    expect(rejected(start, [{ op: 'update', node_id: issue, body: '正文' }])).toContain(
      '只有观点能带 body'
    );
  });
});

describe('move', () => {
  it('同层调顺序（只给 after_id）', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    const s = ok(start, [
      { op: 'add', parent_id: issue, text: '观点丙' },
      { op: 'move', node_id: byText(start, '观点乙').id, after_id: null },
    ]);
    expect(children(s, issue).map(n => n.text)).toEqual(['观点甲', '观点丙', '观点乙']);
  });

  it('换到另一个同层父下（观点挪到另一个议题）', () => {
    const start = ok(fixture(), [{ op: 'add', parent_id: null, text: '影响' }]);
    const target = byText(start, '影响').id;
    const s = ok(start, [{ op: 'move', node_id: byText(start, '观点乙').id, new_parent_id: target }]);
    expect(children(s, target).map(n => n.text)).toEqual(['观点乙']);
  });

  it('跨层挪被拒（观点挪到根下会变成议题）', () => {
    const start = fixture();
    expect(
      rejected(start, [{ op: 'move', node_id: byText(start, '观点甲').id, new_parent_id: null }])
    ).toContain('只能在同一层内移动');
  });
});

describe('merge', () => {
  it('子节点归入末尾、from 删除、new_text 替换 into 的 text', () => {
    const start = fixture();
    const c1 = byText(start, '观点甲').id;
    const c2 = byText(start, '观点乙').id;
    const withChild = ok(start, [
      { op: 'add', parent_id: c2, text: '引文二', source: { label: '《某书》第二章' } },
    ]);
    const s = ok(withChild, [
      { op: 'merge', into_node_id: c1, from_node_id: c2, new_text: '合并后的观点' },
    ]);
    expect(s.nodes.some(n => n.id === c2)).toBe(false);
    expect(byText(s, '合并后的观点').id).toBe(c1);
    expect(children(s, c1).map(n => n.text)).toEqual(['引文一', '引文二']);
  });

  it('from 身上的链接迁到 into：重复的去重、与 into 之间的自链丢弃', () => {
    const start = ok(fixture(), [
      { op: 'add', parent_id: null, text: '影响' },
    ]);
    const withThird = ok(start, [{ op: 'add', parent_id: byText(start, '影响').id, text: '观点丙' }]);
    const c1 = byText(withThird, '观点甲').id;
    const c2 = byText(withThird, '观点乙').id;
    const c3 = byText(withThird, '观点丙').id;
    const linked = ok(withThird, [
      { op: 'link', a: c1, b: c3, kind: 'conflict' },
      { op: 'link', a: c2, b: c3, kind: 'conflict' },
      { op: 'link', a: c2, b: c3, kind: 'contrast' },
      { op: 'link', a: c1, b: c2, kind: 'contrast' },
    ]);
    expect(linked.links).toHaveLength(4);

    const s = ok(linked, [{ op: 'merge', into_node_id: c1, from_node_id: c2 }]);
    // c1↔c3 conflict（原有 + 迁来的重复，去重成一条）、c1↔c3 contrast（迁来的）、
    // c1↔c2 contrast（合并后成自链，丢弃）
    expect(s.links).toHaveLength(2);
    expect(s.links.every(l => l.aNodeId !== c2 && l.bNodeId !== c2)).toBe(true);
    expect(s.links.filter(l => l.kind === 'conflict')).toHaveLength(1);
    expect(s.links.filter(l => l.kind === 'contrast')).toHaveLength(1);
  });

  it('into 没有出处时继承 from 的（锚点不白丢）', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    const withSourced = ok(start, [
      { op: 'add', parent_id: issue, text: '带出处的观点', source: { label: '《某书》第三章' } },
    ]);
    const c1 = byText(withSourced, '观点甲').id;
    const s = ok(withSourced, [
      { op: 'merge', into_node_id: c1, from_node_id: byText(withSourced, '带出处的观点').id },
    ]);
    const into = s.nodes.find(n => n.id === c1) as OutlineNode;
    expect(into.sourceKind).toBe('free');
    expect(into.sourceLabel).toBe('《某书》第三章');
  });

  it('into 已有出处时保留自己的，丢掉 from 的', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    const both = ok(start, [
      { op: 'add', parent_id: issue, text: '观点丙', source: { label: 'into 的出处' } },
      { op: 'add', parent_id: issue, text: '观点丁', source: { label: 'from 的出处' } },
    ]);
    const intoId = byText(both, '观点丙').id;
    const s = ok(both, [
      { op: 'merge', into_node_id: intoId, from_node_id: byText(both, '观点丁').id },
    ]);
    const into = s.nodes.find(n => n.id === intoId) as OutlineNode;
    expect(into.sourceLabel).toBe('into 的出处');
  });

  it('材料不能合并、跨层不能合并', () => {
    const start = fixture();
    const material = byText(start, '引文一').id;
    const withSecond = ok(start, [
      { op: 'add', parent_id: byText(start, '观点甲').id, text: '引文二', source: { label: '某书' } },
    ]);
    expect(
      rejected(withSecond, [
        { op: 'merge', into_node_id: material, from_node_id: byText(withSecond, '引文二').id },
      ])
    ).toContain('材料不能合并');
    expect(
      rejected(start, [
        { op: 'merge', into_node_id: byText(start, '原因').id, from_node_id: byText(start, '观点甲').id },
      ])
    ).toContain('只能合并同层的东西');
  });
});

describe('split', () => {
  it('拆成两半、子节点按分配归位、原节点消失且新节点占原位置', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    const c1 = byText(start, '观点甲').id;
    const c2 = byText(start, '观点乙').id;
    const withTail = ok(start, [{ op: 'add', parent_id: null, text: '影响' }]);

    const s = ok(withTail, [
      {
        op: 'split',
        node_id: issue,
        into: [
          { text: '直接原因', child_ids: [c1] },
          { text: '间接原因', child_ids: [c2] },
        ],
      },
    ]);
    expect(s.nodes.some(n => n.id === issue)).toBe(false);
    expect(children(s, null).map(n => n.text)).toEqual(['直接原因', '间接原因', '影响']);
    expect(children(s, byText(s, '直接原因').id).map(n => n.text)).toEqual(['观点甲']);
    expect(children(s, byText(s, '间接原因').id).map(n => n.text)).toEqual(['观点乙']);
  });

  it('拆出来的两半都是全新节点，不继承原节点的出处', () => {
    const start = fixture();
    const sourced = ok(start, [
      {
        op: 'add',
        parent_id: byText(start, '原因').id,
        text: '带出处的观点',
        source: { label: '《某书》第三章' },
      },
    ]);
    const s = ok(sourced, [
      {
        op: 'split',
        node_id: byText(sourced, '带出处的观点').id,
        into: [
          { text: '拆出的甲', child_ids: [] },
          { text: '拆出的乙', child_ids: [] },
        ],
      },
    ]);
    for (const text of ['拆出的甲', '拆出的乙']) {
      expect(byText(s, text).sourceKind).toBeNull();
      expect(byText(s, text).sourceLabel).toBe('');
    }
  });

  it('子节点分配缺漏 / 重复被拒', () => {
    const start = fixture();
    const issue = byText(start, '原因').id;
    const c1 = byText(start, '观点甲').id;
    expect(
      rejected(start, [
        {
          op: 'split',
          node_id: issue,
          into: [
            { text: 'A', child_ids: [c1] },
            { text: 'B', child_ids: [] },
          ],
        },
      ])
    ).toContain('没被分配');
    expect(
      rejected(start, [
        {
          op: 'split',
          node_id: issue,
          into: [
            { text: 'A', child_ids: [c1] },
            { text: 'B', child_ids: [c1] },
          ],
        },
      ])
    ).toContain('被分配了两次');
  });

  it('身上还有链接时要求先 unlink；材料不能拆；into 必须两项', () => {
    const start = fixture();
    const linked = ok(start, [
      { op: 'link', a: byText(start, '观点甲').id, b: byText(start, '观点乙').id, kind: 'contrast' },
    ]);
    expect(
      rejected(linked, [
        {
          op: 'split',
          node_id: byText(linked, '观点甲').id,
          into: [
            { text: 'A', child_ids: [byText(linked, '引文一').id] },
            { text: 'B', child_ids: [] },
          ],
        },
      ])
    ).toContain('先 unlink');
    expect(
      rejected(start, [
        {
          op: 'split',
          node_id: byText(start, '引文一').id,
          into: [
            { text: 'A', child_ids: [] },
            { text: 'B', child_ids: [] },
          ],
        },
      ])
    ).toContain('材料不能拆分');
    expect(
      rejected(start, [
        { op: 'split', node_id: byText(start, '原因').id, into: [{ text: 'A', child_ids: [] }] },
      ])
    ).toContain('恰好两份');
  });
});

describe('link / unlink', () => {
  it('规范序落库、note 保留、unlink 能解开', () => {
    const start = fixture();
    const c1 = byText(start, '观点甲').id;
    const c2 = byText(start, '观点乙').id;
    const linked = ok(start, [{ op: 'link', a: c2, b: c1, kind: 'conflict', note: '互斥' }]);
    const [x, y] = c1 < c2 ? [c1, c2] : [c2, c1];
    expect(linked.links[0].aNodeId).toBe(x);
    expect(linked.links[0].bNodeId).toBe(y);
    expect(linked.links[0].note).toBe('互斥');

    const s = ok(linked, [{ op: 'unlink', a: c1, b: c2, kind: 'conflict' }]);
    expect(s.links).toHaveLength(0);
  });

  it('非观点之间不能连、不能自连、同对同类不能重复连', () => {
    const start = fixture();
    const c1 = byText(start, '观点甲').id;
    const c2 = byText(start, '观点乙').id;
    expect(
      rejected(start, [{ op: 'link', a: byText(start, '原因').id, b: c1, kind: 'conflict' }])
    ).toContain('只能连在观点与观点之间');
    expect(rejected(start, [{ op: 'link', a: c1, b: c1, kind: 'conflict' }])).toContain(
      '不能把一个观点跟它自己连起来'
    );
    const linked = ok(start, [{ op: 'link', a: c1, b: c2, kind: 'conflict' }]);
    expect(rejected(linked, [{ op: 'link', a: c2, b: c1, kind: 'conflict' }])).toContain(
      '已经有同类链接'
    );
    // 同一对换个类型是允许的
    expect(ok(linked, [{ op: 'link', a: c1, b: c2, kind: 'contrast' }]).links).toHaveLength(2);
  });

  it('解一条不存在的链接被拒', () => {
    const start = fixture();
    expect(
      rejected(start, [
        {
          op: 'unlink',
          a: byText(start, '观点甲').id,
          b: byText(start, '观点乙').id,
          kind: 'conflict',
        },
      ])
    ).toContain('没有这种链接');
  });
});

describe('原子性', () => {
  it('一批里有一条非法 → 整批拒绝，原快照一点没动', () => {
    const start = fixture();
    const before = JSON.parse(JSON.stringify(start)) as OutlineSnapshot;
    const r = applyOps(
      start,
      [
        { op: 'add', parent_id: null, text: '新议题' },
        { op: 'remove', node_id: '不存在' },
      ],
      ctx()
    );
    expect(r.snapshot).toBeNull();
    expect(r.errors?.[0]).toContain('第 2 条操作（remove）');
    expect(start).toEqual(before);
  });

  it('空批次被拒', () => {
    const r = applyOps(fixture(), [], ctx());
    expect(r.errors?.[0]).toContain('至少给一条');
  });
});
