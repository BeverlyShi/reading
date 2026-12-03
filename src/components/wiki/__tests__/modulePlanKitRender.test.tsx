/**
 * 沙箱 import 路径 `@/components/plan`：总览、单元列表、交付在模块里渲染与调 app（学习路线 · 批 3）
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireModule } from '../reactModuleSandbox';

const kit = requireModule('@/components/plan') as Record<string, ComponentType<Record<string, unknown>>>;

let data: Record<string, unknown>;
let call: ReturnType<typeof vi.fn>;
beforeEach(() => {
  data = {
    plan: {
      startDate: '2026-12-07',
      hoursPerWeek: 6,
      units: [
        { id: 'u1', title: 'Python 补漏', hours: 6, page: '01 Python/01 Python.md', stage: '阶段一',
          goals: [{ id: 'g1', text: '会写小脚本' }], deliverable: { kind: 'quiz' } },
        { id: 'u2', title: 'NumPy', hours: 8, stage: '阶段一' },
      ],
    },
    progress: {},
  };
  call = vi.fn(async (action: string, params: { name?: string; value?: unknown; values?: Record<string, unknown>; path?: string }) => {
    if (action === 'data.read') return data[params.name!] ?? null;
    if (action === 'data.write') {
      data[params.name!] = params.value;
      return null;
    }
    if (action === 'data.patch') {
      data[params.name!] = { ...(data[params.name!] as object ?? {}), ...params.values };
      return data[params.name!];
    }
    if (action === 'files.createFolder') return { path: params.path };
    if (action === 'files.createPage') return { path: params.path };
    return action === 'assistant.run' ? { taskId: 't1' } : null;
  });
  vi.stubGlobal('readingModule', { call, getContext: () => ({ page: '01 Python/01 Python.md', topic: 'AI', id: 'x' }) });
});
afterEach(() => vi.unstubAllGlobals());

const broadcast = (name: string, value: unknown) => act(() => {
  window.dispatchEvent(new CustomEvent('reading:data', { detail: { name, value } }));
});

describe('@/components/plan', () => {
  it('总览：完成数、现在学哪个单元，「去学习」打开单元页', async () => {
    render(<kit.PlanOverview />);
    await waitFor(() => expect(screen.getByText('已完成 0 / 2 个单元')).toBeInTheDocument());
    expect(screen.getByText('Python 补漏')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '进度：已完成 0 / 2 个单元' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '去学习' }));
    expect(call).toHaveBeenCalledWith('page.open', { path: '01 Python/01 Python.md' });

    // 学到已展开部分的最后一个单元：提示下一阶段还没展开
    expect(screen.getByText('下一阶段还没展开')).toBeInTheDocument();

    // 批改通过后，下一单元顶上来；它还没展开，按钮是「展开」，点了打开助手发「/学习计划 展开阶段一」
    broadcast('progress', { 'grade-u1': { status: 'done', result: { verdict: 'pass' } } });
    expect(screen.getByText('已完成 1 / 2 个单元')).toBeInTheDocument();
    expect(screen.getByText('这一单元还没展开：让助手补上目标和材料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(call).toHaveBeenCalledWith('assistant.chat', { skill: 'learning-plan', text: '展开阶段一' });
  });

  it('总览：点开日历改每周小时，写回 plan', async () => {
    render(<kit.PlanOverview />);
    await waitFor(() => expect(screen.getByText('每周 6 小时')).toBeInTheDocument());
    fireEvent.click(screen.getByText('每周 6 小时'));
    fireEvent.change(screen.getByDisplayValue('6'), { target: { value: '4' } });
    await waitFor(() => expect(call).toHaveBeenCalledWith('data.write', expect.objectContaining({ name: 'plan' })));
    expect((data.plan as { hoursPerWeek: number }).hoursPerWeek).toBe(4);
  });

  it('单元列表按阶段分组：展开了的「去学习」，没展开的「展开」，阶段旁「展开这一阶段」；没有交付方式列', async () => {
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText('阶段一')).toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: '去学习' })).toHaveLength(1);
    expect(screen.getByText('第 2–3 周')).toBeInTheDocument();
    expect(screen.queryByText('待拆')).toBeNull();
    expect(screen.queryByText('自测')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(call).toHaveBeenLastCalledWith('assistant.chat', { skill: 'learning-plan', text: '展开阶段一' });
    fireEvent.click(screen.getByRole('button', { name: '展开这一阶段' }));
    expect(call).toHaveBeenLastCalledWith('assistant.chat', { skill: 'learning-plan', text: '展开阶段一' });
  });

  it('新计划：点一行预览目标和材料；「去学习」由 app 建单元文件夹和单元页、记进度、再打开', async () => {
    data.plan = {
      hoursPerWeek: 6,
      units: [{ id: 'u3', title: 'Context Engineering', hours: 6, stage: '阶段二 · 上下文',
        goals: [{ id: 'g1', text: '能按任务裁剪上下文' }],
        materials: [{ title: 'Effective context engineering', url: 'https://example.com/ce', note: '看前三节', minutes: 40 }] }],
    };
    data.plans = { plans: [{ id: 'agent', folder: 'Agent 学习' }] };
    data['plan-agent'] = data.plan;
    data['progress-agent'] = {};
    vi.stubGlobal('readingModule', { call, getContext: () => ({ page: 'AI/Agent 学习/学习指南.md', topic: 'AI', id: 'units' }) });
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText('Context Engineering')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '看看「Context Engineering」学什么' }));
    expect(screen.getByText('能按任务裁剪上下文')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Effective context engineering' })).toHaveAttribute('href', 'https://example.com/ce');
    expect(screen.getByText('看前三节 · 约 40 分钟')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '去学习' })); });
    expect(call).toHaveBeenCalledWith('files.createFolder', { path: 'Agent 学习/01 Context Engineering', reuse: true });
    const create = call.mock.calls.find(([action]) => action === 'files.createPage')!;
    expect(create[1]).toMatchObject({ path: 'Agent 学习/01 Context Engineering/01 Context Engineering.md', unique: true });
    expect(create[1].markdown).toContain('<UnitGoals unit="u3" />');
    expect(create[1].markdown).toContain('[Effective context engineering](https://example.com/ce)');
    expect(call).toHaveBeenCalledWith('data.patch', { name: 'progress-agent', values: { 'page-u3': { page: '01 Context Engineering/01 Context Engineering.md', at: expect.any(Number) } } });
    expect(call).toHaveBeenLastCalledWith('page.open', { path: 'Agent 学习/01 Context Engineering/01 Context Engineering.md' });

    // 建过了：再点直接打开，不再建
    call.mockClear();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '去学习' })); });
    expect(call.mock.calls.map(([action]) => action)).toEqual(['page.open']);
  });

  it('没有计划时显示引导', async () => {
    data.plan = null;
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText(/还没有学习计划/)).toBeInTheDocument());
  });

  it('没有 plan.json 或单元为空：五个组件都只显示同一句引导', async () => {
    const guide = '这个主题还没有学习计划。在助手里输入 /学习计划 开始。';
    for (const plan of [null, { units: [] }]) {
      data.plan = plan;
      const view = render(<>
        <kit.PlanOverview /><kit.PlanUnits /><kit.PlanCalendar /><kit.UnitGoals /><kit.UnitDeliverable />
      </>);
      await waitFor(() => expect(screen.getAllByText(guide)).toHaveLength(5));
      view.unmount();
    }
  });

  it('单元页组件不传 unit：按当前页面（相对 wiki）对上计划里单元的 page（相对主题）', async () => {
    vi.stubGlobal('readingModule', { call, getContext: () => ({ page: 'AI/01 Python/01 Python.md', topic: 'AI', id: 'goals' }) });
    render(<><kit.UnitGoals /><kit.UnitDeliverable /></>);
    await waitFor(() => expect(screen.getByText('会写小脚本')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '去测试' })).toBeInTheDocument();
  });

  it('单元页组件不传 unit、这一页不是任何单元的页面：灰字说明', async () => {
    vi.stubGlobal('readingModule', { call, getContext: () => ({ page: 'AI/学习指南.md', topic: 'AI', id: 'goals' }) });
    render(<kit.UnitGoals />);
    await waitFor(() => expect(screen.getByText('这一页不是学习计划里某个单元的页面')).toBeInTheDocument());
  });

  it('交付：去测试 → 出题任务；题目好了作答 → 交给助手批改带上回答', async () => {
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '去测试' })).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '去测试' })); });
    expect(call).toHaveBeenCalledWith('assistant.run', expect.objectContaining({
      writeTo: { data: 'progress', key: 'quiz-u1' },
    }));

    broadcast('progress', { 'quiz-u1': { status: 'running', startedAt: Date.now() } });
    expect(screen.getByText(/助手在出题/)).toBeInTheDocument();

    broadcast('progress', { 'quiz-u1': { status: 'done', result: { questions: [{ id: 'q1', q: '列表和元组有什么区别？' }] } } });
    const submit = screen.getByRole('button', { name: '交给助手批改' });
    expect(submit).toBeDisabled();
    // 题目出来后只留「交给助手批改」
    expect(screen.queryByRole('button', { name: '去测试' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/列表和元组有什么区别/), { target: { value: '列表可变' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '交给助手批改' })); });
    const gradeCall = call.mock.calls.find(([action, params]) => action === 'assistant.run' && params.writeTo.key === 'grade-u1');
    expect(gradeCall?.[1].input.answers).toEqual([{ id: 'q1', question: '列表和元组有什么区别？', answer: '列表可变' }]);

    // 批改中：主按钮禁用并显示「批改中」
    broadcast('progress', { ...(data.progress as object), 'grade-u1': { status: 'running', startedAt: Date.now() } });
    expect(screen.getByRole('button', { name: '批改中' })).toBeDisabled();
  });

  it('交付：通过后出「通过了」块和批改日期，学习目标标上「做到了」', async () => {
    data.progress = { 'grade-u1': { status: 'done', finishedAt: new Date(2026, 11, 18).getTime(), result: { verdict: 'pass', summary: '答得清楚' } } };
    render(<><kit.UnitDeliverable unit="u1" /><kit.UnitGoals unit="u1" /></>);
    await waitFor(() => expect(screen.getByText('通过了，这个单元算完成')).toBeInTheDocument());
    expect(screen.getByText('答得清楚')).toBeInTheDocument();
    expect(screen.getByText('12 月 18 日 · 助手批改')).toBeInTheDocument();
    expect(screen.getByText('做到了')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '交给助手批改' })).toBeNull();
  });

  it('交付：需要修改时「我有不同意见」直接标完成，标了能撤销', async () => {
    data.progress = { 'grade-u1': { status: 'done', result: { verdict: 'revise', summary: '还差一点', comments: ['补上元组'] } } };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('补上元组')).toBeInTheDocument());
    expect(screen.getByText('需要修改')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '我有不同意见' })); });
    expect((data.progress as Record<string, unknown>)['manual-u1']).toBeTruthy();
    expect(screen.getByText('你自己标了完成。')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '撤销' })); });
    expect((data.progress as Record<string, unknown>)['manual-u1']).toBeUndefined();
  });
});

describe('@/components/plan · 计划文件夹', () => {
  const unitOf = (id: string, title: string, page?: string) => ({
    id, title, hours: 6, ...(page ? { page } : {}), goals: [{ id: 'g1', text: `${title}的目标` }], deliverable: { kind: 'quiz' },
  });
  beforeEach(() => {
    data = {
      plans: { plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习' }, { id: 'rust', folder: '计划/Rust 入门' }] },
      'plan-agent-infra': { startDate: '2026-12-07', hoursPerWeek: 6, units: [unitOf('u1', '推理服务', '01 推理服务/01 推理服务.md'), unitOf('u2', '调度')] },
      'progress-agent-infra': { 'grade-u1': { status: 'done', result: { verdict: 'pass' } } },
      'plan-rust': { startDate: '2026-12-07', hoursPerWeek: 6, units: [unitOf('u1', '所有权', '01 所有权/01 所有权.md')] },
      'progress-rust': {},
      // 老结构的数据还在：页面在计划文件夹里就不读它
      plan: { units: [unitOf('u1', '老计划单元', '01 老/01 老.md')] },
      progress: {},
    };
  });
  const at = (page: string) => vi.stubGlobal('readingModule', { call, getContext: () => ({ page, topic: 'AI', id: 'x' }) });

  it('学习指南页（计划文件夹根）：读这份计划的数据，「去学习」打开相对主题的单元页', async () => {
    at('AI/Agent Infra 学习/学习指南.md');
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText('推理服务')).toBeInTheDocument());
    expect(screen.queryByText('老计划单元')).toBeNull();
    expect(call).toHaveBeenCalledWith('data.read', { name: 'plan-agent-infra' });
    expect(call).not.toHaveBeenCalledWith('data.read', { name: 'plan' });
    fireEvent.click(screen.getByRole('button', { name: '去学习' }));
    expect(call).toHaveBeenCalledWith('page.open', { path: 'Agent Infra 学习/01 推理服务/01 推理服务.md' });
  });

  it('单元页（计划文件夹的子文件夹）：不传 unit 按页面找到单元，出题写进这份计划的进度、路径相对主题', async () => {
    at('AI/计划/Rust 入门/01 所有权/01 所有权.md');
    render(<><kit.UnitGoals /><kit.UnitDeliverable /></>);
    await waitFor(() => expect(screen.getByText('所有权的目标')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '去测试' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.run')!;
    expect(params.writeTo).toEqual({ data: 'progress-rust', key: 'quiz-u1' });
    expect(params.input.page).toBe('计划/Rust 入门/01 所有权/01 所有权.md');
    expect(params.task).toContain('「计划/Rust 入门/01 所有权/01 所有权.md」（相对主题目录）');
  });

  it('同一主题两份计划互不干扰：各读各的进度，一份的广播不影响另一份', async () => {
    at('AI/Agent Infra 学习/学习指南.md');
    const first = render(<kit.PlanOverview />);
    await waitFor(() => expect(screen.getByText('已完成 1 / 2 个单元')).toBeInTheDocument());
    first.unmount();

    at('AI/计划/Rust 入门/学习指南.md');
    render(<kit.PlanOverview />);
    await waitFor(() => expect(screen.getByText('已完成 0 / 1 个单元')).toBeInTheDocument());
    broadcast('progress-agent-infra', { 'grade-u1': { status: 'done', result: { verdict: 'pass' } }, 'manual-u2': { at: 1 } });
    broadcast('progress', { 'manual-u1': { at: 1 } });
    expect(screen.getByText('已完成 0 / 1 个单元')).toBeInTheDocument();
    broadcast('progress-rust', { 'manual-u1': { at: 1 } });
    expect(screen.getByText('已完成 1 / 1 个单元')).toBeInTheDocument();
  });

  it('单元交付没写 page：给助手的路径是当前页相对主题的路径', async () => {
    at('AI/Agent Infra 学习/02 调度/02 调度.md');
    render(<kit.UnitDeliverable unit="u2" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '去测试' })).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '去测试' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.run')!;
    expect(params.input.page).toBe('Agent Infra 学习/02 调度/02 调度.md');
    expect(params.writeTo.data).toBe('progress-agent-infra');
  });

  it('页面不在任何计划文件夹里：读老结构的 plan / progress（兼容迁移前）', async () => {
    at('AI/01 老/01 老.md');
    render(<kit.UnitGoals />);
    await waitFor(() => expect(screen.getByText('老计划单元的目标')).toBeInTheDocument());
    expect(call).toHaveBeenCalledWith('data.read', { name: 'plan' });
  });

  it('计划文件夹登记晚到（改名后对回登记表）：广播登记表后改读新计划', async () => {
    data.plans = { plans: [] };
    data.plan = null;
    at('AI/Agent Infra 学习/学习指南.md');
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText(/还没有学习计划/)).toBeInTheDocument());
    broadcast('plans', { plans: [{ id: 'agent-infra', folder: 'Agent Infra 学习' }] });
    await waitFor(() => expect(screen.getByText('推理服务')).toBeInTheDocument());
  });
});
