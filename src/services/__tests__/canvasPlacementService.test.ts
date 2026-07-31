/**
 * canvasPlacementService.test.ts — BEV-277 / T2（BEV-279）落位判定纯逻辑回归
 *
 * 只测纯函数（不打网络）：parsePlacementVerdict（四态解析 + 安全兜底）、
 * fallbackPlacement（词面近邻挂岛 / 多岛取最强 / 无相似→independent）、buildPlacementUser（编号对齐）、
 * placeCluster 的空池短路。判别尺质量靠 prompt，本文件锁住「解析与兜底永不误并、向下兼容」。
 */

import { describe, it, expect } from 'vitest';
import {
  parsePlacementVerdict, fallbackPlacement, buildPlacementUser, placeCluster, islandNameUpgrade,
  type PlacementCluster, type PlacementIsland,
} from '../canvasPlacementService';
import { PLACE_SYSTEM, PLACE_SYSTEM_FRAMEWORK } from '../prompts/placement';
import type { ClusterRepr } from '../canvasClusterDedupService';

const repr = (id: string, title: string, nodeLabels: string[] = []): ClusterRepr => ({ id, title, nodeLabels });
const pc = (id: string, title: string, islandId: string | null, labels: string[] = []): PlacementCluster =>
  ({ repr: repr(id, title, labels), islandId });

describe('parsePlacementVerdict · 四态解析 + 安全兜底', () => {
  const numbered: PlacementCluster[] = [
    pc('a', 'A', 'I1'),
    pc('b', 'B', 'I2'),
    pc('c', 'C', null), // 未分组
  ];

  it('same_as：合法编号 → 取该簇 id', () => {
    expect(parsePlacementVerdict({ kind: 'same_as', cluster: 0 }, numbered, true))
      .toEqual({ kind: 'same_as', clusterId: 'a' });
  });

  it('child_of：合法编号 → 取该簇 id', () => {
    expect(parsePlacementVerdict({ kind: 'child_of', cluster: 1 }, numbered, true))
      .toEqual({ kind: 'child_of', clusterId: 'b' });
  });

  it('parallel：目标在岛 → 带 islandId + island_name', () => {
    expect(parsePlacementVerdict({ kind: 'parallel', cluster: 1, island_name: '上位主题' }, numbered, true))
      .toEqual({ kind: 'parallel', clusterId: 'b', islandId: 'I2', islandName: '上位主题' });
  });

  it('parallel：island_name 缺省 → islandName undefined（不臆造）', () => {
    expect(parsePlacementVerdict({ kind: 'parallel', cluster: 0 }, numbered, true))
      .toEqual({ kind: 'parallel', clusterId: 'a', islandId: 'I1', islandName: undefined });
  });

  it('parallel：目标是未分组簇（islandId 空）→ 降级 independent', () => {
    expect(parsePlacementVerdict({ kind: 'parallel', cluster: 2 }, numbered, true))
      .toEqual({ kind: 'independent' });
  });

  it('向下兼容：hasIslands=false 时 parallel → independent', () => {
    expect(parsePlacementVerdict({ kind: 'parallel', cluster: 0 }, numbered, false))
      .toEqual({ kind: 'independent' });
  });

  it('非法 kind / 越界编号 / 空 → independent（绝不误并）', () => {
    expect(parsePlacementVerdict({ kind: 'merge', cluster: 0 }, numbered, true)).toEqual({ kind: 'independent' });
    expect(parsePlacementVerdict({ kind: 'same_as', cluster: 9 }, numbered, true)).toEqual({ kind: 'independent' });
    expect(parsePlacementVerdict({ kind: 'same_as', cluster: -1 }, numbered, true)).toEqual({ kind: 'independent' });
    expect(parsePlacementVerdict(null, numbered, true)).toEqual({ kind: 'independent' });
    expect(parsePlacementVerdict({ kind: 'independent' }, numbered, true)).toEqual({ kind: 'independent' });
  });
});

describe('parsePlacementVerdict · framework 模式（框架头受限落位）', () => {
  const numbered: PlacementCluster[] = [
    pc('a', 'A', 'I1'),
    pc('b', 'B', 'I2'),
  ];

  it('same_as → 硬降级 independent', () => {
    expect(parsePlacementVerdict({ kind: 'same_as', cluster: 0 }, numbered, true, 'framework'))
      .toEqual({ kind: 'independent' });
  });

  it('child_of → 硬降级 independent', () => {
    expect(parsePlacementVerdict({ kind: 'child_of', cluster: 0 }, numbered, true, 'framework'))
      .toEqual({ kind: 'independent' });
  });

  it('parallel（目标有岛）→ 不降级，正常返回 parallel', () => {
    expect(parsePlacementVerdict({ kind: 'parallel', cluster: 0, island_name: 'X' }, numbered, true, 'framework'))
      .toEqual({ kind: 'parallel', clusterId: 'a', islandId: 'I1', islandName: 'X' });
  });

  it('independent → 仍是 independent', () => {
    expect(parsePlacementVerdict({ kind: 'independent' }, numbered, true, 'framework'))
      .toEqual({ kind: 'independent' });
  });

  it('回归守卫：不传 mode 时行为与现状完全一致（same_as 仍正常返回）', () => {
    expect(parsePlacementVerdict({ kind: 'same_as', cluster: 0 }, numbered, true))
      .toEqual({ kind: 'same_as', clusterId: 'a' });
  });
});

