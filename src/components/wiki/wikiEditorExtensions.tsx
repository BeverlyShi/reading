/**
 * wikiEditorExtensions — 给转换层的节点套上富渲染（wiki 编辑器 · 批 2a）
 *
 * 分两层是刻意的：`markdownRoundtrip` 只管 markdown ↔ 文档的保真，不碰 React，
 * 往返测试因此不用拖起编辑器；这里只管「长什么样」，把 NodeView 贴到那些节点上。
 * 编辑态因此和阅读态（WikiMarkdown）长得基本一样——公式渲染成公式，容器块渲染成卡片。
 *
 * NodeView 一律不改 `raw` 属性，除非用户真的编辑了内容：序列化只认 raw，
 * 顺手归一化等于凭空制造 git diff（见 markdownRoundtrip 的保真约定）。
 */

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import katex from 'katex';
import { useTranslation } from 'react-i18next';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { findBlockIndex, findBlockText } from '@/services/wiki/blockIds';
import { resolveName, resolveRel } from '@/services/wiki/pageView';
import { wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { pageTitleFromRel, parseExcerptSource } from '@/services/wiki/refClipboard';
import { parseBlockAttrs } from '@/services/wiki/remarkWikiBlocks';
import { readFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { BLOCK_CLASS, gridClass } from './wikiBlockStyles';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import { ImageView, imageBlockDropPlugin } from './imageBlock';
import { InteractiveModuleView } from './InteractiveModuleView';
import { PhotoModuleNodeView } from './PhotoModuleNodeView';
import { useWikiEditorContext } from './wikiEditorContext';
import { openEditorsFor } from './citeSource';
import { bookIdFromTarget, bookPositionFromTarget } from '@/services/wiki/bookReference';
import { BookCitationMark, BookLinkIcon } from './BookCitationMark';
import { FeedCitationView } from './FeedCitationView';
import { feedItemIdFromTarget } from '@/services/digest/feedReference';
import { typeDotClass } from './wikiVisuals';
import { LinkHint, PagePreviewHint } from './LinkHint';
// 顶层 katex 0.18 自己那份 CSS：类名都带 katex- 前缀，与阅读态引的 rehype-katex 0.16
// 那份（类名不带前缀）选择器不重叠，两份同时加载互不干扰。
import 'katex/dist/katex.min.css';

// ── 公式 ──────────────────────────────────────────────────────────────────

/** 选中时的轮廓：原子节点被选中要看得出来 */
const SELECTED_RING = 'ring-2 ring-primary/40 rounded-md';

/** 剥掉定界符拿到纯 latex；块级的首尾换行一并去掉 */
function stripMathDelimiters(raw: string, display: boolean): string {
  const inner = display ? raw.replace(/^\$\$/, '').replace(/\$\$$/, '') : raw.replace(/^\$/, '').replace(/\$$/, '');
  return display ? inner.replace(/^\n/, '').replace(/\n$/, '') : inner;
}

/** 用户改完再包回去。行内保持单行，块级保持 `$$` 独占一行的写法 */
function wrapMath(latex: string, display: boolean): string {
  return display ? '$$\n' + latex + '\n$$' : '$' + latex + '$';
}

/**
 * 斜杠菜单插进来的空公式要直接进源码编辑态。NodeView 的编辑态是组件内部状态，外面够不着，
 * 所以用一次性的信号搭桥：插入前置位，NodeView 挂载时取走。超时自动作废，免得插入没成功
 * 时把信号留给下一个（比如打开页面时解析出来的）公式，凭空抢走光标。
 */
let pendingMathEdit = 0;

export function requestMathBlockEdit() {
  pendingMathEdit = Date.now();
}

function consumeMathBlockEdit(): boolean {
  if (!pendingMathEdit || Date.now() - pendingMathEdit > 1000) return false;
  pendingMathEdit = 0;
  return true;
}

function MathView({ node, updateAttributes, selected, display, editor }: NodeViewProps & { display: boolean }) {
  const { t } = useTranslation('editor');
  const raw = String(node.attrs.raw ?? '');
  const latex = stripMathDelimiters(raw, display);
  const [editing, setEditing] = useState(() => editor.isEditable && display && consumeMathBlockEdit());
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  // 渲染失败不抛：写到一半的公式是常态，退回显示源码就行。
  // 连 `{ __html }` 这一层包装也一起 memo：React 19 对 dangerouslySetInnerHTML 只按对象身份
  // 比较，内联新建的话每次重渲染（比如点选节点改 selected）都会把 KaTeX 的 DOM 整块重建
  const html = useMemo(() => {
    try {
      return { __html: katex.renderToString(latex, { displayMode: display, throwOnError: false }) };
    } catch {
      return null;
    }
  }, [latex, display]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const openEditor = () => { if (editor.isEditable) { setDraft(latex); setEditing(true); } };

  // 没改就什么都不做：updateAttributes 会触发一次 onUpdate，凭空把页面标脏
  const commit = () => {
    setEditing(false);
    if (draft !== latex) updateAttributes({ raw: wrapMath(draft, display) });
  };

  const Wrapper = display ? 'div' : 'span';

  if (editing) {
    return (
      <NodeViewWrapper as={Wrapper} className={display ? 'my-3' : 'inline'}>
        <input
          ref={inputRef as React.RefObject<HTMLInputElement>}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.preventDefault(); setDraft(latex); setEditing(false); }
          }}
          spellCheck={false}
          className={`${display ? 'w-full' : 'min-w-[8ch]'} rounded-xs border border-primary/50 bg-hover px-1.5 py-0.5 font-mono text-meta outline-none`}
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as={Wrapper}
      className={`${display ? 'my-3 text-center' : 'inline'} ${selected ? SELECTED_RING : ''}`}
    >
      <span
        contentEditable={false}
        onDoubleClick={openEditor}
        title={t('math.doubleClickToEdit')}
        className="cursor-pointer"
        {...(html
          ? { dangerouslySetInnerHTML: html }
          : { children: <span className="font-mono text-meta text-destructive">{raw}</span> })}
      />
    </NodeViewWrapper>
  );
}

// ── 容器块 ────────────────────────────────────────────────────────────────

/** 从 `{cols=2}` 里抠列数；没写就交给 gridClass 兜默认 */
function gridCols(attrsRaw: string): string | null {
  return parseBlockAttrs(attrsRaw).cols ?? null;
}

function ContainerView({ node }: NodeViewProps) {
  const name = String(node.attrs.name ?? 'card');
  const attrsRaw = String(node.attrs.attrsRaw ?? '');
  const className = name === 'grid' ? gridClass(gridCols(attrsRaw)) : (BLOCK_CLASS[name] ?? '');
  // 带出处的 `:::excerpt` 就是引用块（段落引用 · 形态一）；手写的普通摘录块没有出处属性
  const source = name === 'excerpt' ? parseExcerptSource(attrsRaw) : null;

  return (
    <NodeViewWrapper className={className}>
      <NodeViewContent />
      {source?.kind === 'page' && <ExcerptSourceLine rel={source.rel} blockId={source.blockId} />}
      {source?.kind === 'book' && <ExcerptBookSourceLine bookId={source.bookId} position={source.position} />}
    </NodeViewWrapper>
  );
}

/** 文档里有没有哪个块带着这个 id */
function hasBlockId(doc: { descendants: (fn: (node: { attrs: Record<string, unknown> }) => boolean | void) => void }, blockId: string): boolean {
  let found = false;
  doc.descendants(node => {
    if (node.attrs.blockId === blockId) found = true;
    return !found;
  });
  return found;
}

/**
 * 引原文的引用块底部那行「出自《书名》」：点了回原文那一处（有位置就跳过去）。
 * 书已不在资料库里就整行灰掉不可点，同出处角标的失效口径。
 */
function ExcerptBookSourceLine({ bookId, position }: { bookId: string; position: string | null }) {
  const { t } = useTranslation('editor');
  const { onOpenBook, books } = useWikiEditorContext();
  const book = books?.find(item => item.id === bookId);
  // 编辑器没拿到书库（books 没给）时不算失效，只是叫不出书名
  const gone = !!books && !book;
  return (
    <div
      contentEditable={false}
      title={gone ? t('excerpt.bookGone') : book?.title}
      className={cn(
        'mt-2 flex items-center gap-1.5 font-sans not-italic text-meta',
        gone ? 'text-fg-4' : 'text-muted-foreground',
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-foreground/70" />
      <span className="min-w-0 truncate">
        {t('excerpt.from')}
        {!gone && onOpenBook ? (
          <span
            // 编辑器里点内容默认是挪光标，这里拦下来改成回原文
            onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
            onClick={() => onOpenBook(bookId, position ? { position } : undefined)}
            className="text-link cursor-pointer hover:underline"
          >
            {t('excerpt.quotedTitle', { title: book?.title ?? t('bookCitation.source') })}
          </span>
        ) : (
          <span>{t('excerpt.quotedTitle', { title: book?.title ?? t('bookCitation.source') })}</span>
        )}
      </span>
    </div>
  );
}

/**
 * 引用块底部那行「出自《页面名》· 第 N 段」：出处是围栏属性，不在正文里，所以由这里画。
 * 第几段现读源页面算（findBlockIndex），读盘与角标浮层共用同一份 30 秒缓存——同一页上
 * 好几个引用块只读一次。失效表现与出处角标同口径：源页面不在了整行灰掉不可点，
 * 源段落被删了只灰掉、不吞正文。
 */
function ExcerptSourceLine({ rel, blockId }: { rel: string; blockId: string }) {
  const { t } = useTranslation('editor');
  const { names, onOpenPage } = useWikiEditorContext();
  const root = useWikiStore(s => s.root);
  const page = useMemo(() => resolveRel(names, rel), [names, rel]);
  /** 第几段；null = 还在读，或那一段已经没了（后者由 gone 区分） */
  const [seq, setSeq] = useState<number | null>(null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (!page || !root) return;
    let alive = true;
    readPageMarkdown(root, page.rel)
      .then(markdown => {
        if (!alive) return;
        const index = findBlockIndex(markdown, blockId);
        setSeq(index);
        // 盘上还没有，但开着的编辑器里已经有了（刚划选引用、现打的 id 还没等到自动保存）：不算删了
        setGone(index === null && !openEditorsFor(page.rel).some(editor => hasBlockId(editor.state.doc, blockId)));
      })
      .catch(() => { if (alive) setGone(true); });
    return () => { alive = false; };
  }, [page, root, blockId]);

  const stale = !page || gone;

  return (
    <div
      contentEditable={false}
      title={!page ? t('link.sourcePageMissing') : gone ? t('link.sourceBlockDeleted') : page.rel}
      className={cn(
        'mt-2 flex items-center gap-1.5 font-sans not-italic text-meta',
        stale ? 'text-fg-4' : 'text-muted-foreground',
      )}
    >
      {page && <span className={typeDotClass(page.type)} />}
      <span className="min-w-0 truncate">
        {t('excerpt.from')}
        {page ? (
          <span
            // 编辑器里点内容默认是挪光标，这里拦下来改成开栏定位
            onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
            onClick={() => onOpenPage(page.rel, { blockId })}
            className="text-link cursor-pointer hover:underline"
          >
            {t('excerpt.quotedTitle', { title: page.title })}
          </span>
        ) : (
          <span>{t('excerpt.quotedTitle', { title: pageTitleFromRel(rel) })}</span>
        )}
        {seq !== null && t('excerpt.paragraph', { n: seq })}
      </span>
    </div>
  );
}

// ── wiki 链接 ─────────────────────────────────────────────────────────────

/**
 * wikiLink 有四副面孔：普通 `[[链接]]`、带块 id 的出处角标（段落引用 · 形态二）、
 * 摘录条目段尾那个回原文的书角标——不带别名的书链接就是它（带别名的仍是链接文字），
 * 以及信息速递里的订阅条目角标 `[[feed:<id>]]`（FeedCitationView）。
 */
function WikiLinkView(props: NodeViewProps) {
  if (props.node.attrs.blockId) return <CitationView {...props} />;
  const target = String(props.node.attrs.target ?? '');
  if (props.node.attrs.alias == null && bookIdFromTarget(target)) return <BookCitationView {...props} />;
  if (props.node.attrs.alias == null && feedItemIdFromTarget(target)) return <FeedCitationView {...props} />;
  return <PlainLinkView {...props} />;
}

/** 摘录条目的段尾角标：不弹浮层（原书没有可预览的段落），点了回阅读器跳到那个位置 */
function BookCitationView({ node, selected }: NodeViewProps) {
  const { onOpenBook, books } = useWikiEditorContext();
  const target = String(node.attrs.target ?? '');
  const bookId = bookIdFromTarget(target)!;
  const position = bookPositionFromTarget(target);
  const available = !!onOpenBook && (!books || books.some(item => item.id === bookId));

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      <BookCitationMark
        position={position}
        bookTitle={books?.find(item => item.id === bookId)?.title}
        // 编辑器里点原子节点默认是选中它，这里拦下来改成跳转
        onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
        onOpen={available ? () => { if (position) onOpenBook!(bookId, { position }); else onOpenBook!(bookId); } : undefined}
      />
    </NodeViewWrapper>
  );
}

/**
 * 链接文字的按下 / 点击：点一下跳转，按住拖动是划选（能复制，2026-12-02）。
 *
 * 链接是原子节点，文字挂在 contentEditable=false 的壳里。以前 mousedown 一律拦掉，从链接上起不了
 * 划选，整行都是链接的列表项就选不中、复制不了。放开给浏览器也不行：可编辑区里的不可编辑孤岛，
 * 原生选区出不了这个壳（Chromium 实测），ProseMirror 也读不懂壳里的选区。
 * 所以按下后由这里接管：拖出 4px 就按鼠标位置算 ProseMirror 文本选区，链接整个算在选区里
 * （锚点放在链接靠拖动反方向的那一侧），复制走编辑器自己的剪贴板（纯文本是链接文字，粘回还是链接）。
 * 没拖动就是点击，照常跳转。
 */
const DRAG_SLOP = 4;
const LINK_LABEL_ATTR = 'data-link-label';
/** 刚结束的这次按下有没有拖成划选：紧随其后的 click 据此决定跳不跳 */
let pressDragged = false;

function linkPress(editor: NodeViewProps['editor'], getPos: NodeViewProps['getPos'], open: (e: ReactMouseEvent) => void) {
  return {
    [LINK_LABEL_ATTR]: '',
    onMouseDown: (e: ReactMouseEvent) => {
      // 不让浏览器在不可编辑壳里起原生选区，也不让编辑器把链接点成节点选区
      e.preventDefault();
      e.stopPropagation();
      pressDragged = false;
      if (e.button !== 0) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const far = (ev: MouseEvent) => Math.abs(ev.clientX - startX) > DRAG_SLOP || Math.abs(ev.clientY - startY) > DRAG_SLOP;
      const view = editor.view;
      const move = (ev: MouseEvent) => {
        if (!pressDragged && !far(ev)) return;
        const first = !pressDragged;
        pressDragged = true;
        const pos = getPos();
        const hit = view.posAtCoords({ left: ev.clientX, top: ev.clientY });
        if (typeof pos !== 'number' || !hit) return;
        if (first) {
          // 可编辑：聚焦后 ⌘C 走编辑器的复制。只读的编辑器拿不到焦点，ProseMirror 只在 DOM 选区
          // 已经落在编辑器里时才把选区画出来，先放一个进去
          if (view.editable) view.focus();
          else window.getSelection()?.collapse(view.dom, 0);
        }
        const end = pos + 1;
        const head = hit.pos > pos && hit.pos < end ? end : hit.pos;
        const anchor = head >= end ? pos : end;
        const { doc } = view.state;
        const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head === anchor ? end : head));
        if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection).setMeta('pointer', true));
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    },
    onClick: (e: ReactMouseEvent) => {
      e.preventDefault();
      if (!pressDragged) open(e);
      pressDragged = false;
    },
  };
}

