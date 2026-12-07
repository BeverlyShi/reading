/**
 * WikiEditor — wiki 正文的所见即所得编辑（wiki 编辑器 · 批 1，富渲染批 2a）
 *
 * 主题正文直接进出 TipTap JSON；其他 wiki 页仍由 markdownRoundtrip 转换 Markdown。
 * 编辑器只是磁盘文档的一个视图。版面与阅读态（WikiMarkdown）的 prose 保持一致。
 * 批 2a 起公式、容器块、`[[链接]]`、图片都按阅读态同款样式渲染（见 wikiEditorExtensions）；
 * 认不出的语法仍以源码块的样子待着，能改、能删、存回去一个字节不差（见往返测试）。
 * 批 2b 起输入 `[[` 弹页面补全（见 wikiLinkSuggestion），行首输入 `/` 弹块菜单（见 slashMenu）。
 * 批 3 起页面打开就是这个编辑器，所以不抢光标——点哪儿光标落哪儿，只想读的人不会被打扰。
 * 整块的东西各有自己的浮层：表格出行列抓手、选中行列格子才出工具条（TableControls），图片公式点选出删除条
 * （MediaBubbleMenu）；选中文字的气泡菜单只管字，三者不叠在一起。
 *
 * 段落引用在这里接两头：复制时给源段落补块 id 并往剪贴板多塞一份私有数据，跨页面粘贴一律落成
 * 正文 + 句尾角标（造节点的纯函数在 refClipboard）——复制的粒度不该决定粘出来的形状。
 * 手上没有原文时还有另一条路：`/` 菜单的「引用段落」与气泡菜单的
 * 「补出处」都弹同一只段落搜索器（CiteParagraphPicker），前者落引用块、后者只在句尾添角标。
 * 弹层归这里持有（局部 state），菜单项只发一声请求——不为一个弹层另起全局通道。
 */

import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import { Placeholder } from '@tiptap/extensions';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { isListBlock, newBlockId } from '@/services/wiki/blockIds';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { ReactSelectionShield } from './reactSelectionShield';
import { docToMarkdown, docToMarkdownCached } from '@/services/wiki/markdownRoundtrip';
import {
  REF_CLIPBOARD_MIME,
  REF_CLIPBOARD_ATTR,
  appendBookCitations,
  appendCitations,
  isBookRefPayload,
  readRefClipboard,
  encodeRefPayload,
  excerptBlock,
  pageTitleFromRel,
  type RefBlock,
} from '@/services/wiki/refClipboard';
import { citeIntoSession, flashElement } from '@/services/wiki/citeTo';
import { useCiteStore } from '@/stores/citeStore';
import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { bookIdFromTarget } from '@/services/wiki/bookReference';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { forgetPageMarkdown, wikiEditorExtensions } from './wikiEditorExtensions';
import { ReviewMarks, type ReviewMark } from './reviewMarks';
import { ReviewLive, setLiveReviewConfig } from './reviewLive';
import { LiveReviewBar, MARGIN_COL, MARGIN_GAP, MARGIN_OVERHANG, ReviewMargin, type LiveReviewProps } from './ReviewMargin';
import { useFitsWidth } from '@/hooks/useElementWidth';
import { cn } from '@/lib/utils';
import { createWikiLinkSuggestion } from './wikiLinkSuggestion';
import { inferTopicRel, type ReferenceLibrary } from './wikiLinkCandidates';
import { createSlashMenu, type SlashKind } from './slashMenu';
import { listTypeInputRules } from './listTypeInputRules';
import { ListKeys } from './listKeys';
import { EditorBubbleMenu, MediaBubbleMenu } from './EditorBubbleMenu';
import { TableControls } from './TableControls';
import { TableKeys } from './tableActions';
import { BlockCaret } from './blockCaret';
import { placeCaretFromGutter } from './gutterClick';
import { CiteSourceDialog } from './CiteSourceDialog';
import { ExternalLinkHint } from './ExternalLinkHint';
import { LinkImportSpinners } from './linkImportSpinners';
import { CiteMenu } from './CiteMenu';
import { ReadOnlySelectionBar } from './ReadOnlySelectionBar';
import { aiCompanionAvailable, askAiAbout } from '@/services/aiCompanion';
import { persistBlockIdsFromReadOnly, registerWikiEditor, type ReadOnlyStamp } from './citeSource';
import type { CiteSourceItem } from './wikiLinkCandidates';
import type { OpenBook, OpenPeek } from './peekContext';
import { WikiEditorProvider } from './wikiEditorContext';
import { useInitialEditorDoc } from './initialEditorDoc';
import { EditorRootFlags } from './editorRootFlags';
import { ViewportWindowExtension, viewportWindowOf } from './viewportWindow';
import { completeInitialLoad, isInitialDocLoaded, loadInitialDoc, PLACEHOLDER_DOC } from './loadInitialDoc';

