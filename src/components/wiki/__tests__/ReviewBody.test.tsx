import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReviewBody } from '../ReviewBody';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { listChanges } from '@/services/wiki/reviewEngine';

const native = (text: string) => serializeNativeTopic({
  format: 'reading-topic', version: 1, head: '',
  doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] }] },
});

describe('原生主题审阅正文', () => {
  it('预览没有待审阅条目时也直接渲染原生文档', () => {
    const { container } = render(<ReviewBody
      content={native('预览主题')} body="" names={new Map()} rel="questions/主题.md"
      changes={[]} busy={false} onAccept={vi.fn()} onRevert={vi.fn()} onOpenPage={vi.fn()}
    />);
    expect(screen.getByRole('heading', { level: 2, name: '预览主题' })).toBeTruthy();
    expect(container.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
  });

  it('渲染只读富文本，外部内容更新时重新展示对应节点', () => {
    const snapshot = native('原文');
    const props = {
      body: '', names: new Map(), rel: 'questions/主题.md', busy: false,
      onAccept: vi.fn(), onRevert: vi.fn(), onOpenPage: vi.fn(),
    };
    const current = native('第一次改写');
    const { container, rerender } = render(<ReviewBody {...props} content={current} changes={listChanges({ reviewSnapshot: snapshot, editedByUser: true }, current)} />);
    expect(screen.getByRole('heading', { level: 2, name: '第一次改写' })).toBeTruthy();
    expect(container.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe('false');
    expect(container.textContent).not.toContain('"type"');
    const updated = native('再次改写');
    rerender(<ReviewBody {...props} content={updated} changes={listChanges({ reviewSnapshot: snapshot, editedByUser: true }, updated)} />);
    expect(screen.getByRole('heading', { level: 2, name: '再次改写' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '第一次改写' })).toBeNull();
  });
});