/**
 * 编辑器层面的两件事：
 * - 点在链接文字上不把整个链接点成节点选区（点了就跳转，留个选中光环没有意义）；
 * - 从正文起拖、停在链接上：原生选区进不了链接的不可编辑壳，Chromium 会把整个选区弄丢。
 *   拖到链接上时改由这里按鼠标位置补上选区（链接整个算进去），拖回正文再交还原生。
 */
function linkClickPlugin() {
  return new Plugin({
    props: {
      handleClickOn: (_view, _pos, node, _nodePos, event, direct) =>
        direct && node.type.name === 'wikiLink'
          && event.target instanceof Element && !!event.target.closest(`[${LINK_LABEL_ATTR}]`),
      handleDOMEvents: {
        mousedown: (view, event) => {
          if (event.button !== 0 || (event.target instanceof Element && event.target.closest(`[${LINK_LABEL_ATTR}]`))) return false;
          const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!hit || event.shiftKey) return false;
          const anchor = hit.pos;
          const move = (ev: MouseEvent) => {
            // 原生划选进行中，mousemove 的 target 不一定是指针下的元素，按坐标取
            const label = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(`[${LINK_LABEL_ATTR}]`);
            if (!label || !view.dom.contains(label)) return;
            const at = view.posAtCoords({ left: ev.clientX, top: ev.clientY });
            if (!at) return;
            // 落在链接上：头放到链接远离锚点的那一侧，链接整个进选区
            const linkPos = at.inside >= 0 ? at.inside : at.pos;
            const head = linkPos >= anchor ? linkPos + 1 : linkPos;
            const { doc } = view.state;
            const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head));
            if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection).setMeta('pointer', true));
          };
          document.addEventListener('mousemove', move);
          document.addEventListener('mouseup', () => document.removeEventListener('mousemove', move), { once: true });
          return false;
        },
      },
    },
  });
}

