/**
 * conversationEnv.ts — 会话环境留痕（主题切换的记忆侧信号）
 *
 * 会话键收敛成全局唯一键（conversationKey.ts）之后，所有主题共用一条 agent_messages：
 * 回灌最近 20 轮时模型看不到任何「用户换了主题」的标记，「这个主题」这类指代只能落到
 * 旧主题的书上。这里给每条 user 消息补一个环境串（写在 agent_messages.env，迁移 v69），
 * 回灌时在环境边界处插一条中性标注。
 *
 * 环境串口径与 ChatPanel 历史层的 env（迁移 v68 加在 ai_conversations 上，由
 * chatUtils.environmentLabel 生成）同义但不同源：service 层不 import UI 层，直接从冻结焦点
 * 派生。用展示名而非 id——标注文案要说人话（「从主题「A」切换到主题「B」」），而 id 拼不出
 * 这句话；代价是改名会多出一条分界，与 ai_conversations.env 的既有取舍一致。
 */

import type { AgentFocus } from './protocol';
import type { AgentMemoryTurn } from './agent/contextAssembly';

/** 书架页（无主题、无当前书）的环境串 */
const SHELF_TAG = 'shelf';

/** 焦点里的书名标签自带书名号（`《活着》`），环境串里只留书名本体 */
function bareTitle(label: string): string {
  return label.replace(/^《|》$/g, '').trim();
}

/**
 * 冻结焦点 → 环境串。主题工作台优先于当前书：工作台入口下 currentBook 本就不冻结
 * （见 appEntry.focusFor），主题才是用户眼里的「我在哪」。
 */
export function environmentTagOf(focus: AgentFocus | undefined): string {
  const topic = focus?.currentTopic?.label?.trim();
  if (topic) return `topic:${topic}`;
  const book = focus?.currentBook?.label ? bareTitle(focus.currentBook.label) : '';
  if (book) return `book:${book}`;
  return SHELF_TAG;
}

/** 环境串 → 标注文案里的人称说法。未知形态原样回吐，不猜。 */
export function describeEnvironmentTag(tag: string): string {
  if (tag.startsWith('topic:')) return `主题「${tag.slice('topic:'.length)}」`;
  if (tag.startsWith('book:')) return `《${tag.slice('book:'.length)}》`;
  if (tag === SHELF_TAG) return '书架';
  return tag;
}

/** 一轮带环境留痕的历史消息（env 缺省 = 旧数据，不知道当时在哪） */
export interface EnvTaggedTurn extends AgentMemoryTurn {
  env?: string;
}

/** 切换标注的措辞：中性陈述事实，不下指令（它混在对话轮里，写成指令会被当成用户要求） */
function switchNote(from: string, to: string): string {
  return `（用户此处从${describeEnvironmentTag(from)}切换到${describeEnvironmentTag(to)}。此后的提问以新的环境为准。）`;
}

/**
 * 在环境边界处插入切换标注。
 *
 * 判据：只比对「相邻两条有 env 的消息」，env 为空的旧数据一律跳过——拿空串去比会在新旧
 * 交界处冒出假边界，把一整段旧历史切碎。currentEnv 给出时，历史末尾与本轮环境不同也补一条：
 * 这正是「上一轮还在主题 A，这一轮切到主题 B」的场景，也是本次修复要救的那一条。
 */
export function annotateEnvSwitches(
  turns: ReadonlyArray<EnvTaggedTurn>,
  currentEnv?: string,
): AgentMemoryTurn[] {
  const out: AgentMemoryTurn[] = [];
  let lastEnv: string | undefined;
  for (const turn of turns) {
    if (turn.env && lastEnv && turn.env !== lastEnv) {
      out.push({ role: 'user', content: switchNote(lastEnv, turn.env) });
    }
    if (turn.env) lastEnv = turn.env;
    out.push({
      role: turn.role,
      content: turn.content,
      ...(turn.messageId ? { messageId: turn.messageId } : {}),
    });
  }
  if (currentEnv && lastEnv && currentEnv !== lastEnv) {
    out.push({ role: 'user', content: switchNote(lastEnv, currentEnv) });
  }
  return out;
}
