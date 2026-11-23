/**
 * WikiMarkdown — wiki 正文渲染（问题导向知识库 · 批 2b，富渲染批 2c）
 *
 * 从 WikiPage 抽出来的一份渲染配置，四类页面共用。相比对话气泡多几件事：
 * ① 页头（frontmatter）在传进来之前就被剥掉，永远不泄露到正文；
 * ② `[[名]]` 与相对路径的 .md 链接解析成应用内跳转，解析不到的悬空链接渲染成灰字不可点；
 * ③ 公式（`$...$` / `$$...$$`）、四种容器块（grid/card/note/excerpt）、wiki 目录内的本地图片。
 * 容器块样式与图片组件抽到了 wikiBlockStyles / WikiInlineImage，编辑态的 NodeView 共用同一份。
 */

import type { PeekOpenOptions } from './peekContext';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Blocks } from '@/components/ui/icons';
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
  preprocessWikiLinks,
  resolveName,
  type WikiNameIndex,
} from '@/services/wiki/pageView';
import { remarkWikiBlocks } from '@/services/wiki/remarkWikiBlocks';
import { cn } from '@/lib/utils';
import type { OpenBook } from './peekContext';
import { BLOCK_CLASS, gridClass } from './wikiBlockStyles';
import { WikiInlineImage } from './WikiInlineImage';
import { IMAGE_SIZE_PERCENT, splitImageAlt } from '@/services/wiki/imageSize';
import { BookCitationMark, BookLinkIcon } from './BookCitationMark';
import { PagePreviewHint } from './LinkHint';
import { openFeedItemTab } from '@/stores/feedTabRequestStore';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { MODULE_FENCE_LANG } from '@reading/core/wikiModuleFence';
import { PHOTO_FENCE_LANG, parsePhotoFence, type PhotoModuleAttrs } from '@reading/core/wikiPhotoFence';
import { PhotoModuleView } from '@/components/photos/PhotoModuleView';
// 顶层 katex 是 0.18（内部类名全带 katex- 前缀），rehype-katex 7 自带的是 0.16，两者 markup
// 与样式对不上。别名固定指向 rehype-katex 实际解析到的那一份 CSS，见 vite/vitest config。
import 'katex-rehype.css';

/** 代码块信息串（react-markdown 放在 code 元素的 data.meta 上）→ 模块标题；取不到给空串 */
function moduleTitleOf(meta: unknown): string {
  if (typeof meta !== 'string') return '';
  try {
    const parsed: unknown = JSON.parse(meta);
    const title = parsed && typeof parsed === 'object' ? (parsed as { title?: unknown }).title : undefined;
    return typeof title === 'string' ? title.trim() : '';
  } catch {
    return '';
  }
}

/** 照片模块的代码块（信息串在 data.meta、块体是文字子节点）→ 属性；拼回围栏原样解析，坏块返回 null */
function photoAttrsOfCode(code: { data?: { meta?: unknown }; children?: unknown[] }): PhotoModuleAttrs | null {
  const meta = typeof code.data?.meta === 'string' ? code.data.meta : '';
  const text = (code.children ?? [])
    .map(child => (child && typeof child === 'object' && 'value' in child && typeof child.value === 'string' ? child.value : ''))
    .join('')
    .replace(/\n$/, '');
  return parsePhotoFence(`\`\`\`${PHOTO_FENCE_LANG}${meta ? ` ${meta}` : ''}\n${text}\n\`\`\``);
}

/** 只读视图里的自定义模块：不跑代码、不露源码，只画一张小卡说明这里有个模块 */
function ModuleCard({ title }: { title: string }) {
  const { t } = useTranslation('editor');
  return (
    <div className="not-prose my-3 flex items-center gap-2 rounded-lg border border-border-soft bg-foreground/[0.04] px-3 py-2.5 text-xs text-muted-foreground">
      <Blocks className="size-3 shrink-0" />
      <span className="truncate">{title ? t('module.placeholderWithTitle', { title }) : t('module.placeholder')}</span>
    </div>
  );
}

