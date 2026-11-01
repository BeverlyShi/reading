/**
 * topicDescription — 主题说明（主题即文件夹）：存在主题文件本身的原生 doc 里（2026-09 起这份 doc 一直是空段落）。
 *
 * 首页标题下面那段话：想弄清楚什么、最后要做出什么、对助手有什么要求。助手进这个主题先读它。
 * 只当纯文本段落存取——一行一段，不带标记；旧主题里迁移剩下的空段落读出来就是空串。
 */

import type { JSONContent } from '@tiptap/react';

function textOf(node: JSONContent | undefined): string {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(textOf).join('');
}

/** 原生 doc → 说明文字（段落之间换行，首尾空白去掉） */
export function topicDescriptionOf(doc: JSONContent | undefined): string {
  if (!doc?.content) return '';
  return doc.content.map(textOf).join('\n').trim();
}

/** 说明文字 → 原生 doc：一行一段；空串回到一个空段落（与「主题没有正文」的老样子一致） */
export function topicDescriptionDoc(text: string): JSONContent {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) return { type: 'doc', content: [{ type: 'paragraph' }] };
  return { type: 'doc', content: lines.map(line => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) };
}