function PlainLinkView({ node, selected, editor, getPos }: NodeViewProps) {
  const { t } = useTranslation('editor');
  const { names, fromType, rel, onOpenPage, onOpenBook, books } = useWikiEditorContext();
  const target = String(node.attrs.target ?? '');
  const bookId = bookIdFromTarget(target);
  // 链接上挂着阅读位置（老格式摘录条目的「原文位置」行）：点了要连位置一起打开
  const position = bookPositionFromTarget(target);
  const book = books?.find(item => item.id === bookId);
  const alias = node.attrs.alias == null ? null : String(node.attrs.alias);
  const page = useMemo(() => resolveName(names, target, fromType, rel), [names, target, fromType, rel]);
  const label = alias ?? target;

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      {bookId && onOpenBook && (!books || book) ? (
        <LinkHint hint={t('link.hintSource', { title: book?.title ?? label })}>
          <span contentEditable={false}
            {...linkPress(editor, getPos, () => { if (position) onOpenBook(bookId, { position }); else onOpenBook(bookId); })}
            className="text-link cursor-pointer hover:underline">{label}<BookLinkIcon /></span>
        </LinkHint>
      ) : page ? (
        // 悬停出预览卡：类型 · 页名 + 开头摘要 + 打开方式（2026-11-21 取代「类型 · 页名」黑条）
        <PagePreviewHint page={page}>
          <span
            contentEditable={false}
            // ⌘/Ctrl 点开后台标签，⇧ 点开到右侧分栏
            {...linkPress(editor, getPos, e => onOpenPage(page.rel, { background: e.metaKey || e.ctrlKey, beside: e.shiftKey }))}
            className="text-link cursor-pointer hover:underline"
          >
            {label}
          </span>
        </PagePreviewHint>
      ) : (
        <span contentEditable={false} title={bookId ? t('bookCitation.unavailable') : t('link.pageMissing')} className="text-fg-4">
          {label}
        </span>
      )}
    </NodeViewWrapper>
  );
}

