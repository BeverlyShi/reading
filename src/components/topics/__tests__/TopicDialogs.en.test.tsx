/** 删除主题确认框的英文：资料与回到未归类是一整句，不再拼半句 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { DeleteTopicDialog } from '../TopicDialogs';

describe('DeleteTopicDialog（英文）', () => {
  it('有资料会回到未归类时整句说明', async () => {
    await i18n.changeLanguage('en');
    render(<DeleteTopicDialog target={{ titles: ['Research'], outputs: 1, materials: 3, exclusive: 2 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      "1 summary, concept or entity page filed under it will also be deleted. Its 3 sources won't be deleted; they just won't belong to this topic anymore. 2 of them will go back to Unsorted.",
    );
  });

  it('没有回到未归类的资料时只说前半句', async () => {
    await i18n.changeLanguage('en');
    render(<DeleteTopicDialog target={{ titles: ['A', 'B'], outputs: 0, materials: 1, exclusive: 0 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByRole('alertdialog')).toHaveTextContent("Their 1 source won't be deleted; it just won't belong to these topics anymore.");
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('Unsorted');
  });
});
