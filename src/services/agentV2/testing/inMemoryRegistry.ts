/**
 * testing/inMemoryRegistry.ts — 登记簿的内存替身（非生产）
 *
 * 一份实现供两个消费方：e2e 回归 harness（__tests__/agentPipelineHarness.ts）与 Agent Lab
 * 观测壳（pages/AgentLabPage/labRuntime.ts）。此前两边各写一份，Lab 那份漏了
 * upgradeCandidateSnapshot——漏掉的那件恰好落回生产实现（真 SQLite），Lab 会话在库里没有行，
 * 读页升级必然失败并回落到 registerCandidate 的幂等短路，fetch_url 抓到的全文被静默丢弃。
 * 桩只要缺一件就是这种「表面能跑、语义悄悄换了一套」的失真，所以工厂只有一个。
 *
 * 语义一律照抄 persistence/registryAttemptStore.ts + registryEvidenceStore.ts：
 *  - registerCandidate：candidate_ref 幂等短路，新候选取会话内 MAX(alias_ordinal)+1；
 *  - upgradeCandidateSnapshot：只换 snippet/sourceFacts/origin，alias 与 actionId 不动，
 *    行不存在返回 null；snapshot 没给 origin 即写空（不保留旧值，同 UPDATE 的 `origin = ?`）；
 *  - candidateByAlias / evidenceByCandidateRef：一律按 researchSessionId 过滤；
 *  - insertEvidenceV2：id 冲突覆盖 payload。
 */

import type { ToolRuntimeDeps } from '../agent/toolRuntime';
import type { CandidateSnapshotUpgrade } from '../persistence/registryAttemptStore';
import type { InsertEvidenceV2Input } from '../persistence/registryEvidenceStore';
import type { EvidenceV2Record, SearchAttemptRecord, SearchCandidateRecord } from '../protocol';

/** 工具执行器需要的三件登记簿依赖，其余（检索/联网/读页）由调用方自行注入 */
export type InMemoryRegistryToolDeps = Pick<
  ToolRuntimeDeps,
  'insertAttempt' | 'registerCandidate' | 'upgradeCandidateSnapshot'
>;

export interface InMemoryRegistry extends InMemoryRegistryToolDeps {
  /** 登记过的 attempt，按登记顺序（导出 trace / 断言检索次数时用） */
  attempts: SearchAttemptRecord[];
  /** 每一次 registerCandidate 调用的入参，含被幂等短路吞掉的重放 */
  registered: Omit<SearchCandidateRecord, 'aliasOrdinal'>[];
  /** candidateRef → 当前候选行（升级后是升级过的那一版） */
  candidates: Map<string, SearchCandidateRecord>;
  /** 读页对已登记候选做的快照升级 */
  upgrades: { candidateRef: string; snapshot: CandidateSnapshotUpgrade }[];
  /** evidenceId → 已晋升的 Evidence */
  evidences: Map<string, EvidenceV2Record>;
  candidateByAlias: (
    researchSessionId: string,
    aliasOrdinal: number,
  ) => Promise<SearchCandidateRecord | null>;
  evidenceByCandidateRef: (
    researchSessionId: string,
    candidateRef: string,
  ) => Promise<EvidenceV2Record | null>;
  insertEvidenceV2: (input: InsertEvidenceV2Input) => Promise<void>;
  /** 便捷字段：登记簿三件套齐全，展开进 ToolRuntimeDeps 即可 */
  toolDeps: InMemoryRegistryToolDeps;
}

export function createInMemoryRegistry(): InMemoryRegistry {
  const attempts: SearchAttemptRecord[] = [];
  const registered: Omit<SearchCandidateRecord, 'aliasOrdinal'>[] = [];
  const candidates = new Map<string, SearchCandidateRecord>();
  const upgrades: { candidateRef: string; snapshot: CandidateSnapshotUpgrade }[] = [];
  const evidences = new Map<string, EvidenceV2Record>();

  const insertAttempt: InMemoryRegistry['insertAttempt'] = async record => {
    attempts.push(record);
    return true;
  };

  const registerCandidate: InMemoryRegistry['registerCandidate'] = async record => {
    registered.push(record);
    const existing = candidates.get(record.candidateRef);
    if (existing) return existing;
    const created: SearchCandidateRecord = { ...record, aliasOrdinal: candidates.size + 1 };
    candidates.set(record.candidateRef, created);
    return created;
  };

  const upgradeCandidateSnapshot: InMemoryRegistry['upgradeCandidateSnapshot'] = async (
    _researchSessionId,
    candidateRef,
    snapshot,
  ) => {
    const existing = candidates.get(candidateRef);
    if (!existing) return null;
    const { origin: _dropped, ...rest } = existing;
    const upgraded: SearchCandidateRecord = {
      ...rest,
      snippet: snapshot.snippet,
      sourceFacts: snapshot.sourceFacts,
      ...(snapshot.origin ? { origin: snapshot.origin } : {}),
    };
    candidates.set(candidateRef, upgraded);
    upgrades.push({ candidateRef, snapshot });
    return upgraded;
  };

  const toolDeps: InMemoryRegistryToolDeps = {
    insertAttempt,
    registerCandidate,
    upgradeCandidateSnapshot,
  };

  return {
    attempts,
    registered,
    candidates,
    upgrades,
    evidences,
    ...toolDeps,
    toolDeps,
    candidateByAlias: async (researchSessionId, aliasOrdinal) => {
      for (const candidate of candidates.values()) {
        if (candidate.researchSessionId !== researchSessionId) continue;
        if (candidate.aliasOrdinal === aliasOrdinal) return candidate;
      }
      return null;
    },
    evidenceByCandidateRef: async (researchSessionId, candidateRef) => {
      for (const evidence of evidences.values()) {
        if (evidence.researchSessionId !== researchSessionId) continue;
        if (evidence.candidateRef === candidateRef) return evidence;
      }
      return null;
    },
    insertEvidenceV2: async input => {
      evidences.set(input.id, {
        id: input.id,
        researchSessionId: input.researchSessionId,
        conversationId: input.conversationId,
        sourceType: input.sourceType,
        candidateRef: input.candidateRef,
        payload: input.payload,
      });
    },
  };
}
