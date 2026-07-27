/**
 * ConclusionCardNode.test.tsx — BEV-285 / 阶段2 结论卡渲染（岛模式）
 *
 * jsdom 组件测试：验证卡按 archetype 渲染 + 卡底「看原文」（BEV-294 / PR1 卡级溯源）。
 * 下钻抽屉（ConclusionDrillDrawer）已随 BEV-294 / PR1 退役。
 * 不依赖 Tauri 运行时；BEV-295 起卡带四向 Handle，渲染包 ReactFlowProvider（wrapper 对 rerender 同样生效）。
 */

import { describe, it, expect, vi } from 'vitest';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { ConclusionCardNodeComp, estimateCardSize, type ConclusionCardData } from '../ConclusionCardNode';

const render = (ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
  rtlRender(ui, { wrapper: ReactFlowProvider, ...options });

function data(partial: Partial<ConclusionCardData>): ConclusionCardData {
  return {
    clusterId: 'c1', title: '主题', headline: '一句话结论', archetype: 'points',
    items: [], expanded: true, onToggleExpand: vi.fn(), ...partial,
  };
}

describe('ConclusionCardNode', () => {
  it('要点式：渲染结论 + 版式标签 + 所有要点', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'n1', label: '要点一', slot: 'point' },
        { id: 'n2', label: '要点二', slot: 'point' },
      ],
    })} />);

    expect(screen.getByText('一句话结论')).toBeTruthy();
    expect(screen.getByText('要点式')).toBeTruthy();
    expect(screen.getByText('要点一')).toBeTruthy();
    expect(screen.getByText('要点二')).toBeTruthy();
  });

  it('对比式：左右两栏 + VS', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'contrast',
      items: [
        { id: 'l', label: 'CPU 时代', slot: 'left' },
        { id: 'r', label: 'AI 时代', slot: 'right' },
      ],
    })} />);
    expect(screen.getByText('对比式')).toBeTruthy();
    expect(screen.getByText('VS')).toBeTruthy();
    expect(screen.getByText('CPU 时代')).toBeTruthy();
    expect(screen.getByText('AI 时代')).toBeTruthy();
  });

  it('指标卡：指标名 + 数值（slot 承载数值）', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'metric',
      items: [
        { id: 'm1', label: '三星', slot: '10.3%' },
        { id: 'm2', label: '长鑫', slot: '32.8%' },
      ],
    })} />);
    expect(screen.getByText('指标卡')).toBeTruthy();
    expect(screen.getByText('三星')).toBeTruthy();
    expect(screen.getByText('10.3%')).toBeTruthy();
    expect(screen.getByText('长鑫')).toBeTruthy();
    expect(screen.getByText('32.8%')).toBeTruthy();
  });

  it('分类层级卡（只读遗留版式）：父类 + 子类（名称：说明 拆分）', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'hierarchy',
      items: [
        { id: 'r', label: 'DRAM', slot: 'root' },
        { id: 'c1', label: 'HBM：高带宽内存', slot: 'child' },
      ],
    })} />);
    expect(screen.getByText('分类层级卡')).toBeTruthy();
    expect(screen.getByText('DRAM')).toBeTruthy();
    expect(screen.getByText('HBM')).toBeTruthy();
    expect(screen.getByText('高带宽内存')).toBeTruthy();
  });

  it('问题→方案（只读遗留版式）：问题块 + 方案步骤', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'problem_solution',
      items: [
        { id: 'p', label: '忙脑袋', slot: 'problem' },
        { id: 's1', label: '复位节律', slot: 'solution' },
      ],
    })} />);
    expect(screen.getByText('问题')).toBeTruthy();
    expect(screen.getByText('方案')).toBeTruthy();
    expect(screen.getByText('忙脑袋')).toBeTruthy();
    expect(screen.getByText('复位节律')).toBeTruthy();
  });

  it('要点挂内联子卡（方案B 嵌套）：渲染子卡标题 + 版式标签 + 子要点', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'p1', label: '解决方案：4 周计划', slot: 'point',
          subCard: { archetype: 'points', title: '4 周修复计划', items: [
            { label: '重置神经系统', slot: 'point' },
            { label: '优化睡眠', slot: 'point' },
          ] } },
        { id: 'p2', label: '最终目标', slot: 'point' },
      ],
    })} />);
    expect(screen.getByText('4 周修复计划')).toBeTruthy();
    expect(screen.getByText('重置神经系统')).toBeTruthy();
    expect(screen.getByText('优化睡眠')).toBeTruthy();
  });

  it('卡底「看原文」（BEV-294 / PR1）：展开态渲染、点击回传 clusterId；折叠态不渲染', () => {
    const onReadOrigin = vi.fn();
    const { rerender } = render(<ConclusionCardNodeComp data={data({
      items: [{ id: 'n1', label: '要点一', slot: 'point' }],
      expanded: true, onReadOrigin,
    })} />);
    fireEvent.click(screen.getByText(/看原文/));
    expect(onReadOrigin).toHaveBeenCalledWith('c1');

    rerender(<ConclusionCardNodeComp data={data({
      items: [{ id: 'n1', label: '要点一', slot: 'point' }],
      expanded: false, onReadOrigin,
    })} />);
    expect(screen.queryByText(/看原文/)).toBeNull();
  });

  it('递归子卡（BEV-294 / PR3）：第 3 层折 pill，点击就地展开；叶子块就地铺开', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points',
      items: [
        { id: 'p1', label: '供给侧四步周期', slot: 'point',
          subCard: { archetype: 'chain', title: '周期链路', items: [
            { label: '需求旺 → 扩产', slot: null },
            { label: '产能释放 → 过剩', slot: null, children: [
              { label: '库存堆积', slot: null },
              { label: '互相杀价', slot: null },
            ] },
            { label: '历代带宽', slot: null, layout: 'metric', children: [
              { label: 'A100', slot: null, value: '2 TB/s' },
              { label: 'H100', slot: null, value: '3.35 TB/s' },
            ] },
          ] } },
      ],
    })} />);
    // 叶子（metric）就地铺开
    expect(screen.getByText('2 TB/s')).toBeTruthy();
    // 容器子级（第 3 层）折 pill：未展开时看不到内容
    expect(screen.queryByText('库存堆积')).toBeNull();
    fireEvent.click(screen.getByText(/2 节点/));
    expect(screen.getByText('库存堆积')).toBeTruthy();
    expect(screen.getByText('互相杀价')).toBeTruthy();
    fireEvent.click(screen.getByText(/收起/));
    expect(screen.queryByText('库存堆积')).toBeNull();
  });

  it('追问（BEV-294 / PR4）：卡头按钮回传首要点 id；要点行按钮回传该要点 id', () => {
    const onAskFollowup = vi.fn();
    render(<ConclusionCardNodeComp data={data({
      archetype: 'points', onAskFollowup,
      items: [
        { id: 'n1', label: '要点一', slot: 'point' },
        { id: 'n2', label: '要点二', slot: 'point' },
      ],
    })} />);
    fireEvent.click(screen.getByLabelText('追问整卡'));
    expect(onAskFollowup).toHaveBeenCalledWith('n1'); // 卡级 = 锚卡内首要点
    fireEvent.click(screen.getAllByLabelText('追问')[1]);
    expect(onAskFollowup).toHaveBeenCalledWith('n2');
  });

  it('estimateCardSize：对比式更宽；要点数影响高度', () => {
    expect(estimateCardSize('contrast', 4).w).toBeGreaterThan(estimateCardSize('points', 4).w);
    expect(estimateCardSize('points', 6).h).toBeGreaterThan(estimateCardSize('points', 2).h);
  });

  it('chain 回环说明（BEV-294）：卡级 loopNote 渲染在链条末尾', () => {
    render(<ConclusionCardNodeComp data={data({
      archetype: 'chain', loopNote: '需求增长反哺产能',
      items: [{ id: 's1', label: '第一步', slot: 'step' }],
    })} />);
    expect(screen.getByText('需求增长反哺产能')).toBeTruthy();
  });
});