export function WikiMarkdown({ body, names, fromType, rel, onOpenPage, onOpenBook }: {
  /** 已剥掉 frontmatter 的正文 */
  body: string;
  names: WikiNameIndex;
  fromType?: WikiPageType;
  /** 当前页面的 rel：正文里相对路径的图片按它所在目录解析 */
  rel?: string;
  onOpenPage: (rel: string, opts?: PeekOpenOptions) => void;
  onOpenBook?: OpenBook;
}) {
  const { t } = useTranslation('editor');
  const text = useMemo(() => preprocessWikiLinks(body, names, fromType, rel), [body, names, fromType, rel]);

  return (
    <div className="prose prose-sm prose-neutral wiki-lists wiki-headings max-w-none
                    [&_ul]:ps-6 [&_ol]:ps-6 [&_li]:ps-0.5 [&_li>p]:my-0 [&_li>p+p]:mt-2 [&_li>ul]:my-1 [&_li>ol]:my-1">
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
            const target = classifyHref(href, names, fromType, rel);
            // 出处角标：阅读态只画序号并能跳过去，浮层（预览、去掉出处）是编辑态的事
            if (target.kind !== 'external' && target.blockId) {
              const to = target.kind === 'page' ? target.rel : null;
              return (
                <sup
                  title={to ?? t('link.sourcePageMissing')}
                  onClick={to ? () => onOpenPage(to) : undefined}
                  className={cn(
                    'mx-px text-tiny align-super',
                    to ? 'text-link cursor-pointer hover:underline' : 'text-fg-4',
                  )}
                >
                  {children}
                </sup>
              );
            }
            if (target.kind === 'feed') {
              // 订阅条目角标：点了在订阅 › 动态 的标签栏里开原文（阅读态不出浮层，与页面出处角标一致）
              return (
                <sup
                  title={t('link.feedSource')}
                  onClick={() => openFeedItemTab(target.itemId)}
                  className="mx-px cursor-pointer rounded-sm bg-link/10 px-1 text-tiny align-super text-link"
                >
                  {children}
                </sup>
              );
            }
            if (target.kind === 'book') {
              const open = onOpenBook
                ? () => { if (target.position) onOpenBook(target.bookId, { position: target.position }); else onOpenBook(target.bookId); }
                : undefined;
              // 标签空着 = 摘录条目的段尾角标（preprocessWikiLinks 留的记号），画成小图标
              if (!children || (Array.isArray(children) && children.length === 0)) {
                return <BookCitationMark position={target.position} onOpen={open} />;
              }
              return open ? <a href={href} title={t('link.readBook')}
                onClick={event => { event.preventDefault(); open(); }}
                className="text-link no-underline hover:underline cursor-pointer">{children}<BookLinkIcon /></a>
                : <span title={t('bookCitation.unavailable')} className="text-fg-4">{children}</span>;
            }
            if (target.kind === 'page') {
              const page = resolveName(names, target.rel);
              const link = (
                <a
                  href={href}
                  title={page ? undefined : target.rel}
                  onClick={e => { e.preventDefault(); onOpenPage(target.rel, { background: e.metaKey || e.ctrlKey, beside: e.shiftKey }); }}
                  className="text-link no-underline hover:underline cursor-pointer"
                >
                  {children}
                </a>
              );
              // 悬停出预览卡，与编辑器里的链接同一张
              return page ? <PagePreviewHint page={page}>{link}</PagePreviewHint> : link;
            }
            if (target.kind === 'dangling') {
              return (
                <span title={t('link.pageMissing')} className="text-fg-4 cursor-default">
                  {children}
                </span>
              );
            }
            return <a href={href} {...rest} className="text-link no-underline hover:underline">{children}</a>;
          },
          div: ({ node: _node, children, ...props }) => {
            const attrs = props as Record<string, string | undefined>;
            const block = attrs['data-wiki-block'];
            if (block === 'grid') {
              return <div className={gridClass(attrs['data-cols'])}>{children}</div>;
            }
            if (block && BLOCK_CLASS[block]) {
              return <div className={BLOCK_CLASS[block]}>{children}</div>;
            }
            return <div {...props}>{children}</div>;
          },
          // 同编辑态：独占一行居中，alt 末尾的 `|small` 之类是三档宽度（见 imageSize）
          img: ({ node: _node, src, alt, ...rest }) => {
            const { alt: caption, size } = splitImageAlt(alt);
            return (
              <span className="mx-auto my-2 block max-w-full" style={{ width: size ? `${IMAGE_SIZE_PERCENT[size]}%` : 'fit-content' }}>
                <WikiInlineImage
                  src={typeof src === 'string' ? src : undefined}
                  alt={caption ?? undefined}
                  pageRel={rel}
                  {...rest}
                  className={size ? 'block w-full rounded-lg' : 'block max-w-full rounded-lg'}
                />
              </span>
            );
          },
          code: ({ children }) => (
            <code className="bg-muted rounded-xs px-1 py-0.5 text-meta font-mono">{children}</code>
          ),
          pre: ({ node, children }) => {
            const code = node?.children[0];
            const lang = code?.type === 'element' ? code.properties.className : undefined;
            if (Array.isArray(lang) && lang.includes(`language-${MODULE_FENCE_LANG}`)) {
              return <ModuleCard title={moduleTitleOf((code as { data?: { meta?: unknown } }).data?.meta)} />;
            }
            if (Array.isArray(lang) && lang.includes(`language-${PHOTO_FENCE_LANG}`)) {
              const attrs = photoAttrsOfCode(code as { data?: { meta?: unknown }; children?: unknown[] });
              if (attrs) return <PhotoModuleView attrs={attrs} readOnly onOpenAlbum={onOpenBook ? bookId => onOpenBook(bookId) : undefined} />;
            }
            return (
              <pre className="not-prose my-3 overflow-x-auto rounded-lg border border-border-soft bg-foreground/[0.04] px-3 py-2.5 text-xs leading-prose text-fg-2 font-mono [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit">
                {children}
              </pre>
            );
          },
          table: ({ children }) => (
            <div className="not-prose my-3 overflow-hidden rounded-lg border border-border-soft">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">{children}</table>
              </div>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-foreground/[0.04]">{children}</thead>,
          th: ({ children }) => (
            <th className="text-left font-semibold text-foreground px-3 py-2 border-b border-border whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-border-soft align-top">{children}</td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
