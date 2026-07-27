import { describe, expect, it } from 'vitest';
import { selectBoxCandidates, type BoxSelectionCandidate } from '../hooks/useBoxSelect';

const candidates: BoxSelectionCandidate[] = [
  { id: 'note-b', clusterId: 'cluster-b', x: 120, y: 20, w: 80, h: 60, isNote: true },
  { id: 'note-a', clusterId: 'cluster-a', x: 20, y: 20, w: 80, h: 60, isNote: true },
  { id: 'group', clusterId: null, x: 20, y: 120, w: 180, h: 120, isNote: false },
];

describe('selectBoxCandidates', () => {
  it('节点与选框相交即预选，结果按 y→x 排序', () => {
    const result = selectBoxCandidates(
      { x1: 90, y1: 10, x2: 150, y2: 90 },
      candidates,
    );

    expect(result.selected.map(candidate => candidate.id)).toEqual(['note-b', 'note-a']);
    expect(result.noteClusterIds).toEqual(['cluster-a', 'cluster-b']);
    expect(result.hasClusterIsland).toBe(false);
  });

  it('多节点簇必须被完整圈入', () => {
    const partial = selectBoxCandidates(
      { x1: 10, y1: 110, x2: 150, y2: 250 },
      candidates,
    );
    const contained = selectBoxCandidates(
      { x1: 10, y1: 110, x2: 210, y2: 250 },
      candidates,
    );

    expect(partial.selected).toEqual([]);
    expect(contained.selected.map(candidate => candidate.id)).toEqual(['group']);
    expect(contained.hasClusterIsland).toBe(true);
  });
});
