/**
 * 仅测试用：拿内存盘顶替知识库服务的 wiki 索引（pages.snapshot / topics.list / pages.refresh）。
 * 快照用 buildWikiIndex 按界面口径从内存盘现建，页对象补上服务侧字段的默认值。
 * 用法：__setApiForTests(fakeWikiApi('/wiki', () => files))；refresh 之后的变化靠 resync 推（emitResync）。
 */
import type { ApiClient, ChangeMessage, PageMeta } from '@reading/core/api';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';

export interface FakeWikiApi extends ApiClient {
  calls: Array<{ op: string; args: unknown }>;
  emitResync(): void;
}

export function fakeWikiApi(root: string, files: () => ReadonlyMap<string, string> | Record<string, string>): FakeWikiApi {
  const handlers = new Set<(m: ChangeMessage) => void>();
  const calls: Array<{ op: string; args: unknown }> = [];
  let seq = 0;
  const entries = () => {
    const f = files();
    return f instanceof Map ? [...f] : Object.entries(f);
  };
  const snapshot = async () => {
    const map = new Map(entries());
    const index = await buildWikiIndex({
      listTree: async () => [...map.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
      readFile: async rel => {
        const text = map.get(rel);
        if (text === undefined) throw new Error(`读取 ${rel} 失败`);
        return text;
      },
    });
    const pages = [...index.byRel.values()].map(page => ({
      hash: `h:${page.rel}`, version: 0, review: 'clean', editedBy: { user: false, ai: false },
      ...page, bookIds: page.bookIds ?? [], referenceBooks: page.referenceBooks ?? {}, noResearchNote: page.noResearchNote === true,
    }) as unknown as PageMeta);
    return {
      seq,
      pages,
      warnings: index.warnings,
      readFailures: index.readFailures,
      root,
      sources: [
        ...[...(index.sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, kind: 'ref' as const, bookId })),
        ...[...(index.sourceSnapshots ?? [])].map(([rel, bookId]) => ({ rel, kind: 'snapshot' as const, bookId })),
      ],
    };
  };
  const api = {
    calls,
    async call(op: string, args: unknown) {
      calls.push({ op, args });
      if (op === 'pages.snapshot') return snapshot();
      if (op === 'topics.list') return [];
      if (op === 'pages.refresh') return { seq };
      throw new Error(`fakeWikiApi: 没有桩 ${op}`);
    },
    onChange(handler: (m: ChangeMessage) => void) {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
    emitResync() {
      const msg: ChangeMessage = { type: 'resync', seq: ++seq, instance: 'fake-wiki', scope: 'wiki', reason: 'test', at: Date.now() };
      for (const h of handlers) h(msg);
    },
  };
  return api as unknown as FakeWikiApi;
}
