/**
 * ConversationCanvas 共享类型 —— 从 index.tsx 抽出（结构重构，零行为改动）。
 */
import type { CanvasScope } from '@/services/canvasService';

export interface ConversationCanvasProps {
  /** 画布范围：book 镜头（单书）或 project 镜头（主题全景）。 */
  scope: CanvasScope;
  /** BEV-211：左侧阅读面板当前占用宽度（px，关=0）。变化时画布按容器宽度反向平移视口，把内容钉在原地（翻书不晃）。 */
  readingPanelWidth?: number;
}
