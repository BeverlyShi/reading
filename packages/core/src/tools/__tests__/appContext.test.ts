/**
 * get_app_context 两侧共用的小件：无头侧（app 没开）的答案、选中文字截断、页面类型的对外说法。
 */

import { describe, it, expect } from 'vitest';

import {
  SELECTION_MAX, appContextPageKind, clipSelection, headlessAppContext,
} from '../appContext.js';

describe('headlessAppContext', () => {
  it('只有 app_running: false、采集时间与一句「要问清楚」，没有任何现场字段', () => {
    const now = new Date('2026-10-15T08:00:00.000Z');
    expect(headlessAppContext('zh', now)).toEqual({
      app_running: false,
      captured_at: '2026-10-15T08:00:00.000Z',
      note: 'app 没开，没有现场；用户说的「这个」「当前」要问清楚',
    });
  });

  it('英文界面给英文提示', () => {
    const result = headlessAppContext('en');
    expect(result.app_running).toBe(false);
    expect(result.note).toMatch(/not open/);
    expect(result.note).not.toMatch(/[一-鿿]/);
    expect(Number.isNaN(Date.parse(result.captured_at))).toBe(false);
  });
});

describe('clipSelection', () => {
  it('空的、只有空白的、缺席的都返回 undefined（字段省略）', () => {
    expect(clipSelection('')).toBeUndefined();
    expect(clipSelection('  \n ')).toBeUndefined();
    expect(clipSelection(null)).toBeUndefined();
    expect(clipSelection(undefined)).toBeUndefined();
  });

  it('不超上限时去掉首尾空白原样给回', () => {
    expect(clipSelection('  一段话 \n')).toBe('一段话');
    const exact = '字'.repeat(SELECTION_MAX);
    expect(clipSelection(exact)).toBe(exact);
  });

  it('超过上限截到 2000 字并在末尾加「…」', () => {
    const long = '字'.repeat(SELECTION_MAX + 5);
    const clipped = clipSelection(long)!;
    expect(SELECTION_MAX).toBe(2000);
    expect(clipped.endsWith('…')).toBe(true);
    expect(Array.from(clipped)).toHaveLength(SELECTION_MAX + 1);
  });

  it('按码点截，不把表情劈成半个', () => {
    const clipped = clipSelection('😀'.repeat(SELECTION_MAX + 1))!;
    expect(clipped).toBe(`${'😀'.repeat(SELECTION_MAX)}…`);
  });
});

describe('appContextPageKind', () => {
  it('页面类型用 browse_topics 那套说法，表外的返回 undefined', () => {
    expect(appContextPageKind('question')).toBe('主题');
    expect(appContextPageKind('output')).toBe('主题总结');
    expect(appContextPageKind('concept')).toBe('概念');
    expect(appContextPageKind('excerpt')).toBe('摘录');
    expect(appContextPageKind('什么类型')).toBeUndefined();
  });
});
