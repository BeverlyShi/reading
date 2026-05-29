/**
 * 【临时·仅开发环境】BEV-41 语义检索验收页。
 * 用途：选一本已向量化的书 → 输入问题 → 看 top-k 段落 + 相似度，肉眼判断检索质量。
 * 验收完成后整文件删除，并撤掉 App.tsx 里的入口。
 */

import { useEffect, useState } from 'react';
import { getAllBooks } from '../services/bookService';
import { searchSimilarChunks, type SemanticSearchHit } from '../services/semanticSearchService';
import type { Book } from '../types/book';

export function DevSearchPage() {
  const [books, setBooks] = useState<Book[]>([]);
  const [bookId, setBookId] = useState('');
  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState(5);
  const [hits, setHits] = useState<SemanticSearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    getAllBooks().then((bs) => {
      setBooks(bs);
      if (bs.length > 0) setBookId(bs[0].id);
    });
  }, []);

  async function run() {
    if (!bookId || !query.trim()) return;
    setLoading(true);
    setError('');
    setSearched(false);
    try {
      const r = await searchSimilarChunks(bookId, query, topK);
      setHits(r);
      setSearched(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="h-full overflow-auto p-6 max-w-3xl mx-auto space-y-4">
      <h1 className="text-lg font-semibold">语义检索验收（临时）</h1>

      <div className="flex flex-col gap-3">
        <label className="text-sm">
          书籍
          <select
            className="ml-2 border rounded px-2 py-1 bg-background"
            value={bookId}
            onChange={(e) => setBookId(e.target.value)}
          >
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        </label>

        <div className="flex gap-2 items-center">
          <input
            className="flex-1 border rounded px-3 py-2 bg-background"
            placeholder="输入一个问题，例如：作者怎么看待拖延？"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && run()}
          />
          <label className="text-sm whitespace-nowrap">
            top-k
            <input
              type="number"
              min={1}
              max={20}
              className="ml-2 w-16 border rounded px-2 py-2 bg-background"
              value={topK}
              onChange={(e) => setTopK(Number(e.target.value) || 1)}
            />
          </label>
          <button
            className="px-4 py-2 rounded bg-primary text-primary-foreground disabled:opacity-50"
            disabled={loading || !bookId || !query.trim()}
            onClick={run}
          >
            {loading ? '检索中…' : '检索'}
          </button>
        </div>
      </div>

      {error && <div className="text-sm text-red-500 whitespace-pre-wrap">{error}</div>}

      {searched && hits.length === 0 && (
        <div className="text-sm text-muted-foreground">
          无结果。可能：该书尚未向量化、未配置 key，或确实没有相关段落。
        </div>
      )}

      <div className="space-y-3">
        {hits.map((h, i) => (
          <div key={h.chunk.id} className="border rounded p-3 space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>
                #{i + 1} · {h.chunk.id}
              </span>
              <span>score: {h.score.toFixed(4)}</span>
            </div>
            <div className="text-sm whitespace-pre-wrap">{h.chunk.text}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
