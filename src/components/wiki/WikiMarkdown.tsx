/**
 * WikiMarkdown — wiki 正文渲染（问题导向知识库 · 批 2b，富渲染批 2c）
 *
 * 从 WikiPage 抽出来的一份渲染配置，四类页面共用。相比对话气泡多几件事：
 * ① 页头（frontmatter）在传进来之前就被剥掉，永远不泄露到正文；
 * ② `[[名]]` 与相对路径的 .md 链接解析成应用内跳转，解析不到的悬空链接渲染成灰字不可点；
 * ③ 公式（`$...$` / `$$...$$`）、四种容器块（grid/card/note/excerpt）、wiki 目录内的本地图片。
 * 编辑态不吃这套（仍是整文件 textarea）。
 */

import { useEffect, useMemo, useState, type ImgHTMLAttributes } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkDirective from 'remark-directive';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import {
  WIKI_DANGLING_SCHEME,
  WIKI_LINK_SCHEME,
  classifyHref,
  classifyImageSrc,
  preprocessWikiLinks,
  type WikiNameIndex,
} from '@/services/wiki/pageView';
import { remarkWikiBlocks } from '@/services/wiki/remarkWikiBlocks';
import { readImage } from '@/services/wiki/wikiService';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
// 顶层 katex 是 0.18（内部类名全带 katex- 前缀），rehype-katex 7 自带的是 0.16，两者 markup
// 与样式对不上。别名固定指向 rehype-katex 实际解析到的那一份 CSS，见 vite/vitest config。
import 'katex-rehype.css';

/** 容器块的样式：结构由 remarkWikiBlocks 产出（data-wiki-block），这里只管画 */
const BLOCK_CLASS: Record<string, string> = {
  card: 'rounded-xl border border-border bg-card px-3.5 py-3 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  note: 'my-3 rounded-r-lg border-l-2 border-primary/60 bg-muted/40 px-3.5 py-2.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  excerpt: 'my-3 border-l-2 border-border pl-3.5 font-serif italic text-foreground/75 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
};

/** grid 列数 → 列类。窄屏（<640px）一律退化单列，720px 正文里两三列并排已经很挤 */
const GRID_COLS: Record<string, string> = {
  '1': 'grid-cols-1',
  '2': 'grid-cols-1 sm:grid-cols-2',
  '3': 'grid-cols-1 sm:grid-cols-3',
  '4': 'grid-cols-1 sm:grid-cols-4',
};