// ── 出处角标 ──────────────────────────────────────────────────────────────

/**
 * 悬停浮层里的源段落预览要回头读一次源页面。同一页上多个角标共用一次读盘，
 * 缓存 30 秒过期——预览栏里改了源页面，等一会儿再看就是新的。
 */
const PREVIEW_TTL = 30_000;
const previewCache = new Map<string, { at: number; text: Promise<string> }>();

function readPageMarkdown(root: string, rel: string): Promise<string> {
  const key = `${root}\u0000${rel}`;
  const hit = previewCache.get(key);
  if (hit && Date.now() - hit.at < PREVIEW_TTL) return hit.text;
  const text = readFile(root, rel);
  // 读失败不留在缓存里，下次悬停重试
  text.catch(() => { previewCache.delete(key); });
  previewCache.set(key, { at: Date.now(), text });
  return text;
}

/**
 * 把这一页的缓存丢掉。刚给源页面打完块 id 就得丢一次——否则「第 N 段」还会读到缓存里
 * 那份没有 id 的旧正文，引用块要灰上半分钟才自己好。
 */
export function forgetPageMarkdown(rel: string): void {
  for (const key of [...previewCache.keys()]) {
    if (key.endsWith(`\u0000${rel}`)) previewCache.delete(key);
  }
}

