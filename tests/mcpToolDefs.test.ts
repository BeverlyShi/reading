/**
 * 工具清单只有一份来源（`@reading/core/tools` 的 defs.ts）。
 *
 * mcpb-bridge 是独立打包的纯 JS 包（`mcpb pack` 只收自己目录下的文件），没法直接 import
 * core 的 TS 源码，故它保留了一份字面副本。本测试把两边钉死：改了 core 忘了同步薄桥，
 * 或反过来只改薄桥，CI 立刻红。薄桥随批 6 的 .mcpb 改造删除后，本测试一并删掉。
 */

import { describe, it, expect } from 'vitest';

import { TOOLS, MCP_TOOLS, READONLY_MCP_TOOLS } from '@reading/core/tools';
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS } from '../mcpb-bridge/bridge.js';

describe('MCP 工具定义', () => {
  it('薄桥的 TOOLS 与 core 的 defs 逐字一致', () => {
    expect(BRIDGE_TOOLS).toEqual(TOOLS);
  });

  it('工具名清单与只读子集与实现对得上', () => {
    expect(MCP_TOOLS).toEqual(['list_books', 'search_library', 'read_excerpts', 'import_article']);
    expect(READONLY_MCP_TOOLS).toEqual(['list_books', 'search_library', 'read_excerpts']);
  });

  it('唯一的写入工具在描述里点明会写数据，否则模型会当成只读工具随手调', () => {
    expect(TOOLS.find(tool => tool.name === 'import_article')!.description).toMatch(/写入/);
  });
});
