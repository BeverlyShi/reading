/**
 * 模板库的七个内置样例。只做 UI 适配，可执行 source 的唯一来源是
 * outlineTemplates，避免模板库和 AI Catalog 各维护一套资产。
 */
import {
  BUILTIN_OUTLINE_TEMPLATES, type CanonicalOutlineTemplateKey, type LegacyOutlineTemplateKey,
} from '@/services/outline/outlineTemplates';
import type { SlotModel } from './templateEngine';

export interface TemplateSample {
  key: CanonicalOutlineTemplateKey | LegacyOutlineTemplateKey | 'tree';
  name: string;
  slotModel: SlotModel;
  source: string;
}

export const TEMPLATE_SAMPLES: TemplateSample[] = BUILTIN_OUTLINE_TEMPLATES.map(template => ({
  key: template.canonicalKey === 'general'
    ? 'grid'
    : template.canonicalKey === 'chronology'
      ? 'timeline'
      : template.canonicalKey === 'hierarchy'
        ? 'tree'
        : template.canonicalKey,
  name: template.name,
  slotModel: template.slotModel,
  source: template.source,
}));
