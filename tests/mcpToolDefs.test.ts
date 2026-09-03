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
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS } from '../mcpb-bridge/bridge.js';

describe('MCP 工具定义', () => {
  it('薄桥的 TOOLS 与 core 的 defs 逐字一致', () => {
    expect(BRIDGE_TOOLS).toEqual(TOOLS);
  });

  it('对外只剩两件工具：一个读入口 + 一个写入口', () => {
    expect(MCP_TOOLS).toEqual(['browse_library', 'import_article']);
    expect(READONLY_MCP_TOOLS).toEqual(['browse_library']);
  });

  it('下架的 search_library / read_source_context 不在清单里（实现仍留在 core）', () => {
    expect(MCP_TOOLS).not.toContain('search_library');
    expect(MCP_TOOLS).not.toContain('read_source_context');
  });

  it('browse_library 的 schema 把三档参数都摆出来，import_article 不再收 topic_hint', () => {
    const browse = TOOLS.find(tool => tool.name === 'browse_library')!;
    expect(Object.keys(browse.inputSchema.properties).sort())
      .toEqual(['book_id', 'max_chars', 'offset', 'topic_id']);

    const importArticle = TOOLS.find(tool => tool.name === 'import_article')!;
    expect(Object.keys(importArticle.inputSchema.properties)).toEqual(['url']);
  });

  it('写入工具在描述里点明会写数据，否则模型会当成只读工具随手调', () => {
    expect(TOOLS.find(tool => tool.name === 'import_article')!.description).toMatch(/写入/);
  });

  it('每件工具都有描述，读入口那份要把三档用法写开', () => {
    for (const tool of TOOLS) expect(tool.description.length).toBeGreaterThan(50);
    expect(TOOLS.find(tool => tool.name === 'browse_library')!.description.length)
      .toBeGreaterThan(400);
  });
});
