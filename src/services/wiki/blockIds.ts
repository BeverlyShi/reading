/**
 * blockIds — 段落级的块 id（段落引用 · 形态二）
 *
 * 出处角标要指到源页面的某一段，靠的是写在磁盘上的块 id：段落或标题末尾一个 ` ^k3f9a2`
 * （Obsidian 的块引用语法，`[[页面#^k3f9a2]]` 在 Obsidian 里也认）。只给顶层的段落与标题打，
 * 列表项、引用块、表格里的一律不打——那些块的边界不稳定，改一行就串位。
 *
 * 这里全是纯函数：磁盘 markdown 上的读写口径，编辑器（markdownRoundtrip）、只读渲染
 * （pageView）与角标浮层的段落预览共用同一份，别各写各的。
 */

/** 合法的块 id：6 位小写字母数字（认的时候放宽到 4-12 位，手写的短 id 也认） */
export const BLOCK_ID_RE = /^[a-z0-9]{4,12}$/;

/** 行尾的块 id：空格 + `^` + id，后面只许有空白 */
export const BLOCK_ID_TAIL = /[ \t]\^([a-z0-9]{4,12})[ \t]*$/;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 新块 id。同一页里撞车的概率可以忽略（36^6），撞了也只是两段指向同一处 */
export function newBlockId(): string {
  let out = '';
  for (let i = 0; i < 6; i += 1) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return out;
}

/** 剥掉行尾的 ` ^id`；没有就原样返回 */
export function stripBlockId(text: string): string {
  const m = BLOCK_ID_TAIL.exec(text);
  return m ? text.slice(0, m.index) : text;
}

/** 这一行是不是能打块 id 的顶层块：列表项、引用块、缩进代码都不是 */
export function isBlockIdLine(line: string): boolean {
  if (/^ {4,}|^\t/.test(line)) return false;
  return !/^[ \t]*(?:[-*+]|\d+[.)])[ \t]|^[ \t]*>/.test(line);
}

/** 只读渲染用：把顶层块行尾的 ` ^id` 从显示里剥掉，列表项里的原样留着（那是字面量） */
export function stripBlockIdLine(line: string): string {
  return isBlockIdLine(line) ? stripBlockId(line) : line;
}

/**
 * 从一页 markdown 里找带这个 id 的段落/标题，返回它的文字（去掉 ` ^id`，标题去掉 `#`）。
 * 段落是软换行的多行时，往上连着的非空行一并带上——预览要看得出上下文。
 * 找不到（段落被删了、id 落在列表项上）返回 null，调用方据此把角标画成灰的。
 */
export function findBlockText(markdown: string, blockId: string): string | null {
  if (!BLOCK_ID_RE.test(blockId)) return null;
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = BLOCK_ID_TAIL.exec(lines[i]);
    if (!m || m[1] !== blockId || !isBlockIdLine(lines[i])) continue;
    const last = stripBlockId(lines[i]);
    // 标题自成一块，段落往上收到空行为止
    if (/^[ \t]*#{1,6}[ \t]/.test(last)) return last.replace(/^[ \t]*#{1,6}[ \t]+/, '').trim();
    const out = [last];
    for (let j = i - 1; j >= 0; j -= 1) {
      const line = lines[j];
      if (line.trim() === '' || !isBlockIdLine(line) || /^[ \t]*#{1,6}[ \t]/.test(line)) break;
      out.unshift(line);
    }
    return out.join('\n').trim();
  }
  return null;
}
