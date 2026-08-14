/**
 * attachments.test.ts — 输入框附件模型（对话内导入 · 决策 3）
 *
 * 纯函数部分：类型分档 / 扩展名过滤 / 去重 / 体积文案 / 说明块的写与读。
 * Tauri 适配（readFileSize / subscribeFileDrop）不在这里测——它们在浏览器环境恒降级为 no-op。
 */
import { describe, it, expect } from 'vitest';

import {
  acceptAttachments,
  attachmentBlock,
  attachmentKind,
  attachmentOf,
  formatFileSize,
  isAcceptedAttachment,
  splitAttachmentBlock,
} from '../attachments';

describe('扩展名过滤与分档', () => {
  it('书架能导的都收（含新解锁的 txt），冷门容器拒掉', () => {
    expect(isAcceptedAttachment('/a/b.pdf')).toBe(true);
    expect(isAcceptedAttachment('/a/b.epub')).toBe(true);
    expect(isAcceptedAttachment('/a/b.txt')).toBe(true);
    expect(isAcceptedAttachment('/a/b.mp3')).toBe(true);
    expect(isAcceptedAttachment('/a/b.mkv')).toBe(false);
    expect(isAcceptedAttachment('/a/b.docx')).toBe(false);
  });

  it('chip 着色分四档', () => {
    expect(attachmentKind('a.pdf')).toBe('pdf');
    expect(attachmentKind('a.epub')).toBe('epub');
    expect(attachmentKind('a.txt')).toBe('txt');
    expect(attachmentKind('a.mov')).toBe('media');
  });
});

describe('acceptAttachments', () => {
  it('拒掉不支持的、跳过已在列表里的同一路径', () => {
    const existing = [attachmentOf('/a/已有.pdf')];
    const { accepted, rejected } = acceptAttachments(existing, [
      '/a/已有.pdf',
      '/a/新的.epub',
      '/a/影片.mkv',
      '/a/新的.epub',
    ]);
    expect(accepted).toEqual(['/a/新的.epub']);
    expect(rejected).toEqual(['/a/影片.mkv']);
  });
});

describe('formatFileSize', () => {
  it('MB 给一位小数，KB 取整且至少 1 KB，非法值不显示', () => {
    expect(formatFileSize(4.2 * 1024 * 1024)).toBe('4.2 MB');
    expect(formatFileSize(46 * 1024)).toBe('46 KB');
    expect(formatFileSize(10)).toBe('1 KB');
    expect(formatFileSize(0)).toBe('');
  });
});

describe('附件说明块', () => {
  const atts = [
    { name: '深度工作.pdf', path: '/Users/x/深度工作.pdf' },
    { name: '心流.epub', path: '/Users/x/心流.epub' },
  ];

  it('每个附件一行，模型据此拿到可直接导入的路径', () => {
    expect(attachmentBlock(atts)).toBe(
      '[附件] 深度工作.pdf (/Users/x/深度工作.pdf)\n[附件] 心流.epub (/Users/x/心流.epub)',
    );
  });

  it('写进去再拆回来，正文与附件各归各位', () => {
    const content = `${attachmentBlock(atts)}\n\n帮我导入这两本`;
    expect(splitAttachmentBlock(content)).toEqual({ body: '帮我导入这两本', attachments: atts });
  });

  it('只发附件不打字时正文为空', () => {
    expect(splitAttachmentBlock(`${attachmentBlock([atts[0]])}\n\n`)).toEqual({
      body: '',
      attachments: [atts[0]],
    });
  });

  it('没有说明块的普通消息原样返回', () => {
    expect(splitAttachmentBlock('注意力残留是什么意思？')).toEqual({
      body: '注意力残留是什么意思？',
      attachments: [],
    });
  });

  it('正文里出现类似写法不会被误吃（只认开头连续的那几行）', () => {
    const content = '先说结论\n[附件] 假的.pdf (/x/假的.pdf)';
    expect(splitAttachmentBlock(content).attachments).toEqual([]);
  });
});
