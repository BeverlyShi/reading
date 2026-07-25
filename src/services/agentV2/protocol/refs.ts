/**
 * protocol/refs.ts — ref 命名约定（BEV-361）
 *
 * ref 是 focus、clarify 候选、PendingDecision.options[].id、研究环资源解析共用的同一把钥匙。
 * 本文件之前全仓没有约定，且已开始漂移（测试里 `book:42` 与 `book-1` 并存），
 * 再不定死，研究环（BEV-363）必然发明第二套，届时「校验 ref 真实性」会退化成跨两套命名的
 * 字符串比对。构造与解析一律走本模块，禁止裸拼字符串。
 *
 * 格式：`<kind>:<id>`，章节多带一段 `chapter:<bookId>:<spine href>`。
 * 章节定位用 spine href（必要时由调用方另附 CFI），不用页码或章节序号——
 * CFI/href 才是稳定的跨会话位置标识（见 AGENTS.md「EPUB Lifecycle」）。
 */

export type RefKind = 'book' | 'chapter' | 'message' | 'selection' | 'topic';

export interface ParsedRef {
  kind: RefKind;
  /** book/chapter 为 bookId；message 为 messageId；selection 为 taskId；topic 为 topicId */
  id: string;
  /** 仅 chapter：spine href */
  extra?: string;
}

const KINDS: RefKind[] = ['book', 'chapter', 'message', 'selection', 'topic'];

export function bookRef(bookId: string): string {
  return `book:${bookId}`;
}

export function chapterRef(bookId: string, href: string): string {
  return `chapter:${bookId}:${href}`;
}

export function messageRef(messageId: string): string {
  return `message:${messageId}`;
}

/** 选区随任务冻结，故以 taskId 为身份：同一任务的选区在重放中恒定 */
export function selectionRef(taskId: string): string {
  return `selection:${taskId}`;
}

export function topicRef(topicId: string): string {
  return `topic:${topicId}`;
}

/**
 * 解析 ref；不合约定返回 null（调用方据此剔除，不抛错——模型编造的 ref 是预期输入，
 * 不是异常）。chapter 的 href 允许含冒号，故只切前两段。
 */
export function parseRef(ref: string): ParsedRef | null {
  if (typeof ref !== 'string') return null;
  const firstColon = ref.indexOf(':');
  if (firstColon <= 0) return null;
  const kind = ref.slice(0, firstColon) as RefKind;
  if (!KINDS.includes(kind)) return null;
  const rest = ref.slice(firstColon + 1);
  if (rest === '') return null;
  if (kind !== 'chapter') return { kind, id: rest };
  const secondColon = rest.indexOf(':');
  if (secondColon <= 0 || secondColon === rest.length - 1) return null;
  return { kind, id: rest.slice(0, secondColon), extra: rest.slice(secondColon + 1) };
}

export function isRef(ref: string): boolean {
  return parseRef(ref) !== null;
}
