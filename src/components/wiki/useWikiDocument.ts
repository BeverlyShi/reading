/**
 * useWikiDocument — 一页 wiki 文档的读-改-存-审（wiki 编辑器 · 批 3，预览栏可编辑）
 *
 * 「打开一页 wiki 并且能改它」这件事的全部状态都在这里：从磁盘读、拿正文草稿、停笔自动落盘、
 * 审查态与保存态互相让路。主栏（WikiPage）与预览栏（PeekColumn）各挂一份实例，两处体验因此
 * 一致；每份实例各自 flush（换页/失焦/卸载），多栏同时编辑互不干扰。
 *
 * 保存也没有按钮：停笔 800ms 落盘、再静置 6s 提交一次 git（见 useWikiAutoSave），
 * 换页面/失焦/卸载前 flush。调用方只报状态，不请用户点。
 *
 * 审查在这一层持有（不在版面层）：保存要把审查快照一并推进，两者必须在同一次渲染里一起变——
 * 否则中间会闪一帧「有未审查改动」，正文被切成批注视图，编辑器连同光标一起没了。
 * 审查只针对应用外面改的内容，用户自己写的从不进审查流（见 usePageReview）。
 * 待审查不锁页：正文照常可写，用户接着写并保存就等于全部保留（快照推到新全文）。
 *
 * 主题正文保存为 TipTap JSON，页头保留在 envelope.head；其他页的 frontmatter 与文末空白
 * 仍逐字节拼回 Markdown。文件可能被外部 agent 改写，所以窗口重新聚焦时重读一次，
 * 手上还有没落盘的改动时不重读；原生未知结构报错，避免被编辑器静默删减。
 * 应用自己在别处写盘（阅读器往摘录页追加一条、Claude 走 MCP 的 edit_page 改这一页）同样要重读，
 * 不然这一页接着编辑会把新内容盖掉。**手上有没落盘的改动时不静默覆盖**：挂出 externalChange
 * 让版面出提示条，并暂停自动保存，等用户选「载入磁盘版本」还是「保留我的改动」——
 * 谁后保存谁赢的撞写，第一次撞上就丢内容。
 * 研究笔记删掉之后（信封带 `noResearchNote`），挂载时读进来的旧正文不许再写回：写主题前看一眼盘上，
 * 盘上已经没有研究笔记、要写的这一版却没带标记，就不写，改拿盘上那份当基线。
 * 删除 / 新建研究笔记由应用整份改写文件，写完用 adoptSavedContent 把新全文直接顶成基线。
 *
 * 不管的两件事：wikiStore 的 dirty 是全局单值，多栏会互相覆盖，仍只由主栏管；
 * 源码模式也留在主栏（预览栏不给这个开关），切回所见即所得时调 rebuildEditor 重建编辑器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/react';
import i18n from '@/i18n';
import { setQuestionBookIds, setQuestionStatus, splitFrontmatter, type QuestionStatus } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown, validateTopicDoc } from '@/services/wiki/topicDocument';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { EMPTY_TOPIC_MATERIALS, validateTopicMaterials, type TopicMaterials } from '@/services/wiki/topicMaterials';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { isTopicRel, pageTitleOfRel } from '@/services/wiki/wikiLayout';
import { syncTopicIntroStatuses } from '@/services/topics/topicIntro';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { usePageSelect } from '@/hooks/data';
import { usePageReview, type PageReview } from './usePageReview';
import { discardWikiWrites, forceNextWikiWrite, resumeWikiWrites, useWikiAutoSave, type WikiSaveState } from './useWikiAutoSave';

/**
 * 把整份文件切成「页头 + 正文 + 文末空白」三段：编辑器只碰中间那段，
 * 另外两段保存时原样拼回。body 一定是 text 的后缀，所以 head 直接按长度切就够。
 */
export function splitEditable(text: string): { head: string; body: string; tail: string } {
  const native = parseNativeTopic(text);
  if (native) return { head: native.head, body: '', tail: '' };
  const { body } = splitFrontmatter(text);
  const head = text.slice(0, text.length - body.length);
  const tail = /\s*$/.exec(body)?.[0] ?? '';
  return { head, body: body.slice(0, body.length - tail.length), tail };
}