export function WikiMarkdown({ body, names, fromType, rel, onOpenPage }: {
  /** 已剥掉 frontmatter 的正文 */
  body: string;
  names: WikiNameIndex;
  fromType?: WikiPageType;
  /** 当前页面的 rel：正文里相对路径的图片按它所在目录解析 */
  rel?: string;
  onOpenPage: (rel: string) => void;
}) {
  const text = useMemo(() => preprocessWikiLinks(body, names, fromType), [body, names, fromType]);

  return (
    <div className="prose prose-sm prose-neutral max-w-none
                    [&>ul]:pl-4 [&>ol]:pl-4">
      {/* 渲染配置与对话气泡同源（见 MessageBubble）：cjk-friendly 两枚必须排在 gfm 之后，
          否则 `**「小标题」**` 紧贴汉字时强调不生效，裸显成一串星号。
          wiki 内容是本地文件、不含模型输出的原始 HTML，故不挂 rehypeRaw/sanitize。
          remarkWikiBlocks 必须排在 remarkDirective 之后：前者处理后者解析出来的指令节点。 */}
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          remarkCjkFriendly,
          remarkCjkFriendlyGfmStrikethrough,
          remarkMath,
          remarkDirective,
          remarkWikiBlocks,
        ]}
        rehypePlugins={[rehypeKatex]}
        // 默认的 url 清洗只放行 http/https/mailto/tel，会把我们的内部 scheme 洗成空串；
        // 这两个 scheme 是自己刚生成的，直接放行，其余照默认清洗。
        urlTransform={url => (
          url.startsWith(WIKI_LINK_SCHEME) || url.startsWith(WIKI_DANGLING_SCHEME)
            ? url
            : defaultUrlTransform(url)
        )}
        components={{
          a: ({ href, children, ...rest }) => {
            const target = classifyHref(href, names, fromType);
            if (target.kind === 'page') {
              return (
                <a
                  href={href}
                  title={target.rel}
                  onClick={e => { e.preventDefault(); onOpenPage(target.rel); }}
                  className="text-primary no-underline hover:underline cursor-pointer"
                >
                  {children}
                </a>
              );
            }
            if (target.kind === 'dangling') {
              return (
                <span title="这个页面还不存在" className="text-muted-foreground/70 cursor-default">
                  {children}
                </span>
              );
            }
            return <a href={href} {...rest}>{children}</a>;
          },
          div: ({ node: _node, children, ...props }) => {
            const attrs = props as Record<string, string | undefined>;
            const block = attrs['data-wiki-block'];
            if (block === 'grid') {
              const cols = GRID_COLS[attrs['data-cols'] ?? '2'] ?? GRID_COLS['2'];
              return <div className={`my-3 grid gap-3 ${cols}`}>{children}</div>;
            }
            if (block && BLOCK_CLASS[block]) {
              return <div className={BLOCK_CLASS[block]}>{children}</div>;
            }
            return <div {...props}>{children}</div>;
          },
          img: ({ node: _node, src, alt, ...rest }) => (
            <WikiImage src={typeof src === 'string' ? src : undefined} alt={alt} pageRel={rel} {...rest} />
          ),
          code: ({ children }) => (
            <code className="bg-muted rounded px-1 py-0.5 text-[12px] font-mono">{children}</code>
          ),
          pre: ({ children }) => (
            <pre className="not-prose my-3 overflow-x-auto rounded-lg border border-border/70 bg-foreground/[0.04] px-3 py-2.5 text-[12px] leading-relaxed text-foreground/85 font-mono [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit">
              {children}
            </pre>
          ),
          table: ({ children }) => (
            <div className="not-prose my-3 overflow-hidden rounded-lg border border-border/70">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">{children}</table>
              </div>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-foreground/[0.04]">{children}</thead>,
          th: ({ children }) => (
            <th className="text-left font-semibold text-foreground px-3 py-2 border-b border-border whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-border/50 align-top">{children}</td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/**
 * 正文图片：外链原样交给浏览器，wiki 目录内的相对路径走 Rust 读盘转 data URL
 * （asset 白名单是编译期静态的，覆不住运行时自选的 wiki 根）。
 * 读盘期间占位，读失败也占位——正文不该因为一张图缺失而塌掉。
 */
function WikiImage({ src, alt, pageRel, ...rest }: {
  src?: string;
  alt?: string;
  pageRel?: string;
} & ImgHTMLAttributes<HTMLImageElement>) {
  const root = useWikiStore(s => s.root);
  const target = useMemo(() => classifyImageSrc(src, pageRel ?? ''), [src, pageRel]);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (target.kind !== 'local') return;
    if (!root) { setFailed(true); return; }
    let alive = true;
    setDataUrl(null);
    setFailed(false);
    readImage(root, target.rel)
      .then(url => { if (alive) setDataUrl(url); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [root, target]);

  if (target.kind === 'external') {
    return <img src={src} alt={alt ?? ''} className="max-w-full rounded-lg" {...rest} />;
  }
  if (target.kind === 'invalid' || failed) {
    return (
      <span className="inline-flex items-center rounded-lg border border-dashed border-border px-2.5 py-1 text-[12px] text-muted-foreground">
        图片无法显示{alt ? `：${alt}` : ''}
      </span>
    );
  }
  if (!dataUrl) {
    return (
      <span className="inline-flex items-center rounded-lg border border-dashed border-border/70 px-2.5 py-1 text-[12px] text-muted-foreground/70">
        图片加载中…
      </span>
    );
  }
  return <img src={dataUrl} alt={alt ?? ''} title={target.rel} className="max-w-full rounded-lg" {...rest} />;
}
