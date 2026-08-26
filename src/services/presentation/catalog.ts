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
import { getManifest } from '@/services/canvas/templateRuntime';
import type { SlotModel } from '@/services/canvas/templateEngine';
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

/** Catalog 与它背后的模板行一起返回：apply 还要拿源码换运行时，不值得再读一次库。 */
export interface PresentationCatalogContext {
  catalog: PresentationCatalog;
  templates: CanvasTemplate[];
}

export async function readCanvasPresentationContext(): Promise<PresentationCatalogContext> {
  const [components, stylePresets, templates] = await Promise.all([
    listComponents(),
    listPublishedStylePresets(),
    listTemplates(),
  ]);
  return {
    catalog: buildCanvasPresentationCatalog(components, stylePresets, templates),
    templates,
  };
}

export async function readCanvasPresentationCatalog(): Promise<PresentationCatalog> {
  return (await readCanvasPresentationContext()).catalog;
}

/**
 * 用户模板的运行时。源码来自 canvas_templates 那一行，槽位模型以**现在求值出来的**为准
 * （行里那列是发布时写下的），其余字段一律保守缺省：模板源码里没有一个字段说得清「槽位标签
 * 从哪个属性取、参数怎么填」（同 userTemplateDescriptorFromRow 的理由），所以 labelFrom /
 * dataFrom / paramsFrom 全空，canonicalKey 落到 general——它只在合并值没点名模板时兜底。
 */
export function userTemplateRuntime(
  template: CanvasTemplate, slotModel: SlotModel,
): OutlineTemplateSpec {
  return {
    key: 'general',
    canonicalKey: 'general',
    name: template.name,
    slotModel,
    source: template.source,
    labelFrom: () => '',
    dataFrom: () => ({}),
    paramsFrom: () => ({}),
  };
}

/** 模板 id → 运行时；求值不通的登记在 failures 里，由调用方决定怎么报。 */
export interface TemplateRuntimeResolution {
  runtimes: Map<string, OutlineTemplateSpec>;
  failures: Map<string, string>;
}

/**
 * Plan 点名的模板 id 换成可求值的运行时：内置七件直接给，用户模板把源码送进模板 Worker
 * 求一次值（沙箱 + 5 秒上限，同画布渲染那条路；Worker 起不来就是 fail closed 的 reject）。
 * 求值不通 = 这块布局根本长不出来，登记失败让整份 plan 拒掉，不做静默降级——present_outline
 * 是「全成功或零写入」，悄悄换成另一个模板等于给了用户没要过的东西。
 */
export async function resolveTemplateRuntimes(
  ids: Iterable<string>, templates: CanvasTemplate[],
): Promise<TemplateRuntimeResolution> {
  const rows = new Map(templates.map(template => [template.id, template]));
  const runtimes = new Map<string, OutlineTemplateSpec>();
  const failures = new Map<string, string>();
  for (const id of new Set(ids)) {
    const builtin = getBuiltinTemplateRuntime(id);
    if (builtin) {
      runtimes.set(id, builtin);
      continue;
    }
    const row = rows.get(id);
    if (!row) continue;
    try {
      const manifest = await getManifest(row.source);
      runtimes.set(id, userTemplateRuntime(row, manifest.slotModel));
    } catch (error) {
      failures.set(id, error instanceof Error ? error.message : String(error));
    }
  }
  return { runtimes, failures };
}

/** 测试/启动自检用：Catalog 给 AI 的每个内置 id 都必须有真实运行时资产。 */
export function missingBuiltinTemplateRuntimes(): string[] {
  return BUILTIN_TEMPLATE_DESCRIPTORS
    .map(descriptor => descriptor.id)
    .filter(id => !getBuiltinTemplateRuntime(id));
}
