import { describe, expect, it } from 'vitest';
import { parsePlanRegistry, planDataNames, planOfPage, topicDataRel } from '../wikiModuleSpec.js';

describe('学习计划登记表', () => {
  it('只认 id 合规、不重复、folder 合法的计划；folder 去掉首尾斜杠', () => {
    expect(parsePlanRegistry({
      plans: [
        { id: 'agent-infra', folder: '/Agent Infra 学习/' },
        { id: 'agent-infra', folder: '重复' },
        { id: 'Bad', folder: 'x' },
        { id: 'a'.repeat(31), folder: 'x' },
        { id: 'p2', folder: '../越界' },
        { id: 'p3', folder: '.data' },
        { id: 'p4', folder: '' },
        { id: 'p5', folder: '计划/Rust 入门', migrating: true },
        'x',
      ],
    })).toEqual([
      { id: 'agent-infra', folder: 'Agent Infra 学习' },
      { id: 'p5', folder: '计划/Rust 入门', migrating: true },
    ]);
    expect(parsePlanRegistry(null)).toEqual([]);
    expect(parsePlanRegistry({ plans: 'x' })).toEqual([]);
  });

  it('两份数据名都是合法的共享数据名（id 最长 30 时也不超 40 个字符）', () => {
    const names = planDataNames('a'.repeat(30));
    expect(topicDataRel('AI', names.plan)).not.toBeNull();
    expect(topicDataRel('AI', names.progress)).not.toBeNull();
    expect(planDataNames('rust')).toEqual({ plan: 'plan-rust', progress: 'progress-rust' });
  });

  it('页面往上找第一个计划文件夹：指南在文件夹根、单元页在子文件夹；不分大小写；不在里面为 null', () => {
    const plans = [{ id: 'outer', folder: '计划' }, { id: 'rust', folder: '计划/Rust 入门' }, { id: 'ai', folder: 'Agent Infra 学习' }];
    expect(planOfPage(plans, 'AI/Agent Infra 学习/学习指南.md', 'AI')?.id).toBe('ai');
    expect(planOfPage(plans, 'AI/agent infra 学习/01 推理/01 推理.md', 'AI')?.id).toBe('ai');
    expect(planOfPage(plans, 'AI/计划/Rust 入门/01 所有权/01 所有权.md', 'AI')?.id).toBe('rust');
    expect(planOfPage(plans, 'AI/计划/别的.md', 'AI')?.id).toBe('outer');
    expect(planOfPage(plans, 'AI/学习指南.md', 'AI')).toBeNull();
    expect(planOfPage(plans, 'AI/Agent Infra 学习 2/学习指南.md', 'AI')).toBeNull();
    expect(planOfPage(plans, 'BI/Agent Infra 学习/学习指南.md', 'AI')).toBeNull();
  });
});