/**
 * 书库 store 连着解析器与 pdfjs，静态引进来会让每个挂编辑器的地方都背上它（测试环境更是直接加载失败）。
 * 可编辑的编辑器挂载时异步取一次模块：App 启动时早已加载过，这里拿到的就是现成的那一份。
 */
let bookStoreModule: typeof import('@/stores/bookStore') | null = null;
function preloadBookStore(): void {
  if (bookStoreModule) return;
  import('@/stores/bookStore').then(module => { bookStoreModule = module; }).catch(() => {});
}

/** 定位到某一段时的高亮：只加在 DOM 上，1.5 秒后自己撤掉，不进文档 */
const LOCATE_HIGHLIGHT = ['bg-warning/20', 'rounded-xs', 'transition-colors'];

/** 能打块 id 的块：顶层或列表中的段落与标题 */
function isBlockIdType(name: string): boolean {
  return name === 'paragraph' || name === 'heading';
}

/** 选区覆盖到的段落/标题的位置，按文档顺序；只深入列表结构。 */
function citableBlockPositions(state: EditorState, from: number, to: number): number[] {
  const out: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (isBlockIdType(node.type.name) && node.content.size > 0) out.push(pos);
    return isListBlock(node.type.name);
  });
  return out;
}

/** 复制的内容里已经有出处角标（从输出页复制一段带出处的话） */
function hasCitation(fragment: Fragment): boolean {
  let found = false;
  fragment.descendants(node => {
    if (node.type.name === 'wikiLink' && node.attrs.blockId) found = true;
    return !found;
  });
  return found;
}

/** 这一段序列化回 markdown 的样子：只读页要拿它跟磁盘上的块对文字（标题的 `#` 那边没有） */
function blockRawText(node: PMNode): string {
  return docToMarkdown({ type: 'doc', content: [node.toJSON()] }).replace(/^[ \t]*#{1,6}[ \t]+/, '').trim();
}

/**
 * 给选区覆盖到的段落/标题补上块 id（改动随自动保存落进源页面，这是设计上接受的副作用），返回这些块的位置。
 * 只读打开的页面（素材栏点开的、右侧预览栏、审查态之外的只读渲染）同样要能被引用：只读只拦
 * 用户输入、不拦程序事务，照样 dispatch 打 id，再另走一条路把 id 送进磁盘（citeSource）。
 * 复制带出处与选区工具栏的「引用」共用它。
 */
function stampSelectionBlocks(view: EditorView, rel: string, root: string | null): number[] {
  const { from, to } = view.state.selection;
  const positions = citableBlockPositions(view.state, from, to);
  const tr = view.state.tr;
  const stamps: ReadOnlyStamp[] = [];
  for (const pos of positions) {
    const node = view.state.doc.nodeAt(pos);
    if (!node || node.attrs.blockId) continue;
    const blockId = newBlockId();
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId });
    stamps.push({ blockId, text: node.textContent, raw: blockRawText(node) });
  }
  // 属性改动不动块的大小，位置与选区都还在原处
  if (stamps.length > 0) view.dispatch(tr);
  // 只读编辑器没有自动保存，新打的 id 得另找一条路进磁盘；调用方不等它（失败也只是出处变灰）
  if (!view.editable && stamps.length > 0) {
    const failed = () => toast(i18n.t('editor:editor.citationWriteBackFailed'));
    if (root) void persistBlockIdsFromReadOnly(root, rel, stamps).then(ok => { if (!ok) failed(); }).catch(failed);
    else failed();
  }
  return positions;
}

/**
 * 复制：给选中的段落/标题补上块 id，再把「这几段各自的块 id」作为私有数据一起放上剪贴板。
 * html/纯文本与 ProseMirror 默认的一致。
 * 唯一不带出处的是待审查页（citable=false）：那里的正文块 id 写不进去，走浏览器默认复制。
 */
