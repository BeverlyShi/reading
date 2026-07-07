/**
 * ConversationCanvas 共享类型 —— 从 index.tsx 抽出（结构重构，零行为改动）。
 */
import type { CanvasScope } from '@/services/canvasService';

/** 框选加入（策展）选中集：游离节点 id + 簇 id。 */
export interface CuratePicks { nodeIds: string[]; clusterIds: string[] }

export interface ConversationCanvasProps {
  /** book 镜头：单书画布（现状）。与 scope 二选一。 */
  bookId?: string;
  /** 通用范围（BEV-176 / B-2）：book 镜头或 project 镜头（项目全景）。优先于 bookId。 */
  scope?: CanvasScope;
  /**
   * 框选加入态（BEV-160 / D · AC1）：传入即进入「策展选择」只读模式——
   * 左键拖拽框选节点/簇（中键/右键平移），底部确认「加入研究画布」。不可编辑/连线/删除。
   */
  curate?: {
    bookTitle: string;
    onConfirm: (picks: CuratePicks) => void;
    onCancel: () => void;
  };
  /** BEV-160 就近直达（AC2 ①）：全景里 book 锚领地「阅读这本」→ 切到来源书阅读。 */
  /** seekMs（BEV-250）：转写来源「看原文」时携带时间码（毫秒），父层据此把转写阅读器跳到这一刻。 */
  onReadSource?: (bookId: string, seekMs?: number) => void;
  /** BEV-211：左侧阅读面板当前占用宽度（px，关=0）。变化时画布按容器宽度反向平移视口，把内容钉在原地（翻书不晃）。 */
  readingPanelWidth?: number;
  /** BEV-249 聚焦 dim：只看某本书时，其他书的节点/簇/连线变暗（位置不动）。null = 看全部。 */
  focusBookId?: string | null;
  /** 空状态 CTA「打开研究助手」：展开右侧 Agent 栏（把路铺到底，不再指望面板恰好开着）。 */
  onOpenAgent?: () => void;
}
