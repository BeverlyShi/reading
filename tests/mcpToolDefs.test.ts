/**
 * 工具清单只有一份来源（`@reading/core/tools` 的 defs.ts）。
 *
 * mcpb-bridge 是独立打包的纯 JS 包（`mcpb pack` 只收自己目录下的文件），没法直接 import
 * core 的 TS 源码，故它带一份由 `pnpm gen:mcp-defs` 生成的副本。本测试把两边钉死：改了
 * core（或工具描述的 md）忘了重新生成，CI 立刻红。薄桥随批 6 的 .mcpb 改造删除后，本测试
 * 一并删掉。
 */

import { describe, it, expect } from 'vitest';

import { TOOLS, MCP_TOOLS, READONLY_MCP_TOOLS } from '@reading/core/tools';
import { PRESENT_OUTLINE_REQUEST_SCHEMA } from '@reading/core/presentation';
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS } from '../mcpb-bridge/bridge.js';

describe('MCP 工具定义', () => {
  it('薄桥的 TOOLS 与 core 的 defs 逐字一致', () => {
    expect(BRIDGE_TOOLS).toEqual(TOOLS);
  });

  it('工具名清单与只读子集与实现对得上', () => {
    expect(MCP_TOOLS).toEqual([
      'browse_library', 'search_library', 'read_source_context', 'read_excerpts', 'import_article',
      'read_outline', 'revise_outline', 'inspect_canvas_presentation', 'present_outline',
      'upsert_canvas_asset_draft', 'preview_canvas_asset_draft', 'publish_canvas_asset',
      'inspect_canvas_asset_review',
    ]);
    expect(READONLY_MCP_TOOLS).toEqual([
      'browse_library', 'search_library', 'read_source_context', 'read_excerpts', 'read_outline',
      'inspect_canvas_presentation',
    ]);
  });

  it('三件写入工具在描述里点明会写数据，否则模型会当成只读工具随手调', () => {
    for (const name of ['import_article', 'revise_outline', 'present_outline', 'publish_canvas_asset']) {
      expect(TOOLS.find(tool => tool.name === name)!.description).toMatch(/写入/);
    }
  });

  it('资产四件工具写清生命周期、两类资产的分岔与审批闸门', () => {
    const byName = (name: string) => TOOLS.find(tool => tool.name === name)!;
    expect(byName('upsert_canvas_asset_draft').inputSchema.properties.asset_kind.enum)
      .toEqual(['style_preset', 'template', 'component']);
    // 两种 payload 形状写在同一份说明里，模型才不会拿 tokens 去传代码
    expect(byName('upsert_canvas_asset_draft').inputSchema.properties.payload.properties.code)
      .toBeDefined();
    expect(byName('upsert_canvas_asset_draft').description).toContain('禁网');
    // 预览不落库、可退出；代码资产要送审
    expect(byName('preview_canvas_asset_draft').description).toContain('不落库');
    expect(byName('preview_canvas_asset_draft').description).toContain('inspect_canvas_asset_review');
    // 发布不等于应用，要回到 present_outline 才生效；代码资产的闸门是 approval_token
    expect(byName('publish_canvas_asset').description).toContain('发布 ≠ 应用');
    expect(byName('publish_canvas_asset').description).toContain('present_outline');
    expect(byName('publish_canvas_asset').inputSchema.properties.approval_token).toBeDefined();
    expect(byName('publish_canvas_asset').inputSchema.required).toEqual(['draft_id']);
    // 审核查询：四种结局都写明，且点住「凭证一次性」与「别当轮询用」
    const review = byName('inspect_canvas_asset_review').description;
    expect(review).toContain('别把它当轮询用');
    expect(review).toContain('一次性');
    expect(review).toContain('rejected');
    expect(byName('inspect_canvas_asset_review').inputSchema.required).toEqual(['draft_id']);
  });

  it('present_outline 直接复用共同契约的完整递归 Schema', () => {
    expect(TOOLS.find(tool => tool.name === 'present_outline')!.inputSchema)
      .toBe(PRESENT_OUTLINE_REQUEST_SCHEMA);
    const plan = TOOLS.find(tool => tool.name === 'present_outline')!.inputSchema.properties.plan;
    expect(plan.properties?.issues.items?.properties?.claims.items?.properties?.blocks.items?.oneOf)
      .toHaveLength(8);
  });

  it('revise_outline 只修订语义大纲，并指向显式检查与呈现', () => {
    const description = TOOLS.find(tool => tool.name === 'revise_outline')!.description;
    expect(description).toContain('不更新画布');
    expect(description).toContain('inspect_canvas_presentation');
    expect(description).toContain('present_outline');
    expect(description).not.toContain('画布会按新的大纲自动重渲');
  });

  it('revise_outline 的 ops 给了八个原语的 oneOf，模型不用猜每条原语长什么样', () => {
    const ops = TOOLS.find(tool => tool.name === 'revise_outline')!.inputSchema.properties.ops;
    const variants = (ops.items as { oneOf: Array<{ title: string }> }).oneOf;
    expect(variants.map(v => v.title)).toEqual([
      'add', 'remove', 'update', 'move', 'merge', 'split', 'link', 'unlink',
    ]);
  });

  it('沉淀回答时把可见内容、材料与引用的边界写成硬规则', () => {
    const revise = TOOLS.find(tool => tool.name === 'revise_outline')!;
    expect(revise.description).toContain('唯一内容来源是用户所指的那段可见回答');
    expect(revise.description).toContain('只创建观点，材料数量为 0');
    expect(revise.description).toContain('不要传 `source`，也不要添加任何原文引用');
    expect(revise.description).toContain('【机制】+ 原文引用');
    expect(revise.description).toContain('不创建任何材料 op');

    const ops = revise.inputSchema.properties.ops;
    const variants = (ops.items as {
      oneOf: Array<{ title: string; properties: Record<string, { description: string }> }>;
    }).oneOf;
    const add = variants.find(variant => variant.title === 'add')!;
    expect(add.properties.text.description).toContain('不要写成「【机制】+ 原文引用」');
    expect(add.properties.source.description).toContain('禁止从隐藏思考、搜索命中或工具结果里另找出处补上');
  });

  it('每件工具都有描述，主力工具的描述来自 docs/*.md（当提示词写的那份）', () => {
    for (const tool of TOOLS) expect(tool.description.length).toBeGreaterThan(50);
    // md 那几份写得开，长度上与手写的一行描述明显不是一个量级
    for (const name of ['browse_library', 'search_library', 'read_source_context', 'read_outline', 'revise_outline']) {
      expect(TOOLS.find(tool => tool.name === name)!.description.length).toBeGreaterThan(400);
    }
  });
});
