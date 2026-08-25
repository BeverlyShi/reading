/**
 * tools/reviseOutline.ts — revise_outline 的工具语义层。
 *
 * 这一层只做三件事：把模型给的 ops 归一成数组（它偶尔会把数组塞成 JSON 字符串）、拦掉
 * 一眼就不合法的形状、把落库时的中文报错原样带回去。**深校验一律不在这里做**——8 原语的
 * 规则只有 outline/ops.ts 那一份，工具层再抄一遍必然漂移。
 *
 * 写入本身发生在 app 渲染进程（deps.writeOutline → commands/outline.writeOutlineRevision），
 * 无头侧不执行这件工具，只把调用转发给在跑的 app。
 */

import { asString } from './args.js';
import { countOutline, requireTopicName } from './readOutline.js';
import {
  McpToolError,
  type McpOutlineWriteDeps,
  type McpToolDeps,
} from './types.js';
import type { OutlineOp, OutlineSnapshot } from '../outline/types.js';

const OP_NAMES = ['add', 'remove', 'update', 'move', 'merge', 'split', 'link', 'unlink'] as const;

/**
 * ops 归一：认数组，也认「整个数组被序列化成一个字符串」这种常见走样。
 * 只校验最外层形状（是数组、每项是对象、op 是这八个之一），剩下的交给 applyOps。
 */
function parseOps(value: unknown): OutlineOp[] {
  let raw = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new McpToolError('ops 不是合法的 JSON：它应该是一个原语数组，不是一段文本。');
    }
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new McpToolError(
      'ops 必须是一个非空的原语数组，一次修订至少给一条操作'
      + `（可用的 op：${OP_NAMES.join(' / ')}）。`,
    );
  }
  return raw.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new McpToolError(`第 ${i + 1} 条操作不是对象，ops 的每一项都得是一条原语。`);
    }
    const name = asString((item as { op?: unknown }).op).trim();
    if (!(OP_NAMES as readonly string[]).includes(name)) {
      throw new McpToolError(
        `第 ${i + 1} 条操作的 op 是「${name || '(空)'}」，不在八个原语里：${OP_NAMES.join(' / ')}。`,
      );
    }
    return item as OutlineOp;
  });
}

/**
 * 提交一轮修订：一串原语 + 一句人话说明 = 一个版本。整批原子——有一条不合法整批都不落库，
 * 报错原样回给模型（它得据此改正重发，吞掉就等于让它对着黑箱猜）。
 */
export async function reviseOutline(
  args: Record<string, unknown>,
  deps: McpToolDeps & McpOutlineWriteDeps,
): Promise<unknown> {
  const topicId = asString(args.topic_id ?? args.topicId).trim();
  if (!topicId) throw new McpToolError('缺少 topic_id 参数：原样抄自 browse_library 或 read_outline。');

  const note = asString(args.note).trim();
  if (!note) {
    throw new McpToolError(
      '缺少 note 参数：每一版修订都要一句人话说明（会进版本历史，用户回滚时靠它认版本），'
      + '例如「新增议题『政策工具』，挪入 3 个观点，并补充 2 条讨论中已经展开的机制」。',
    );
  }

  const ops = parseOps(args.ops);
  const topicName = await requireTopicName(deps, topicId);

  let revision: { seq: number; snapshot: OutlineSnapshot };
  try {
    revision = await deps.writeOutline(topicId, ops, note);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new McpToolError(
      `这一批修订没有生效，一条都没落库（整批原子）。原因：\n${reason}\n`
      + '改正后把整批 ops 重发一次；节点 id 存疑就先 read_outline 看一眼现状。',
    );
  }

  // 投影失败不能把已经写成的这一版说成失败：内容在库里，只是画布这一帧没跟上
  let projectionNote: string | null = null;
  try {
    await deps.projectOutline(topicId);
  } catch (e) {
    projectionNote = `大纲已保存，但画布投影这一步出了问题：${e instanceof Error ? e.message : String(e)}。`
      + '内容没丢，如实告诉用户，让他在 app 里重开一次这个主题的画布。';
  }

  return {
    topic_id: topicId,
    topic: topicName,
    version: revision.seq,
    applied_ops: ops.length,
    note,
    counts: countOutline(revision.snapshot),
    confirmation: `已把 ${ops.length} 条修订应用到主题「${topicName}」的大纲，记为第 ${revision.seq} 版。`
      + '画布会按新的大纲自动重渲，不需要再调别的工具。',
    ...(projectionNote ? { projection_warning: projectionNote } : {}),
  };
}
