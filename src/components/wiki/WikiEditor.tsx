/**
 * WikiEditor — wiki 正文的所见即所得编辑（wiki 编辑器 · 批 1，富渲染批 2a）
 *
 * 编辑的是剥掉页头的正文，进出都走 markdownRoundtrip 那一个出入口：磁盘 markdown 仍是唯一
 * 事实源，编辑器只是它的一个视图。版面照阅读态（WikiMarkdown）的 prose 抄一份，两态长得基本一样。
 * 批 2a 起公式、容器块、`[[链接]]`、图片都按阅读态同款样式渲染（见 wikiEditorExtensions）；
 * 认不出的语法仍以源码块的样子待着，能改、能删、存回去一个字节不差（见往返测试）。
 * 批 2b 起输入 `[[` 弹页面补全（见 wikiLinkSuggestion），行首输入 `/` 弹块菜单（见 slashMenu）。
 * 批 3 起页面打开就是这个编辑器，所以不抢光标——点哪儿光标落哪儿，只想读的人不会被打扰。
 *
 * 段落引用在这里接两头：复制时给源段落补块 id 并往剪贴板多塞一份私有数据，粘到输出页时按
 * 复制的粒度分两种形态落地——整段/多段成引用块，段内一小句成正文 + 句尾角标（判定与造节点
 * 的纯函数都在 refClipboard）。手上没有原文时还有第三条路：`/` 菜单的「引用段落」与气泡菜单的
 * 「补出处」都弹同一只段落搜索器（CiteParagraphPicker），前者落引用块、后者只在句尾添角标。
 * 弹层归这里持有（局部 state），菜单项只发一声请求——不为一个弹层另起全局通道。
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import { Placeholder } from '@tiptap/extensions';
import { Fragment, Slice } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { toast } from 'sonner';
import { newBlockId } from '@/services/wiki/blockIds';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import {
  REF_CLIPBOARD_MIME,
  appendCitations,
  citationNode,
  decodeRefPayload,
  encodeRefPayload,
  excerptBlock,
  isWholeBlockCopy,
  pageTitleFromRel,
  type RefBlock,
} from '@/services/wiki/refClipboard';
import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { wikiEditorExtensions } from './wikiEditorExtensions';
import { createWikiLinkSuggestion } from './wikiLinkSuggestion';
import { createSlashMenu, type SlashKind } from './slashMenu';
import { EditorBubbleMenu } from './EditorBubbleMenu';
import { CiteParagraphPicker, type CiteMode } from './CiteParagraphPicker';
import { excerptFromTarget, registerWikiEditor, type CiteTarget } from './citeSource';
import type { OpenPeek } from './peekContext';
import { WikiEditorProvider } from './wikiEditorContext';

/** 定位到某一段时的高亮：只加在 DOM 上，1.5 秒后自己撤掉，不进文档 */
const LOCATE_HIGHLIGHT = ['bg-warning/20', 'rounded', 'transition-colors'];

/** 能打块 id 的块：只有顶层的段落与标题（列表项、引用块、表格里的块边界不稳定） */
function isBlockIdType(name: string): boolean {
  return name === 'paragraph' || name === 'heading';
}

/** 选区覆盖到的顶层段落/标题的位置，按文档顺序 */
function topLevelBlockPositions(state: EditorState, from: number, to: number): number[] {
  const out: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (parent === state.doc && isBlockIdType(node.type.name) && node.content.size > 0) out.push(pos);
    // 顶层这一层就够了，不往块里走
    return false;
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

/**
 * 复制：给选中的顶层段落/标题补上块 id（改动随自动保存落进源页面，这是设计上接受的副作用），
 * 再把「这几段各自的块 id」作为私有数据一起放上剪贴板。html/纯文本与 ProseMirror 默认的一致。
 */
function handleRefCopy(view: EditorView, event: ClipboardEvent, rel: string): boolean {
  const data = event.clipboardData;
  const { from, to, empty } = view.state.selection;
  if (!data || empty) return false;
  const positions = topLevelBlockPositions(view.state, from, to);
  if (positions.length === 0) return false;

  if (view.editable) {
    const tr = view.state.tr;
    let changed = false;
    for (const pos of positions) {
      const node = view.state.doc.nodeAt(pos);
      if (!node || node.attrs.blockId) continue;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newBlockId() });
      changed = true;
    }
    // 属性改动不动块的大小，位置与选区都还在原处
    if (changed) view.dispatch(tr);
  }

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
  data.clearData();
  data.setData('text/html', dom.innerHTML);
  data.setData('text/plain', text);
  data.setData(REF_CLIPBOARD_MIME, encodeRefPayload({
    v: 1,
    rel,
    title: pageTitleFromRel(rel),
    blocks,
  }));
  event.preventDefault();
  return true;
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
 * 粘贴与「引用段落」两条路都走这里（导出供测试钉住落点）。
 */
