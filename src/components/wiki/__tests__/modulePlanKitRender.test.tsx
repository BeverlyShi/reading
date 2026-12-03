/**
 * 沙箱 import 路径 `@/components/plan`：总览、单元列表、交付在模块里渲染与调 app（学习路线 · 批 3）
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
          goals: [{ id: 'g1', text: '会写小脚本' }], materials: [{ title: '官方教程', url: 'https://docs.python.org/3/tutorial/' }] },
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
    if (action === 'assistant.chat') return { session: '/s/grade.jsonl' };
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
    expect(screen.getByRole('button', { name: /做自测/ })).toBeInTheDocument();
  });

  it('单元页组件不传 unit、这一页不是任何单元的页面：灰字说明', async () => {
    vi.stubGlobal('readingModule', { call, getContext: () => ({ page: 'AI/学习指南.md', topic: 'AI', id: 'goals' }) });
    render(<kit.UnitGoals />);
    await waitFor(() => expect(screen.getByText('这一页不是学习计划里某个单元的页面')).toBeInTheDocument());
  });

  it('交付：先选方式；选「做自测」记下选择、后台出题点名单元测评技能，结果写进 quiz-<单元>', async () => {
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('学完这一单元，选一种方式检验：')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /做自测/ })); });
    expect((data.progress as Record<string, { kind?: string }>)['choice-u1']?.kind).toBe('quiz');
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.run')!;
    expect(params).toMatchObject({
      skill: 'unit-assessment',
      result: 'quiz',
      writeTo: { data: 'progress', key: 'quiz-u1' },
      input: { unit: { number: 1, id: 'u1', title: 'Python 补漏', materials: [{ url: 'https://docs.python.org/3/tutorial/' }] }, unitPage: 'AI/01 Python/01 Python.md', deliverable: 'quiz' },
    });
    expect(params.task).toContain('第 1 单元');

    broadcast('progress', { ...(data.progress as object), 'quiz-u1': { status: 'running', startedAt: Date.now() } });
    expect(screen.getByText(/助手在出题/)).toBeInTheDocument();
    broadcast('progress', { ...(data.progress as object), 'quiz-u1': { status: 'failed', error: '没交回结果' } });
    expect(screen.getByText('没交回结果')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新出题' })).toBeInTheDocument();
  });

  const quiz = {
    questions: [
      { id: 'q1', type: 'choice', q: '哪个可变？', options: ['元组', '列表'], answer: 1, explain: '列表可以改', source: '官方教程 5.1' },
      { id: 'q2', type: 'choice', q: '哪个是不可变序列？', options: ['元组', '字典', '集合'], answer: 0, explain: '元组建好不能改' },
    ],
  };

  it('交付：全是选择题，交卷本地判；错了看解析，「重做 1 题」锁住答对的、清掉答错的', async () => {
    data.progress = { 'choice-u1': { kind: 'quiz' }, 'quiz-u1': { status: 'done', result: quiz } };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('哪个可变？')).toBeInTheDocument());
    const submit = screen.getByRole('button', { name: '交卷' });
    expect(submit).toBeDisabled();
    expect(screen.getByText('还有 2 题没答')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '哪个可变？' })).getByRole('radio', { name: /列表/ }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '哪个是不可变序列？' })).getByRole('radio', { name: /集合/ }));
    expect(screen.getByRole('radio', { name: /集合/ })).toHaveAttribute('aria-checked', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '交卷' })); });

    let progress = data.progress as Record<string, Record<string, unknown>>;
    expect(progress['answers-u1']).toEqual({ q1: 1, q2: 2 });
    expect(progress['grade-u1']).toMatchObject({ status: 'done', by: 'local', result: { verdict: 'revise', comments: [{ ref: 'q2', text: '应选 A' }] } });
    expect(call).not.toHaveBeenCalledWith('assistant.chat', expect.anything());
    await waitFor(() => expect(screen.getByText('需要修改')).toBeInTheDocument());
    expect(screen.getByText('选择题答对 1 / 2 道，看看下面的解析再重做答错的。')).toBeInTheDocument();
    expect(screen.getByText('答对 1')).toBeInTheDocument();
    expect(screen.getByText('答错 1')).toBeInTheDocument();
    expect(screen.getByText('答错 · 你选 C，正确答案 A')).toBeInTheDocument();
    expect(screen.getByText('元组建好不能改')).toBeInTheDocument();
    expect(screen.getByText('解析')).toBeInTheDocument();
    // 答对的题默认收起，点「看解析」才展开
    expect(screen.getByText('答对 · 你选 B')).toBeInTheDocument();
    expect(screen.queryByText('出处：官方教程 5.1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '看解析' }));
    expect(screen.getByText('出处：官方教程 5.1')).toBeInTheDocument();
    // 只看要改的：藏起答对的题
    fireEvent.click(screen.getByRole('checkbox', { name: '只看要改的' }));
    expect(screen.queryByText('哪个可变？')).toBeNull();
    expect(screen.getByText('哪个是不可变序列？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '只看要改的' }));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重做 1 题' })); });
    progress = data.progress as Record<string, Record<string, unknown>>;
    expect(progress['answers-u1']).toEqual({ q1: 1 });
    expect(progress['locked-u1']).toEqual(['q1']);
    expect(progress['grade-u1']).toBeNull();
    await waitFor(() => expect(screen.getByText('上次答对了 · 你选 B')).toBeInTheDocument());
    expect(screen.getByText('还有 1 题没答')).toBeInTheDocument();
  });

  it('交付：有简答题，交卷后打开助手对话批改，附带题目、回答和选择题对错，结论绑定 grade-<单元>', async () => {
    data.progress = {
      'choice-u1': { kind: 'quiz' },
      'quiz-u1': { status: 'done', result: { questions: [quiz.questions[0], { id: 'q3', type: 'short', q: '列表和元组怎么选？' }] } },
    };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('哪个可变？')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('radio', { name: /元组/ }));
    fireEvent.change(screen.getByLabelText('列表和元组怎么选？'), { target: { value: '要改用列表' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '交卷' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.chat')!;
    expect(params).toMatchObject({
      skill: 'unit-assessment',
      text: '批改第 1 单元',
      bind: { data: 'progress', key: 'grade-u1', kind: 'grade' },
      context: { label: '第 1 单元的题目和回答' },
    });
    expect(params.context.data.questions).toEqual([
      expect.objectContaining({ id: 'q1', yourAnswer: 0, correct: false }),
      expect.objectContaining({ id: 'q3', yourAnswer: '要改用列表' }),
    ]);
    expect((data.progress as Record<string, unknown>)['grade-u1']).toBeUndefined();

    // 批改中：可以回到那段对话
    broadcast('progress', { ...(data.progress as object), 'grade-u1': { status: 'running', startedAt: 1, session: '/s/grade.jsonl' } });
    expect(screen.getByText('助手在对话里批改，结论会回到这里。')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开对话' })); });
    expect(call).toHaveBeenCalledWith('assistant.open', { session: '/s/grade.jsonl' });
  });

  it('交付：通过后收成一行（已完成 + 批改日期），「看批改」展开结论，学习目标标上「做到了」', async () => {
    data.progress = { 'choice-u1': { kind: 'quiz' }, 'grade-u1': { status: 'done', by: 'local', finishedAt: new Date(2026, 11, 18).getTime(), result: { verdict: 'pass', summary: '答得清楚', comments: [] } } };
    render(<><kit.UnitDeliverable unit="u1" /><kit.UnitGoals unit="u1" /></>);
    await waitFor(() => expect(screen.getByText('通过了')).toBeInTheDocument());
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.getByText('12 月 18 日 · 交卷自动判')).toBeInTheDocument();
    expect(screen.getByText('做到了')).toBeInTheDocument();
    expect(screen.queryByText('答得清楚')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '看批改' }));
    expect(screen.getByText('答得清楚')).toBeInTheDocument();
  });

  it('交付：需要修改时「和助手讨论」回到批改那段对话，「我确认已经掌握」标完成，标了能撤销；老数据的字符串意见照读', async () => {
    data.progress = {
      'choice-u1': { kind: 'quiz' },
      'quiz-u1': { status: 'done', result: { questions: [{ id: 'q1', q: '列表和元组有什么区别？' }] } },
      'answers-u1': { q1: '列表可变' },
      'grade-u1': { status: 'done', session: '/s/g.jsonl', result: { verdict: 'revise', summary: '还差一点', comments: ['补上元组'] } },
    };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('补上元组')).toBeInTheDocument());
    expect(screen.getByText('列表可变')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '和助手讨论' })); });
    expect(call).toHaveBeenCalledWith('assistant.open', { session: '/s/g.jsonl' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '我确认已经掌握' })); });
    expect((data.progress as Record<string, unknown>)['manual-u1']).toBeTruthy();
    expect(screen.getByText('你标了已经掌握')).toBeInTheDocument();
    expect(screen.getByText('已完成')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '撤销' })); });
    expect((data.progress as Record<string, unknown>)['manual-u1']).toBeNull();
    await waitFor(() => expect(screen.getByText('补上元组')).toBeInTheDocument());
  });

  const prompts = { prompts: [{ id: 'p1', q: '用自己的话讲讲列表推导式', hint: '写法、什么时候用' }, { id: 'p2', q: '对比元组和列表' }] };

  it('交付：笔记题出好后「开始写笔记」在单元文件夹建作答页、记进度、在右边打开；写完交给助手批改', async () => {
    data.progress = { 'choice-u1': { kind: 'notes' }, 'quiz-u1': { status: 'done', result: prompts } };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByText('用自己的话讲讲列表推导式')).toBeInTheDocument());
    expect(screen.getByText('写法、什么时候用')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '开始写笔记' })); });
    const [, created] = call.mock.calls.find(([action]) => action === 'files.createPage')!;
    expect(created.path).toBe('01 Python/01 Python 笔记.md');
    expect(created.unique).toBe(true);
    expect(created.markdown).toContain('<DeliverableSheet unit="u1" />');
    expect(created.markdown).toContain('## 1. 用自己的话讲讲列表推导式\n\n> 写法、什么时候用');
    expect(created.markdown).toContain('## 2. 对比元组和列表');
    expect((data.progress as Record<string, { page?: string }>)['sheet-u1']?.page).toBe('01 Python/01 Python 笔记.md');
    expect(call).toHaveBeenCalledWith('page.open', { path: '01 Python/01 Python 笔记.md', beside: true });

    await waitFor(() => expect(screen.getByRole('button', { name: '打开作答页' })).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '交给助手批改' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.chat')!;
    expect(params.context.label).toBe('第 1 单元的笔记题和作答页');
    expect(params.context.data).toMatchObject({ sheetPage: 'AI/01 Python/01 Python 笔记.md', prompts: prompts.prompts });
    expect(params.bind).toEqual({ data: 'progress', key: 'grade-u1', kind: 'grade' });
  });

  it('作答页页顶：认出是哪个单元的作答页，和单元页同步显示批改意见，「改完再交」「回到单元页」', async () => {
    data.progress = {
      'page-u2': { page: '02 NumPy/02 NumPy.md' },
      'choice-u2': { kind: 'notes' },
      'quiz-u2': { status: 'done', result: prompts },
      'sheet-u2': { page: '02 NumPy/02 NumPy 笔记.md' },
    };
    vi.stubGlobal('readingModule', { call, getContext: () => ({ page: 'AI/02 NumPy/02 NumPy 笔记.md', topic: 'AI', id: 'sheet-u2' }) });
    render(<kit.DeliverableSheet />);
    await waitFor(() => expect(screen.getByText('第 2 单元 · 笔记作答')).toBeInTheDocument());
    expect(screen.getByText(/每题在下面的标题下写/)).toBeInTheDocument();

    broadcast('progress', { ...(data.progress as object), 'grade-u2': { status: 'done', result: { verdict: 'revise', summary: '第二题再展开', comments: [{ ref: 'p2', text: '补上性能差别' }, { text: '整体清楚' }] } } });
    expect(screen.getByText('第 2 题')).toBeInTheDocument();
    expect(screen.getByText('补上性能差别')).toBeInTheDocument();
    expect(screen.getByText('整体清楚')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '改完再交' })); });
    expect(call).toHaveBeenCalledWith('assistant.chat', expect.objectContaining({ text: '批改第 2 单元', bind: { data: 'progress', key: 'grade-u2', kind: 'grade' } }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '回到单元页' })); });
    expect(call).toHaveBeenCalledWith('page.open', { path: '02 NumPy/02 NumPy.md' });
  });

  it('作答页组件放在别的页面：灰字说明', async () => {
    render(<kit.DeliverableSheet />);
    await waitFor(() => expect(screen.getByText('这一页不是学习计划里某个单元的作答页')).toBeInTheDocument());
  });

  it('老数据：计划里写了交付方式就跳过二选一（作业当笔记）', async () => {
    (data.plan as { units: Array<Record<string, unknown>> }).units[0].deliverable = { kind: 'homework' };
    render(<kit.UnitDeliverable unit="u1" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '出笔记题' })).toBeInTheDocument());
    expect(screen.getByText('笔记')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '出笔记题' })); });
    expect(call).toHaveBeenCalledWith('assistant.run', expect.objectContaining({ result: 'notes-prompts' }));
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
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '出自测题' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.run')!;
    expect(params.writeTo).toEqual({ data: 'progress-rust', key: 'quiz-u1' });
    expect(params.input.unitPage).toBe('AI/计划/Rust 入门/01 所有权/01 所有权.md');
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

  it('老数据单元没记单元页：给助手的单元页是模块所在的这一页', async () => {
    at('AI/Agent Infra 学习/02 调度/02 调度.md');
    render(<kit.UnitDeliverable unit="u2" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '出自测题' })).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '出自测题' })); });
    const [, params] = call.mock.calls.find(([action]) => action === 'assistant.run')!;
    expect(params.input.unitPage).toBe('AI/Agent Infra 学习/02 调度/02 调度.md');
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
