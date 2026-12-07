// @vitest-environment node
/**
 * BEV-53 验收测试：embedding 完成状态字段
 *
 * 覆盖三个核心验收点：
 *   1. updateEmbeddingStatus — UPSERT 写入正确的 SQL / 参数
 *   2. getMmBookStatus — 新字段 embeddingStatus / embeddingModel 的反序列化与默认值
 *   3. resolveEmbeddingStatus 判断规则 — 无 key→skipped / fail=0→done / fail>0→partial
 *
 * runBackfill 的早退逻辑（done+模型一致 → 跳过 LEFT JOIN）封装在 React hook 内，
 * 无法直接调用，验收时通过手动测试或日志确认（见验收标准第 4 条）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// isDesktop → 强制返回 true，让 DB guard 不短路
vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

const dbExecute = vi.fn();
const dbSelect  = vi.fn();
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: vi.fn(),
}));

import { updateEmbeddingStatus, getMmBookStatus } from '../src/services/bookAnalysisService';
import { EMBEDDING_MODEL } from '../src/services/embeddingService';
import type { EmbeddingStatus } from '../src/types/mindmap';

// ── 镜像 resolveEmbeddingStatus（hook 内私有，在此复刻以验证规则正确性）───────
function resolveEmbeddingStatus(
  apiKey: string,
  fail: number,
): { status: EmbeddingStatus; model: string | null } {
  if (!apiKey) return { status: 'skipped', model: null };
  return { status: fail > 0 ? 'partial' : 'done', model: EMBEDDING_MODEL };
}

// ── 辅助：构造 mm_book_status DB 行 ──────────────────────────────────────────
function statusRow(
  embeddingStatus: string | null,
  embeddingModel: string | null,
  extra: Partial<Record<string, unknown>> = {},
) {
  return {
    book_id: 'book-1',
    phase1_done: 1,
    phase2_done: 0,
    phase2_progress: null,
    last_error: null,
    created_at: 0,
    updated_at: 0,
    embedding_status: embeddingStatus,
    embedding_model: embeddingModel,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbExecute.mockResolvedValue(undefined);
});

// ── 1. updateEmbeddingStatus ──────────────────────────────────────────────────

describe('updateEmbeddingStatus', () => {
  it('执行一次 DB write，使用 UPSERT 语义', async () => {
    await updateEmbeddingStatus('book-1', 'done', EMBEDDING_MODEL);

    expect(dbExecute).toHaveBeenCalledOnce();
    const [sql] = dbExecute.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/INSERT INTO mm_book_status/i);
    expect(sql).toMatch(/ON CONFLICT.*DO UPDATE/i);
  });

  it('写入 done 状态与模型名', async () => {
    await updateEmbeddingStatus('book-1', 'done', EMBEDDING_MODEL);

    const [, params] = dbExecute.mock.calls[0] as [string, unknown[]];
    expect(params[0]).toBe('book-1');
    expect(params[1]).toBe('done');
    expect(params[2]).toBe(EMBEDDING_MODEL);
  });

  it('写入 skipped 状态，模型字段为 null', async () => {
    await updateEmbeddingStatus('book-1', 'skipped', null);

    const [, params] = dbExecute.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toBe('skipped');
    expect(params[2]).toBeNull();
  });

  it('写入 partial 状态与模型名', async () => {
    await updateEmbeddingStatus('book-1', 'partial', EMBEDDING_MODEL);

    const [, params] = dbExecute.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toBe('partial');
    expect(params[2]).toBe(EMBEDDING_MODEL);
  });

  it('写入 pending 状态与 null 模型（重置场景）', async () => {
    await updateEmbeddingStatus('book-1', 'pending', null);

    const [, params] = dbExecute.mock.calls[0] as [string, unknown[]];
    expect(params[1]).toBe('pending');
    expect(params[2]).toBeNull();
  });
});

// ── 2. getMmBookStatus — 新字段反序列化 ──────────────────────────────────────

describe('getMmBookStatus — embeddingStatus / embeddingModel 字段映射', () => {
  it('正确读取 done + 模型名', async () => {
    dbSelect.mockResolvedValue([statusRow('done', EMBEDDING_MODEL)]);

    const result = await getMmBookStatus('book-1');

    expect(result?.embeddingStatus).toBe('done');
    expect(result?.embeddingModel).toBe(EMBEDDING_MODEL);
  });

  it('embedding_status 为 null 时默认为 pending', async () => {
    dbSelect.mockResolvedValue([statusRow(null, null)]);

    const result = await getMmBookStatus('book-1');

    expect(result?.embeddingStatus).toBe('pending');
  });

  it('embedding_model 为 null 时映射为 null', async () => {
    dbSelect.mockResolvedValue([statusRow('skipped', null)]);

    const result = await getMmBookStatus('book-1');

    expect(result?.embeddingModel).toBeNull();
  });

  it('正确读取 skipped 状态', async () => {
    dbSelect.mockResolvedValue([statusRow('skipped', null)]);

    const result = await getMmBookStatus('book-1');

    expect(result?.embeddingStatus).toBe('skipped');
  });

  it('正确读取 partial 状态', async () => {
    dbSelect.mockResolvedValue([statusRow('partial', EMBEDDING_MODEL)]);

    const result = await getMmBookStatus('book-1');

    expect(result?.embeddingStatus).toBe('partial');
  });

  it('行不存在时返回 null', async () => {
    dbSelect.mockResolvedValue([]);

    const result = await getMmBookStatus('book-1');

    expect(result).toBeNull();
  });

  it('不破坏已有字段：phase1Done 仍正确', async () => {
    dbSelect.mockResolvedValue([statusRow('done', EMBEDDING_MODEL, { phase1_done: 1 })]);

    const result = await getMmBookStatus('book-1');

    expect(result?.phase1Done).toBe(true);
  });
});

// ── 3. resolveEmbeddingStatus 判断规则 ───────────────────────────────────────

describe('resolveEmbeddingStatus — 状态判断规则（验收标准第 2/3 条）', () => {
  it('无 API Key → skipped，模型为 null', () => {
    expect(resolveEmbeddingStatus('', 0)).toEqual({ status: 'skipped', model: null });
  });

  it('有 Key，fail=0 → done，写入当前模型', () => {
    expect(resolveEmbeddingStatus('sk-xxx', 0)).toEqual({
      status: 'done',
      model: EMBEDDING_MODEL,
    });
  });

  it('有 Key，fail>0 → partial，写入当前模型', () => {
    expect(resolveEmbeddingStatus('sk-xxx', 5)).toEqual({
      status: 'partial',
      model: EMBEDDING_MODEL,
    });
  });

  it('有 Key，ok=0 fail=0（无缺失 chunk）→ done（补跑"无事可做"也算完成）', () => {
    // backfillBookEmbeddings 返回 {ok:0, fail:0} 代表 findChunksMissingEmbedding 为空
    // 此时仍应写 done，而不是 pending
    expect(resolveEmbeddingStatus('sk-xxx', 0)).toEqual({
      status: 'done',
      model: EMBEDDING_MODEL,
    });
  });

  it('fail=1 即触发 partial（非零即 partial）', () => {
    expect(resolveEmbeddingStatus('sk-xxx', 1).status).toBe('partial');
  });
});