export function insertExcerpt(view: EditorView, node: JSONContent): void {
  const content = Fragment.fromJSON(view.state.schema, [node]);
  const tr = view.state.tr.replaceSelection(new Slice(content, 0, 0));
  placeCursorAfterBlock(tr);
  view.dispatch(tr.scrollIntoView());
}

/** 粘贴：只有输出页接管，且必须是从别的页面复制来的带出处内容，否则走默认粘贴 */
function handleRefPaste(
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
  rel: string,
  kind: SlashKind,
): boolean {
  if (kind !== 'output') return false;
  const payload = decodeRefPayload(event.clipboardData?.getData(REF_CLIPBOARD_MIME));
  if (!payload || payload.rel === rel || payload.blocks.length === 0) return false;
  const nodes = (slice.content.toJSON() as JSONContent[] | null) ?? [];
  if (nodes.length === 0) return false;

  // 整段/多段复制落成引用块（形态一），句内一小句仍是正文 + 句尾角标（形态二）
  if (isWholeBlockCopy(nodes, payload)) {
    insertExcerpt(view, excerptBlock(nodes, payload));
  } else {
    const content = Fragment.fromJSON(view.state.schema, appendCitations(nodes, payload));
    view.dispatch(
      view.state.tr.replaceSelection(new Slice(content, slice.openStart, slice.openEnd)).scrollIntoView(),
    );
  }
  toast('已带出处', { duration: 1500 });
  return true;
}

/** 滚到带这个块 id 的段落并高亮一下；文档里还没有那一段就返回 false（等下一次重试） */
function scrollToBlock(editor: Editor, blockId: string): boolean {
  let pos = -1;
  editor.state.doc.descendants((node, at) => {
    if (pos !== -1) return false;
    if (isBlockIdType(node.type.name) && node.attrs.blockId === blockId) pos = at;
    return false;
  });
  if (pos === -1) return false;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return false;
  // jsdom 没有 Element.scrollIntoView
  if (typeof dom.scrollIntoView === 'function') dom.scrollIntoView({ block: 'center', behavior: 'smooth' });
  dom.classList.add(...LOCATE_HIGHLIGHT);
  window.setTimeout(() => dom.classList.remove(...LOCATE_HIGHLIGHT), 1500);
  return true;
}

/** 外部能对编辑器做的事：线索面板的「引用」要在光标处插一个 `[[页面]]` */
export interface WikiEditorHandle {
  insertWikiLink: (title: string) => void;
}

/** 光标所在的那个顶层块里，`[[链接]]`（含出处角标）指向的名字，按出现顺序 */
function cursorLinkNames(state: EditorState): string[] {
  const $from = state.selection.$from;
  if ($from.depth === 0) return [];
  const block = state.doc.nodeAt($from.before(1));
  if (!block) return [];
  const names: string[] = [];
  block.descendants(node => {
    if (node.type.name === 'wikiLink') {
      const target = String(node.attrs.target ?? '');
      if (target) names.push(target);
    }
    return true;
  });
  return names;
}

