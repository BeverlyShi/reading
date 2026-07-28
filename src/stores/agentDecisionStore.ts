/**
 * agentDecisionStore.ts — clarify / restricted 挂起决策的前端状态（BEV-361 §6）
 *
 * 只管「当前这张卡片」：同一时间最多一张未解决卡片，解决后折叠成一条简短记录。
 * 真正的恢复语义在 agentV2 侧（PendingDecision 落库 + resolvePendingDecision 幂等），
 * 本 store 不复制那套状态，只持有 controller 引用并把用户动作转发过去。
 *
 * 幂等（需求 §6「重复点击或恢复后重放不得重复启动研究任务」）由三层共同保证：
 *  ① 本 store 的 resolving 闸门挡住连点；
 *  ② idempotencyKey 按决策 id 固定生成，重放同键不重复应用；
 *  ③ 仓库层 resolvePendingDecision 已解决的决策直接返回 applied:false。
 */

import { create } from 'zustand';
import type { AgentController, PendingDecision } from '@/services/agentV2';

/** 折叠后的对话记录：保留问题与所选方向 */
export interface ResolvedDecisionRecord {
  id: string;
  question: string;
  choiceLabel: string;
}

interface AgentDecisionStore {
  pending: PendingDecision | null;
  /** 正在提交用户的选择——挡住连点 */
  resolving: boolean;
  /** 已解决的卡片折叠成的记录（当前一条；进入下一张卡片时被替换） */
  resolved: ResolvedDecisionRecord | null;
  controller: AgentController | null;

  /** 绑定当前任务的控制器；换任务时连同旧卡片一起换掉 */
  bind: (controller: AgentController | null) => void;
  /**
   * 展示一张新卡片。新的 PendingDecision 必须替换旧的未解决卡片，
   * 不能形成多个并列等待状态（需求 §6）。
   */
  present: (decision: PendingDecision) => void;
  /** 点击候选项 / 固定动作 */
  choose: (optionId: string) => void;
  /** 在主输入框里补充说明——同样作为对当前卡片的回答 */
  answerWithText: (text: string) => void;
  /** 暂不处理：结束当前挂起任务，卡片不留折叠记录 */
  dismiss: () => void;
}

function labelOf(decision: PendingDecision, optionId: string): string {
  return decision.options.find(option => option.id === optionId)?.label ?? optionId;
}

export const useAgentDecisionStore = create<AgentDecisionStore>((set, get) => ({
  pending: null,
  resolving: false,
  resolved: null,
  controller: null,

  bind: (controller) => {
    // TODO(BEV，见 docs/reviews/agentv2-workflow-repairs-review.md 发现4)：单卡位是本
    // store 的既有设计（同一时间最多一张卡片），完整的排队/多卡展示机制超出本分支范围。
    // 这里只做最小止损：换绑前若已有未解决的 pending 被顶掉，记一条日志，不改变行为——
    // 被顶掉的任务仍会停在 awaiting_* 状态，等下次应用启动的恢复扫描重新捞到它。
    const { pending } = get();
    if (pending) {
      console.warn(`[agentV2] agentDecisionStore.bind: 顶掉未解决的决策卡（decisionId=${pending.id}）`);
    }
    set({ controller, pending: null, resolved: null, resolving: false });
  },

  present: (decision) => set({ pending: decision, resolving: false, resolved: null }),

  choose: (optionId) => {
    const { pending, resolving, controller } = get();
    if (!pending || resolving) return;
    set({ resolving: true });
    // idempotencyKey 绑定「决策 + 选项」：同一决策重复提交同一选择不会二次应用，
    // 而用户改主意换个选项时仍是一次新的解析请求。
    controller?.resolveDecision({ optionId }, `${pending.id}:${optionId}`);
    set({
      pending: null,
      resolving: false,
      resolved: { id: pending.id, question: pending.question, choiceLabel: labelOf(pending, optionId) },
    });
  },

  answerWithText: (text) => {
    const { pending, resolving, controller } = get();
    const freeText = text.trim();
    if (!pending || resolving || freeText === '') return;
    set({ resolving: true });
    controller?.resolveDecision({ freeText }, `${pending.id}:text`);
    set({
      pending: null,
      resolving: false,
      resolved: { id: pending.id, question: pending.question, choiceLabel: freeText },
    });
  },

  dismiss: () => {
    const { pending, controller } = get();
    if (!pending) return;
    // 「暂不处理」= 结束这个挂起任务，不是把卡片藏起来——留着任务空转会让下一张卡片
    // 与它并列等待，正是需求禁止的多卡状态。
    controller?.cancel();
    set({ pending: null, resolving: false, resolved: null });
  },
}));
