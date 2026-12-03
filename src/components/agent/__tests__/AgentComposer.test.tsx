/**
 * AgentComposer.test.tsx — 输入框开头的 / 技能菜单：打 / 弹出、回车选中写成「/学习计划 」、菜单开着回车不发送、
 * 筛不到就收、Esc 收起、光标在技能词后按删除整个删掉、完整技能词才上蓝色。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/agentService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/agentService')>()),
  getAgentModel: vi.fn(async () => 'deepseek-flash'),
  onAgentEvent: vi.fn(async () => () => {}),
}));

const { AgentWidget } = await import('../AgentWidget');
const { useAgentStore } = await import('@/stores/agentStore');

const send = vi.fn(async () => {});

function setup() {
  render(<AgentWidget onOpenPage={() => {}} />);
  return screen.getByRole('textbox', { name: '问点什么…' }) as HTMLTextAreaElement;
}

/** 打字：值换掉、光标放到末尾 */
function type(el: HTMLTextAreaElement, value: string) {
  fireEvent.change(el, { target: { value } });
  el.setSelectionRange(value.length, value.length);
  fireEvent.select(el);
}

beforeEach(() => {
  send.mockClear();
  useAgentStore.setState({ panelOpen: true, view: 'chat', draft: '', blocks: [], drafts: [], quote: null, busy: false, send });
});

describe('Composer：斜杠技能', () => {
  it('打 / 弹菜单，回车选中写成「/学习计划 」，菜单开着回车不发送', async () => {
    const el = setup();
    expect(el.placeholder).toBe('问点什么…（打 / 用技能）');
    type(el, '/');
    const row = await screen.findByRole('option', { name: /学习计划制定/ });
    expect(row.textContent).toContain('/学习计划');
    fireEvent.keyDown(el, { key: 'Enter' });
    expect(send).not.toHaveBeenCalled();
    expect(el.value).toBe('/学习计划 ');
    expect(el.selectionStart).toBe(6);
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    // 完整技能词上蓝色，后面没写字时出灰色提示
    const paint = document.querySelector('.ag-field-paint')!;
    expect(paint.querySelector('.ag-tok')?.textContent).toBe('/学习计划');
    expect(paint.querySelector('.ag-field-hint')?.textContent).toContain('说说要学什么');
    // 再按回车才发送
    type(el, '/学习计划 学 Rust');
    expect(paint.querySelector('.ag-field-hint')).toBeNull();
    fireEvent.keyDown(el, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith('/学习计划 学 Rust');
  });

  it('筛不到就收起；没打完 / 不存在的技能词不上色', async () => {
    const el = setup();
    type(el, '/xx');
    await screen.findByRole('listbox');
    type(el, '/zz');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    type(el, '/学习 Rust');
    expect(document.querySelector('.ag-field-paint .ag-tok')).toBeNull();
    type(el, '/翻译 这段');
    expect(document.querySelector('.ag-field-paint .ag-tok')).toBeNull();
  });

  it('Esc 只收菜单不关面板，开头不再是 / 之后再打 / 又弹', async () => {
    const el = setup();
    type(el, '/');
    await screen.findByRole('listbox');
    fireEvent.keyDown(el, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(useAgentStore.getState().panelOpen).toBe(true);
    type(el, '/x');
    expect(screen.queryByRole('listbox')).toBeNull();
    type(el, '');
    type(el, '/');
    await screen.findByRole('listbox');
  });

  it('光标在技能词或它后面的空格后按删除：整个技能词删掉', async () => {
    const el = setup();
    type(el, '/学习计划 学 Rust');
    act(() => el.setSelectionRange(6, 6));
    fireEvent.keyDown(el, { key: 'Backspace' });
    expect(el.value).toBe('学 Rust');
    expect(el.selectionStart).toBe(0);
    type(el, '/学习计划');
    fireEvent.keyDown(el, { key: 'Backspace' });
    expect(el.value).toBe('');
  });

  it('点菜单行也能选中', async () => {
    const el = setup();
    type(el, '/学');
    fireEvent.click(await screen.findByRole('option'));
    expect(el.value).toBe('/学习计划 ');
  });
});
