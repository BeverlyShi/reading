// @vitest-environment node
/**
 * 模块运行时与 core 规范对齐：sandbox 模块表的 import 路径与 MODULE_ALLOWED_IMPORTS 一致（加组件忘了同步就红），
 * 收录的 ReUI Timeline 原例过得了 MCP 写入前的编译检查（真实示例不被误报）。
 */
import { describe, expect, it } from 'vitest';
import { MODULE_ALLOWED_IMPORTS } from '@reading/core/wikiModuleSpec';
import { checkModuleSource } from '@reading/core/tools/moduleCheck';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';
import { SANDBOX_MODULE_NAMES } from '../reactModuleSandbox';

describe('模块运行时与 core 规范对齐', () => {
  it('sandbox 模块表的键 === MODULE_ALLOWED_IMPORTS', () => {
    expect([...SANDBOX_MODULE_NAMES].sort()).toEqual([...MODULE_ALLOWED_IMPORTS].sort());
  });

  it('ReUI Timeline 原例过编译检查', async () => {
    expect(await checkModuleSource('react', TIMELINE_MODULE_CODE)).toEqual([]);
  });
});