export function WikiEditor({ body, onChange, names, rel, fromType, onOpenPage, onSuggestingChange, kind = 'wiki', locate, onLocated, editorRef, onCursorLinks }: {
  /** 初始正文（已剥掉 frontmatter）。换页面/换编辑模式时由 key 强制重建，不做受控同步 */
  body: string;
  /** 每次改动回调一次最新正文 markdown，外壳拿它判断脏与保存 */
  onChange: (markdown: string) => void;
  /** 下面四项喂给 NodeView：`[[链接]]` 判存在与跳转、图片按当前页目录解析相对路径 */
  names: WikiNameIndex;
  rel: string;
  fromType?: WikiPageType;
  onOpenPage: OpenPeek;
  /** `[[` 补全与 `/` 菜单开/关：外层据此暂缓自动保存 */
  onSuggestingChange?: (active: boolean) => void;
  /** 编辑的是 wiki 正文还是输出文档：影响 `/` 菜单给哪几项，也决定粘贴要不要补出处角标 */
  kind?: SlashKind;
  /** 从出处角标点「打开来源」过来：滚到这个块并高亮。seq 每次点都变，同一段点两次也要再滚一趟 */
  locate?: { blockId: string; seq: number };
  /** 定位完（或重试到底也没找着）回调一次：上层据此清掉锚点，编辑器重建时才不会又滚一遍 */
  onLocated?: () => void;
  /** 让外部往光标处插东西（线索面板的「引用」）；不给就没人能动这只编辑器 */
  editorRef?: Ref<WikiEditorHandle>;
  /** 光标所在段落引用到了哪几页（rel）：线索面板据此跟着光标换焦点。结果没变不重复回调 */
  onCursorLinks?: (rels: string[]) => void;
}) {
  // 初始文档只在挂载时转一次：body 会随着编辑回流（外壳拿它当草稿），不冻住就是每次按键白转一遍
  const [initialDoc] = useState(() => markdownToDoc(body));
  const context = useMemo(
    () => ({ names, rel, fromType, onOpenPage }),
    [names, rel, fromType, onOpenPage],
  );

  // 补全的候选页现取：编辑器挂载一次用到底，而索引会随后台重建刷新，
  // 定死在扩展里就会补全到过期的页面名
  const pagesRef = useRef<WikiPage[]>([]);
  pagesRef.current = useMemo(() => [...names.values()].flat(), [names]);
  const suggestingRef = useRef(onSuggestingChange);
  suggestingRef.current = onSuggestingChange;
  // 同一个信号两处用：外层据此暂缓自动保存，选中文字的气泡菜单据此让位（两个弹层不叠一起）
  const [suggesting, setSuggesting] = useState(false);
  const notifySuggesting = (active: boolean) => {
    setSuggesting(active);
    suggestingRef.current?.(active);
  };
  const [suggestion] = useState(() => createWikiLinkSuggestion(
    () => pagesRef.current,
    notifySuggesting,
  ));

  // 同样现取：kind 变了不该把编辑器连同文档一起重建
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const relRef = useRef(rel);
  relRef.current = rel;
  // 「引用段落」的搜索器：斜杠菜单与气泡菜单共用这一只，选完段落按 mode 各落各的形态。
  // 菜单项发得出请求全靠 instanceRef：它在编辑器建好之前就存在，菜单挂载时的闭包也拿得到最新实例
  const instanceRef = useRef<Editor | null>(null);
  const [cite, setCite] = useState<{ mode: CiteMode; to: number } | null>(null);
  const requestCite = (mode: CiteMode) => {
    const instance = instanceRef.current;
    if (!instance) return;
    // 选区末尾先记下来：弹层一开焦点就不在正文里了，角标要补在原来那一句的末尾
    setCite({ mode, to: instance.state.selection.to });
  };

  const [slashMenu] = useState(() => createSlashMenu({
    getKind: () => kindRef.current,
    onActiveChange: notifySuggesting,
    onCiteParagraph: () => requestCite('block'),
  }));

  // 下面几项都现取：换了索引/回调不该把编辑器连同文档一起重建
  const namesRef = useRef(names);
  namesRef.current = names;
  const fromTypeRef = useRef(fromType);
  fromTypeRef.current = fromType;
  const cursorLinksRef = useRef(onCursorLinks);
  cursorLinksRef.current = onCursorLinks;
  // 上一次报出去的那一组，光标在同一段里挪动就不再惊动上层
  const lastCursorRef = useRef<string | null>(null);
  const reportCursorLinks = (instance: Editor) => {
    const notify = cursorLinksRef.current;
    if (!notify) return;
    const rels: string[] = [];
    for (const name of cursorLinkNames(instance.state)) {
      const hit = resolveName(namesRef.current, name, fromTypeRef.current);
      if (hit && !rels.includes(hit.rel)) rels.push(hit.rel);
    }
    const key = rels.join('|');
    if (key === lastCursorRef.current) return;
    lastCursorRef.current = key;
    notify(rels);
  };

  const editor = useEditor({
    extensions: [
      ...wikiEditorExtensions,
      suggestion,
      slashMenu,
      Placeholder.configure({ placeholder: '写点什么…' }),
    ],
    content: initialDoc,
    editorProps: {
      attributes: {
        // 版面与 WikiMarkdown 同源；outline-none 去掉 contenteditable 的聚焦框
        class: 'prose prose-sm prose-neutral max-w-none outline-none [&>ul]:pl-4 [&>ol]:pl-4',
      },
      handleDOMEvents: {
        copy: (view, event) => handleRefCopy(view, event, relRef.current),
      },
      handlePaste: (view, event, slice) => handleRefPaste(view, event, slice, relRef.current, kindRef.current),
    },
    onUpdate: ({ editor: instance }) => onChange(docToMarkdown(instance.getJSON())),
    onSelectionUpdate: ({ editor: instance }) => reportCursorLinks(instance),
  });
  instanceRef.current = editor;

  // 别处（输出页的「引用段落」）要给这一页的某一段现打块 id 时得先找到这只编辑器：
  // 直接写盘会被这里的自动保存原样冲掉（见 citeSource）
  useEffect(() => {
    if (!editor) return;
    return registerWikiEditor(rel, editor);
  }, [editor, rel]);

  /** 搜索器挑完了：引用块整块落下，角标只添在选区末尾（选中的字一个都不改） */
  const insertCite = (target: CiteTarget) => {
    const instance = instanceRef.current;
    const request = cite;
    setCite(null);
    if (!instance || !request) return;
    if (request.mode === 'inline') {
      instance.chain().focus().insertContentAt(request.to, citationNode(target.title, target.blockId)).run();
      return;
    }
    insertExcerpt(instance.view, excerptFromTarget(target));
    instance.commands.focus();
  };

  // 插的是不带出处的普通链接：出处只由粘贴与「引用段落」产生（见 handleRefPaste / insertCite）
  useImperativeHandle(editorRef, () => ({
    insertWikiLink: (title: string) => {
      if (!editor) return;
      const { from } = editor.state.selection;
      const before = from > 0 ? editor.state.doc.textBetween(from - 1, from, '\n', ' ') : '';
      const content: JSONContent[] = [];
      // 紧挨着上一个字插会粘成一坨，补个空格
      if (before && !/\s/.test(before)) content.push({ type: 'text', text: ' ' });
      content.push({
        type: 'wikiLink',
        attrs: { raw: `[[${title}]]`, target: title, alias: null, blockId: null },
      });
      editor.chain().focus().insertContent(content).run();
    },
  }), [editor]);

  // 定位过来的那一刻编辑器可能刚挂载、NodeView 还没画完，找不到就再试几次
  const locateKey = locate ? `${locate.blockId}:${locate.seq}` : '';
  const locatedRef = useRef(onLocated);
  locatedRef.current = onLocated;
  useEffect(() => {
    if (!editor || !locate) return;
    let tries = 0;
    let timer = 0;
    const tick = () => {
      if (scrollToBlock(editor, locate.blockId) || tries >= 3) { locatedRef.current?.(); return; }
      tries += 1;
      timer = window.setTimeout(tick, 200);
    };
    timer = window.setTimeout(tick, 0);
    return () => window.clearTimeout(timer);
    // locate 每次点都换一个 seq，locateKey 变了就重滚一趟
  }, [editor, locateKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        {/* NodeView 走 portal 挂在这棵树上，context 因此能继承下去 */}
        <WikiEditorProvider value={context}>
          <EditorBubbleMenu
            editor={editor}
            kind={kind}
            suppressed={suggesting || cite !== null}
            onCiteParagraph={() => requestCite('inline')}
          />
          <EditorContent editor={editor} />
          {cite && (
            <CiteParagraphPicker
              pages={pagesRef.current}
              currentRel={rel}
              mode={cite.mode}
              onCancel={() => setCite(null)}
              onPick={insertCite}
            />
          )}
        </WikiEditorProvider>
      </div>
    </div>
  );
}
