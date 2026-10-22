// @vitest-environment node
/**
 * 模块运行时与 core 规范对齐：sandbox 常驻模块表 + 按需运行时名单与 MODULE_ALLOWED_IMPORTS 一致（加组件忘了同步就红），
 * 收录的 ReUI Timeline 原例过得了 MCP 写入前的编译检查（真实示例不被误报）。
 */
import { describe, expect, it } from 'vitest';
import { MODULE_ALLOWED_IMPORTS, MODULE_ON_DEMAND } from '@reading/core/wikiModuleSpec';
import { checkModuleSource } from '@reading/core/tools/moduleCheck';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';
import { SANDBOX_MODULE_NAMES } from '../reactModuleSandbox';

describe('模块运行时与 core 规范对齐', () => {
  it('sandbox 常驻模块表的键 + 按需名单 === MODULE_ALLOWED_IMPORTS，两边不重叠', () => {
    const onDemand = Object.values(MODULE_ON_DEMAND).flat();
    expect(onDemand.filter(name => SANDBOX_MODULE_NAMES.includes(name))).toEqual([]);
    expect([...SANDBOX_MODULE_NAMES, ...onDemand].sort()).toEqual([...MODULE_ALLOWED_IMPORTS].sort());
  });

  it('ReUI Timeline 原例过编译检查', async () => {
    expect(await checkModuleSource('react', TIMELINE_MODULE_CODE)).toEqual([]);
  });
});
