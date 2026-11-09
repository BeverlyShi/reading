/**
 * toolImages：工具结果里的 images 怎么拆、怎么转成 MCP 内容块（无头 MCP 服务与云端中转共用）。
 */

import { describe, it, expect } from 'vitest';

import { mcpToolContent, splitToolImages, toolResultText } from '../toolImages.js';

describe('splitToolImages', () => {
  it('拆出顶层 images，其余原样留下', () => {
    const { result, images } = splitToolImages({ card: { name: 'a' }, note: 'x', images: [{ mime: 'image/jpeg', data: 'AAA' }] });
    expect(result).toEqual({ card: { name: 'a' }, note: 'x' });
    expect(images).toEqual([{ mime: 'image/jpeg', data: 'AAA' }]);
  });

  it('没有 images、不是对象、是数组时原样返回', () => {
    expect(splitToolImages({ a: 1 })).toEqual({ result: { a: 1 }, images: [] });
    expect(splitToolImages('text')).toEqual({ result: 'text', images: [] });
    expect(splitToolImages(null)).toEqual({ result: null, images: [] });
    expect(splitToolImages([1, 2])).toEqual({ result: [1, 2], images: [] });
  });

  it('形状不对的图片丢掉；images 不是数组也照样从结果里拿掉', () => {
    const { result, images } = splitToolImages({ images: [{ mime: 'image/png', data: '' }, { data: 'x' }, { mime: 'image/png', data: 'B' }] });
    expect(result).toEqual({});
    expect(images).toEqual([{ mime: 'image/png', data: 'B' }]);
    expect(splitToolImages({ images: 'oops', a: 1 })).toEqual({ result: { a: 1 }, images: [] });
  });
});

describe('mcpToolContent', () => {
  it('文字在前、每张图一个 image 块（mimeType）', () => {
    expect(mcpToolContent({ note: 'n', images: [{ mime: 'image/jpeg', data: 'AAA' }, { mime: 'image/jpeg', data: 'BBB' }] })).toEqual([
      { type: 'text', text: '{"note":"n"}' },
      { type: 'image', data: 'AAA', mimeType: 'image/jpeg' },
      { type: 'image', data: 'BBB', mimeType: 'image/jpeg' },
    ]);
  });

  it('没有图片就是一段 JSON 文字（同改版前）', () => {
    expect(mcpToolContent({ a: 1 })).toEqual([{ type: 'text', text: '{"a":1}' }]);
    expect(mcpToolContent(undefined)).toEqual([{ type: 'text', text: 'null' }]);
  });
});

describe('toolResultText', () => {
  it('字符串原样，其余 JSON', () => {
    expect(toolResultText('hi')).toBe('hi');
    expect(toolResultText({ a: 1 })).toBe('{"a":1}');
  });
});
