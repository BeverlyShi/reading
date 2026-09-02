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

import { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { resolveName } from '@/services/wiki/pageView';
import { wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { BLOCK_CLASS, gridClass } from './wikiBlockStyles';
import { WikiInlineImage } from './WikiInlineImage';
import { useWikiEditorContext } from './wikiEditorContext';
// 顶层 katex 0.18 自己那份 CSS：类名都带 katex- 前缀，与阅读态引的 rehype-katex 0.16
// 那份（类名不带前缀）选择器不重叠，两份同时加载互不干扰。
import 'katex/dist/katex.min.css';

// ── 公式 ──────────────────────────────────────────────────────────────────

/** 选中时的轮廓：原子节点被选中要看得出来 */
const SELECTED_RING = 'ring-2 ring-primary/40 rounded';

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

function MathView({ node, updateAttributes, selected, display }: NodeViewProps & { display: boolean }) {
  const raw = String(node.attrs.raw ?? '');
  const latex = stripMathDelimiters(raw, display);
  const [editing, setEditing] = useState(() => display && consumeMathBlockEdit());
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  // 渲染失败不抛：写到一半的公式是常态，退回显示源码就行
  const html = useMemo(() => {
    try {
      return katex.renderToString(latex, { displayMode: display, throwOnError: false });
    } catch {
      return null;
    }
  }, [latex, display]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const openEditor = () => { setDraft(latex); setEditing(true); };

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
          className={`${display ? 'w-full' : 'min-w-[8ch]'} rounded border border-primary/50 bg-muted/40 px-1.5 py-0.5 font-mono text-[12px] outline-none`}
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
        title="双击改公式"
        className="cursor-pointer"
        {...(html
          ? { dangerouslySetInnerHTML: { __html: html } }
          : { children: <span className="font-mono text-[12px] text-danger">{raw}</span> })}
      />
    </NodeViewWrapper>
  );
}

// ── 容器块 ────────────────────────────────────────────────────────────────

/** 从 `{cols=2}` 里抠列数；没写就交给 gridClass 兜默认 */
function gridCols(attrsRaw: string): string | null {
  return /cols\s*=\s*"?(\d+)"?/.exec(attrsRaw)?.[1] ?? null;
}

function ContainerView({ node }: NodeViewProps) {
  const name = String(node.attrs.name ?? 'card');
  const attrsRaw = String(node.attrs.attrsRaw ?? '');
  const className = name === 'grid' ? gridClass(gridCols(attrsRaw)) : (BLOCK_CLASS[name] ?? '');

  return (
    <NodeViewWrapper className={className}>
      <NodeViewContent />
    </NodeViewWrapper>
  );
}

// ── wiki 链接 ─────────────────────────────────────────────────────────────

function WikiLinkView({ node, selected }: NodeViewProps) {
  const { names, fromType, onOpenPage } = useWikiEditorContext();
  const target = String(node.attrs.target ?? '');
  const alias = node.attrs.alias == null ? null : String(node.attrs.alias);
  const page = useMemo(() => resolveName(names, target, fromType), [names, target, fromType]);
  const label = alias ?? target;

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      {page ? (
        <span
          contentEditable={false}
          title={page.rel}
          // 编辑器里点原子节点默认是选中它，这里拦下来改成跳转
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
          onClick={e => { e.preventDefault(); onOpenPage(page.rel); }}
          className="text-primary cursor-pointer hover:underline"
        >
          {label}
        </span>
      ) : (
        <span contentEditable={false} title="这个页面还不存在" className="text-muted-foreground/70">
          {label}
        </span>
      )}
    </NodeViewWrapper>
  );
}

// ── 图片 ──────────────────────────────────────────────────────────────────

function ImageView({ node, selected }: NodeViewProps) {
  const { rel } = useWikiEditorContext();

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      <span contentEditable={false}>
        <WikiInlineImage
          src={String(node.attrs.src ?? '')}
          alt={node.attrs.alt == null ? undefined : String(node.attrs.alt)}
          pageRel={rel}
        />
      </span>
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
};

/**
 * 编辑器用的扩展表 = 转换层那套 + NodeView。顺序原样保留——marked 的 tokenizer
 * 优先级依赖注册顺序（见 markdownRoundtrip 扩展表处的说明），重排会改变解析结果。
 */
type Extendable = { name: string; extend: (config: Record<string, unknown>) => unknown };

export const wikiEditorExtensions = wikiMarkdownExtensions.map(extension => {
  const make = NODE_VIEWS[extension.name];
  if (!make) return extension;
  // 扩展表是各种节点/扩展的联合类型，各自的 extend 签名不互相兼容，这里按最小形状收口
  return (extension as unknown as Extendable).extend({ addNodeView: make }) as typeof extension;
});