function handleRefCopy(
  view: EditorView,
  event: ClipboardEvent,
  rel: string,
  root: string | null,
  citable: boolean,
): boolean {
  if (!citable) return false;
  const data = event.clipboardData;
  const { empty } = view.state.selection;
  if (!data || empty) return false;
  const positions = stampSelectionBlocks(view, rel, root);
  if (positions.length === 0) return false;

  const slice = view.state.selection.content();
  const blocks: RefBlock[] = [];
  // 原始出处随内容走，不再叠一层
  if (!hasCitation(slice.content)) {
    for (const pos of positions) {
      const node = view.state.doc.nodeAt(pos);
      const blockId = node?.attrs.blockId;
      if (typeof blockId === 'string' && blockId) blocks.push({ blockId, text: node!.textContent });
    }
  }

  const { dom, text } = view.serializeForClipboard(slice);
  const payload = encodeRefPayload({ v: 1, rel, title: pageTitleFromRel(rel), blocks });
  dom.firstElementChild?.setAttribute(REF_CLIPBOARD_ATTR, payload);
  data.clearData();
  data.setData('text/html', dom.innerHTML);
  data.setData('text/plain', text);
  data.setData(REF_CLIPBOARD_MIME, payload);
  event.preventDefault();
  return true;
}

/**
 * 选区工具栏的「引用」：选中的那一段（原样，含格式）裹成引用块，出处 = 这一页 + 选区起点所在段的块 id
 * （没有就现打一个，同复制）。选区里没有能挂出处的段落（只选了表格、代码块）就返回 null。
 */
export function selectionCiteNode(view: EditorView, rel: string, root: string | null): JSONContent | null {
  if (view.state.selection.empty) return null;
  const positions = stampSelectionBlocks(view, rel, root);
  // 引用块底部「出自…」按盘上正文算第几段，有缓存：刚打的 id 得让它重读
  forgetPageMarkdown(rel);
  const first = positions.map(pos => view.state.doc.nodeAt(pos)).find(node => typeof node?.attrs.blockId === 'string' && node.attrs.blockId);
  if (!first) return null;
  const nodes = view.state.selection.content().content.toJSON() as JSONContent[];
  return excerptBlock(nodes, { v: 1, rel, title: pageTitleFromRel(rel), blocks: [{ blockId: first.attrs.blockId as string, text: first.textContent }] });
}

/**
 * 引用块落下之后把光标放到块**外面**：默认落点在块里，而引用块又常常是文末最后一个节点，
 * 光标留在里面就出不来，接着往下写只能改摘录。块后面没有能落光标的段落就补一个空的。
 */
function placeCursorAfterBlock(tr: Transaction): void {
  const $from = tr.selection.$from;
  if ($from.depth === 0) return;
  const after = $from.after(1);
  if (!tr.doc.resolve(after).nodeAfter?.isTextblock) {
    const paragraph = tr.doc.type.schema.nodes.paragraph;
    if (paragraph) tr.insert(after, paragraph.create());
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(after), 1));
}

/**
 * 引用块整块插入：两端都不许敞开（敞开会把块里第一段并进当前段落），插完光标落到块之后。
 * 粘贴与选取态的「引用」两条路都走这里（导出供测试钉住落点）。返回插进去的那一块的起点（落不下返回 null）。
 */
export function insertExcerpt(view: EditorView, node: JSONContent): number | null {
  const content = Fragment.fromJSON(view.state.schema, [node]);
  const tr = view.state.tr.replaceSelection(new Slice(content, 0, 0));
  const $end = tr.selection.$from;
  const start = $end.depth > 0 ? $end.before(1) : null;
  placeCursorAfterBlock(tr);
  view.dispatch(tr.scrollIntoView());
  return start;
}

/**
 * 粘贴：接管带出处的内容，否则走默认粘贴。两种来源——
 * 别的 wiki 页复制来的（段尾补页出处角标），以及阅读器里复制的原文（段尾补回原文的书角标）。
 * 待审查页也照常带：citable 只管复制端（那里的块 id 写不进去），粘进来的出处早就定了。
 */
function handleRefPaste(
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
  rel: string,
): boolean {
  const payload = readRefClipboard(event.clipboardData);
  if (!payload || payload.blocks.length === 0) return false;
  // 书出处没有 rel，不必跟当前页比：在哪一页粘都要带
  if (!isBookRefPayload(payload) && payload.rel === rel) return false;
  const nodes = (slice.content.toJSON() as JSONContent[] | null) ?? [];
  if (nodes.length === 0) return false;

  // 不论复制的是整段还是句内一小句，粘出来都是普通正文 + 句尾角标：
  // 引用框只在用户明确要一个摘录时才出现（斜杠菜单的「引用段落」）
  const cited = isBookRefPayload(payload) ? appendBookCitations(nodes, payload) : appendCitations(nodes, payload);
  const content = Fragment.fromJSON(view.state.schema, cited);
  view.dispatch(
    view.state.tr.replaceSelection(new Slice(content, slice.openStart, slice.openEnd)).scrollIntoView(),
  );
  toast(isBookRefPayload(payload) ? i18n.t('editor:editor.pastedWithBookCitation') : i18n.t('editor:editor.pastedWithCitation'), { duration: 1500 });
  return true;
}

