/**
 * contextTrim.ts — 发给模型前给历史瘦身：只改这一次请求里的副本，会话文件、界面回放、压缩摘要看到的都是原样。
 *
 * 历史默认原样全量重发，直到 10 万 token 压缩。其中两样东西越积越多、又基本没用了：
 *  1. 每轮的位置行（userContext.ts）：选中文字 2000 字以内原样放在行里，旧的不会被替换。
 *     模型被要求只认最新那一行，旧行只留个开头（「当时在看什么」），选中的长文不再重发。
 *  2. 几轮以前的大工具结果：读过的整篇文章、网页、命令输出。留开头一段和一句说明，要用时模型重新读。
 *
 * 规则只看「这条消息在倒数第几轮之前」：最近 KEEP_RECENT_TURNS 轮（从倒数第 2 句用户的话算起往后）一律原样。
 * 同一条消息一旦被缩短，之后每轮缩成的样子都一样，模型服务的前缀缓存只在边界挪动那一段失效。
 * 写文件、提问、交结果这类结果本来就短，按长度阈值自然不动。
 */

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import type { Lang } from '../prompt.js';
import { USER_CONTEXT_TYPE } from './userContext.js';

/** 最近这么多轮（按用户的话算）原样不动 */
export const KEEP_RECENT_TURNS = 2;
/** 旧位置行超过这么多字才缩短，缩到 CONTEXT_LINE_KEEP 字 */
export const CONTEXT_LINE_MAX = 400;
export const CONTEXT_LINE_KEEP = 300;
/** 旧工具结果的文字超过这么多字才省略，留开头 TOOL_RESULT_KEEP 字 */
export const TOOL_RESULT_MAX = 4000;
export const TOOL_RESULT_KEEP = 1200;

interface TextPart { type: 'text'; text: string }
type Part = TextPart | { type: string; [k: string]: unknown };
/** 只认用到的几个字段（Pi 的 AgentMessage 是一个大联合，这里按结构取） */
export interface Msg {
  role: string;
  customType?: string;
  toolName?: string;
  content?: string | Part[];
  [k: string]: unknown;
}

function isText(part: Part): part is TextPart {
  return part.type === 'text' && typeof (part as TextPart).text === 'string';
}

function textOf(content: Msg['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? []).filter(isText).map(p => p.text).join('\n');
}

function clipChars(text: string, keep: number): string {
  return Array.from(text).slice(0, keep).join('');
}

function shortenContextLine(msg: Msg, lang: Lang): Msg {
  const text = textOf(msg.content);
  const chars = Array.from(text).length;
  if (chars <= CONTEXT_LINE_MAX) return msg;
  const note = lang === 'en' ? '… (earlier location line, shortened)' : '…（较早的位置行，已缩短）';
  return { ...msg, content: `${clipChars(text, CONTEXT_LINE_KEEP)}${note}` };
}

function shortenToolResult(msg: Msg, lang: Lang): Msg {
  if (!Array.isArray(msg.content)) return msg;
  const parts = msg.content;
  const text = textOf(parts);
  const chars = Array.from(text).length;
  const images = parts.filter(p => p.type === 'image').length;
  if (chars <= TOOL_RESULT_MAX && images === 0) return msg;
  const out: Part[] = [];
  if (chars > TOOL_RESULT_MAX) {
    const note = lang === 'en'
      ? `\n[Earlier tool result: ${chars} characters, only the start is kept here. Read it again if you need the rest.]`
      : `\n[较早的工具结果，原有 ${chars} 字，这里只留开头；要用其余部分请重新读取。]`;
    out.push({ type: 'text', text: `${clipChars(text, TOOL_RESULT_KEEP)}${note}` });
  } else if (text) {
    out.push({ type: 'text', text });
  }
  if (images > 0) {
    out.push({
      type: 'text',
      text: lang === 'en' ? `[${images} image(s) from an earlier tool result left out.]` : `[较早的工具结果里有 ${images} 张图，已省略。]`,
    });
  }
  return { ...msg, content: out };
}

/** 历史 → 发给模型的瘦身版（纯函数，便于单测）；没有要改的返回原数组 */
export function trimContext<T extends Msg>(messages: readonly T[], lang: Lang, keepTurns = KEEP_RECENT_TURNS): T[] {
  // 从后往前数到第 keepTurns 句用户的话，它之前的才动
  let seen = 0;
  let boundary = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && ++seen === keepTurns) {
      boundary = i;
      break;
    }
  }
  if (boundary <= 0) return messages as T[];
  let changed = false;
  const out = messages.map((msg, i) => {
    if (i >= boundary) return msg;
    let next: Msg = msg;
    if (msg.role === 'custom' && msg.customType === USER_CONTEXT_TYPE) next = shortenContextLine(msg, lang);
    else if (msg.role === 'toolResult') next = shortenToolResult(msg, lang);
    if (next !== msg) changed = true;
    return next as T;
  });
  return changed ? out : (messages as T[]);
}

export function contextTrimExtension(lang: Lang): ExtensionFactory {
  return pi => {
    pi.on('context', event => {
      const messages = event.messages as unknown as Msg[];
      const trimmed = trimContext(messages, lang);
      return trimmed === messages ? undefined : { messages: trimmed as unknown as typeof event.messages };
    });
  };
}
