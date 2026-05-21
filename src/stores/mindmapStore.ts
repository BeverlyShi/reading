import { create } from 'zustand';
import * as svc from '@/services/mindmapService';
import {
  buildFirstGenPrompt, buildIncrementalPrompt, buildReorganizePrompt,
  callDeepSeek,
  parseFirstGenResponse, parseIncrementalResponse,
  mapFirstGenToNodes, mapIncrementalToNodes,
} from '@/services/mindmapAiService';
import { useTranslationStore } from './translationStore';
import { normalizeHref } from '@/utils/hrefUtils';
import {
  createMindmapTrace,
  mindmapDebug,
  mindmapError,
  mindmapWarn,
} from '@/utils/mindmapDebug';
import type { Book, TocItem } from '@/types/book';
import type { MindmapNode, MindmapMeta, NodeType } from '@/types/mindmap';

// ── Undo slot ──────────────────────────────────────────────────────────────

type UndoSlot =
  | { type: 'edit'; snapshot: MindmapNode }
  | { type: 'add'; id: string }
  | { type: 'delete-subtree'; snapshots: MindmapNode[] }
  | { type: 'lock'; id: string; wasLocked: boolean };

// ── Store interface ────────────────────────────────────────────────────────

interface MindmapStore {
  bookId: string | null;
  nodes: MindmapNode[];
  meta: MindmapMeta | null;
  panelOpen: boolean;
  isAiRunning: boolean;
  lastAiAt: number;
  generationProgress: string | null;
  syncStatus: 'idle' | 'running' | 'error';
  syncErrorMsg: string | null;
  pendingRootSuggestion: string | null;
  undoSlot: UndoSlot | null;

  loadMindmap: (bookId: string) => Promise<void>;
  togglePanel: () => void;

  startFirstGeneration: (
    book: Book,
    chapters: TocItem[],
    extractText: (chapterHref: string) => Promise<string>,
  ) => Promise<void>;

  triggerIncrementalUpdate: (
    book: Book,
    batch: {
      text: string;
      chapterHref: string;
      chapterTitle: string;
      cfiStart: string | null;
      cfiEnd: string | null;
      pageCount?: number;
    },
  ) => Promise<boolean>;

  processPendingBatches: (book: Book) => Promise<void>;

  triggerReorganize: (
    book: Book,
    allText: string,
  ) => Promise<void>;

  userEditNode: (id: string, label: string) => Promise<void>;
  userAddNode: (parentId: string, label: string, type: NodeType) => Promise<MindmapNode>;
  userDeleteNode: (id: string) => Promise<void>;
  toggleNodeLock: (id: string) => Promise<void>;
  undoLastOperation: () => Promise<void>;

  acceptRootSuggestion: () => Promise<void>;
  dismissRootSuggestion: () => void;

  setUpdateIntervalPages: (pages: number) => Promise<void>;
}

// ── Constants ──────────────────────────────────────────────────────────────

const MAX_RETRY = 3;
const AI_COOLDOWN_MS = 15_000;

// ── Store ──────────────────────────────────────────────────────────────────