type SourceState =
  | { kind: 'loading' }
  | { kind: 'text'; text: string }
  /** 页面还在，那一段被删了 */
  | { kind: 'gone' };

/** 本篇里第几个出处角标：按文档顺序现算，前面增删角标要跟着重排 */
function useCitationSeq(props: NodeViewProps): number {
  const { editor, getPos } = props;
  const posRef = useRef(getPos);
  posRef.current = getPos;
  const [seq, setSeq] = useState(1);

  useEffect(() => {
    const update = () => {
      const self = posRef.current?.();
      if (self == null) return;
      let n = 0;
      let mine = 0;
      editor.state.doc.descendants((child, at) => {
        if (child.type.name !== 'wikiLink' || !child.attrs.blockId) return true;
        n += 1;
        if (at === self) mine = n;
        return false;
      });
      if (mine > 0) setSeq(mine);
    };
    update();
    editor.on('update', update);
    return () => { editor.off('update', update); };
  }, [editor]);

  return seq;
}

/**
 * 出处角标：正文里只是一个上标序号，悬停才出浮层（来源页名 + 源段落预览 + 两个动作）。
 * 源页面不在索引里、或那一段已被删掉，角标画成灰的——出处失效要看得见，但不吞正文。
 */
function CitationView(props: NodeViewProps) {
  const { t } = useTranslation('editor');
  const { node, selected, deleteNode } = props;
  const { names, fromType, rel, onOpenPage } = useWikiEditorContext();
  const root = useWikiStore(s => s.root);
  const target = String(node.attrs.target ?? '');
  const blockId = String(node.attrs.blockId ?? '');
  const page = useMemo(() => resolveName(names, target, fromType, rel), [names, target, fromType, rel]);
  const seq = useCitationSeq(props);
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<SourceState>({ kind: 'loading' });

  // 读盘只在真的要看的时候发生：正文里可能有几十个角标，不能开页面就全读一遍
  useEffect(() => {
    if (!open || !page || !root) return;
    let alive = true;
    setSource({ kind: 'loading' });
    readPageMarkdown(root, page.rel)
      .then(markdown => {
        if (!alive) return;
        const text = findBlockText(markdown, blockId);
        setSource(text ? { kind: 'text', text } : { kind: 'gone' });
      })
      .catch(() => { if (alive) setSource({ kind: 'gone' }); });
    return () => { alive = false; };
  }, [open, page, root, blockId]);

  const stale = !page || source.kind === 'gone';

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          nativeButton={false}
          openOnHover
          delay={300}
          render={<sup />}
          contentEditable={false}
          // 浮层里已写来源页名，这里不再挂原生 title（那会叠一个写文件路径的系统提示）
          title={page ? undefined : t('link.sourcePageMissing')}
          // 编辑器里点原子节点默认是选中它，这里拦下来只留浮层
          onMouseDown={(e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); }}
          className={cn(
            'mx-px align-super text-tiny cursor-pointer tabular-nums rounded-sm px-1',
            'hover:outline-2 hover:outline hover:outline-link/25 hover:outline-offset-1',
            stale ? 'bg-muted text-fg-4' : 'bg-link/10 text-link',
          )}
        >
          {seq}
        </PopoverTrigger>
        <PopoverContent align="start" side="bottom" className="w-[280px] p-2.5">
          <div className="flex items-center gap-1.5 text-meta text-foreground">
            {page && <span className={typeDotClass(page.type)} />}
            <span className="min-w-0 truncate">{page ? page.title : target}</span>
          </div>
          <div className="mt-1.5 border-l-2 border-border pl-3.5 text-meta leading-prose text-muted-foreground line-clamp-3 whitespace-pre-wrap">
            {!page ? t('link.sourcePageMissing')
              : source.kind === 'loading' ? t('common.loading')
              : source.kind === 'gone' ? t('link.sourceBlockDeleted')
              : source.text}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            {page && (
              <button
                onMouseDown={e => e.preventDefault()}
                onClick={() => { setOpen(false); onOpenPage(page.rel, { blockId }); }}
                className="h-6 px-2 rounded-md text-xs text-primary hover:bg-muted transition-colors"
              >
                {t('link.openSource')}
              </button>
            )}
            {props.editor.isEditable && <button
              onMouseDown={e => e.preventDefault()}
              onClick={() => { setOpen(false); deleteNode(); }}
              className="h-6 px-2 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              {t('link.removeCitation')}
            </button>}
          </div>
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  );
}

