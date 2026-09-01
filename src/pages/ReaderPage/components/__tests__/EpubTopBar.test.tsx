import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { EpubTopBar } from '../EpubTopBar';
import type { ReaderViewModel } from '../../viewTypes';
import type { ReaderShell } from '@/types/reader';

/** 顶栏只吃 vm 的一小撮字段，其余按视图模型形状留白即可。 */
function makeVm(shellPatch: Partial<ReaderShell>, onClose = vi.fn()): ReaderViewModel {
  return {
    book: { title: '测试书' },
    shell: {
      maximized: true,
      floating: false,
      onToggleMaximize: vi.fn(),
      onDockBack: vi.fn(),
      onHeaderMouseDown: vi.fn(),
      onClose,
      ...shellPatch,
    },
    themeBg: '#fff',
    themeFg: '#000',
    glassIconStyle: {},
    immersive: false,
    settingsOpen: false,
    setSettingsOpen: vi.fn(),
    setTocOpen: vi.fn(),
  } as unknown as ReaderViewModel;
}

describe('EpubTopBar 关闭键表达', () => {
  it('默认（画布阅读栏）给 ✕「关闭阅读栏」', () => {
    render(<EpubTopBar vm={makeVm({})} />);

    expect(screen.getByTitle('关闭阅读栏')).toBeInTheDocument();
    expect(screen.queryByTitle('返回')).not.toBeInTheDocument();
  });

  it('closeLabel=back（整屏阅读）给「← 返回」，点击仍走 onClose', () => {
    const onClose = vi.fn();
    render(<EpubTopBar vm={makeVm({ closeLabel: 'back' }, onClose)} />);

    const back = screen.getByTitle('返回');
    expect(back).toHaveTextContent('返回');
    expect(screen.queryByTitle('关闭阅读栏')).not.toBeInTheDocument();

    fireEvent.click(back);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
