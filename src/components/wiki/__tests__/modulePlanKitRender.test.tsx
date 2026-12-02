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
  call = vi.fn(async (action: string, params: { name?: string; value?: unknown }) => {
    if (action === 'data.read') return data[params.name!] ?? null;
    if (action === 'data.write') {
      data[params.name!] = params.value;
      return null;
    }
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

    // 批改通过后，下一单元顶上来；它还没拆，提示让助手拆
    broadcast('progress', { 'grade-u1': { status: 'done', result: { verdict: 'pass' } } });
    expect(screen.getByText('已完成 1 / 2 个单元')).toBeInTheDocument();
    expect(screen.getByText('快学到时让助手拆这一单元')).toBeInTheDocument();
  });

  it('总览：点开日历改每周小时，写回 plan', async () => {
    render(<kit.PlanOverview />);
    await waitFor(() => expect(screen.getByText('每周 6 小时')).toBeInTheDocument());
    fireEvent.click(screen.getByText('每周 6 小时'));
    fireEvent.change(screen.getByDisplayValue('6'), { target: { value: '4' } });
    await waitFor(() => expect(call).toHaveBeenCalledWith('data.write', expect.objectContaining({ name: 'plan' })));
    expect((data.plan as { hoursPerWeek: number }).hoursPerWeek).toBe(4);
  });

  it('单元列表按阶段分组，没页面的单元没有「去学习」', async () => {
    render(<kit.PlanUnits />);
    await waitFor(() => expect(screen.getByText('阶段一')).toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: '去学习' })).toHaveLength(1);
    expect(screen.getByText('第 2–3 周')).toBeInTheDocument();
    // 没拆的单元交付方式那列写「待拆」
    expect(screen.getByText('待拆')).toBeInTheDocument();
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
