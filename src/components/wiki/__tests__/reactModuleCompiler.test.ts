import { describe, expect, it, vi } from 'vitest';
import { compileReactModule } from '../reactModuleCompiler';
import { TIMELINE_MODULE_CODE } from '@/services/wiki/reactModuleExample';
import { validateTopicDoc } from '@/services/wiki/topicDocument';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';

// Vitest 默认把依赖内的 CSS 置空；运行时编译需要真实的 Tailwind theme。
vi.mock('tailwindcss/theme.css?raw', async () => {
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  return { default: readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8') };
});
vi.mock('@/App.css?raw', async () => {
  const { readFileSync } = await import('node:fs');
  return { default: readFileSync('src/App.css', 'utf8') };
});

describe('React 自定义模块', () => {
  it('用户提供的 Timeline JSX 可编译，包含组件和 Tailwind 样式', async () => {
    const result = await compileReactModule(TIMELINE_MODULE_CODE);
    expect(result.code).toContain('@/components/reui/timeline');
    expect(result.code).toContain('exports.Pattern = Pattern');
    expect(result.css).toContain('.max-w-md');
    expect(result.css).toContain('--primary');
    expect(result.css).toContain('data-orientation');
  });

  it('import 了图表才带上按需运行时 chart，只 import 类型不算', async () => {
    expect((await compileReactModule(TIMELINE_MODULE_CODE)).runtimes).toEqual([]);
    expect((await compileReactModule("import { BarChart, Bar } from 'recharts';\nexport default function Demo() { return <BarChart data={[]}><Bar dataKey=\"x\" /></BarChart>; }")).runtimes).toEqual(['chart']);
    expect((await compileReactModule("import { ChartContainer } from '@/components/ui/chart';\nexport default function Demo() { return <ChartContainer config={{}}><div /></ChartContainer>; }")).runtimes).toEqual(['chart']);
    expect((await compileReactModule("import type { ChartConfig } from '@/components/ui/chart';\nconst c: ChartConfig = {};\nexport default function Demo() { return <p>{Object.keys(c).length}</p>; }")).runtimes).toEqual([]);
  });

  it('移除 TypeScript 注解，按粘贴源码生成此前未出现的任意值样式', async () => {
    const result = await compileReactModule('export default function Demo() { const count: number = 2; return <div className="w-[317px] hover:bg-emerald-600">{count}</div>; }');
    expect(result.code).not.toContain('count: number');
    expect(result.css).toContain('width: 317px');
    expect(result.css).toContain('hover');
  });

  it('编译只转换文本，不在宿主执行源码；语法错误提供定位', async () => {
    const result = await compileReactModule('window.__moduleExecuted = true; export default function Demo() { return <p>正文</p>; }');
    expect(result.code).toContain('window.__moduleExecuted = true');
    expect('__moduleExecuted' in window).toBe(false);
    await expect(compileReactModule('export function Pattern() { return <div>')).rejects.toThrow();
  });

  it('React 原生节点保存源码和状态，旧 HTML 格式继续有效', () => {
    const doc = { type: 'doc', content: [{ type: 'interactiveModule', attrs: { format: 'react', code: TIMELINE_MODULE_CODE, state: { step: 2 } } }] };
    validateTopicDoc(doc);
    expect(parseNativeTopic(serializeNativeTopic({ format: 'reading-topic', version: 1, head: '', doc }))?.doc).toEqual(doc);
    validateTopicDoc({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { html: '<p>旧模块</p>' } }] });
    expect(() => validateTopicDoc({ type: 'doc', content: [{ type: 'interactiveModule', attrs: { format: 'python' } }] })).toThrow('格式');
  });
});