// ── BEV-294 / PR6：编辑模式 ──────────────────────────────────────────────────
function editableData(partial: Partial<ConclusionCardData>): ConclusionCardData {
  return data({
    onEditSaveText: vi.fn(), onEditSaveSubCard: vi.fn(),
    onEditSaveHeadline: vi.fn(), onEditSaveTitle: vi.fn(),
    onAddSection: vi.fn(), onDeleteSection: vi.fn(),
    ...partial,
  });
}

describe('ConclusionCardNode / 编辑模式（BEV-294 PR6）', () => {
  const twoPoints = () => ([
    { id: 'n1', label: '要点一', slot: 'point' },
    { id: 'n2', label: '要点二', slot: 'point' },
  ]);

  it('容器版式出「✎」；遗留叶子成卡（contrast）不出', () => {
    const { rerender } = render(<ConclusionCardNodeComp data={editableData({ items: twoPoints() })} />);
    expect(screen.getByLabelText('编辑')).toBeTruthy();
    rerender(<ConclusionCardNodeComp data={editableData({
      archetype: 'contrast',
      items: [{ id: 'l', label: '左', slot: 'left' }, { id: 'r', label: '右', slot: 'right' }],
    })} />);
    expect(screen.queryByLabelText('编辑')).toBeNull();
  });

  it('编辑回调不齐备（如策展模式）不出「✎」', () => {
    render(<ConclusionCardNodeComp data={data({ items: twoPoints() })} />);
    expect(screen.queryByLabelText('编辑')).toBeNull();
  });

  it('就地改板块文字：点文字 → 输入框 → Enter 提交回传', () => {
    const d = editableData({ items: twoPoints() });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByText('要点一'));
    const input = screen.getByDisplayValue('要点一');
    fireEvent.change(input, { target: { value: '改过的要点' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(d.onEditSaveText).toHaveBeenCalledWith('n1', '改过的要点');
  });

  it('Esc 取消不回传；未改动不回传', () => {
    const d = editableData({ items: twoPoints() });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByText('要点一'));
    const input = screen.getByDisplayValue('要点一');
    fireEvent.change(input, { target: { value: '临时' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(d.onEditSaveText).not.toHaveBeenCalled();
  });

  it('＋同级：输入 Enter → onAddSection(clusterId, 该板块 id, 文本)；卡底＋新板块 → afterNodeId=null', () => {
    const d = editableData({ items: twoPoints() });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getAllByTitle('在下方加同级')[0]);
    const input = screen.getByPlaceholderText(/新板块内容/);
    fireEvent.change(input, { target: { value: '插入的板块' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(d.onAddSection).toHaveBeenCalledWith('c1', 'n1', '插入的板块');

    fireEvent.click(screen.getByText('新板块'));
    const tail = screen.getByPlaceholderText(/新板块内容/);
    fireEvent.change(tail, { target: { value: '尾部板块' } });
    fireEvent.keyDown(tail, { key: 'Enter' });
    expect(d.onAddSection).toHaveBeenCalledWith('c1', null, '尾部板块');
  });

  it('删除板块：回传 nodeId；只剩 1 个板块时不出删除按钮', () => {
    const d = editableData({ items: twoPoints() });
    const { rerender } = render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getAllByTitle('删除')[0]);
    expect(d.onDeleteSection).toHaveBeenCalledWith('n1');

    // rerender 保留组件编辑态：换成单板块数据后，删除按钮应消失（卡至少留一条）
    const single = editableData({ items: [{ id: 'n1', label: '独苗', slot: 'point' }] });
    rerender(<ConclusionCardNodeComp data={single} />);
    expect(screen.getByLabelText('完成编辑')).toBeTruthy();
    expect(screen.queryByTitle('删除')).toBeNull();
  });

  it('＋子级（无子卡板块）：版式选择器按嵌套矩阵过滤——chain 卡不出链路选项', () => {
    const d = editableData({
      archetype: 'chain',
      items: [{ id: 's1', label: '步骤一', slot: 'step' }, { id: 's2', label: '步骤二', slot: 'step' }],
    });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getAllByTitle('加子级')[0]);
    expect(screen.getByText('要点列表')).toBeTruthy();
    expect(screen.getByText('对比')).toBeTruthy();
    expect(screen.queryByText('链路')).toBeNull(); // 链路不套链路
    // v3：选版式 → 模板即现（首字段已是输入态）→ 填写 Enter → 落库
    fireEvent.click(screen.getByText('要点列表'));
    expect(screen.getByText(/填写任一字段即保存/)).toBeTruthy();
    const ta = document.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '第一条子级' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(d.onEditSaveSubCard).toHaveBeenCalledWith('s1', expect.objectContaining({
      archetype: 'points',
      items: [expect.objectContaining({ label: '第一条子级', origin: 'user' })],
    }));
  });

  it('＋子级模板延迟落库：一个字段都没填就点别处 → 模板无痕撤销（BEV-294 / PR6 v3）', () => {
    const d = editableData({ items: twoPoints() });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getAllByTitle('加子级')[0]);
    fireEvent.click(screen.getByText('指标'));
    // 指标模板立现（灰占位 数值/指标名称），未填任何字段
    expect(screen.getByText(/「指标卡」模板/)).toBeTruthy();
    fireEvent.pointerDown(document.body); // 点模板外
    expect(screen.queryByText(/模板/)).toBeNull();
    expect(d.onEditSaveSubCard).not.toHaveBeenCalled();
  });

  it('＋子级模板填写即落库：空字段用占位文案补实（fillTemplate）', () => {
    const d = editableData({ items: twoPoints() });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getAllByTitle('加子级')[0]);
    fireEvent.click(screen.getByText('对比'));
    // 对比模板即现，首字段（甲方标题）自动进入输入态
    const ta = document.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '铁路派' } });
    fireEvent.keyDown(ta, { key: 'Enter' });
    expect(d.onEditSaveSubCard).toHaveBeenCalledWith('n1', expect.objectContaining({
      archetype: 'contrast',
      items: [
        expect.objectContaining({ label: '铁路派', role: 'lhead' }),
        expect.objectContaining({ label: '甲方观点', role: 'left' }),   // 空字段补占位文案
        expect.objectContaining({ label: '乙方标题', role: 'rhead' }),
        expect.objectContaining({ label: '乙方观点', role: 'right' }),
      ],
    }));
  });

  it('子级就地改文字：origin 记账 ai → user-edited', () => {
    const d = editableData({
      items: [{ id: 'n1', label: '板块', slot: 'point',
        subCard: { archetype: 'points', title: '', items: [{ label: '子级甲', slot: null }] } }],
    });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByText('子级甲'));
    const input = screen.getByDisplayValue('子级甲');
    fireEvent.change(input, { target: { value: '子级甲改' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(d.onEditSaveSubCard).toHaveBeenCalledWith('n1', expect.objectContaining({
      items: [expect.objectContaining({ label: '子级甲改', origin: 'user-edited' })],
    }));
  });

  it('子级删空 → onEditSaveSubCard(nodeId, null) 摘除子卡', () => {
    const d = editableData({
      items: [{ id: 'n1', label: '板块', slot: 'point',
        subCard: { archetype: 'points', title: '', items: [{ label: '唯一子级', slot: null }] } }],
    });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    // 板块行 + 子级行都有删除；子级行的在后
    const dels = screen.getAllByTitle('删除');
    fireEvent.click(dels[dels.length - 1]);
    expect(d.onEditSaveSubCard).toHaveBeenCalledWith('n1', null);
  });

  it('指标叶子加条目（＋按钮）：追加 origin=user 的条目', () => {
    const d = editableData({
      items: [{ id: 'n1', label: '板块', slot: 'point',
        subCard: { archetype: 'metric', title: '', items: [{ label: 'A100', slot: null, value: '2 TB/s' }] } }],
    });
    render(<ConclusionCardNodeComp data={d} />);
    fireEvent.click(screen.getByLabelText('编辑'));
    fireEvent.click(screen.getByTitle('加指标'));
    expect(d.onEditSaveSubCard).toHaveBeenCalledWith('n1', expect.objectContaining({
      items: [expect.anything(), expect.objectContaining({ origin: 'user' })],
    }));
  });

  it('编辑态隐藏追问与看原文；收起卡片自动退出编辑', () => {
    const onAskFollowup = vi.fn();
    const onReadOrigin = vi.fn();
    const onToggleExpand = vi.fn();
    const d = editableData({ items: twoPoints(), onAskFollowup, onReadOrigin, onToggleExpand });
    render(<ConclusionCardNodeComp data={d} />);
    expect(screen.getByLabelText('追问整卡')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('编辑'));
    expect(screen.queryByLabelText('追问整卡')).toBeNull();
    expect(screen.queryByText(/看原文/)).toBeNull();
    // 收起 → 退出编辑（回到阅读态标记）
    fireEvent.click(screen.getByLabelText('收起'));
    expect(onToggleExpand).toHaveBeenCalledWith('c1');
    expect(screen.getByLabelText('编辑')).toBeTruthy(); // ✎ 回到未激活态
  });
});

// ── BEV-295：子簇胶囊 + 「子话题」徽章 ────────────────────────────────────────
describe('ConclusionCardNode / 子簇（BEV-295）', () => {
  it.each([
    ['胶囊态', { capsule: true, expanded: false }],
    ['展开态', { capsule: false, expanded: true }],
  ])('%s 同时保留树枝把手与四向用户连线把手', (_label, partial) => {
    const { container } = render(<ConclusionCardNodeComp data={data(partial)} />);
    const handleIds = Array.from(container.querySelectorAll('.react-flow__handle'))
      .map(handle => handle.getAttribute('data-handleid'));

    expect(handleIds).toEqual(expect.arrayContaining([
      't-top', 's-top', 't-right', 's-right', 't-bottom', 's-bottom', 't-left', 's-left',
      'top', 'right', 'bottom', 'left',
    ]));
    expect(handleIds).toHaveLength(12);
  });

  it('胶囊态：只出主题（方案A 去「子话题」徽章），点击回传 clusterId（逐层下钻）；不渲染结论与正文', () => {
    const onToggle = vi.fn();
    render(<ConclusionCardNodeComp data={data({
      capsule: true, isChild: true, parentTitle: '间隔重复', title: '最佳间隔',
      expanded: false, onToggleExpand: onToggle,
      items: [{ id: 'n1', label: '要点A', slot: 'point' }],
    })} />);
    expect(screen.queryByText('子话题')).toBeNull(); // 方案A：胶囊不再出「子话题」徽章
    expect(screen.getByText('最佳间隔')).toBeTruthy();
    expect(screen.queryByText('一句话结论')).toBeNull();
    expect(screen.queryByText('要点A')).toBeNull();
    fireEvent.click(screen.getByText('最佳间隔'));
    expect(onToggle).toHaveBeenCalledWith('c1');
  });

  it('展开的子簇：完整卡 + 卡头「子话题」徽章（含父路径提示）', () => {
    render(<ConclusionCardNodeComp data={data({
      isChild: true, parentTitle: '间隔重复', title: '最佳间隔', expanded: true,
      items: [{ id: 'n1', label: '要点A', slot: 'point' }],
    })} />);
    const badge = screen.getByText('子话题');
    expect(badge.getAttribute('title')).toContain('间隔重复');
    expect(screen.getByText('要点A')).toBeTruthy();
  });

  it('顶层卡不出「子话题」徽章', () => {
    render(<ConclusionCardNodeComp data={data({ expanded: true })} />);
    expect(screen.queryByText('子话题')).toBeNull();
  });
});