describe('fallbackPlacement · 词面近邻挂岛', () => {
  const islands: PlacementIsland[] = [{ id: 'I1', title: '记忆' }, { id: 'I2', title: '时间' }];

  it('岛为空 → independent', () => {
    expect(fallbackPlacement(repr('cand', '工作记忆'), [pc('a', '记忆策略', null)], []))
      .toEqual({ kind: 'independent' });
  });

  it('与某岛成员有词面重叠 → parallel 挂该岛 + 选最强兄弟，island_name 留空', () => {
    const numbered = [pc('mA', '记忆策略', 'I1'), pc('mB', '番茄钟', 'I2')];
    const v = fallbackPlacement(repr('cand', '工作记忆'), numbered, islands);
    expect(v).toEqual({ kind: 'parallel', clusterId: 'mA', islandId: 'I1' });
  });

  it('和所有岛都不沾边 → independent', () => {
    const numbered = [pc('mA', '记忆策略', 'I1'), pc('mB', '番茄钟', 'I2')];
    expect(fallbackPlacement(repr('cand', '冥想'), numbered, islands)).toEqual({ kind: 'independent' });
  });

  it('多岛都沾边 → 取重叠最强的岛', () => {
    // 候选「记忆方法」：与 I2 的「记忆方案」共享「记忆/忆方」(2)，与 I1 的「记忆习惯」仅共享「记忆」(1)
    const numbered = [pc('mA', '记忆习惯', 'I1'), pc('mB', '记忆方案', 'I2')];
    const v = fallbackPlacement(repr('cand', '记忆方法'), numbered, islands);
    expect(v).toEqual({ kind: 'parallel', clusterId: 'mB', islandId: 'I2' });
  });
});

describe('buildPlacementUser · 编号与分组', () => {
  const candidate = repr('cand', 'X', ['n1']);

  it('有岛：按岛分组 + 未分组桶，编号 = 数组下标', () => {
    const numbered = [pc('a', 'A', 'I1', ['x']), pc('b', 'B', null)];
    const out = buildPlacementUser(candidate, numbered, [{ id: 'I1', title: '岛一' }]);
    expect(out).toContain('【候选簇】标题：X；节点：n1');
    expect(out).toContain('岛「岛一」：');
    expect(out).toContain('  [0] 标题：A；节点：x');
    expect(out).toContain('未分组：');
    expect(out).toContain('  [1] 标题：B；节点：（无）');
  });

  it('无岛：平铺 + 提示只可能前三态', () => {
    const numbered = [pc('a', 'A', null)];
    const out = buildPlacementUser(candidate, numbered, []);
    expect(out).toContain('【已有簇】（编号见方括号）');
    expect(out).toContain('  [0] 标题：A');
    expect(out).toContain('只可能 same_as / child_of / independent');
  });

  it('无岛 + framework 模式：提示语不含 same_as，输出整体不含 same_as', () => {
    const numbered = [pc('a', 'A', null)];
    const out = buildPlacementUser(candidate, numbered, [], 'framework');
    expect(out).toContain('只可能 independent');
    expect(out).not.toContain('same_as');
  });
});

describe('prompt · PLACE_SYSTEM_FRAMEWORK 裁剪版', () => {
  it('PLACE_SYSTEM_FRAMEWORK 不含 same_as / child_of', () => {
    expect(PLACE_SYSTEM_FRAMEWORK).not.toContain('same_as');
    expect(PLACE_SYSTEM_FRAMEWORK).not.toContain('child_of');
  });

  it('PLACE_SYSTEM（原版）仍含 same_as / child_of（证明没改坏原版）', () => {
    expect(PLACE_SYSTEM).toContain('same_as');
    expect(PLACE_SYSTEM).toContain('child_of');
  });
});

describe('islandNameUpgrade · 勤升级判定（T4）', () => {
  it('未锁 + 有上位名 → 升级', () => {
    expect(islandNameUpgrade({ titleLocked: false }, '书籍阅读方法')).toBe('书籍阅读方法');
  });
  it('已锁 → 不升级（用户改名后永不覆盖）', () => {
    expect(islandNameUpgrade({ titleLocked: true }, '书籍阅读方法')).toBeNull();
  });
  it('未锁但无名 / 空白名 → 不升级', () => {
    expect(islandNameUpgrade({ titleLocked: false }, undefined)).toBeNull();
    expect(islandNameUpgrade({ titleLocked: false }, '  ')).toBeNull();
  });
  it('无岛 → 不升级', () => {
    expect(islandNameUpgrade(undefined, '书籍阅读方法')).toBeNull();
  });
});

describe('placeCluster · 空池短路', () => {
  it('池里只有候选自己 → independent（不发请求）', async () => {
    const v = await placeCluster(repr('only', '孤簇'), [pc('only', '孤簇', null)], []);
    expect(v).toEqual({ kind: 'independent' });
  });
});
