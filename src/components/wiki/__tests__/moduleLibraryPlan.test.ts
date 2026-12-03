// @vitest-environment node
/**
 * 模块库「学习计划」组：插入的是一行引用（同学习计划技能的写法），id 页内不重复，单元页组件不写 unit。
 */
import { describe, expect, it } from 'vitest';
import { serializeModuleFence } from '@reading/core/wikiModuleFence';
import { isPlanOnlyModule } from '@reading/core/wikiModuleSpec';
import { checkModuleSource } from '@reading/core/tools/moduleCheck';
import { PLAN_COMPONENTS, PLAN_KEYWORDS, planModuleAttrs } from '@/data/moduleComponents';

const byName = (name: string) => PLAN_COMPONENTS.find(item => item.component === name)!;
/** 插进编辑器后节点的默认属性也补上，再按 Markdown 存盘 */
const fence = (attrs: Record<string, unknown>) => serializeModuleFence({ html: '', state: {}, texts: {}, component: null, ...attrs });

describe('模块库 · 学习计划', () => {
  it('五个组件，搜索别名都认 xxjh / 学习 / 计划 / plan / 进度', () => {
    expect(PLAN_COMPONENTS.map(item => item.component)).toEqual(['PlanOverview', 'PlanUnits', 'PlanCalendar', 'UnitGoals', 'UnitDeliverable']);
    expect(PLAN_KEYWORDS).toEqual(['xxjh', '学习', '计划', 'plan', '进度']);
  });

  it('学习总览插入后的围栏：带 title / id / permissions，正文只 import 组件', () => {
    expect(fence(planModuleAttrs(byName('PlanOverview'), 'zh', []))).toBe([
      '```reading-module {"version":1,"title":"学习总览","format":"react","layout":"block","width":100,"id":"overview","permissions":["data"]}',
      'import { PlanOverview } from "@/components/plan"',
      '',
      'export default function Overview() {',
      '  return <PlanOverview />',
      '}',
      '```',
    ].join('\n'));
  });

  it('交付要 files + data + assistant（建作答页）；单元页组件不写 unit；id 撞了加序号', () => {
    const text = fence(planModuleAttrs(byName('UnitDeliverable'), 'en', ['deliverable', 'deliverable-2']));
    expect(text.split('\n')[0]).toBe(
      '```reading-module {"version":1,"title":"Deliverable","format":"react","layout":"block","width":100,"id":"deliverable-3","permissions":["files","data","assistant"]}',
    );
    expect(text).toContain('return <UnitDeliverable />');
    expect(text).not.toContain('unit=');
    expect(planModuleAttrs(byName('UnitGoals'), 'zh', ['overview']).id).toBe('goals');
  });

  it('五段引用都过得了写入检查，且算自带学习组件（不弹权限确认）', async () => {
    for (const item of PLAN_COMPONENTS) {
      const attrs = planModuleAttrs(item, 'zh', []);
      expect(isPlanOnlyModule(attrs.format, attrs.code)).toBe(true);
      expect(await checkModuleSource('react', String(attrs.code))).toEqual([]);
    }
  });
});
