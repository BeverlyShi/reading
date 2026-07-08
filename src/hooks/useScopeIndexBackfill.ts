/**
 * useScopeIndexBackfill.ts
 * 主题工作台入口补索引 Hook
 *
 * 当用户进主题工作台时，成员书可能因导入时缺 key 而缺向量（BEV-301 EPUB 无头改造后）。
 * 本 hook 顺序补齐，避免并发压爆 embedding 代理。
 */

import { useEffect } from 'react';
import { ensureBooksIndexed } from '@/services/indexingService';
import type { Book } from '@/types/book';

export function useScopeIndexBackfill(books: Book[]): void {
  useEffect(() => {
    void ensureBooksIndexed(books);
    // 用书 id 列表生成稳定 key，避免无关重渲导致重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [books.map(b => b.id).join(',')]);
}
