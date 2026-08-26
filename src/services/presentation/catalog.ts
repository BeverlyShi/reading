/** 桌面侧资产适配：共享 Catalog 描述不在这里重复定义。 */
import {
  BUILTIN_TEMPLATE_DESCRIPTORS,
  buildPresentationCatalog,
  COMPONENT_EXCLUDED_REASON,
  componentDescriptorFromManifest,
  stylePresetDescriptorFromRow,
  userTemplateDescriptorFromRow,
  type ComponentDescriptor,
  type ExcludedComponentNote,
  type PresentationCatalog,
  type StylePresetDescriptor,
  type StylePresetRow,
  type TemplateDescriptor,
} from '@reading/core/presentation';
import { listComponents, type CanvasComponent } from '@/services/canvas/componentLibrary';
import { listTemplates, type CanvasTemplate } from '@/services/canvas/templateLibrary';
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import {
  BUILTIN_OUTLINE_TEMPLATES,
  type CanonicalOutlineTemplateKey,
  type OutlineTemplateSpec,
} from '@/services/outline/outlineTemplates';

const runtimeTemplates = new Map<CanonicalOutlineTemplateKey, OutlineTemplateSpec>(
  BUILTIN_OUTLINE_TEMPLATES.map(template => [template.canonicalKey, template]),
);

/** Plan 中只存资产 id/version，执行时在这个边界换成可求值的 source。 */
export function getBuiltinTemplateRuntime(id: string): OutlineTemplateSpec | null {
  return runtimeTemplates.get(id as CanonicalOutlineTemplateKey) ?? null;
}

/**
 * 旧组件的说明书只有 name/fields，仍可在 UI 里使用，但不让 AI 猜用途。
 * 只有自然语言选择规则、数据 Schema、正例和降级方案都齐全才进 Catalog。
 */
export function toComponentDescriptor(component: CanvasComponent): ComponentDescriptor | null {
  return componentDescriptorFromManifest(
    component.id, component.manifest, component.origin, component.version,
  );
}

/** 用户模板的选择依据（intents / use_when）暂时给不出，描述符一律保守缺省，见 core 侧注释。 */
export function toUserTemplateDescriptor(template: CanvasTemplate): TemplateDescriptor {
  return userTemplateDescriptorFromRow({
    id: template.id,
    name: template.name,
    version: template.version,
    origin: template.origin,
  });
}

/** AI 要精确到版本地引用，所以每个已发布版本都单独列一条，不只列最新版。 */
export async function listPublishedStylePresets(): Promise<StylePresetDescriptor[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<StylePresetRow[]>(
    `SELECT id, version, name, description, tokens_json, origin
     FROM canvas_style_presets WHERE status = 'published' ORDER BY id, version`,
  );
  return rows.map(stylePresetDescriptorFromRow);
}

export function buildCanvasPresentationCatalog(
  components: CanvasComponent[],
  stylePresets: StylePresetDescriptor[] = [],
  templates: CanvasTemplate[] = [],
): PresentationCatalog {
  const descriptors: ComponentDescriptor[] = [];
  const excluded: ExcludedComponentNote[] = [];
  for (const component of components) {
    const descriptor = toComponentDescriptor(component);
    if (descriptor) descriptors.push(descriptor);
    else {
      excluded.push({
        name: component.manifest?.name || component.name || component.id,
        reason: COMPONENT_EXCLUDED_REASON,
      });
    }
  }
  return buildPresentationCatalog(
    descriptors, excluded, stylePresets, templates.map(toUserTemplateDescriptor),
  );
}

export async function readCanvasPresentationCatalog(): Promise<PresentationCatalog> {
  const [components, stylePresets, templates] = await Promise.all([
    listComponents(),
    listPublishedStylePresets(),
    listTemplates(),
  ]);
  return buildCanvasPresentationCatalog(components, stylePresets, templates);
}

/** 测试/启动自检用：Catalog 给 AI 的每个内置 id 都必须有真实运行时资产。 */
export function missingBuiltinTemplateRuntimes(): string[] {
  return BUILTIN_TEMPLATE_DESCRIPTORS
    .map(descriptor => descriptor.id)
    .filter(id => !getBuiltinTemplateRuntime(id));
}
