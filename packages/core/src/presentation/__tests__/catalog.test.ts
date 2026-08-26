import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CARD_CONTENT_CAPABILITIES,
  BUILTIN_TEMPLATE_DESCRIPTORS,
  PRESENTATION_CATALOG_VERSION,
  buildPresentationCatalog,
  stylePresetDescriptorFromRow,
  userTemplateDescriptorFromRow,
} from '../catalog.js';
import type { ComponentDescriptor, StylePresetDescriptor } from '../types.js';

const component = (id: string): ComponentDescriptor => ({
  id, version: 1, name: id, origin: 'user', description: '测试组件',
  accepted_material_kinds: ['metric'], use_when: ['有数值'], avoid_when: ['无数值'],
  input_schema: { type: 'object', properties: {} }, constraints: {},
  examples: [{ description: '示例', data: {} }], fallback_renderer: 'paragraph',
});

const preset = (id: string, version = 1): StylePresetDescriptor => ({
  id, version, name: id, origin: 'user', description: '测试预设',
  tokens: { '--canvas-bg': '#fff8f0' },
});

describe('presentation catalog', () => {
  it('无组件 Catalog 版本是由资产稳定计算的正整数', () => {
    expect(PRESENTATION_CATALOG_VERSION).toBeGreaterThan(0);
    expect(PRESENTATION_CATALOG_VERSION).toBe(buildPresentationCatalog().catalog_version);
    expect(BUILTIN_TEMPLATE_DESCRIPTORS.map(template => template.id)).toEqual([
      'general',
      'chronology',
      'comparison',
      'hierarchy',
      'matrix',
      'process',
      'spatial',
    ]);
  });

  it('所有专用模板都有可解析的 general 兜底', () => {
    const ids = new Set(BUILTIN_TEMPLATE_DESCRIPTORS.map(template => template.id));
    for (const template of BUILTIN_TEMPLATE_DESCRIPTORS) {
      if (template.id === 'general') {
        expect(template.fallback_template_id).toBeNull();
      } else {
        expect(template.fallback_template_id).toBe('general');
        expect(ids.has(template.fallback_template_id as string)).toBe(true);
      }
    }
  });

  it('用户模板排在七个内置之后，版本与来源从库里那两列读', () => {
    const descriptor = userTemplateDescriptorFromRow({
      id: 'tpl-1', name: '  我的双栏  ', version: 3, origin: 'user',
    });
    // 模板源码里没有「什么时候该选它」的声明，描述符只能保守缺省（见 catalog.ts 注释）
    expect(descriptor).toMatchObject({
      id: 'tpl-1', version: 3, name: '我的双栏', origin: 'user', description: '我的双栏',
      intents: [], use_when: [], avoid_when: [], constraints: {}, fallback_template_id: 'general',
    });

    const catalog = buildPresentationCatalog([], [], [], [descriptor]);
    expect(catalog.templates).toHaveLength(8);
    expect(catalog.templates[7]).toEqual(descriptor);
    expect(catalog.catalog_version).not.toBe(PRESENTATION_CATALOG_VERSION);
    // 版本换一个就是另一份 Catalog
    expect(buildPresentationCatalog([], [], [], [
      userTemplateDescriptorFromRow({ id: 'tpl-1', name: '我的双栏', version: 4, origin: 'user' }),
    ]).catalog_version).not.toBe(catalog.catalog_version);
  });

  it('构建器输出可供无头 MCP 直接读取的完整 Catalog', () => {
    const catalog = buildPresentationCatalog();
    expect(catalog).toMatchObject({
      schema_version: 1,
      catalog_version: PRESENTATION_CATALOG_VERSION,
      templates: BUILTIN_TEMPLATE_DESCRIPTORS,
      components: [],
      style_presets: [],
      card_capabilities: BUILTIN_CARD_CONTENT_CAPABILITIES,
    });
  });

  it('样式预设逐版本进 Catalog，描述变化改版本、输入顺序不改', () => {
    const catalog = buildPresentationCatalog([], [], [preset('warm', 2), preset('warm', 1)]);
    expect(catalog.style_presets.map(item => `${item.id}:${item.version}`))
      .toEqual(['warm:2', 'warm:1']);
    expect(catalog.catalog_version).not.toBe(PRESENTATION_CATALOG_VERSION);
    expect(catalog.catalog_version).toBe(
      buildPresentationCatalog([], [], [preset('warm', 1), preset('warm', 2)]).catalog_version,
    );
    expect(buildPresentationCatalog([], [], [{ ...preset('warm'), description: '变了' }]).catalog_version)
      .not.toBe(buildPresentationCatalog([], [], [preset('warm')]).catalog_version);
  });

  it('预设行解析只收字符串 token，坏 JSON 退化成空表', () => {
    expect(stylePresetDescriptorFromRow({
      id: 'warm', version: 2, name: '暖调', description: '偏暖',
      tokens_json: '{"--canvas-bg":"#fff","--canvas-gap":12}', origin: 'builtin',
    })).toEqual({
      id: 'warm', version: 2, name: '暖调', origin: 'builtin', description: '偏暖',
      tokens: { '--canvas-bg': '#fff' },
    });
    expect(stylePresetDescriptorFromRow({
      id: 'bad', version: 1, name: '坏的', description: '', tokens_json: '[', origin: 'x',
    })).toMatchObject({ origin: 'user', tokens: {} });
  });

  it('被排除的组件单列一份，且不参与版本计算', () => {
    const excluded = [{ name: '旅行行程', reason: '说明书不完整' }];
    expect(buildPresentationCatalog().excluded_components).toBeUndefined();
    const catalog = buildPresentationCatalog([component('a')], excluded);
    expect(catalog.excluded_components).toEqual(excluded);
    expect(catalog.catalog_version).toBe(buildPresentationCatalog([component('a')]).catalog_version);
  });

  it('组件描述变化会改变版本，输入顺序不会', () => {
    const first = buildPresentationCatalog([component('a'), component('b')]);
    const reordered = buildPresentationCatalog([component('b'), component('a')]);
    const changed = buildPresentationCatalog([
      component('a'), { ...component('b'), description: '发生变化' },
    ]);
    expect(first.catalog_version).toBe(reordered.catalog_version);
    expect(changed.catalog_version).not.toBe(first.catalog_version);
  });

  it('调用方修改构建结果不会污染后续 Catalog', () => {
    const first = buildPresentationCatalog();
    first.templates[0].name = '被调用方修改';
    first.card_capabilities.supported_blocks[0].label = '被调用方修改';

    const second = buildPresentationCatalog();
    expect(second.templates[0].name).toBe('通用布局');
    expect(second.card_capabilities.supported_blocks[0].label).toBe('正文');
  });

  it('媒体块只报告现有资产能力，不允许 AI 自动插入', () => {
    const media = BUILTIN_CARD_CONTENT_CAPABILITIES.supported_blocks.filter(block =>
      ['image', 'audio', 'video'].includes(block.type),
    );
    expect(media).toHaveLength(3);
    expect(media.every(block => !block.ai_insertable && block.requires_existing_asset)).toBe(true);
  });

  it('卡片组件不报告 iframe 内交互能力', () => {
    expect(BUILTIN_CARD_CONTENT_CAPABILITIES.constraints.interactive_components).toBe(false);
  });

  it('comparison 的列头由槽位分组派生，区域参数只接受可编辑的轴名', () => {
    const comparison = BUILTIN_TEMPLATE_DESCRIPTORS.find(template => template.id === 'comparison')!;
    expect(comparison.params_schema).toEqual({
      type: 'object',
      properties: { axis_label: { type: 'string' } },
      additionalProperties: false,
    });
    expect(comparison.constraints.required_features).toEqual([
      { key: 'comparison_group', min_coverage: 1 },
    ]);
    expect(comparison.slot_data_schema).toMatchObject({
      required: ['comparison_group'],
      properties: { comparison_group: { type: 'string', minLength: 1 } },
    });
  });
});
