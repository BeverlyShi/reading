/**
 * MessageBubble.meta.test.tsx — 用户消息 meta（环境 + 时间）与「空回答只出研究卡」
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MessageBubble } from '../components/MessageBubble';
import type { AIChatMessage } from '@/services/aiChatService';

// canvasService 走 Tauri SQL，测试里只需要「这条回答没提炼过」
vi.mock('@/services/canvasService', () => ({
  isMessageExtracted: () => Promise.resolve(false),
}));

const BASE = {
  onExtract: vi.fn(),
  landing: false,
  busy: false,
  justExtracted: false,
  canUndo: false,
  onUndo: vi.fn(),
  notice: null,
};

// 时间格式化按「是否当天」分叉，把 now 钉在 createdAt 同日，避免日期滚动后断言失效
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 7, 11, 12, 0) });
});
afterAll(() => {
  vi.useRealTimers();
});

const userMsg = (over: Partial<AIChatMessage> = {}): AIChatMessage => ({
  id: 'u-1',
  role: 'user',
  content: '这本书的核心论点是什么？',
  createdAt: new Date(2026, 7, 11, 10, 24).getTime(),
  ...over,
});

describe('MessageBubble · 用户消息 meta', () => {
  it('带环境时说明「当时浏览」', () => {
    render(<MessageBubble message={userMsg({ env: '《活着》' })} {...BASE} />);
    expect(screen.getByText('你 · 当时浏览 《活着》')).toBeTruthy();
    expect(screen.getByText('10:24')).toBeTruthy();
  });

  it('历史消息没有环境时只出「你」+ 时间', () => {
    render(<MessageBubble message={userMsg()} {...BASE} />);
    expect(screen.getByText('你')).toBeTruthy();
    expect(screen.getByText('10:24')).toBeTruthy();
  });
});

describe('MessageBubble · 在飞的空回答', () => {
  const assistantMsg: AIChatMessage = { id: 'a-1', role: 'assistant', content: '', createdAt: Date.now() };

  it('一字未出时只渲染研究卡，不撑空的正文容器', () => {
    const { container } = render(
      <MessageBubble message={assistantMsg} {...BASE} streaming researchEvents={[]} />,
    );

    expect(screen.getByText('理解问题')).toBeTruthy();
    expect(container.querySelector('.prose')).toBeNull();
    expect(screen.queryByText('展开引文')).toBeNull();
  });

  it('首个 token 上屏后正文容器出现，研究卡仍在', () => {
    const { container } = render(
      <MessageBubble
        message={{ ...assistantMsg, content: '核心论点是……' }}
        {...BASE}
        streaming
        researchEvents={[]}
      />,
    );

    expect(container.querySelector('.prose')).not.toBeNull();
    expect(screen.getByText('组织回答')).toBeTruthy();
  });
});

describe('MessageBubble · 引文列表', () => {
  it('只保留展开入口，不再显示证据范围', () => {
    render(
      <MessageBubble
        message={{
          id: 'a-cited',
          role: 'assistant',
          content: '核心结论[E1]',
          createdAt: Date.now(),
          citations: [{
            no: 1,
            chunkIndex: 1,
            quote: '引用正文片段',
            text: '引用正文片段',
            jumpCfi: '',
            highlightCfis: [],
            bookTitle: '示例书',
            trust: 'trusted',
          }],
        }}
        {...BASE}
      />,
    );

    expect(screen.queryByText(/^证据范围/)).toBeNull();
    expect(screen.queryByText(/《示例书》/)).toBeNull();
    expect(screen.queryByText(/「引用正文片段」/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '展开引文' }));

    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy();
    expect(screen.getByText('《示例书》')).toBeTruthy();
    expect(screen.getByText(/「引用正文片段」/)).toBeTruthy();
  });

  it('Markdown 表格单元格内的 [C1] 渲染为引用角标', () => {
    const { container } = render(
      <MessageBubble
        message={{
          id: 'a-table-cited',
          role: 'assistant',
          content: '| 结论 |\n| --- |\n| 核心事实 [C1] |',
          createdAt: Date.now(),
          citations: [{
            no: 1,
            chunkIndex: 1,
            quote: '核心事实',
            text: '核心事实',
            jumpCfi: '',
            highlightCfis: [],
            trust: 'trusted',
          }],
        }}
        {...BASE}
      />,
    );

    const cell = container.querySelector('td');
    expect(cell?.querySelector('sup')?.textContent).toBe('1');
    expect(cell?.querySelector('sup')?.className).toContain('align-super');
    expect(cell?.textContent).not.toContain('[C1]');
  });
});