/** 滚到带这个块 id 的段落并高亮一下；文档里还没有那一段就返回 false（等下一次重试） */
function scrollToBlock(editor: Editor, blockId: string): boolean {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (pos !== -1) return false;
    if (isBlockIdType(node.type.name) && node.attrs.blockId === blockId) pos = at;
    return isListBlock(node.type.name);
  });
  if (pos === -1) return false;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return false;
  // 大页面远处的块可能还没进排版窗口：先放进来再滚
  viewportWindowOf(dom)?.reveal(dom);
  // jsdom 没有 Element.scrollIntoView
  if (typeof dom.scrollIntoView === 'function') dom.scrollIntoView({ block: 'center', behavior: 'smooth' });
  dom.classList.add(...LOCATE_HIGHLIGHT);
  window.setTimeout(() => dom.classList.remove(...LOCATE_HIGHLIGHT), 1500);
  return true;
}

/** 外部能对编辑器做的事：地图的「引用到正文」要在光标处插一个 `[[页面]]` */
export interface WikiEditorHandle {
  insertWikiLink: (title: string, alias?: string) => void;
}

export interface WikiEditorProps {
  /** 初始正文（已剥掉 frontmatter）。换页面/换编辑模式时由 key 强制重建，不做受控同步 */
  body?: string;
  /** 每次改动回调一次最新正文 markdown，外壳拿它判断脏与保存 */
  onChange?: (markdown: string) => void;
  /** 主题原生文档直接进出 JSON，不经过 Markdown 往返。 */
  document?: JSONContent;
  onDocumentChange?: (doc: JSONContent) => void;
  /**
   * 编辑器自治：给了它，每次击键只报「改了」并递现取全文的读函数（JSON 一个、按块缓存的 Markdown 一个），不再每键 getJSON / 转 Markdown，
   * onChange / onDocumentChange 也不再被调用。文档真源留在编辑器实例里，什么时候取全文由调用方定
   * （useWikiDocument：停笔后同步一次，flush / 换页 / 卸载时现取）。
   */
  onEdit?: (read: () => JSONContent, markdown?: () => string) => void;
  readOnly?: boolean;
  /** 这一页的段落能不能被引用：待审查页的正文块 id 写不进磁盘，复制就不带出处（见 ReviewBody） */
  citable?: boolean;
  /** 下面四项喂给 NodeView：`[[链接]]` 判存在与跳转、图片按当前页目录解析相对路径 */
  names: WikiNameIndex;
  rel: string;
  fromType?: WikiPageType;
  onOpenPage: OpenPeek;
  onOpenBook?: OpenBook;
  /** `[[` 补全的书库与索引：不给就现取全局书库与全库索引（见下方 getLibrary），给了以它为准（主题页带草稿索引） */
  library?: ReferenceLibrary;
  /** 当前所在主题（主题工作区里由外壳给）：补全据此出「本主题」一组；不给或取不到就从当前页推 */
  getTopicRel?: () => string | undefined;
  /** `[[` 补全与 `/` 菜单开/关：外层据此暂缓自动保存 */
  onSuggestingChange?: (active: boolean) => void;
  /** 编辑的是 wiki 正文还是输出文档：影响 `/` 菜单给哪几项 */
  kind?: SlashKind;
  /** 从出处角标点「打开来源」过来：滚到这个块并高亮。seq 每次点都变，同一段点两次也要再滚一趟 */
  locate?: { blockId: string; seq: number };
  /** 定位完（或重试到底也没找着）回调一次：上层据此清掉锚点，编辑器重建时才不会又滚一遍 */
  onLocated?: () => void;
  /** 让外部往光标处插东西（地图的「引用到正文」）；不给就没人能动这只编辑器 */
  editorRef?: Ref<WikiEditorHandle>;
  /** 一次性意图：编辑器可写且挂好后把光标放到正文末尾（新建的页面直接打字）；平时不抢光标 */
  focusEnd?: boolean;
  /** 已经按 focusEnd 聚焦过：调用方据此擦掉意图 */
  onFocusedEnd?: () => void;
  /** 只是正文的一个片段（审查态逐块渲染）：不在页面开头，不处理开头的一级标题 */
  fragment?: boolean;
  /** 审查态正文里改过的块：新加 / 删掉 / 改写的字画成标记（只读块用，挂载时定死） */
  reviewMark?: ReviewMark;
  /**
   * 批注展开时的边看批注边编辑（第二步）：正文照常可写，改动标记画在正文里、批注卡放右边一列。
   * 不给 = 不在批注态（插件常驻，开合不重建编辑器）
   */
  liveReview?: LiveReviewProps;
}

