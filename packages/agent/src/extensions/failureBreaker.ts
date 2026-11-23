/**
 * failureBreaker.ts — 重复失败熔断：同样的失败第二次就提醒换办法，对同一个对象第三次直接拦下不执行。
 *
 * 模型碰到失败爱换个写法接着试：读不了的网站换着网址读七次、同一条下载命令连着超时。每次失败都要白等，
 * 读网页一次 10–20 秒、命令超时一次 5 分钟。和 guard.ts 一样写在代码里，不靠提示词让模型自觉。
 *
 * 只算这一次回答（用户每发一句新的话清零），所有工具都适用，「失败」= 工具结果是报错。两种「同样」：
 *  1. 对同一个对象失败：网址参数按网站（host）算，其他工具按参数完全一样算。第 2 次失败附提醒；
 *     之后再对它调用，调用前就拦下（不执行）；
 *  2. 同一件工具报一模一样的错（数字去掉再比，「超时 300 秒」和「超时 280 秒」算一样）：第 2 次只提醒、不拦，
 *     目标不同下次可能就成了。只剩「Command exited with code N」这种没内容的报错不算（grep 没搜到也是退出码 1）。
 * 不整件停用工具：一个网站读不了，不该连别的网站也不让读。
 *
 * FailureBreaker 是纯逻辑，便于单测；failureBreakerExtension 把它挂到 Pi 的 tool_call / tool_result 上。
 */

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import type { Lang } from '../prompt.js';

/** 同样的失败到第几次开始提醒；对同一个对象失败到这个次数后，再调用就拦下 */
export const REPEAT_LIMIT = 2;

/** 参数的稳定写法（键排好序），参数完全一样才算同一个对象 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** 网站名（读网页按网站算）；不是网址返回 null */
function hostOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** 这次调用的「对象」：有网址参数按网站，否则按全部参数 */
export function targetOf(tool: string, input: Record<string, unknown>): { key: string; label: string } {
  const host = hostOf(input.url);
  if (host) return { key: `${tool}|host:${host}`, label: host };
  return { key: `${tool}|args:${stableJson(input)}`, label: '' };
}

/** 报错的指纹：去掉「退出码 N」这一行、数字换成 #、空白压成一个，截前 200 字；剩下是空的返回 null */
export function errorSignature(text: string): string | null {
  const body = text
    .split(/\r?\n/)
    .filter(line => !/^\s*Command exited with code \d+\s*$/.test(line))
    .join(' ')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  return body ? body.slice(0, 200) : null;
}

export interface ToolFailure {
  tool: string;
  input: Record<string, unknown>;
  /** 报错文字 */
  text: string;
}

export class FailureBreaker {
  private byTarget = new Map<string, number>();
  private byError = new Map<string, number>();

  constructor(private readonly lang: Lang = 'zh') {}

  /** 新的一次回答：清零 */
  reset(): void {
    this.byTarget.clear();
    this.byError.clear();
  }

  /** 调用前：对这个对象已经失败够次数了就返回拦下的理由，否则 null */
  check(tool: string, input: Record<string, unknown>): string | null {
    const target = targetOf(tool, input);
    if ((this.byTarget.get(target.key) ?? 0) < REPEAT_LIMIT) return null;
    const what = target.label || (this.lang === 'en' ? 'these exact arguments' : '同样的参数');
    return this.lang === 'en'
      ? `Not run: ${tool} already failed ${REPEAT_LIMIT} times on ${what} in this reply. Don't try it again. Use another approach or source, or tell the user what is blocked and why.`
      : `没有执行：这次回答里 ${tool} 对 ${what} 已经失败 ${REPEAT_LIMIT} 次了，不再尝试。换别的办法或来源，或者告诉用户卡在哪、为什么。`;
  }

  /** 调用失败后记一笔；同样的失败到了次数，返回要附在结果后面的提醒，否则 null */
  recordFailure(failure: ToolFailure): string | null {
    const target = targetOf(failure.tool, failure.input);
    const targetCount = (this.byTarget.get(target.key) ?? 0) + 1;
    this.byTarget.set(target.key, targetCount);
    const signature = errorSignature(failure.text);
    let errorCount = 0;
    if (signature) {
      const key = `${failure.tool}|${signature}`;
      errorCount = (this.byError.get(key) ?? 0) + 1;
      this.byError.set(key, errorCount);
    }
    if (targetCount < REPEAT_LIMIT && errorCount < REPEAT_LIMIT) return null;
    const count = Math.max(targetCount, errorCount);
    return this.lang === 'en'
      ? `This is the ${count === 2 ? '2nd' : `${count}th`} time ${failure.tool} has failed the same way in this reply. Don't retry the same approach (a different URL on the same site or a reworded command counts as the same). Use another approach, or tell the user what is blocked and why.`
      : `这次回答里 ${failure.tool} 已经第 ${count} 次出同样的失败了。不要再用同样的办法试（同一个网站换个网址、同一件事换个写法都算同样的办法）；换个办法，或者告诉用户卡在哪、为什么。`;
  }
}

/** 工具结果里的文字 */
function textOf(content: readonly { type: string; text?: string }[]): string {
  return content.filter(c => c.type === 'text').map(c => c.text ?? '').join('\n');
}

/** 挂到 Pi 上的熔断扩展 */
export function failureBreakerExtension(lang: Lang = 'zh'): ExtensionFactory {
  const breaker = new FailureBreaker(lang);
  // 自己拦下的那几次不再记成失败（拦下的理由里已经说清楚了）
  const blocked = new Set<string>();
  return pi => {
    pi.on('agent_start', async () => {
      breaker.reset();
      blocked.clear();
    });
    pi.on('tool_call', async event => {
      const reason = breaker.check(event.toolName, (event.input ?? {}) as Record<string, unknown>);
      if (!reason) return undefined;
      blocked.add(event.toolCallId);
      return { block: true, reason };
    });
    pi.on('tool_result', async event => {
      if (!event.isError || blocked.has(event.toolCallId)) return undefined;
      const note = breaker.recordFailure({
        tool: event.toolName,
        input: (event.input ?? {}) as Record<string, unknown>,
        text: textOf(event.content),
      });
      return note ? { content: [...event.content, { type: 'text' as const, text: note }] } : undefined;
    });
  };
}
