/**
 * AgentLabPage/tools.ts — Agent Lab 的三件工具（OpenAI function 格式定义 + 真实执行）
 *
 * 只调用现成服务（semanticSearchService / webSearchService / webReadService），不改它们。
 * src_N 全局递增编号在此处（执行器闭包）分配，登记进证据表；agentLoop.ts 只消费
 * ToolExecResult，不关心编号从哪来。
 */

import { searchSimilarChunks } from '@/services/semanticSearchService';
import { webSearch } from '@/services/webSearchService';
import { readWebpage } from '@/services/webReadService';
import type { EvidenceEntry, ToolExecResult } from './agentLoop';

export const AGENT_LAB_TOOLS: object[] = [
  {
    type: 'function',
    function: {
      name: 'search_book',
      description: '在用户当前阅读的书内做语义检索，返回最相关的段落片段（含章节标题）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索问题或关键词' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: '联网搜索，获取实时信息或书外知识。结果附带发布时间（如有）与来源 URL。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          topic: { type: 'string', enum: ['general', 'news', 'finance'], description: '搜索领域，默认 general' },
          freshness: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: '时效性过滤' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: '抓取指定网页的全文内容（可能因过长被截断，截断会如实告知）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要抓取的网页 URL' },
        },
        required: ['url'],
      },
    },
  },
];

interface SearchBookArgs { query?: string }
interface SearchWebArgs { query?: string; topic?: 'general' | 'news' | 'finance'; freshness?: 'day' | 'week' | 'month' | 'year' }
interface FetchUrlArgs { url?: string }

/** 工具执行器：闭包持有 src_N 计数器与证据表，供页面在一次运行内跨多轮调用复用。 */
export function createToolExecutor(opts: { bookId: string }) {
  let counter = 0;
  const evidenceTable: EvidenceEntry[] = [];
  const nextId = () => `src_${(counter += 1)}`;

  async function searchBook(args: SearchBookArgs): Promise<ToolExecResult> {
    const query = args.query ?? '';
    if (!query.trim()) {
      return { toolMessageContent: '缺少 query 参数，无法检索。', evidence: [] };
    }
    const hits = await searchSimilarChunks(opts.bookId, query, 8);
    const entries: EvidenceEntry[] = hits.map(h => {
      const entry: EvidenceEntry = {
        id: nextId(),
        tool: 'search_book',
        locator: h.chapterTitle ?? h.chunk.id,
        text: h.chunk.text,
        meta: { chapterTitle: h.chapterTitle, chunkId: h.chunk.id, score: h.score },
      };
      evidenceTable.push(entry);
      return entry;
    });
    const toolMessageContent = entries.length === 0
      ? '未检索到相关书内片段。'
      : entries.map(e => `[${e.id}] 《${e.meta?.chapterTitle ?? '未知章节'}》\n${e.text}`).join('\n\n');
    return { toolMessageContent, evidence: entries };
  }

  async function searchWeb(args: SearchWebArgs): Promise<ToolExecResult> {
    const query = args.query ?? '';
    if (!query.trim()) {
      return { toolMessageContent: '缺少 query 参数，无法搜索。', evidence: [] };
    }
    const { results, unavailable } = await webSearch(query, { topic: args.topic, freshness: args.freshness });
    if (unavailable) {
      return { toolMessageContent: '联网搜索不可用（未配置搜索服务 key，或本次搜索无结果）。', evidence: [] };
    }
    const entries: EvidenceEntry[] = results.map(r => {
      const entry: EvidenceEntry = {
        id: nextId(),
        tool: 'search_web',
        locator: r.url,
        text: r.snippet,
        meta: { url: r.url, title: r.title, publishedAt: r.publishedAt },
      };
      evidenceTable.push(entry);
      return entry;
    });
    const toolMessageContent = entries.length === 0
      ? '无搜索结果。'
      : entries.map(e => {
          const publishedAt = e.meta?.publishedAt ? ` · 发布于 ${e.meta.publishedAt}` : '';
          return `[${e.id}] ${e.meta?.title ?? ''}（${e.meta?.url}）${publishedAt}\n${e.text}`;
        }).join('\n\n');
    return { toolMessageContent, evidence: entries };
  }

  async function fetchUrl(args: FetchUrlArgs): Promise<ToolExecResult> {
    const url = args.url ?? '';
    if (!url.trim()) {
      return { toolMessageContent: '缺少 url 参数，无法抓取。', evidence: [] };
    }
    const page = await readWebpage(url);
    if (!page) {
      return { toolMessageContent: `抓取失败：${url}`, evidence: [] };
    }
    const entry: EvidenceEntry = {
      id: nextId(),
      tool: 'fetch_url',
      locator: url,
      text: page.content,
      meta: { url, title: page.title, truncated: page.truncated },
    };
    evidenceTable.push(entry);
    const truncatedNote = page.truncated ? '（内容过长，已截断）' : '';
    const toolMessageContent = `[${entry.id}] ${page.title ?? url}${truncatedNote}\n${page.content}`;
    return { toolMessageContent, evidence: [entry] };
  }

  async function executeTool(name: string, argsJson: string): Promise<ToolExecResult> {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(argsJson);
    } catch {
      return { toolMessageContent: `工具参数不是合法 JSON：${argsJson}`, evidence: [] };
    }
    switch (name) {
      case 'search_book': return searchBook(args as SearchBookArgs);
      case 'search_web': return searchWeb(args as SearchWebArgs);
      case 'fetch_url': return fetchUrl(args as FetchUrlArgs);
      default: return { toolMessageContent: `未知工具：${name}`, evidence: [] };
    }
  }

  return { executeTool, get evidence() { return evidenceTable; } };
}