// ── 装配 ──────────────────────────────────────────────────────────────────

/** 节点名 → NodeView。转换层加了新节点而这里没配，就自动退回朴素渲染，不会漏装。 */
const NODE_VIEWS: Record<string, () => ReturnType<typeof ReactNodeViewRenderer>> = {
  mathInline: () => ReactNodeViewRenderer(props => <MathView {...props} display={false} />),
  mathBlock: () => ReactNodeViewRenderer(props => <MathView {...props} display />),
  wikiContainer: () => ReactNodeViewRenderer(ContainerView),
  wikiLink: () => ReactNodeViewRenderer(WikiLinkView),
  image: () => ReactNodeViewRenderer(ImageView),
  interactiveModule: () => ReactNodeViewRenderer(InteractiveModuleView, {
    attrs: ({ node }) => ({
      'data-layout': String(node.attrs.layout),
      style: `--module-width: ${Number(node.attrs.width)}%`,
    }),
  }),
  photoModule: () => ReactNodeViewRenderer(PhotoModuleNodeView, {
    attrs: ({ node }) => ({
      'data-layout': String(node.attrs.layout),
      style: `--module-width: ${Number(node.attrs.width)}%`,
    }),
  }),
};

/**
 * 编辑器用的扩展表 = 转换层那套 + NodeView。顺序原样保留——marked 的 tokenizer
 * 优先级依赖注册顺序（见 markdownRoundtrip 扩展表处的说明），重排会改变解析结果。
 */
type Extendable = { name: string; extend: (config: Record<string, unknown>) => unknown };

/** 只在编辑器里要的插件，挂在对应节点上（不另加扩展，名单与顺序保持和转换层一致） */
const NODE_PLUGINS: Record<string, () => Plugin[]> = {
  // 图片拖到段落之间
  image: () => [imageBlockDropPlugin()],
  wikiLink: () => [linkClickPlugin()],
};

export const wikiEditorExtensions = wikiMarkdownExtensions.map(extension => {
  const make = NODE_VIEWS[extension.name];
  if (!make) return extension;
  const plugins = NODE_PLUGINS[extension.name];
  // 扩展表是各种节点/扩展的联合类型，各自的 extend 签名不互相兼容，这里按最小形状收口
  return (extension as unknown as Extendable).extend(
    plugins ? { addNodeView: make, addProseMirrorPlugins: plugins } : { addNodeView: make },
  ) as typeof extension;
});
