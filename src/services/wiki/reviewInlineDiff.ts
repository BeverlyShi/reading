/**
 * reviewInlineDiff — 一段之内的逐词 diff（AI 改动批注改版）
 *
 * reviewDiff 只告诉我们「哪一段被改写了」；正文里要把改了的那几个字标出来（旧字划掉、新字标蓝），
 * 就得在段落内部再比一次。切词口径：拉丁字母 / 数字连成一个词，空白连成一段，其余（汉字、标点）一字一个；
 * 行内的原子节点（页面链接之类）由调用方折成一个词传进来。
 *
 * 比法是 LCS，比完做两步整理，免得标得七零八落：
 *   · 夹在两处改动之间、只有一两个字的相同片段并进改动；
 *   · 改动占了大半段（相同的不到四成），干脆整段算「删旧换新」。
 * 段落一般几十到几百个词；词数乘积超过上限也直接整段替换，不做 O(n·m) 的表。
 */

export type InlineOp =
  | { kind: 'equal'; a: [number, number]; b: [number, number] }
  | { kind: 'delete'; a: [number, number] }
  | { kind: 'insert'; b: [number, number] };

/** 切词：拉丁词与数字成段、空白成段、汉字与标点一字一个 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9_À-ɏ]+|\s+|./gsu)) tokens.push(match[0]);
  return tokens;
}

const MAX_CELLS = 4_000_000;

function lcsOps(a: string[], b: string[]): InlineOp[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const raw: Array<'e' | 'd' | 'i'> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { raw.push('e'); i++; j++; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { raw.push('d'); i++; }
    else { raw.push('i'); j++; }
  }
  while (i < n) { raw.push('d'); i++; }
  while (j < m) { raw.push('i'); j++; }
  return groupOps(raw);
}

/** 逐词的 e/d/i 流归并成区间；同一处的删与增排成「先删后增」 */
function groupOps(raw: Array<'e' | 'd' | 'i'>): InlineOp[] {
  const ops: InlineOp[] = [];
  let ai = 0;
  let bi = 0;
  let k = 0;
  while (k < raw.length) {
    if (raw[k] === 'e') {
      const a0 = ai;
      const b0 = bi;
      while (k < raw.length && raw[k] === 'e') { ai++; bi++; k++; }
      ops.push({ kind: 'equal', a: [a0, ai], b: [b0, bi] });
      continue;
    }
    const a0 = ai;
    const b0 = bi;
    while (k < raw.length && raw[k] !== 'e') {
      if (raw[k] === 'd') ai++;
      else bi++;
      k++;
    }
    if (ai > a0) ops.push({ kind: 'delete', a: [a0, ai] });
    if (bi > b0) ops.push({ kind: 'insert', b: [b0, bi] });
  }
  return ops;
}

function textLength(tokens: string[], [from, to]: [number, number]): number {
  let length = 0;
  for (let k = from; k < to; k++) length += tokens[k].length;
  return length;
}

/** 两处改动之间只隔一两个字（或只隔空白）的相同片段并进改动，读起来是一整处 */
function absorbShortEquals(ops: InlineOp[], a: string[]): InlineOp[] {
  const marked: Array<'e' | 'd' | 'i'> = [];
  ops.forEach((op, index) => {
    if (op.kind === 'equal') {
      const between = index > 0 && index < ops.length - 1;
      const short = textLength(a, op.a) <= 2 || a.slice(...op.a).every(token => !token.trim());
      const absorb = between && short;
      for (let k = op.a[0]; k < op.a[1]; k++) marked.push(absorb ? 'd' : 'e');
      if (absorb) for (let k = op.b[0]; k < op.b[1]; k++) marked.push('i');
    } else if (op.kind === 'delete') {
      for (let k = op.a[0]; k < op.a[1]; k++) marked.push('d');
    } else {
      for (let k = op.b[0]; k < op.b[1]; k++) marked.push('i');
    }
  });
  return groupOps(marked);
}

/**
 * 两段词序列的逐词 diff。返回的操作按新段的顺序排好；整段替换时就是一删一增。
 * 两边完全相同（比如只改了格式）返回一个 equal（或空数组）。
 */
export function diffInline(a: string[], b: string[]): InlineOp[] {
  const whole = (): InlineOp[] => [
    ...(a.length ? [{ kind: 'delete' as const, a: [0, a.length] as [number, number] }] : []),
    ...(b.length ? [{ kind: 'insert' as const, b: [0, b.length] as [number, number] }] : []),
  ];
  if (a.length * b.length > MAX_CELLS) return whole();
  const ops = absorbShortEquals(lcsOps(a, b), a);
  const kept = ops.reduce((sum, op) => sum + (op.kind === 'equal' ? textLength(a, op.a) : 0), 0);
  const total = Math.max(a.join('').trim().length, b.join('').trim().length);
  if (total > 0 && kept / total < 0.4) return whole();
  return ops;
}

// ── 批注卡上的一句话摘要 ─────────────────────────────────────────────────────

interface JsonNode { type?: string; text?: string; attrs?: Record<string, unknown> | null; content?: JsonNode[] }

/** 原子节点（页面链接、换行等）在 diff 里的样子：一个私用区字符打头 + 显示名，整个算一个词 */
export function atomToken(attrs: Record<string, unknown> | null | undefined): string {
  const label = attrs?.alias ?? attrs?.label ?? attrs?.target ?? attrs?.title ?? '';
  return `${typeof label === 'string' ? label : ''}`;
}

/** 文档 JSON 的纯文本：文字原样、原子节点折成显示名、块与块之间一个换行 */
export function plainTextOfJson(node: JsonNode): string {
  const parts: string[] = [];
  const walk = (current: JsonNode) => {
    if (current.type === 'text') { parts.push(current.text ?? ''); return; }
    if (!current.content) {
      if (current.attrs && current.type !== 'paragraph' && current.type !== 'heading') {
        const label = atomToken(current.attrs).slice(1);
        if (label) parts.push(label);
      }
      return;
    }
    current.content.forEach(walk);
    if (current.content.some(child => child.type === 'text')) parts.push('\n');
  };
  walk(node);
  return parts.join('').replace(/\n+$/, '');
}

export interface ChangeGist {
  /** 被删掉 / 换掉的字（截短） */
  removed?: string;
  /** 新加 / 换上的字（截短） */
  added?: string;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 改写的那一句摘要：取第一处改动的旧字与新字；两边纯文本一样（只改了格式）返回 null */
export function rewriteGist(oldText: string, newText: string, max = 24): ChangeGist | null {
  if (oldText === newText) return null;
  const a = tokenize(oldText);
  const b = tokenize(newText);
  const ops = diffInline(a, b);
  const first = ops.findIndex(op => op.kind !== 'equal');
  if (first < 0) return null;
  const gist: ChangeGist = {};
  for (let k = first; k < ops.length && k <= first + 1; k++) {
    const op = ops[k];
    if (op.kind === 'delete' && gist.removed === undefined && gist.added === undefined) gist.removed = clip(a.slice(...op.a).join(''), max);
    else if (op.kind === 'insert' && gist.added === undefined) gist.added = clip(b.slice(...op.b).join(''), max);
    else break;
  }
  return gist;
}

/** 整段新增 / 删除的摘要：段首几个字 */
export function blockGist(text: string, max = 28): string {
  return clip(text, max);
}
