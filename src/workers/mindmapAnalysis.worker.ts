/**
 * mindmapAnalysis.worker.ts
 * 阶段二 Web Worker：读取句子数据 → 分块 → 调用 DeepSeek → postMessage 回主线程
 *
 * 关键约束：
 * - 使用原生 fetch()，不使用 appFetch（Worker 无 window.__TAURI_INTERNALS__）
 * - 不直接写 SQLite（tauri-plugin-sql 的 IPC 桥接仅主线程可用）
 * - 所有写操作通过 postMessage 通知主线程执行
 * - 顺序处理各章节（不并发），避免 DeepSeek API rate limit
 */

import {
  buildChapterPromptV2,
  parseChapterResponseV2,
  callDeepSeekV2,
} from '../services/mindmapAiServiceV2';
import type {
  WorkerInMessage,
  WorkerOutMessage,
  ChapterPayload,
} from '../types/mindmap';

// ── 摘要链管理 ───────────────────────────────────────────────────────────────
const SUMMARY_WINDOW = 5;      // 最多保留最近 N 章摘要
const SUMMARY_MAX_CHARS = 600; // 每章摘要的最大字符数

interface SummaryEntry {
  title: string;
  summary: string;
}

function buildSummaryChain(entries: SummaryEntry[]): string {
  if (entries.length === 0) return '';
  return entries
    .map((e, i) => `第${i + 1}章《${e.title}》摘要：${e.summary}`)
    .join('\n\n');
}

// ── 根节点 ID 生成（整本书共享一个 root 节点）───────────────────────────────

function makeRootNodeId(bookId: string): string {
  return `root_${bookId}`;
}

// ── Worker 主逻辑 ─────────────────────────────────────────────────────────────

let aborted = false;

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === 'ABORT') {
    aborted = true;
    return;
  }

  if (msg.type !== 'START') return;

  aborted = false;
  const { bookId, bookTitle, bookAuthor, apiKey, chapters } = msg;
  const total = chapters.length;
  const rootNodeId = makeRootNodeId(bookId);

  // 先发送 root 节点（书名节点，由主线程创建）
  // 注：root 节点由 useBookImportPipeline 在阶段二开始时单独写入，这里不再发送

  const summaryChain: SummaryEntry[] = [];

  for (let i = 0; i < chapters.length; i++) {
    if (aborted) break;

    const chapter: ChapterPayload = chapters[i];
    const { href, title, sentences } = chapter;

    if (sentences.length === 0) {
      // 无句子的章节跳过，但仍更新进度
      const progressMsg: WorkerOutMessage = {
        type: 'CHAPTER_DONE',
        chapterHref: href,
        done: i + 1,
        total,
        nodes: [],
        nodeSentences: [],
      };
      self.postMessage(progressMsg);
      continue;
    }

    // 进度消息
    const progressMsg: WorkerOutMessage = {
      type: 'PROGRESS',
      message: `正在分析第 ${i + 1} / ${total} 章：${title}`,
    };
    self.postMessage(progressMsg);

    try {
      // 将句子列表转换为 chunk 格式（Worker 无法访问 paragraph_chunks，
      // 此处退化为单一 chunk，保持与新 buildChapterPromptV2 签名兼容）
      // 注意：此 Worker 已不再实际使用（Tauri 中 WKWebView 拦截 Worker 的外网 fetch），
      // 代码保留仅供非 Tauri 环境测试。
      const sentenceList = sentences.map((s, idx) => ({ index: idx, text: s.text }));
      const truncatedList = truncateSentenceList(sentenceList, 6000);

      // 将扁平句子列表包装成单一 chunk（降级模式）
      const legacyChunkId = `legacy_${href}`;
      const chunksForPrompt = [{
        chunkId: legacyChunkId,
        sentences: truncatedList.map((s) => ({ seqInChunk: s.index + 1, text: s.text })),
      }];

      const prompt = buildChapterPromptV2(
        bookTitle,
        bookAuthor,
        title,
        buildSummaryChain(summaryChain),
        chunksForPrompt,
      );

      const raw = await callDeepSeekV2(prompt, apiKey);
      if (!raw || aborted) continue;

      // 为句子附加虚拟 chunkId/seqInChunk（降级模式），使 parseChapterResponseV2 能建立查表
      const sentencesWithChunk = sentences.map((s, idx) => ({
        ...s,
        chunkId: legacyChunkId,
        seqInChunk: idx + 1,
      }));

      const { nodes, nodeSentences, summary } = parseChapterResponseV2(
        raw,
        sentencesWithChunk,
        bookId,
        href,
        rootNodeId,
      );

      // 维护摘要链（最近 N 章）
      summaryChain.push({
        title,
        summary: summary.slice(0, SUMMARY_MAX_CHARS),
      });
      if (summaryChain.length > SUMMARY_WINDOW) summaryChain.shift();

      // 通知主线程：写库 + 更新 store
      const doneMsg: WorkerOutMessage = {
        type: 'CHAPTER_DONE',
        chapterHref: href,
        done: i + 1,
        total,
        nodes,
        nodeSentences,
      };
      self.postMessage(doneMsg);

    } catch (err) {
      const errMsg: WorkerOutMessage = {
        type: 'ERROR',
        chapterHref: href,
        message: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(errMsg);
      // 单章失败不中断，继续下一章
    }

    // 章节间短暂延迟，避免 API 限流
    if (!aborted && i < chapters.length - 1) {
      await sleep(200);
    }
  }

  if (!aborted) {
    const allDoneMsg: WorkerOutMessage = { type: 'ALL_DONE' };
    self.postMessage(allDoneMsg);
  }
};

// ── 工具函数 ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 截断句子列表，使总字符数不超过 maxChars */
function truncateSentenceList(
  sentences: Array<{ index: number; text: string }>,
  maxChars: number,
): Array<{ index: number; text: string }> {
  let total = 0;
  const result: Array<{ index: number; text: string }> = [];
  for (const s of sentences) {
    if (total + s.text.length > maxChars) break;
    result.push(s);
    total += s.text.length;
  }
  return result;
}
