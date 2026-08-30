/**
 * WikiMarkdown — wiki 正文渲染（问题导向知识库 · 批 2b）
 *
 * 从 WikiPage 抽出来的一份渲染配置，四类页面共用。相比对话气泡多两件事：
 * ① 页头（frontmatter）在传进来之前就被剥掉，永远不泄露到正文；
 * ② `[[名]]` 与相对路径的 .md 链接解析成应用内跳转，解析不到的悬空链接渲染成灰字不可点。
 */

import { useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import {
  WIKI_DANGLING_SCHEME,
  WIKI_LINK_SCHEME,
  classifyHref,
  preprocessWikiLinks,
  type WikiNameIndex,
} from '@/services/wiki/pageView';
import type { WikiPageType } from '@/services/wiki/wikiIndex';

export function WikiMarkdown({ body, names, fromType, onOpenPage }: {
  /** 已剥掉 frontmatter 的正文 */
  body: string;
  names: WikiNameIndex;
  fromType?: WikiPageType;
  onOpenPage: (rel: string) => void;
}) {
  const text = useMemo(() => preprocessWikiLinks(body, names, fromType), [body, names, fromType]);

  return (
    <div className="prose prose-sm prose-neutral max-w-none
                    [&>ul]:pl-4 [&>ol]:pl-4">
      {/* 渲染配置与对话气泡同源（见 MessageBubble）：cjk-friendly 两枚必须排在 gfm 之后，
          否则 `**「小标题」**` 紧贴汉字时强调不生效，裸显成一串星号。
          wiki 内容是本地文件、不含模型输出的原始 HTML，故不挂 rehypeRaw/sanitize。 */}
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough]}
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
