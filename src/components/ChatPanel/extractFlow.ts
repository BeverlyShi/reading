import type { ExtractedCard, ExtractedDimension } from '@/services/cardExtractService';
import { isEmptyCard, isEmptyDimensions } from '@/services/cardExtractService';
import type { Section } from '@/services/canvasService';

/**
 * 两段式提炼编排（BEV-368 阶段 2b）。
 *
 * 为什么单独一个模块：第二段与落位判定之间有一条**必须串行**的时序约束，坏掉时是
 * **静默丢数据**。placeCandidateCluster 的 same_as 分支会 (1) 把候选卡渲成文本喂给
 * mergeCards 做整合重写、(2) 结尾 deleteCluster(候选)。如果落位判定与第二段**并行**，
 * 第二段还没回来时候选卡只有结论、sections 为空 → 整合出来的卡天然没有这次的积木；
 * 等第二段回来时 nodeId 已不存在，守卫命中「node 不存在 → 静默放弃」。
 *
 * 结果：积木永久丢失，用户看不到任何提示（这条路径在代码看来不是失败，是正常的守卫命中）。
 *
 * 所以落位判定必须放在第二段的 finally 里。这是一条时序约束，靠代码评审守不住，必须靠
 * 单测守。把编排从 React hook 里提出来正是为了让它可测——沿袭 landing.ts / placement.ts
 * 当初从 ChatPanel 外提的同一理由。
 */

/**
 * 形态判别开关。关掉 = 一切按结论卡处理，行为等同于「只做两段式、不做框架分支」。
 * 若决定 A（两段式）先上线、E（框架分支）跟一个小版本，发版前把它置 false 即可，
 * 不需要回滚任何数据结构（见方案 §3.3）。
 * 当前置 true：开发期保持链路存活，否则框架分支会变成从未跑过的死代码。
 */
export const FRAMEWORK_KIND_ENABLED = true;

/** 两段式编排的外部依赖。全部注入，便于单测用假实现验时序。 */
export interface TwoStageDeps {
  extractLead: (content: string, question?: string) => Promise<ExtractedCard>;
  extractBlocks: (content: string, question: string | undefined, lead: ExtractedCard) => Promise<Section[]>;
  extractDims: (content: string, question: string | undefined, lead: ExtractedCard) => Promise<ExtractedDimension[]>;
  landCard: (lead: ExtractedCard) => Promise<{ clusterId: string; nodeId: string }>;
  patchNodeSections: (nodeId: string, sections: Section[]) => Promise<void>;
  landDimensions: (parentClusterId: string, dims: ExtractedDimension[]) => Promise<string[]>;
  /** 落位判定（内部已 catch，永不抛）。mode 由 kind 决定。 */
  place: (clusterId: string, mode: 'card' | 'framework') => Promise<void>;
  /** 第一段落地成功：解除阻塞 + 视线跟随（阶段 3 接相机）。 */
  onLanded: (clusterId: string, nodeId: string) => void;
  /** 第一段判定为空卡。 */
  onEmpty: () => void;
  /** 第二段开始 / 结束 / 失败（阶段 3 接骨架三态；本期可传空实现）。
   *  onStage2Start 同时给 clusterId——「识别中」标记是簇级的，让调用方直接拿到，
   *  不必自己从 landCard 的结果里用可变变量兜一道（兜漏了是静默不显示 loading）。 */
  onStage2Start: (clusterId: string, nodeId: string) => void;
  onStage2End: (nodeId: string) => void;
  onStage2Failed: (nodeId: string, err: unknown) => void;
}

export interface TwoStageResult {
  clusterId: string;
  nodeId: string;
  /** 第二段 + 落位判定的完整尾巴。调用方 void 掉；单测 await 它验时序。 */
  tail: Promise<void>;
}

/**
 * 跑两段式提炼。第一段落地后即返回（不等第二段）。
 * 第一段失败 → 抛错（调用方提示）；空卡 → 调 onEmpty 后返回 null。
 */
export async function runTwoStageExtract(
  content: string, question: string | undefined, deps: TwoStageDeps,
): Promise<TwoStageResult | null> {
  const lead = await deps.extractLead(content, question);
  if (isEmptyCard(lead)) {
    deps.onEmpty();
    return null;
  }
  // 灰度开关：关闭时一律按结论卡处理，后续一律用这个 kind，不再读 lead.kind。
  const kind = FRAMEWORK_KIND_ENABLED ? lead.kind : 'card';

  const { clusterId, nodeId } = await deps.landCard(lead);
  deps.onLanded(clusterId, nodeId); // 阻塞在此解除，不等第二段
  deps.onStage2Start(clusterId, nodeId);

  const tail = (async () => {
    try {
      try {
        if (kind === 'framework') {
          const dims = await deps.extractDims(content, question, lead);
          if (isEmptyDimensions(dims)) throw new Error('框架维度不足（<2），按第二段失败处理');
          await deps.landDimensions(clusterId, dims);
        } else {
          const sections = await deps.extractBlocks(content, question, lead);
          await deps.patchNodeSections(nodeId, sections);
        }
      } catch (e) {
        deps.onStage2Failed(nodeId, e);
      } finally {
        deps.onStage2End(nodeId);
        // ⚠️ 必须在 finally、必须 await：无论第二段成功还是失败都要跑落位，且必须晚于第二段
        // （见文件头注释）——否则补全失败的卡永远进不了岛，或整合重写吞掉这次的积木。
        await deps.place(clusterId, kind);
      }
    } catch (e) {
      // 防御：deps.place 约定「内部已 catch，永不抛」，但万一违约，tail 仍不能 reject
      // ——调用方 void 掉 tail，一旦 reject 就是 unhandled rejection。
      console.warn('[extractFlow] place 意外抛错（约定内部已 catch，不应发生）:', e);
    }
  })();

  return { clusterId, nodeId, tail };
}
