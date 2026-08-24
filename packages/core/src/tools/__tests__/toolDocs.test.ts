/**
 * 「文档即描述」的漂移闸：docs/*.md 是唯一书写处，defs.ts 用的是它派生出来的
 * docs/generated.ts。改了 md 忘了跑 `pnpm gen:mcp-defs`，这里立刻红。
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, it, expect } from 'vitest';

import { TOOLS } from '../defs.js';
import { TOOL_DOCS } from '../docs/generated.js';

const docsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../docs');
const mdFiles = readdirSync(docsDir).filter(name => name.endsWith('.md'));

describe('工具描述文档', () => {
  it('generated.ts 与 md 逐字一致（忘跑 pnpm gen:mcp-defs 就会红）', () => {
    const fromMd = Object.fromEntries(mdFiles.map(name => [
      name.replace(/\.md$/, ''),
      readFileSync(path.join(docsDir, name), 'utf8').trim(),
    ]));
    expect(TOOL_DOCS).toEqual(fromMd);
  });

  it('有 md 的工具都拿它当描述，且写清了与别的工具怎么分工', () => {
    for (const name of Object.keys(TOOL_DOCS)) {
      const tool = TOOLS.find(item => item.name === name);
      expect(tool, `md 有 ${name}.md 却没有同名工具`).toBeDefined();
      expect(tool!.description).toBe(TOOL_DOCS[name]);
    }
    expect(TOOL_DOCS.browse_library).toContain('search_library');
    expect(TOOL_DOCS.search_library).toContain('browse_library');
    expect(TOOL_DOCS.read_source_context).toContain('search_library');
  });
});
