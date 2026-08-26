import { describe, expect, it } from 'vitest';
import {
  BUILTIN_TEMPLATE_DESCRIPTORS,
  COMPONENT_EXCLUDED_REASON,
  componentDescriptorFromSource,
  parsePresentationComponentSource,
} from '@reading/core/presentation';
import { evaluateTemplate, renderTemplate } from '../canvas/templateEngine';
import { parseComponent } from '../canvas/componentManifest';
import type { CanvasComponent } from '../canvas/componentLibrary';
import type { CanvasTemplate } from '../canvas/templateLibrary';
import {
  buildCanvasPresentationCatalog, getBuiltinTemplateRuntime, missingBuiltinTemplateRuntimes, toComponentDescriptor,
} from '../presentation/catalog';

const AI_READY_COMPONENT = `<!--@component
{
  "name":"指标对比",
  "description":"对比同一单位的多个数值。",
  "accepted_material_kinds":["metric","comparison"],
  "use_when":["至少有两个可比数值"],
  "avoid_when":["单位不一致"],
  "input_schema":{"type":"object","properties":{"items":{"type":"array"}},"required":["items"]},
  "constraints":{"min_items":2,"requires_numeric_values":true},
  "examples":[{"description":"两项指标","data":{"items":[{"label":"A","value":1},{"label":"B","value":2}]}}],
  "fallback_renderer":"table"
}
--><div></div>`;

function component(id: string, source: string): CanvasComponent {
  const parsed = parseComponent(source);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    id,
    name: parsed.manifest.name,
    height: parsed.manifest.height,
    fields: parsed.manifest.fields,
    manifest: parsed.manifest,
    body: parsed.body,
    source,
    version: 1,
    origin: 'user',
    createdAt: 1,
  };
}

describe('Presentation Catalog · 桌面资产适配', () => {
  it('Catalog 的七个内置模板都有可求值、可渲染的真实运行时', () => {
    expect(missingBuiltinTemplateRuntimes()).toEqual([]);
    expect(BUILTIN_TEMPLATE_DESCRIPTORS.map(template => template.id)).toEqual([
      'general', 'chronology', 'comparison', 'hierarchy', 'matrix', 'process', 'spatial',
    ]);

    BUILTIN_TEMPLATE_DESCRIPTORS.forEach(descriptor => {
      const runtime = getBuiltinTemplateRuntime(descriptor.id)!;
      expect(evaluateTemplate(runtime.source).manifest.slotModel).toBe(runtime.slotModel);
      expect(renderTemplate(runtime.source).placements.length).toBeGreaterThan(0);
      expect(descriptor.version).toBe(1);
    });
  });

  it('旧组件不进 AI Catalog，说明完整的组件保留嵌套 JSON 正例', () => {
    const legacy = component('legacy', '<!--@component {"name":"旧组件"} --><div></div>');
    const ready = component('ready', AI_READY_COMPONENT);

    expect(parseComponent(AI_READY_COMPONENT)).toEqual(
      parsePresentationComponentSource(AI_READY_COMPONENT),
    );

    expect(toComponentDescriptor(legacy)).toBeNull();
    expect(toComponentDescriptor(ready)?.examples[0].data).toEqual({
      items: [{ label: 'A', value: 1 }, { label: 'B', value: 2 }],
    });
    expect(toComponentDescriptor(ready)).toEqual(
      componentDescriptorFromSource('ready', AI_READY_COMPONENT),
    );

    const catalog = buildCanvasPresentationCatalog([legacy, ready]);
    expect(catalog.templates).toHaveLength(7);
    expect(catalog.components.map(item => item.id)).toEqual(['ready']);
    expect(catalog.excluded_components).toEqual([
      { name: '旧组件', reason: COMPONENT_EXCLUDED_REASON },
    ]);
    expect(buildCanvasPresentationCatalog([ready]).excluded_components).toBeUndefined();
    expect(catalog.card_capabilities.supported_blocks.map(block => block.type)).toContain('component');
  });

  it('组件的 version / origin 从库里那两列读，不再一律写死 1', () => {
    const republished: CanvasComponent = { ...component('ready', AI_READY_COMPONENT), version: 3 };
    expect(toComponentDescriptor(republished)).toMatchObject({ version: 3, origin: 'user' });
  });

  it('用户模板进 Catalog，排在七个内置之后', () => {
    const template: CanvasTemplate = {
      id: 'tpl-1', name: '我的双栏', slotModel: 'list', source: '({})',
      version: 2, origin: 'user', createdAt: 1,
    };
    const catalog = buildCanvasPresentationCatalog([], [], [template]);
    expect(catalog.templates.map(item => item.id)).toEqual([
      'general', 'chronology', 'comparison', 'hierarchy', 'matrix', 'process', 'spatial', 'tpl-1',
    ]);
    expect(catalog.templates[7]).toMatchObject({
      name: '我的双栏', version: 2, origin: 'user', fallback_template_id: 'general',
    });
  });
});