/**
 * 初始文档只在挂载时定一次：body 会随着编辑回流（外壳拿它当草稿），不冻住就是每次按键白转一遍。
 * 页面名在页头当大标题：开头那行 `# ` 与页面名同名就去掉，免得显示两遍。只改装进编辑器的这一份，
 * 不触发保存——用户之后动了正文，处理过的样子才随自动保存写回去；不动就一个字节不碰盘。
 * 长正文交给后台线程解析（见 initialEditorDoc），编辑器同时先挂起来，解析好再装进去。
 */
export function WikiEditor(props: WikiEditorProps) {
  const { body = '', document, fragment = false, rel } = props;
  const initialDoc = useInitialEditorDoc({ document, body, pageTitle: fragment ? null : pageTitleFromRel(rel) });
  return <WikiEditorBody {...props} initialDoc={initialDoc} />;
}

function WikiEditorBody({ initialDoc, onChange, document, onDocumentChange, onEdit, readOnly = false, citable = true, names, rel, fromType, onOpenPage, onOpenBook, library, getTopicRel, onSuggestingChange, kind = 'wiki', locate, onLocated, editorRef, focusEnd = false, onFocusedEnd, fragment = false, reviewMark, liveReview }: WikiEditorProps & {
  /** 初始文档（见 useInitialEditorDoc）；null = 长正文还在后台解析，编辑器先挂着、不可写、不显示 */
  initialDoc: JSONContent | null;
}) {
  const context = useMemo(
    () => ({ names, rel, fromType, onOpenPage, onOpenBook, books: library?.books }),
    [names, rel, fromType, onOpenPage, onOpenBook, library?.books],
  );

  // 补全的候选页现取：编辑器挂载一次用到底，而索引会随后台重建刷新，
  // 定死在扩展里就会补全到过期的页面名
  const libraryRef = useRef(library);
  libraryRef.current = library;
  const topicGetterRef = useRef(getTopicRel);
  topicGetterRef.current = getTopicRel;
  const suggestingRef = useRef(onSuggestingChange);
  suggestingRef.current = onSuggestingChange;
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  // 同一个信号两处用：外层据此暂缓自动保存，选中文字的气泡菜单据此让位（两个弹层不叠一起）
  const [suggesting, setSuggesting] = useState(false);
  const notifySuggesting = (active: boolean) => {
    setSuggesting(active);
    suggestingRef.current?.(active);
  };
  // 补全不靠调用方传不传 library：没传就在弹出那一刻现取全局书库与全库索引，不订阅、不引起重渲染
  const getLibrary = (): ReferenceLibrary => libraryRef.current
    ?? { books: bookStoreModule?.useBookStore.getState().books ?? [], index: useWikiIndexStore.getState().index };
  const [suggestion] = useState(() => createWikiLinkSuggestion(
    getLibrary,
    notifySuggesting,
    () => relRef.current,
    () => topicGetterRef.current?.() ?? inferTopicRel(getLibrary().index, relRef.current),
  ));

  // 同样现取：kind 变了不该把编辑器连同文档一起重建
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const relRef = useRef(rel);
  relRef.current = rel;
  // 只读页复制时要把新打的块 id 写回源文件，得知道 wiki 根目录在哪
  const root = useWikiStore(s => s.root);
  const rootRef = useRef(root);
  rootRef.current = root;
  const citableRef = useRef(citable);
  citableRef.current = citable;
  // 斜杠「引用」的来源搜索弹窗；菜单项发得出请求全靠 instanceRef：它在编辑器建好之前就存在，
  // 菜单挂载时的闭包也拿得到最新实例
  const instanceRef = useRef<Editor | null>(null);
  const [picking, setPicking] = useState(false);
  /** 选区工具栏「引用」在没有选取态时展开的「引用到…」菜单：要落的那块 + 菜单的位置（相对正文那一栏） */
  const [citeMenu, setCiteMenu] = useState<{ node: JSONContent; top: number; left: number } | null>(null);

  const [slashMenu] = useState(() => createSlashMenu({
    getKind: () => kindRef.current,
    onActiveChange: notifySuggesting,
    onCite: () => setPicking(true),
  }));

  const editor = useEditor({
    extensions: [
      ...wikiEditorExtensions,
      suggestion,
      slashMenu,
      listTypeInputRules,
      ListKeys,
      TableKeys,
      BlockCaret,
      Placeholder.configure({ placeholder: i18n.t('editor:editor.placeholder') }),
      ...(reviewMark ? [ReviewMarks.configure({ mark: reviewMark })] : []),
      ...(fragment ? [] : [ReviewLive]),
      LinkImportSpinners,
      EditorRootFlags,
      ReactSelectionShield,
      // 大页面只让视野附近的块参与排版（审查态逐块渲染的片段用不着）
      ...(fragment ? [] : [ViewportWindowExtension]),
    ],
    // 先挂一篇空文档，挂好 NodeView 之后再一次装进正文（见 loadInitialDoc）：整篇 DOM 只建一遍
    content: PLACEHOLDER_DOC,
    // 正文还在后台解析时先锁着：这时只有占位空段落，谁也不能往里写（解析好装进去前开锁，见下方 loadInitialDoc）
    editable: !readOnly && initialDoc !== null,
    editorProps: {
      attributes: {
        // 版面与 WikiMarkdown 同源；outline-none 去掉 contenteditable 的聚焦框
        class: 'prose prose-sm prose-neutral wiki-lists wiki-headings max-w-none outline-none [&_ul]:ps-6 [&_ol]:ps-6 [&_li]:ps-0.5 [&_li>p]:my-0 [&_li>p+p]:mt-2 [&_li>ul]:my-1 [&_li>ol]:my-1',
      },
      handleDOMEvents: {
        copy: (view, event) => handleRefCopy(view, event, relRef.current, rootRef.current, citableRef.current),
      },
      handlePaste: (view, event, slice) => handleRefPaste(view, event, slice, relRef.current),
    },
    onUpdate: ({ editor: instance }) => {
      if (readOnly || !isInitialDocLoaded(instance)) return;
      // 大页面还在分帧装正文时用户就动了手：先把剩下的装完，之后读到的永远是整篇
      completeInitialLoad(instance);
      // 每键只递读函数：编辑器销毁后 state 仍在，卸载时 flush 照样取得到最后一版
      if (onEditRef.current) { onEditRef.current(() => instance.getJSON(), () => docToMarkdownCached(instance.state.doc)); return; }
      if (document) onDocumentChange?.(instance.getJSON());
      else onChange?.(docToMarkdownCached(instance.state.doc));
    },
  });
  instanceRef.current = editor;
  // EditorContent（子组件）在自己的 componentDidMount 里挂好 NodeView，子先于父，这里正好排在它之后
  useLayoutEffect(() => {
    if (!editor || !initialDoc) return;
    // 解析好之前编辑器是锁着的（见 useEditor 的 editable）：此刻只有一个空段落，开锁几乎不花样式重算
    if (!readOnly && !editor.isEditable) editor.setEditable(true, false);
    loadInitialDoc(editor, initialDoc);
  }, [editor, initialDoc, readOnly]);
  // 正文那一栏：表格浮层的定位容器，挂好了才量得出位置，所以用 state 不用 ref
  const [columnEl, setColumnEl] = useState<HTMLDivElement | null>(null);

  // 别处（输出页的「引用段落」）要给这一页的某一段现打块 id 时得先找到这只编辑器：
  // 直接写盘会被这里的自动保存原样冲掉（见 citeSource）
  useEffect(() => {
    if (!editor || readOnly) return;
    return registerWikiEditor(rel, editor);
  }, [editor, rel, readOnly]);

  useEffect(() => {
    if (!readOnly && !library) preloadBookStore();
  }, [readOnly, library]);

  /**
   * 来源挑好了：开一次引用会话（选取态）。来源在主题工作区的另一栏打开、亮光环，
   * 之后在那边划选点「引用」，引用块就插在这里的光标处（光标随每次插入挪到块后）。
   */
  const sessionRef = useRef<number | null>(null);
  const startCiteSession = (item: CiteSourceItem) => {
    setPicking(false);
    const instance = instanceRef.current;
    if (!instance) return;
    const targetTitle = resolveName(names, rel, fromType, rel)?.title ?? pageTitleFromRel(rel);
    useCiteStore.getState().start({
      targetRel: rel,
      targetTitle,
      sourceRel: item.rel,
      insert: node => {
        const current = instanceRef.current;
        if (!current || current.isDestroyed) return false;
        const start = insertExcerpt(current.view, node);
        if (start !== null) flashElement(current.view.nodeDOM(start) as Element | null);
        return true;
      },
    });
    sessionRef.current = useCiteStore.getState().session?.id ?? null;
  };
  // 发起会话的这只编辑器卸载了（标签关掉、换页）：会话跟着结束，别留一个插不进去的光环
  useEffect(() => () => {
    const { session, finish } = useCiteStore.getState();
    if (session && session.id === sessionRef.current) finish();
  }, []);

  /** 选区工具栏的「AI 伴读」：选中的这段连同这一页交给助手（出处 path 让它能读、能改这一页） */
  const askAiFromSelection = aiCompanionAvailable() ? () => {
    const instance = instanceRef.current;
    if (!instance) return;
    const { from, to } = instance.state.selection;
    const text = instance.state.doc.textBetween(from, to, '\n', ' ');
    const page = getLibrary().index.byRel.get(relRef.current);
    askAiAbout(text, { kind: 'page', title: page?.title ?? pageTitleFromRel(relRef.current), path: relRef.current });
  } : undefined;

  /** 选区工具栏的「引用」：选取态里直接插进正在写的那篇；否则在选区下方展开「引用到…」菜单 */
  const citeFromSelection = () => {
    const instance = instanceRef.current;
    if (!instance || !citableRef.current) return;
    const node = selectionCiteNode(instance.view, relRef.current, rootRef.current);
    if (!node) {
      toast(i18n.t('editor:editor.nothingToCite'));
      return;
    }
    if (citeIntoSession(node, relRef.current)) {
      // 选取态里插完就把选区收起：工具条跟着消失，接着划下一段
      instance.commands.setTextSelection(instance.state.selection.to);
      window.getSelection()?.removeAllRanges();
      return;
    }
    const column = columnEl?.getBoundingClientRect();
    const coords = instance.view.coordsAtPos(instance.state.selection.to);
    if (!column) return;
    setCiteMenu({ node, top: coords.bottom - column.top + 8, left: Math.max(0, Math.min(coords.left - column.left - 140, column.width - 280)) });
  };
  // 选区一变菜单就收起：它说的是刚才那一段
  useEffect(() => {
    if (!editor || !citeMenu) return;
    const close = () => setCiteMenu(null);
    editor.on('selectionUpdate', close);
    return () => { editor.off('selectionUpdate', close); };
  }, [editor, citeMenu]);

  // 插的是不带出处的普通链接：出处只由粘贴与「引用段落」产生（见 handleRefPaste / insertCite）
  useImperativeHandle(editorRef, () => ({
    insertWikiLink: (title: string, alias?: string) => {
      if (!editor) return;
      const { from } = editor.state.selection;
      const before = from > 0 ? editor.state.doc.textBetween(from - 1, from, '\n', ' ') : '';
      const content: JSONContent[] = [];
      // 紧挨着上一个字插会粘成一坨，补个空格
      if (before && !/\s/.test(before)) content.push({ type: 'text', text: ' ' });
      const bookId = bookIdFromTarget(title);
      const resolvedTitle = bookId ? library?.books.find(book => book.id === bookId)?.title : resolveName(names, title, fromType, relRef.current)?.title;
      const displayAlias = alias ?? (resolvedTitle !== title ? resolvedTitle : undefined);
      const raw = displayAlias ? `${title}|${displayAlias}` : title;
      content.push({
        type: 'wikiLink',
        attrs: { raw: `[[${raw}]]`, target: title, alias: displayAlias ?? null, bookId, blockId: null },
      });
      editor.chain().focus().insertContent(content).run();
    },
  }), [editor, library, names, fromType]);

  const focusedEndRef = useRef(onFocusedEnd);
  focusedEndRef.current = onFocusedEnd;
  useEffect(() => {
    if (!editor || !focusEnd || readOnly) return;
    const timer = window.setTimeout(() => {
      if (editor.isDestroyed) return;
      completeInitialLoad(editor);
      editor.commands.focus('end');
      focusedEndRef.current?.();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [editor, focusEnd, readOnly]);

  // 点正文两侧的空白（外层卡片的边距）也能把光标放进这一行
  useEffect(() => {
    if (!editor || readOnly) return;
    const onMouseDown = (event: MouseEvent) => { if (!editor.isDestroyed) placeCaretFromGutter(editor, event); };
    window.document.addEventListener('mousedown', onMouseDown);
    return () => window.document.removeEventListener('mousedown', onMouseDown);
  }, [editor, readOnly]);

  // 定位过来的那一刻编辑器可能刚挂载、NodeView 还没画完，找不到就再试几次
  const locateKey = locate ? `${locate.blockId}:${locate.seq}` : '';
  const locatedRef = useRef(onLocated);
  locatedRef.current = onLocated;
  useEffect(() => {
    if (!editor || !locate) return;
    let tries = 0;
    let timer = 0;
    const tick = () => {
      completeInitialLoad(editor);
      if (scrollToBlock(editor, locate.blockId) || tries >= 3) { locatedRef.current?.(); return; }
      tries += 1;
      timer = window.setTimeout(tick, 200);
    };
    timer = window.setTimeout(tick, 0);
    return () => window.clearTimeout(timer);
    // locate 每次点都换一个 seq，locateKey 变了就重滚一趟
  }, [editor, locateKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 批注态：比对基准换了就推给插件（开合不重建编辑器）
  const liveBase = liveReview?.base;
  const liveSnapshot = liveReview?.snapshot;
  useEffect(() => {
    if (!editor) return;
    setLiveReviewConfig(editor, liveBase && liveSnapshot ? { base: liveBase, snapshot: liveSnapshot } : null);
  }, [editor, liveBase, liveSnapshot]);
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  // 正文至少留 480 宽，批注卡才放得到右边；再窄就退成每处一个蓝点（只在越过门槛时重渲）
  const wideEnough = useFitsWidth(wrapEl, 480 + MARGIN_GAP + MARGIN_COL - MARGIN_OVERHANG);
  const reviewSide = !!liveReview && wideEnough;

  return (
    <div ref={setWrapEl} data-slot="wiki-editor" aria-busy={initialDoc ? undefined : true} className={readOnly ? '' : 'h-full overflow-y-auto px-6 py-5'}>
      {/* relative：表格的工具条与行列抓手按这一层定位，随正文一起滚（见 TableControls）。
          批注态宽屏时这一栏伸到右边，右侧留出批注列 */}
      <div
        ref={setColumnEl}
        className={cn('relative mx-auto', liveReview && (reviewSide ? 'max-w-none -mr-8' : 'max-w-none pr-10'))}
        style={liveReview && reviewSide ? { paddingRight: MARGIN_COL + MARGIN_GAP } : undefined}
      >
        {liveReview && editor && !reviewSide && <LiveReviewBar editor={editor} live={liveReview} />}
        {/* NodeView 走 portal 挂在这棵树上，context 因此能继承下去 */}
        <WikiEditorProvider value={context}>
          {!readOnly && (
            <EditorBubbleMenu
              editor={editor}
              kind={kind}
              suppressed={suggesting || picking || citeMenu !== null}
              onCite={citable ? citeFromSelection : undefined}
              onAskAi={askAiFromSelection}
            />
          )}
          {!readOnly && <MediaBubbleMenu editor={editor} />}
          <EditorContent editor={editor} />
          {liveReview && editor && columnEl && <ReviewMargin editor={editor} column={columnEl} side={reviewSide} live={liveReview} />}
          <ExternalLinkHint
            container={columnEl}
            editable={!readOnly}
            rel={rel}
            getTopicRel={() => topicGetterRef.current?.() ?? inferTopicRel(getLibrary().index, relRef.current)}
            getBooks={() => getLibrary().books}
          />
          {!readOnly && <TableControls editor={editor} container={columnEl} />}
          {readOnly && (citable || askAiFromSelection) && (
            <ReadOnlySelectionBar
              editor={editor}
              container={columnEl}
              hidden={citeMenu !== null}
              onCite={citable ? citeFromSelection : undefined}
              onAskAi={askAiFromSelection}
            />
          )}
          {citeMenu && (
            <CiteMenu
              node={citeMenu.node}
              topicRel={topicGetterRef.current?.() ?? inferTopicRel(getLibrary().index, rel)}
              excludeRel={rel}
              onDone={() => setCiteMenu(null)}
              className="absolute z-30"
              style={{ top: citeMenu.top, left: citeMenu.left }}
            />
          )}
          {picking && (
            <CiteSourceDialog
              index={getLibrary().index}
              books={getLibrary().books}
              currentRel={rel}
              topicRel={topicGetterRef.current?.() ?? inferTopicRel(getLibrary().index, rel)}
              onCancel={() => { setPicking(false); instanceRef.current?.commands.focus(); }}
              onPick={startCiteSession}
            />
          )}
        </WikiEditorProvider>
      </div>
    </div>
  );
}
