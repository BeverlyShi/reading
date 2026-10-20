// @vitest-environment node
/**
 * digestLead.test.ts — 速递目录的预览文字：取第一个标题之前的那段（今日总结段），去掉角标与标记。
 */
import { describe, expect, it } from 'vitest';
import { digestLead } from '../digestFile';

describe('digestLead', () => {
  it('取开头的今日总结段，去掉出处角标、书角标，wiki 链接留显示文字', () => {
    const body = '今天 **三件事** 值得看：[[模型评测]]有新进展，[[美债|美债主题]]也有。[[feed:abc123]] [[book:b1]]\n\n## AI科技\n\n正文第一段。';
    expect(digestLead(body)).toBe('今天 三件事 值得看：模型评测有新进展，美债主题也有。');
  });

  it('没有总结段（直接从分类节开始）就取第一段正文，跳过标题与列表', () => {
    expect(digestLead('## AI科技\n\n- 一条列表\n\n第一段正文\n第二行。')).toBe('第一段正文 第二行。');
  });

  it('空正文给空串', () => {
    expect(digestLead('')).toBe('');
  });
});
