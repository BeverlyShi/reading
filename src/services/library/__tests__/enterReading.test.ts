// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ markOpened: vi.fn() }));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: { getState: () => ({ markOpened: state.markOpened }) },
}));

import { enterReading } from '../enterReading';

beforeEach(() => {
  state.markOpened.mockReset();
});

describe('enterReading', () => {
  it('进入阅读即标记这本书打开过（未读红点消失）', () => {
    enterReading('book-1');
    expect(state.markOpened).toHaveBeenCalledExactlyOnceWith('book-1');
  });
});
