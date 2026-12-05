/**
 * AgentMarkdown.tsx — 助手回复的 Markdown 渲染，带缓存。
 *
 * 流式输出时回复每帧都在变长；整段交给 ReactMarkdown 等于每帧把整段重新解析一遍，越长越慢。
 * 这里把回复按顶层段落切块，每块单独 memo：写完的块不再解析，每帧只重新解析正在写的最后一块。
 * 历史回复的文字不变，整块直接命中 memo。
 *
 * 切块规则（保证和整段解析渲染出来一样）：只在空行处切，且空行后的下一行顶格（不缩进，
 * 缩进的是列表项的续段，切开会被当成代码块）、不是列表项开头；代码围栏里的空行不切；
 * 有引用式链接定义或脚注的回复不切。
 * react-markdown 不包外层元素，各块渲染出的节点仍是 .ag-md 的直接子元素，样式不受影响。
 */

import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { openUrl } from '@/platform';

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** 列表项开头：松散列表（项之间有空行）不切，否则一个列表会被拆成几个 */
const LIST_ITEM = /^([-+*]|\d{1,9}[.)])(\s|$)/;
/** 引用式链接定义、脚注：定义和引用可能隔着几段，切开就对不上，这种回复整段解析 */
const CROSS_REF = /^ {0,3}\[[^\]]+\]:|\[\^[^\]]+\]/m;

/** 按顶层段落切块；拼回去（块之间补一个空行）与原文等价 */
export function splitMarkdownBlocks(text: string): string[] {
  if (CROSS_REF.test(text)) return [text];
  const lines = text.split('\n');
  const chunks: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  let blank = false;
  for (const line of lines) {
    const m = FENCE.exec(line);
    if (fence) {
      cur.push(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null;
      continue;
    }
    if (!line.trim()) {
      blank = true;
      cur.push(line);
      continue;
    }
    if (blank && /^\S/.test(line) && !LIST_ITEM.test(line) && cur.some(l => l.trim())) {
      chunks.push(cur.join('\n'));
      cur = [];
    }
    blank = false;
    if (m) fence = m[1];
    cur.push(line);
  }
  if (cur.length) chunks.push(cur.join('\n'));
  return chunks;
}

const REMARK_PLUGINS = [remarkGfm];
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={e => {
        e.preventDefault();
        if (href && /^https?:/i.test(href)) void openUrl(href);
      }}
    >
      {children}
    </a>
  ),
};

/** 一块（测试里也拿它整段渲染做对照） */
export const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>{text}</ReactMarkdown>;
});

export const AgentMarkdown = memo(function AgentMarkdown({ text }: { text: string }) {
  const blocks = splitMarkdownBlocks(text);
  return (
    <div className="ag-md">
      {blocks.map((b, i) => <MarkdownBlock key={i} text={b} />)}
    </div>
  );
});