/** 那行保存状态：只报，不请用户动手（取值时才翻，切语言跟着换） */
export const SAVE_LABEL: Record<WikiSaveState, string> = {
  get saved() { return i18n.t('editor:common.saved'); },
  get pending() { return i18n.t('editor:common.unsaved'); },
  get saving() { return i18n.t('editor:common.saving'); },
  get error() { return i18n.t('editor:common.saveFailed'); },
};

export interface WikiDocument {
  /** 磁盘已知版（含页头） */
  content: string;
  /** 正文草稿（不含页头、不含文末空白） */
  draft: string;
  setDraft: (body: string) => void;
  /** 主题正文直接持有原生节点；非主题页面继续使用 draft。 */
  document: JSONContent | undefined;
  setDocument: (doc: JSONContent) => void;
  /**
   * 编辑器自治：交给 WikiEditor 的 onEdit。每键只记一笔「改了」，停笔 EDIT_SYNC_DELAY 后才现取全文
   * 同步进 document / draft（随后才序列化、并进索引、排自动保存）；flush / 换页 / 失焦 / 卸载时直接现取，
   * 停笔前最后几个字也不丢。打字期间页面只在第一键重渲一次（unsaved 翻成 true）。
   */
  onEdit: (read: () => JSONContent, markdown?: () => string) => void;
  /** 更新主题页的 book_ids 页头，不重建正文编辑器 */
  setBookIds: (bookIds: string[]) => void;
  /** 更新主题页页头的 status（工作区状态胶囊），同样不重建正文编辑器 */
  setStatus: (status: QuestionStatus) => void;
  materials: TopicMaterials;
  setMaterials: (materials: TopicMaterials) => void;
  /** 应用自己整份改写了这一页（删除 / 新建研究笔记）：新全文直接当基线，审查快照一并推过去 */
  adoptSavedContent: (text: string) => void;
  /** 当前页头 + 正文草稿 + 文末空白，供输出等动作先 flush 后取同一版本 */
  fullText: string;
  loading: boolean;
  error: string | null;
  /** 编辑器重建 key：换页面/换模式/外部改写都靠它，与 rel 拼着用 */
  editorKey: number;
  /** 从源码模式切回来这种时刻手动重建一次编辑器 */
  rebuildEditor: () => void;
  /**
   * 磁盘上这一页刚被外部改过（Claude 的 edit_page），而手上还有没保存的改动：
   * 两版不一致，自动保存暂停着，等用户选一边。没冲突时为 null（那种情况直接重载）。
   */
  externalChange: { at: number } | null;
  /** 载入磁盘版本：丢弃未保存的改动（欠着的那一笔自动保存一并作废） */
  loadExternalVersion: () => void;
  /** 保留我的改动：恢复自动保存，下一次落盘会覆盖磁盘上那一版 */
  keepLocalVersion: () => void;
  review: PageReview;
  saveState: WikiSaveState;
  flush: () => Promise<boolean>;
  unsaved: boolean;
  /** `[[` 补全菜单开关：开着这期间不落盘 */
  setSuggesting: (active: boolean) => void;
  pageType: WikiPageType | undefined;
}

/** 停笔同步时现取的那一版：全文 JSON 与 Markdown 各最多取一次（原生主题只要 JSON，Markdown 页只要 Markdown） */
interface EditRead {
  json: () => JSONContent;
  markdown: () => string;
}

function editRead(read: () => JSONContent, markdown?: () => string): EditRead {
  let json: JSONContent | undefined;
  let md: string | undefined;
  const getJson = () => (json ??= read());
  return { json: getJson, markdown: () => (md ??= markdown ? markdown() : docToMarkdown(getJson())) };
}

/** 草稿并进索引前的去抖：插入 / 删掉链接后地图几乎立刻跟上，又不至于每个键都去比一次签名 */
const DRAFT_INDEX_DELAY = 100;

/** 停笔多久把编辑器里的全文同步进 React 状态：连续打字期间页面不重渲、不序列化 */
export const EDIT_SYNC_DELAY = 250;

/** 编辑器里还没同步进状态的那一笔改动（带着当时的页面身份与拼全文的办法，换页后 flush 也拼得对） */
interface PendingEdit {
  identity: string;
  root: string | null;
  rel: string;
  read: () => JSONContent;
  /** 编辑器给的按块缓存的 Markdown 读法（docToMarkdownCached）；没给就按 read 的全文转 */
  markdown?: () => string;
  compose: (edit: EditRead) => string;
  baseline: string;
}