export const useMindmapStore = create<MindmapStore>((set, get) => ({
  bookId: null,
  nodes: [],
  meta: null,
  panelOpen: false,
  isAiRunning: false,
  lastAiAt: 0,
  generationProgress: null,
  syncStatus: 'idle',
  syncErrorMsg: null,
  pendingRootSuggestion: null,
  undoSlot: null,

  // ── Panel ────────────────────────────────────────────────────────────────

  togglePanel: () => set(s => ({ panelOpen: !s.panelOpen })),

  // ── Load ─────────────────────────────────────────────────────────────────

  loadMindmap: async (bookId) => {
    const traceId = createMindmapTrace('load');
    mindmapDebug(traceId, 'loadMindmap:start', { bookId });
    set({
      bookId,
      nodes: [], meta: null,
      isAiRunning: false,
      syncStatus: 'idle', syncErrorMsg: null,
      pendingRootSuggestion: null, undoSlot: null,
      generationProgress: null,
    });

    try {
      const [nodes, meta] = await Promise.all([svc.getNodes(bookId), svc.getMeta(bookId)]);
      mindmapDebug(traceId, 'loadMindmap:dbLoaded', {
        nodeCount: nodes.length,
        meta,
      });
      set({ nodes, meta });

      const pending = await svc.getPendingBatches(bookId);
      const retryable = pending.filter(b => b.retryCount < MAX_RETRY);
      const exhausted  = pending.filter(b => b.retryCount >= MAX_RETRY);
      mindmapDebug(traceId, 'loadMindmap:pendingBatches', {
        pendingCount: pending.length,
        retryableCount: retryable.length,
        exhaustedCount: exhausted.length,
      });

      if (exhausted.length > 0) {
        set({
          syncStatus: 'error',
          syncErrorMsg: `${exhausted.length} 个批次已超过最大重试次数，请手动同步`,
        });
      } else if (retryable.length > 0) {
        set({
          syncStatus: 'error',
          syncErrorMsg: `有 ${retryable.length} 个批次待重试，打开脑图面板后点击同步`,
        });
      }
    } catch (err) {
      mindmapError(traceId, 'loadMindmap:error', err, { bookId });
      set({ syncStatus: 'error', syncErrorMsg: String(err) });
    }
  },

  // ── Process pending batches (Phase 2 hollow-promise fix) ─────────────────

  processPendingBatches: async (book) => {
    const traceId = createMindmapTrace('pending');
    const { isAiRunning, bookId } = get();
    mindmapDebug(traceId, 'processPendingBatches:start', {
      bookId: book.id,
      storeBookId: bookId,
      isAiRunning,
    });
    if (isAiRunning || bookId !== book.id) {
      mindmapWarn(traceId, 'processPendingBatches:skipped', { isAiRunning, bookId });
      return;
    }

    const apiKey = useTranslationStore.getState().apiKey;
    if (!apiKey) {
      mindmapWarn(traceId, 'processPendingBatches:missingApiKey');
      set({ syncStatus: 'error', syncErrorMsg: '请先在设置中配置 API Key' });
      return;
    }

    const pending = await svc.getPendingBatches(book.id);
    const retryable = pending.filter(b => b.retryCount < MAX_RETRY);
    mindmapDebug(traceId, 'processPendingBatches:loaded', {
      pendingCount: pending.length,
      retryableCount: retryable.length,
    });
    if (retryable.length === 0) return;

    set({ isAiRunning: true, syncStatus: 'running' });

    // #14: use normalizeHref for title lookup
    const findTitle = (items: TocItem[], href: string): string => {
      for (const item of items) {
        if (normalizeHref(item.href) === normalizeHref(href)) return item.label;
        const sub = findTitle(item.subitems, href);
        if (sub) return sub;
      }
      return href;
    };

    try {
      for (const batch of retryable) {
        if (get().bookId !== book.id) break;

        await svc.updateBatchStatus(batch.id, 'processing');

        const chapterTitle = findTitle(book.toc ?? [], batch.chapterHref);

        try {
          const currentNodes = get().nodes;
          let newNodes: MindmapNode[];
          let rootSuggestion: string | null = null;
          let generatedBookType: MindmapMeta['bookType'] | undefined;

          if (currentNodes.length === 0) {
            // No root yet — use first-gen flow to bootstrap
            const prompt = buildFirstGenPrompt(book, chapterTitle, batch.textContent, traceId);
            const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
            const result = parseFirstGenResponse(raw);
            if (get().bookId !== book.id) break;
            const { allNodes, rootNode } = mapFirstGenToNodes(
              result, book.id, batch.chapterHref, batch.cfiStart, traceId,
            );
            newNodes = allNodes;
            rootSuggestion = rootNode.label;
            generatedBookType = result.book_type;
          } else {
            const prompt = buildIncrementalPrompt(
              book, chapterTitle, batch.chapterHref,
              currentNodes, batch.textContent, 0, traceId,
            );
            const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
            const result = parseIncrementalResponse(raw);
            if (get().bookId !== book.id) break;
            newNodes = mapIncrementalToNodes(
              result, book.id, batch.chapterHref, currentNodes, batch.cfiStart, traceId,
            );
            rootSuggestion = result.update_root;
          }

          const currentMeta = get().meta;
          // #6: normalize href for generatedChapters dedup
          const generatedChapters = currentMeta?.generatedChapters.some(
            h => normalizeHref(h) === normalizeHref(batch.chapterHref),
          )
            ? currentMeta.generatedChapters
            : [...(currentMeta?.generatedChapters ?? []), batch.chapterHref];

          await svc.writeBatchWithNodes(batch.id, newNodes, {
            bookId: book.id,
            bookType: generatedBookType,
            lastGeneratedAt: Date.now(),
            generatedChapters,
          });

          const [freshNodes, freshMeta] = await Promise.all([
            svc.getNodes(book.id),
            svc.getMeta(book.id),
          ]);
          mindmapDebug(traceId, 'processPendingBatches:dbReloaded', {
            batchId: batch.id,
            writtenNodes: newNodes.length,
            freshNodeCount: freshNodes.length,
            freshMeta,
          });
          set({ nodes: freshNodes, meta: freshMeta });

          if (rootSuggestion && currentNodes.length > 0) {
            set({ pendingRootSuggestion: rootSuggestion });
          }
        } catch (chErr) {
          mindmapError(traceId, 'processPendingBatches:batchFailed', chErr, {
            batchId: batch.id,
            chapterHref: batch.chapterHref,
          });
          await svc.updateBatchStatus(batch.id, 'failed', String(chErr)).catch(() => {});
        }
      }

      // #5: report any batches that are still failing (not just exhausted ones)
      const remaining = await svc.getPendingBatches(book.id);
      const exhausted  = remaining.filter(b => b.retryCount >= MAX_RETRY);
      const stillFailing = remaining.filter(b => b.retryCount < MAX_RETRY);
      if (exhausted.length > 0 || stillFailing.length > 0) {
        const parts: string[] = [];
        if (exhausted.length > 0) parts.push(`${exhausted.length} 个批次已超过最大重试次数`);
        if (stillFailing.length > 0) parts.push(`${stillFailing.length} 个批次待重试，请点击同步`);
        set({ syncStatus: 'error', syncErrorMsg: parts.join('；') });
      } else {
        set({ syncStatus: 'idle', syncErrorMsg: null, lastAiAt: Date.now() });
      }
    } catch (err) {
      mindmapError(traceId, 'processPendingBatches:error', err, { bookId: book.id });
      set({ syncStatus: 'error', syncErrorMsg: String(err) });
    } finally {
      set({ isAiRunning: false });
    }
  },

  // ── First generation ──────────────────────────────────────────────────────

  startFirstGeneration: async (book, chapters, extractText) => {
    const traceId = createMindmapTrace('first-gen');
    const { isAiRunning, bookId } = get();
    mindmapDebug(traceId, 'startFirstGeneration:start', {
      bookId: book.id,
      storeBookId: bookId,
      isAiRunning,
      chapters: chapters.length,
    });
    if (isAiRunning || bookId !== book.id) {
      mindmapWarn(traceId, 'startFirstGeneration:skipped', { isAiRunning, bookId });
      return;
    }

    const apiKey = useTranslationStore.getState().apiKey;
    if (!apiKey) {
      mindmapWarn(traceId, 'startFirstGeneration:missingApiKey');
      set({ syncStatus: 'error', syncErrorMsg: '请先在设置中配置 API Key' });
      return;
    }

    set({ isAiRunning: true, syncStatus: 'running' });

    const meta = get().meta;
    // #6: normalize so TOC hrefs and spine hrefs both match stored generatedChapters
    const normalizedDone = new Set((meta?.generatedChapters ?? []).map(normalizeHref));
    const todo = chapters.filter(ch => !normalizedDone.has(normalizeHref(ch.href)));
    const total = todo.length;

    try {
      for (let i = 0; i < todo.length; i++) {
        const ch = todo[i];
        if (get().bookId !== book.id) break;

        set({ generationProgress: `正在分析第 ${i + 1} / ${total} 章…` });

        const text = await extractText(ch.href);
        mindmapDebug(traceId, 'startFirstGeneration:chapterText', {
          index: i + 1,
          total,
          href: ch.href,
          title: ch.label,
          textLength: text.length,
        });
        if (!text.trim()) {
          mindmapWarn(traceId, 'startFirstGeneration:emptyChapterText', { href: ch.href });
          continue;
        }

        const batchId = crypto.randomUUID();
        await svc.createPendingBatch({
          id: batchId, bookId: book.id,
          chapterHref: ch.href, textContent: text,
          cfiStart: null, cfiEnd: null,
        });
        await svc.updateBatchStatus(batchId, 'processing');

        try {
          const currentNodes = get().nodes;
          let newNodes: MindmapNode[];
          let rootSuggestion: string | null = null;
          let generatedBookType: MindmapMeta['bookType'] | undefined;

          const isFirstChapter = currentNodes.length === 0;

          if (isFirstChapter) {
            const prompt = buildFirstGenPrompt(book, ch.label, text, traceId);
            const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
            const result = parseFirstGenResponse(raw);
            const { allNodes, rootNode } = mapFirstGenToNodes(result, book.id, ch.href, null, traceId);
            newNodes = allNodes;
            rootSuggestion = rootNode.label;
            generatedBookType = result.book_type;
          } else {
            const prompt = buildIncrementalPrompt(
              book, ch.label, ch.href, currentNodes, text, i + 1, traceId,
            );
            const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
            const result = parseIncrementalResponse(raw);
            newNodes = mapIncrementalToNodes(result, book.id, ch.href, currentNodes, null, traceId);
            rootSuggestion = result.update_root;
          }

          if (get().bookId !== book.id) break;

          const currentMeta = get().meta;
          const generatedChapters = currentMeta?.generatedChapters.some(
            h => normalizeHref(h) === normalizeHref(ch.href),
          )
            ? currentMeta.generatedChapters
            : [...(currentMeta?.generatedChapters ?? []), ch.href];

          await svc.writeBatchWithNodes(batchId, newNodes, {
            bookId: book.id,
            bookType: generatedBookType,
            lastGeneratedAt: Date.now(),
            generatedChapters,
          });

          const [freshNodes, freshMeta] = await Promise.all([
            svc.getNodes(book.id),
            svc.getMeta(book.id),
          ]);
          mindmapDebug(traceId, 'startFirstGeneration:dbReloaded', {
            batchId,
            writtenNodes: newNodes.length,
            freshNodeCount: freshNodes.length,
            freshMeta,
          });
          set({ nodes: freshNodes, meta: freshMeta });

          if (rootSuggestion && !isFirstChapter) {
            set({ pendingRootSuggestion: rootSuggestion });
          }
        } catch (chErr) {
          mindmapError(traceId, 'startFirstGeneration:chapterFailed', chErr, {
            href: ch.href,
            batchId,
          });
          await svc.updateBatchStatus(batchId, 'failed', String(chErr));
        }
      }

      set({ syncStatus: 'idle', syncErrorMsg: null, lastAiAt: Date.now(), generationProgress: null });
    } catch (err) {
      mindmapError(traceId, 'startFirstGeneration:error', err, { bookId: book.id });
      set({ syncStatus: 'error', syncErrorMsg: String(err), generationProgress: null });
    } finally {
      set({ isAiRunning: false });
    }
  },

  // ── Incremental update ────────────────────────────────────────────────────

  triggerIncrementalUpdate: async (book, batch) => {
    const traceId = createMindmapTrace('incremental');
    const { isAiRunning, lastAiAt, bookId } = get();
    mindmapDebug(traceId, 'triggerIncrementalUpdate:start', {
      bookId: book.id,
      storeBookId: bookId,
      isAiRunning,
      sinceLastAiMs: Date.now() - lastAiAt,
      chapterHref: batch.chapterHref,
      chapterTitle: batch.chapterTitle,
      textLength: batch.text.length,
      cfiStart: batch.cfiStart,
      cfiEnd: batch.cfiEnd,
    });
    if (isAiRunning || bookId !== book.id) {
      mindmapWarn(traceId, 'triggerIncrementalUpdate:skippedBusyOrBookMismatch', { isAiRunning, bookId });
      return false;
    }
    if (Date.now() - lastAiAt < AI_COOLDOWN_MS) {
      mindmapWarn(traceId, 'triggerIncrementalUpdate:skippedCooldown', {
        sinceLastAiMs: Date.now() - lastAiAt,
        cooldownMs: AI_COOLDOWN_MS,
      });
      return false;
    }

    const apiKey = useTranslationStore.getState().apiKey;
    if (!apiKey) {
      mindmapWarn(traceId, 'triggerIncrementalUpdate:missingApiKey');
      set({ syncStatus: 'error', syncErrorMsg: '请先在设置中配置 API Key' });
      return false;
    }

    set({ isAiRunning: true, syncStatus: 'running' });

    // #2: track whether batch was persisted — only signal true after DB write
    let batchQueued = false;
    const batchId = crypto.randomUUID();
    try {
      await svc.createPendingBatch({
        id: batchId, bookId: book.id,
        chapterHref: batch.chapterHref, textContent: batch.text,
        cfiStart: batch.cfiStart, cfiEnd: batch.cfiEnd,
      });

      await svc.updateBatchStatus(batchId, 'processing');

      const currentNodes = get().nodes;
      let newNodes: MindmapNode[];
      let rootSuggestion: string | null = null;
      let generatedBookType: MindmapMeta['bookType'] | undefined;

      if (currentNodes.length === 0) {
        // No root node yet — bootstrap with first-gen flow so mapFirstGenToNodes
        // creates the core_claim root that incremental updates can attach to.
        const prompt = buildFirstGenPrompt(book, batch.chapterTitle, batch.text, traceId);
        const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
        const result = parseFirstGenResponse(raw);

        if (get().bookId !== book.id) {
          await svc.updateBatchStatus(batchId, 'failed', '书籍已切换');
          return batchQueued;
        }

        const { allNodes, rootNode } = mapFirstGenToNodes(
          result, book.id, batch.chapterHref, batch.cfiStart, traceId,
        );
        newNodes = allNodes;
        rootSuggestion = rootNode.label;
        generatedBookType = result.book_type;
      } else {
        const prompt = buildIncrementalPrompt(
          book, batch.chapterTitle, batch.chapterHref,
          currentNodes, batch.text, batch.pageCount ?? 0, traceId,
        );
        const raw = await callDeepSeek(prompt, apiKey, 2000, traceId);
        const result = parseIncrementalResponse(raw);

        if (get().bookId !== book.id) {
          await svc.updateBatchStatus(batchId, 'failed', '书籍已切换');
          return batchQueued;
        }

        newNodes = mapIncrementalToNodes(
          result, book.id, batch.chapterHref, currentNodes, batch.cfiStart, traceId,
        );
        rootSuggestion = result.update_root;
      }

      const currentMeta = get().meta;
      // #6: normalize href comparison so TOC/spine/location hrefs all match
      const generatedChapters = currentMeta?.generatedChapters.some(
        h => normalizeHref(h) === normalizeHref(batch.chapterHref),
      )
        ? currentMeta.generatedChapters
        : [...(currentMeta?.generatedChapters ?? []), batch.chapterHref];

      await svc.writeBatchWithNodes(batchId, newNodes, {
        bookId: book.id,
        bookType: generatedBookType,
        lastGeneratedAt: Date.now(),
        generatedChapters,
      });

      const [freshNodes, freshMeta] = await Promise.all([
        svc.getNodes(book.id),
        svc.getMeta(book.id),
      ]);
      mindmapDebug(traceId, 'triggerIncrementalUpdate:dbReloaded', {
        batchId,
        writtenNodes: newNodes.length,
        freshNodeCount: freshNodes.length,
        freshMeta,
      });
      set({ nodes: freshNodes, meta: freshMeta });

      // Only surface a root-update suggestion when revising an existing tree.
      // On first-gen bootstrap (currentNodes was empty), the root node is already
      // in the tree — showing the banner would mislead the user into thinking the
      // root still needs confirmation.
      if (rootSuggestion && currentNodes.length > 0) {
        set({ pendingRootSuggestion: rootSuggestion });
      }

      batchQueued = true;
      set({ syncStatus: 'idle', syncErrorMsg: null, lastAiAt: Date.now() });
      return true;
    } catch (err) {
      mindmapError(traceId, 'triggerIncrementalUpdate:error', err, {
        batchId,
        chapterHref: batch.chapterHref,
      });
      await svc.updateBatchStatus(batchId, 'failed', String(err)).catch(() => {});
      set({ syncStatus: 'error', syncErrorMsg: String(err) });
      return false;
    } finally {
      set({ isAiRunning: false });
    }
  },

  // ── Reorganize ────────────────────────────────────────────────────────────

  triggerReorganize: async (book, allText) => {
    const traceId = createMindmapTrace('reorganize');
    const { isAiRunning, bookId } = get();
    mindmapDebug(traceId, 'triggerReorganize:start', {
      bookId: book.id,
      storeBookId: bookId,
      isAiRunning,
      allTextLength: allText.length,
    });
    if (isAiRunning || bookId !== book.id) return;

    const apiKey = useTranslationStore.getState().apiKey;
    if (!apiKey) {
      mindmapWarn(traceId, 'triggerReorganize:missingApiKey');
      set({ syncStatus: 'error', syncErrorMsg: '请先在设置中配置 API Key' });
      return;
    }

    set({ isAiRunning: true, syncStatus: 'running' });

    try {
      const currentNodes = get().nodes;
      const prompt = buildReorganizePrompt(book, allText, currentNodes, traceId);
      const raw = await callDeepSeek(prompt, apiKey, 3000, traceId);
      const result = parseFirstGenResponse(raw);

      if (get().bookId !== book.id) return;

      const { allNodes, rootNode } = mapFirstGenToNodes(result, book.id, '', null, traceId);

      // Locked-node protection is handled at the row level by the Rust command
      // (rewrite_mindmap_nodes soft-deletes only nodes WHERE is_locked = 0).
      // No frontend filtering needed — type-based filtering would incorrectly
      // discard all new nodes of a locked type (e.g., all arguments).
      await svc.rewriteAllNodes(book.id, allNodes, {
        bookId: book.id,
        lastGeneratedAt: Date.now(),
        bookType: result.book_type,
      });

      const [freshNodes, freshMeta] = await Promise.all([
        svc.getNodes(book.id),
        svc.getMeta(book.id),
      ]);
      set({
        nodes: freshNodes, meta: freshMeta,
        pendingRootSuggestion: rootNode.label,
        syncStatus: 'idle', syncErrorMsg: null, lastAiAt: Date.now(),
      });
    } catch (err) {
      mindmapError(traceId, 'triggerReorganize:error', err, { bookId: book.id });
      set({ syncStatus: 'error', syncErrorMsg: String(err) });
    } finally {
      set({ isAiRunning: false });
    }
  },

  // ── Node editing ──────────────────────────────────────────────────────────

  userEditNode: async (id, label) => {
    const node = get().nodes.find(n => n.id === id);
    if (!node) return;
    set({ undoSlot: { type: 'edit', snapshot: { ...node } } });
    const updated: MindmapNode = { ...node, label, nodeSource: 'user', updatedAt: Date.now() };
    await svc.upsertNode(updated);
    set(s => ({ nodes: s.nodes.map(n => n.id === id ? updated : n) }));
  },

  userAddNode: async (parentId, label, type) => {
    const { bookId, nodes } = get();
    if (!bookId) throw new Error('No book loaded');

    const siblings = nodes.filter(n => n.parentId === parentId);
    const maxSort = siblings.reduce((m, n) => Math.max(m, n.sortOrder), -1);
    const now = Date.now();
    const newNode: MindmapNode = {
      id: crypto.randomUUID(), bookId, parentId,
      label, detail: null, sourceQuote: null, cfiHint: null,
      nodeType: type, nodeSource: 'user',
      chapterRef: nodes.find(n => n.id === parentId)?.chapterRef ?? null,
      isLocked: false, isDeleted: false,
      sortOrder: maxSort + 1, positionX: null, positionY: null,
      createdAt: now, updatedAt: now,
    };

    await svc.upsertNode(newNode);
    set(s => ({
      nodes: [...s.nodes, newNode],
      undoSlot: { type: 'add', id: newNode.id },
    }));
    return newNode;
  },

  userDeleteNode: async (id) => {
    const allNodes = get().nodes;

    // DFS to collect the node and all descendants
    const snapshots: MindmapNode[] = [];
    const queue = [id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = allNodes.find(n => n.id === cur);
      if (!node) continue;
      snapshots.push({ ...node });
      allNodes.filter(n => n.parentId === cur).forEach(child => queue.push(child.id));
    }

    set({ undoSlot: { type: 'delete-subtree', snapshots } });

    for (const n of snapshots) {
      await svc.softDeleteNode(n.id);
    }
    const deletedIds = new Set(snapshots.map(n => n.id));
    set(s => ({ nodes: s.nodes.filter(n => !deletedIds.has(n.id)) }));
  },

  toggleNodeLock: async (id) => {
    const node = get().nodes.find(n => n.id === id);
    if (!node) return;
    set({ undoSlot: { type: 'lock', id, wasLocked: node.isLocked } });
    await svc.lockNode(id, !node.isLocked);
    set(s => ({
      nodes: s.nodes.map(n => n.id === id ? { ...n, isLocked: !n.isLocked } : n),
    }));
  },

  undoLastOperation: async () => {
    const { undoSlot } = get();
    if (!undoSlot) return;

    set({ undoSlot: null });

    if (undoSlot.type === 'edit') {
      await svc.upsertNode(undoSlot.snapshot);
      set(s => ({
        nodes: s.nodes.map(n => n.id === undoSlot.snapshot.id ? undoSlot.snapshot : n),
      }));
    } else if (undoSlot.type === 'add') {
      await svc.softDeleteNode(undoSlot.id);
      set(s => ({ nodes: s.nodes.filter(n => n.id !== undoSlot.id) }));
    } else if (undoSlot.type === 'delete-subtree') {
      for (const snap of undoSlot.snapshots) {
        await svc.upsertNode({ ...snap, isDeleted: false });
      }
      set(s => {
        const restoredIds = new Set(undoSlot.snapshots.map(n => n.id));
        const without = s.nodes.filter(n => !restoredIds.has(n.id));
        return { nodes: [...without, ...undoSlot.snapshots.map(n => ({ ...n, isDeleted: false }))] };
      });
    } else if (undoSlot.type === 'lock') {
      await svc.lockNode(undoSlot.id, undoSlot.wasLocked);
      set(s => ({
        nodes: s.nodes.map(n => n.id === undoSlot.id ? { ...n, isLocked: undoSlot.wasLocked } : n),
      }));
    }
  },

  // ── Root suggestion ───────────────────────────────────────────────────────

  acceptRootSuggestion: async () => {
    const { pendingRootSuggestion, nodes, bookId } = get();
    if (!pendingRootSuggestion || !bookId) return;

    const root = nodes.find(n => n.nodeType === 'core_claim');
    if (!root) { set({ pendingRootSuggestion: null }); return; }

    const updated = { ...root, label: pendingRootSuggestion, updatedAt: Date.now() };
    await svc.upsertNode(updated);
    set(s => ({
      nodes: s.nodes.map(n => n.id === root.id ? updated : n),
      pendingRootSuggestion: null,
    }));
  },

  dismissRootSuggestion: () => set({ pendingRootSuggestion: null }),

  // ── Update interval pages ──────────────────────────────────────────────────

  setUpdateIntervalPages: async (pages) => {
    const { bookId, meta } = get();
    if (!bookId) return;
    const newMeta: MindmapMeta = meta
      ? { ...meta, updateIntervalPages: pages }
      : { bookId, bookType: null, rootLocked: false, lastGeneratedAt: null, generatedChapters: [], updateIntervalPages: pages };
    await svc.upsertMeta(newMeta);
    set({ meta: newMeta });
  },
}));

if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as any).__mindmap = useMindmapStore;
}
