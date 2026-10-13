/** 主题原生文件契约。逻辑身份仍是 questions/*.md，磁盘保存为 *.tiptap.json。 */
import type { JSONContent } from '@tiptap/react';
import { validateTopicMaterials, type TopicMaterials } from './topicMaterials';
import i18n from '@/i18n';

export interface NativeTopicDocument {
  format: 'reading-topic';
  version: 1;
  /** 完整旧页头（含围栏），保留未知字段、注释与换行。 */
  head: string;
  doc: JSONContent;
  materials?: TopicMaterials;
  /** 研究笔记已删、主题保留：doc 只剩一个空段落。不存在即有研究笔记 */
  noResearchNote?: true;
}

export function parseNativeTopic(text: string): NativeTopicDocument | null {
  if (!text.trimStart().startsWith('{')) return null;
  let value: NativeTopicDocument;
  try { value = JSON.parse(text) as NativeTopicDocument; } catch { return null; }
  if (value?.format !== 'reading-topic') return null;
  if (value.version !== 1 || typeof value.head !== 'string' || value.doc?.type !== 'doc' || !Array.isArray(value.doc.content)) {
    throw new Error(i18n.t('page:topicDoc.unsupportedFormat'));
  }
  if (value.materials !== undefined) validateTopicMaterials(value.materials);
  return value;
}

export function serializeNativeTopic(document: NativeTopicDocument): string {
  return JSON.stringify(document, null, 2) + '\n';
}
