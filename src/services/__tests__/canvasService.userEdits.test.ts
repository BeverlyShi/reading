/**
 * canvasService.userEdits.test.ts — 重新提炼覆盖前侦测（BEV-165 P0）
 *
 * 覆盖 messageClusterHasUserEdits：判断某条来源消息对应的簇里是否含
 * 「用户手动添加 / 修改」的节点（node_source=user），决定重新提炼是否需先弹确认。
 *   - 无对应簇 / 纯 AI 节点 → false（直接进试衣间，不打扰）
 *   - 簇内任一 user 节点（手动新建或改过）→ true（弹覆盖确认）
 *   - 只看本消息的簇，不被其它簇的 user 节点干扰
 */

import { describe, it, expect } from 'vitest';
import { messageClusterHasUserEdits } from '../canvasService';
import type { CanvasCluster, CanvasNode } from '../canvasService';

const cluster = (id: string, sourceMessageId: string | null): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: 'b', sourceMessageId, sourceQuote: null, title: null,
  clusterSource: 'ai', parentClusterId: null, islandId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});

const node = (id: string, clusterId: string | null, nodeSource: 'ai' | 'user'): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId, label: id, detail: null, nodeSource, derivedFromNodeId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});

describe('messageClusterHasUserEdits', () => {
  it('该消息没有对应簇 → false', () => {
    const clusters = [cluster('c1', 'other-msg')];
    const nodes = [node('n1', 'c1', 'user')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(false);
  });

  it('簇内全是 AI 节点（没动过）→ false', () => {
    const clusters = [cluster('c1', 'msg-1')];
    const nodes = [node('n1', 'c1', 'ai'), node('n2', 'c1', 'ai')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(false);
  });

  it('簇内有用户手动新建 / 修改的节点 → true', () => {
    const clusters = [cluster('c1', 'msg-1')];
    const nodes = [node('n1', 'c1', 'ai'), node('n2', 'c1', 'user')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(true);
  });

  it('只看本消息的簇——别的簇有 user 节点不算数', () => {
    const clusters = [cluster('c1', 'msg-1'), cluster('c2', 'msg-2')];
    const nodes = [node('n1', 'c1', 'ai'), node('n2', 'c2', 'user')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(false);
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-2')).toBe(true);
  });

  it('游离的 user 节点（clusterId=null）不算数', () => {
    const clusters = [cluster('c1', 'msg-1')];
    const nodes = [node('loose', null, 'user'), node('n1', 'c1', 'ai')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(false);
  });

  it('同一消息有多个簇，任一簇含 user 节点即 true', () => {
    const clusters = [cluster('c1', 'msg-1'), cluster('c2', 'msg-1')];
    const nodes = [node('n1', 'c1', 'ai'), node('n2', 'c2', 'user')];
    expect(messageClusterHasUserEdits(clusters, nodes, 'msg-1')).toBe(true);
  });
});
