/**
 * MessageBubble.markdown.test.tsx — 正文 markdown 渲染：CJK 加粗（remark-cjk-friendly）
 *
 * CommonMark 的 flanking 判定把 「」。 之类当标点，`**「xxx」**` 外侧紧贴汉字时强调不生效，
 * 模型写的加粗小标题会连星号一起裸显。这里守住这条链路（全 app 唯一的 markdown 渲染点）。
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MessageBubble } from '../components/MessageBubble';
import type { AIChatMessage } from '@/services/aiChatService';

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

const answer = (content: string): AIChatMessage => ({
  id: 'a-1',
  role: 'assistant',
  content,
  createdAt: Date.now(),
});

describe('MessageBubble · CJK 加粗', () => {
  it('**「xxx」** 紧贴汉字时渲染成 strong，不裸显星号', () => {
    const { container } = render(
      <MessageBubble message={answer('书里把**「压力管理与神经健康」**当作一条主线来写。')} {...BASE} />,
    );

    const strong = container.querySelector('strong');
    expect(strong?.textContent).toBe('「压力管理与神经健康」');
    expect(container.textContent).not.toContain('**');
  });

  it('结尾标点在加粗内侧、外侧紧跟汉字时同样生效', () => {
    const { container } = render(
      <MessageBubble message={answer('**（一）核心结论。**这一节给出三条证据。')} {...BASE} />,
    );

    expect(container.querySelector('strong')?.textContent).toBe('（一）核心结论。');
    expect(container.textContent).not.toContain('**');
  });

  it('普通 ASCII 加粗与删除线不受影响', () => {
    const { container } = render(
      <MessageBubble message={answer('这是 **bold** 与 ~~删除线~~。')} {...BASE} />,
    );

    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('del')?.textContent).toBe('删除线');
  });
});
