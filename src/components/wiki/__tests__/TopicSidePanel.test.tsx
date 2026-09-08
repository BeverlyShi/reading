import { useEffect, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TopicSidePanel, type TopicPanelTab } from '../TopicSidePanel';

function Harness({ onMaterialsMount = () => {} }: { onMaterialsMount?: () => void }) {
  const [tab, setTab] = useState<TopicPanelTab>('materials');
  const [collapsed, setCollapsed] = useState(false);
  return <TopicSidePanel
    tab={tab}
    onTabChange={setTab}
    collapsed={collapsed}
    onCollapsedChange={setCollapsed}
    materials={<Materials onMount={onMaterialsMount} />}
    relations={<div data-testid="relation-slot">关系图</div>}
  />;
}

function Materials({ onMount }: { onMount: () => void }) {
  const [open, setOpen] = useState(true);
  useEffect(onMount, [onMount]);
  return <>
    <button aria-expanded={open} onClick={() => setOpen(value => !value)}>主题资料</button>
    <div hidden={!open}><input aria-label="资料输入" defaultValue="" /></div>
  </>;
}

describe('TopicSidePanel', () => {
  it('切换及收起后保留资料输入和文件夹状态，关系槽仅在可见时挂载', () => {
    const mounted = vi.fn();
    render(<Harness onMaterialsMount={mounted} />);
    expect(screen.queryByText('辅助写作')).not.toBeInTheDocument();
    expect(screen.queryByTestId('relation-slot')).not.toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: '资料输入' });
    fireEvent.change(input, { target: { value: '尚未提交的资料' } });
    fireEvent.click(screen.getByRole('button', { name: '主题资料' }));
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    expect(screen.getByTestId('relation-slot')).toBeVisible();
    expect(input).toBeInTheDocument();
    expect(input).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '收起资料与关系' }));
    expect(screen.queryByTestId('relation-slot')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开资料与关系' }));
    expect(screen.getByRole('tab', { name: '关系' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('relation-slot')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '资料' }));
    expect(screen.queryByTestId('relation-slot')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '主题资料' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '主题资料' }));
    expect(screen.getByRole('textbox', { name: '资料输入' })).toBe(input);
    expect(input).toHaveValue('尚未提交的资料');
    expect(mounted).toHaveBeenCalledOnce();
  });

  it('收起和展开后将焦点交给可见的对应按钮', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '收起资料与关系' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '展开资料与关系' })).toHaveFocus());
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开资料与关系' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '收起资料与关系' })).toHaveFocus());
    expect(screen.getByRole('tab', { name: '资料' })).toHaveAttribute('aria-selected', 'true');
  });
});
