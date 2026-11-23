import type { Book } from '@/types/book';
import type { RelationKind } from './localGraph';
import type { WikiPage, WikiPageType } from './wikiIndex';

export type RelationMapNodeType = WikiPageType | 'book';

export interface RelationMapNode {
  id: string;
  type: RelationMapNodeType;
  title: string;
  summary: string;
  page?: WikiPage;
  bookId?: string;
  /** 原文的格式（书库里没有这本书时为空）；照片集在地图上画成小相片 */
  bookFormat?: Book['format'];
  available: boolean;
  outputCitations: number;
  /**
   * 地图上画进哪个主题框：文件实际存放的主题文件夹对应的主题节点 id（`page:<文件夹>/主题.md`）；
   * 不在任何主题文件夹里为空；摘录跟它的原文
   */
  home?: string;
}

export interface RelationMapRelation {
  source: string;
  target: string;
  kind: RelationKind | 'book';
  /** 主题 → 书的 includes 来自替身：书算这个主题的资料，但文件存放在别的主题，地图上摆在存放它的主题里 */
  reference?: boolean;
}

export interface RelationMapEdge {
  id: string;
  source: string;
  target: string;
  relations: RelationMapRelation[];
}

export interface RelationMap {
  nodes: RelationMapNode[];
  edges: RelationMapEdge[];
}

export interface GraphPoint {
  x: number;
  y: number;
}

export type GraphPositions = Record<string, GraphPoint>;