/**
 * 刚新建、内容已知的页面：调用方先把全文交到这里，打开时直接拿来用，不先读一遍磁盘
 * （新页面打开那一下不出「加载中」、正文区不跳）。留几秒就丢：之后照常读盘。
 */
const seededDocs = new Map<string, string>();
export function seedWikiDocument(root: string, rel: string, text: string): void {
  const key = `${root}\0${rel}`;
  seededDocs.set(key, text);
  setTimeout(() => { if (seededDocs.get(key) === text) seededDocs.delete(key); }, 5000);
}

export function useWikiDocument(rel: string): WikiDocument {
  const root = useWikiStore(s => s.root);
  const lastExternalWrite = useWikiStore(s => s.lastExternalWrite);
  // 只要这一页的类型：保存后摘要、修改时间变了不牵动编辑器所在的整页
  const pageType = usePageSelect(rel, page => page?.type);
  const updatePageSoon = useWikiIndexStore(s => s.updatePageSoon);
  const applyDraft = useWikiIndexStore(s => s.applyDraft);
  const isTopic = isTopicRel(rel);

  const [content, setContent] = useState('');
  const [draft, setDraft] = useState('');
  const [document, setDocument] = useState<JSONContent>();
  // 主题资料关联只改页头；暂存的新页头让正文编辑器保持同一实例与选区
  const [headOverride, setHeadOverride] = useState<string | null>(null);
  const [materialsOverride, setMaterialsOverride] = useState<TopicMaterials | null>(null);
  // 导入回调可能早于首次 readFile 完成；先记住关联，读取成功后再套到那一版页头。
  const [pendingBookIds, setPendingBookIds] = useState<string[] | null>(null);
  // 编辑器只在挂载时吃一次正文，换页面/换模式/外部改写都靠这个 key 重建
  const [editorKey, setEditorKey] = useState(0);
  const identity = `${root}\0${rel}`;
  const [loading, setLoading] = useState(() => !seededDocs.has(identity));
  const [loadedIdentity, setLoadedIdentity] = useState('');
  const identityRef = useRef(identity);
  identityRef.current = identity;
  /** `[[` 补全菜单开着：这期间不落盘 */
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocusReadAt = useRef(0);
  /** 外部写盘重读时拿它比对，免得把 content 放进依赖里来回触发读盘 */
  const contentRef = useRef(content);
  contentRef.current = content;
  const lastExternalWriteRef = useRef(lastExternalWrite);
  lastExternalWriteRef.current = lastExternalWrite;
  const rootRef = useRef(root);
  rootRef.current = root;
  const relRef = useRef(rel);
  relRef.current = rel;
  /** 编辑器自治：还没同步进状态的改动、同步闹钟、「打字中」标记（只在一阵打字的头尾各翻一次） */
  const pendingEdit = useRef<PendingEdit | null>(null);
  const editSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editing, setEditingState] = useState(false);
  const editingRef = useRef(false);
  const setEditing = useCallback((next: boolean) => {
    if (editingRef.current === next) return;
    editingRef.current = next;
    setEditingState(next);
  }, []);
  /** 磁盘被外部改了、手上又有没保存的改动：等用户选一边，这期间不自动保存 */
  const [externalChange, setExternalChange] = useState<{ at: number } | null>(null);
  /** 用户已经选过的那一次外部写盘（按时间戳认）：选完不能再被同一次写盘重新挂出来 */
  const resolvedExternalAt = useRef(0);

  // 正文那段（body）由 draft 持有，这里只要页头与文末空白，保存时原样拼回
  const { head: originalHead, tail } = useMemo(() => splitEditable(content), [content]);
  const head = headOverride ?? originalHead;
  const native = useMemo(() => isTopic ? migrateTopicMarkdown(content) : null, [content, isTopic]);
  const materials = materialsOverride ?? native?.materials ?? EMPTY_TOPIC_MATERIALS;
  // 主题保存 JSON，Markdown 页仍原样拼回；索引/导出投影不参与这里的保存。
  const composed = useMemo(() => native && document
    ? serializeNativeTopic({ ...native, ...(materialsOverride ? { materials: materialsOverride } : {}), head, doc: document })
    : head + draft.replace(/\s+$/, '') + tail, [native, document, head, draft, tail, materialsOverride]);
  const unsaved = loadedIdentity === identity && !loading && !error && (composed !== content || editing);

  // 拿编辑器现取的全文拼整份文件 / 写回状态：每次渲染换成最新的页头、资料、页尾
  const composeEdit = (edit: EditRead) => native && document
    ? serializeNativeTopic({ ...native, ...(materialsOverride ? { materials: materialsOverride } : {}), head, doc: edit.json() })
    : head + edit.markdown().replace(/\s+$/, '') + tail;
  const composeEditRef = useRef(composeEdit);
  composeEditRef.current = composeEdit;
  const applyEdit = (edit: EditRead) => {
    if (native && document) setDocument(edit.json());
    else setDraft(edit.markdown());
  };
  const applyEditRef = useRef(applyEdit);
  applyEditRef.current = applyEdit;

  /** 把编辑器里欠着的改动取出来：还停在这一页就写回状态；返回整份全文，供 flush 直接落盘 */
  const takeEdit = useCallback(() => {
    if (editSyncTimer.current) { clearTimeout(editSyncTimer.current); editSyncTimer.current = null; }
    const pending = pendingEdit.current;
    if (!pending) return null;
    pendingEdit.current = null;
    setEditing(false);
    const edit = editRead(pending.read, pending.markdown);
    const current = identityRef.current === pending.identity;
    const text = (current ? composeEditRef.current : pending.compose)(edit);
    if (current) applyEditRef.current(edit);
    return { root: pending.root, rel: pending.rel, text, baseline: current ? contentRef.current : pending.baseline };
  }, [setEditing]);

  const dropEdit = useCallback(() => {
    if (editSyncTimer.current) { clearTimeout(editSyncTimer.current); editSyncTimer.current = null; }
    pendingEdit.current = null;
    setEditing(false);
  }, [setEditing]);

  const onEdit = useCallback((read: () => JSONContent, markdown?: () => string) => {
    const pending = pendingEdit.current;
    if (pending && pending.identity === identityRef.current) {
      pending.read = read;
      pending.markdown = markdown;
    } else {
      pendingEdit.current = {
        identity: identityRef.current,
        root: rootRef.current,
        rel: relRef.current,
        read,
        markdown,
        compose: composeEditRef.current,
        baseline: contentRef.current,
      };
    }
    setEditing(true);
    if (editSyncTimer.current) clearTimeout(editSyncTimer.current);
    editSyncTimer.current = setTimeout(() => { takeEdit(); }, EDIT_SYNC_DELAY);
  }, [setEditing, takeEdit]);

  useEffect(() => () => {
    if (editSyncTimer.current) clearTimeout(editSyncTimer.current);
  }, []);

  /** 撤销一条 AI 改动会改写磁盘文件，新全文直接顶上来，省一次回读 */
  const applyExternalContent = useCallback((next: string) => {
    const nextDocument = isTopic ? migrateTopicMarkdown(next).doc : undefined;
    if (nextDocument) validateTopicDoc(nextDocument);
    // 编辑器要整只重建：手上欠着、还没同步的那一笔随旧编辑器作废
    dropEdit();
    setContent(next);
    setHeadOverride(null);
    setMaterialsOverride(null);
    setDraft(isTopic ? '' : splitEditable(next).body);
    setDocument(nextDocument);
    setEditorKey(k => k + 1);
  }, [isTopic, dropEdit]);

  const review = usePageReview(rel, content, pageType, applyExternalContent);

  const adoptSavedContent = useCallback((next: string) => {
    applyExternalContent(next);
    review.noteUserSave(next);
  }, [applyExternalContent, review]);

  /** 研究笔记已删时旧正文不写回：盘上带标记、这一版不带，就不写并换成盘上那份。读不到或读坏照旧写（报错交给写盘） */
  const guardTopicWrite = useCallback(async (job: { root: string; rel: string; text: string }) => {
    if (!isTopicRel(job.rel)) return true;
    let disk: string;
    try {
      if (parseNativeTopic(job.text)?.noResearchNote) return true;
      disk = await readFile(job.root, job.rel);
      if (!parseNativeTopic(disk)?.noResearchNote) return true;
    } catch {
      return true;
    }
    try {
      if (identityRef.current === `${job.root}\0${job.rel}`) applyExternalContent(disk);
    } catch {
      // 换基线失败也不写：盘上那份才是准的，下次聚焦重读
    }
    return false;
  }, [applyExternalContent]);

  const { state: saveState, flush } = useWikiAutoSave({
    root,
    rel,
    text: composed,
    baseline: content,
    enabled: loadedIdentity === identity && !loading && !error,
    // 补全菜单开着、或撞上外部写盘等用户选边时先别落盘（内容仍记着，flush 不会丢）
    paused: suggesting || externalChange !== null,
    guard: guardTopicWrite,
    // flush（换页 / 失焦 / 卸载 / 离开前）先把编辑器里还没同步的最后几个字现取出来
    pull: takeEdit,
    onSaved: useCallback((text: string) => {
      // 基线跟上，dirty 归零；同时把审查快照推到这一版——自己写的不该变成待审查条目
      setContent(text);
      const savedHead = splitEditable(text).head;
      setHeadOverride(current => current === savedHead ? null : current);
      const savedMaterials = parseNativeTopic(text)?.materials;
      setMaterialsOverride(current => JSON.stringify(current) === JSON.stringify(savedMaterials) ? null : current);
      // 自动迁移可能先于审阅行读完；格式转换不能顺手接受尚未审阅的外部正文。
      const migrationOnly = isTopic && !parseNativeTopic(content)
        && serializeNativeTopic(migrateTopicMarkdown(content)) === text;
      // 待审查时用户接着写并保存 = 全部保留
      if (!migrationOnly) review.noteUserSave(text);
      // 正文里新写的 `[[链接]]` 得让全库索引看见，关系图才跟得上；攒一下只重读这一页，不为每次落盘扫全库
      updatePageSoon(rel);
    }, [review, updatePageSoon, rel, isTopic, content]),
  });

  // 还没落盘的全文先并进索引：链接一变地图就跟上，不等自动保存与落盘后的单页重读。
  // `[[` 补全菜单开着时链接还没写完，不算
  useEffect(() => {
    if (loadedIdentity !== identity || loading || error || suggesting) return;
    const timer = setTimeout(() => applyDraft(rel, composed), DRAFT_INDEX_DELAY);
    return () => clearTimeout(timer);
  }, [applyDraft, rel, composed, loadedIdentity, identity, loading, error, suggesting]);

  // 换文件（rel 变）= 整页重读。上一页欠着的落盘由 useWikiAutoSave 的 flush 负责
  useEffect(() => {
    let alive = true;
    if (!root) { setLoading(false); setError(i18n.t('editor:common.noWikiRoot')); return; }
    setError(null);
    setPendingBookIds(null);
    setExternalChange(null);
    const seeded = seededDocs.get(identity);
    if (seeded !== undefined) {
      applyExternalContent(seeded);
      setLoadedIdentity(identity);
      setLoading(false);
      return;
    }
    setLoading(true);
    readFile(root, rel)
      .then(text => {
        if (!alive) return;
        applyExternalContent(text);
        setLoadedIdentity(identity);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : i18n.t('editor:common.readFailed'));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [root, rel, identity, applyExternalContent]);

  // 窗口重新聚焦时重读磁盘（2 秒内不重复读）：外部 agent 刚改完的内容切回来就能看见。
  // 手上还有没落盘的改动就不读——屏幕上那一版永远优先。内容真变了才重建编辑器，
  // 否则光标会无缘无故被打回开头。
  useEffect(() => {
    if (!root || unsaved || saveState !== 'saved') return;
    let alive = true;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusReadAt.current < 2000) return;
      lastFocusReadAt.current = now;
      readFile(root, rel)
        .then(text => {
          if (!alive) return;
          if (text !== content) applyExternalContent(text);
          setError(null);
        })
        .catch((e: unknown) => {
          if (alive && isTopic) setError(e instanceof Error ? e.message : i18n.t('editor:common.topicReadFailed'));
        });
    };
    window.addEventListener('focus', onFocus);
    return () => { alive = false; window.removeEventListener('focus', onFocus); };
  }, [root, rel, unsaved, saveState, content, applyExternalContent, isTopic]);

  // 应用自己在别处改写了这一页（阅读器追加摘录、Claude 的 edit_page）：不等切窗口，就地重读一次。
  // 手上有没落盘的改动就不覆盖，改为挂出提示条并暂停自动保存，由用户选一边（撞写防护）。
  useEffect(() => {
    if (!root || !lastExternalWrite || lastExternalWrite.rel !== rel) return;
    // 这一次用户已经选过了（保留自己的改动 / 载入磁盘版本）：不再挂第二回
    if (lastExternalWrite.at === resolvedExternalAt.current) return;
    if (unsaved || saveState !== 'saved') {
      setExternalChange({ at: lastExternalWrite.at });
      return;
    }
    let alive = true;
    readFile(root, rel)
      .then(text => { if (alive && text !== contentRef.current) applyExternalContent(text); })
      .catch(() => { /* 读不到就等下一次聚焦重读兜底 */ });
    return () => { alive = false; };
  }, [root, rel, lastExternalWrite, unsaved, saveState, applyExternalContent]);

  /** 载入磁盘版本：欠着的那一笔自动保存先作废，否则它转头又把用户那一版写回去 */
  const loadExternalVersion = useCallback(() => {
    if (!root) return;
    resolvedExternalAt.current = lastExternalWriteRef.current?.at ?? 0;
    void (async () => {
      try {
        await discardWikiWrites(root, rel);
        resumeWikiWrites(root, rel);
        applyExternalContent(await readFile(root, rel));
        setExternalChange(null);
      } catch {
        // 读不到就把提示条留着：磁盘上那一版还没拿到，不能假装已经换过来了
      }
    })();
  }, [root, rel, applyExternalContent]);

  /** 保留我的改动：恢复自动保存，下一次落盘就把磁盘上那一版覆盖掉（明知覆盖，不再比指纹） */
  const keepLocalVersion = useCallback(() => {
    resolvedExternalAt.current = lastExternalWriteRef.current?.at ?? 0;
    if (root) forceNextWikiWrite(root, rel);
    setExternalChange(null);
  }, [root, rel]);

  const rebuildEditor = useCallback(() => { setEditorKey(k => k + 1); }, []);
  const setMaterials = useCallback((next: TopicMaterials) => {
    if (!isTopic || loading || error || loadedIdentity !== identity) return;
    validateTopicMaterials(next);
    setMaterialsOverride(next);
  }, [isTopic, loading, error, loadedIdentity, identity]);
  const setBookIds = useCallback((bookIds: string[]) => {
    const ids = [...new Set(bookIds.map(id => id.trim()).filter(Boolean))];
    if (loading || error) {
      setPendingBookIds(ids);
      return;
    }
    const next = setQuestionBookIds(composed, ids);
    setHeadOverride(splitEditable(next).head);
  }, [composed, error, loading]);

  const setStatus = useCallback((status: QuestionStatus) => {
    if (!isTopic || loading || error) return;
    setHeadOverride(splitEditable(setQuestionStatus(composed, status)).head);
    // 「主题介绍.md」那一行的状态跟着改（页头由自动保存落盘）
    if (root) {
      void syncTopicIntroStatuses(root, [{ title: pageTitleOfRel(rel), status }])
        .catch(e => console.warn('[useWikiDocument] failed to sync topic intro status, skipped:', rel, e));
    }
  }, [composed, error, isTopic, loading, root, rel]);

  useEffect(() => {
    if (loading || error || pendingBookIds === null) return;
    const next = setQuestionBookIds(composed, pendingBookIds);
    setHeadOverride(splitEditable(next).head);
    setPendingBookIds(null);
  }, [composed, error, loading, pendingBookIds]);

  return {
    content,
    draft,
    setDraft,
    document,
    setDocument,
    onEdit,
    setBookIds,
    setStatus,
    materials,
    setMaterials,
    adoptSavedContent,
    fullText: composed,
    loading: loading || (!error && loadedIdentity !== identity),
    error,
    editorKey,
    rebuildEditor,
    externalChange,
    loadExternalVersion,
    keepLocalVersion,
    review,
    // 打字中（还没同步进状态）也算有改动没落盘
    saveState: editing && saveState === 'saved' ? 'pending' : saveState,
    flush,
    unsaved,
    setSuggesting,
    pageType,
  };
}
