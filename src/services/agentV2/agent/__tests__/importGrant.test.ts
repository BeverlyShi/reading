/**
 * importGrant.test.ts — 导入来源白名单（写操作的运行时权限点）
 *
 * 这里钉的是三件容易写反的事：**只认用户说过的话**（模型复述不算数）、**窗口跨轮**
 * （否则「先问一句再导」这条自己设计的路径会被自己拦死）、**file 严格而 url 放宽一档**。
 */
import { describe, expect, it } from 'vitest';

import { assembleTaskPacket } from '../contextAssembly';
import { collectImportGrant, isSourceAllowed, importDeniedLine } from '../importGrant';
import { canonicalizeUrl } from '../../research/tools/canonicalUrl';

const PDF = '/Users/x/Documents/深度工作.pdf';

describe('collectImportGrant', () => {
  it('本轮问题里的附件块与链接都进白名单', () => {
    const grant = collectImportGrant({
      question: `[附件] 深度工作.pdf (${PDF})\n\n把这个和 https://example.com/a?utm_source=x 都导入书架`,
      recentTurns: [],
    });
    expect(grant.filePaths).toEqual([PDF]);
    // 跟踪参数归一化后才入库：模型复述时带不带 utm_ 都得能对上
    expect(grant.urls).toEqual(['https://example.com/a']);
  });

  it('assistant 说过的路径不算数——模型复述一遍就能洗白，白名单等于没设', () => {
    const grant = collectImportGrant({
      question: '导入吧',
      recentTurns: [
        { role: 'user', content: '看看这个' },
        // 模型按 prompt 的要求反问，顺手把路径复述了一遍
        { role: 'assistant', content: `[附件] 私密合同.pdf (/Users/x/私密合同.pdf)\n\n是要导入书架，还是我读一读？` },
      ],
    });
    expect(grant.filePaths).toEqual([]);
    expect(grant.urls).toEqual([]);
  });

  it('窗口跨轮：用户上一轮丢的附件，这一轮说「导入」仍然算数', () => {
    const grant = collectImportGrant({
      question: '导入',
      recentTurns: [
        { role: 'user', content: `[附件] 深度工作.pdf (${PDF})\n\n` },
        { role: 'assistant', content: '是要导入书架，还是我读一读跟你聊聊？' },
      ],
    });
    expect(grant.filePaths).toEqual([PDF]);
  });

  it('句末标点不属于地址；同一地址只留一份', () => {
    const grant = collectImportGrant({
      // 中文句号后面通常不带空格：宽松匹配会把「。另外」一起吞进 URL
      question: '详见 https://example.com/a。另外 https://example.com/a. 也导入一下',
      recentTurns: [],
    });
    expect(grant.urls).toEqual(['https://example.com/a']);
  });

  it('地址自带的配平括号要留着——剥掉就是另一个地址，模型原样抄来反被判越界', () => {
    const grant = collectImportGrant({
      question: '导入 https://zh.wikipedia.org/wiki/心流_(心理学) 和（见 https://example.com/b）',
      recentTurns: [],
    });
    expect(grant.urls).toEqual([
      canonicalizeUrl('https://zh.wikipedia.org/wiki/心流_(心理学)'),
      'https://example.com/b',
    ]);
  });
});

describe('isSourceAllowed', () => {
  const grant = { filePaths: [PDF], urls: ['https://example.com/a'] };

  it('file 严格逐字：目录对了、文件名不对也不放行', () => {
    expect(isSourceAllowed({ kind: 'file', value: PDF }, grant)).toBe(true);
    expect(isSourceAllowed({ kind: 'file', value: '/Users/x/Documents/劳动合同.pdf' }, grant)).toBe(false);
    // 模型自己拼一个"看起来对"的路径是最典型的失败模式
    expect(isSourceAllowed({ kind: 'file', value: '/Users/x/Documents/深度工作.epub' }, grant)).toBe(false);
  });

  it('url 放宽一档：本轮工具搜到/抓到过的地址同样放行', () => {
    const runUrls = ['https://news.site/report'];
    expect(isSourceAllowed({ kind: 'url', value: 'https://news.site/report' }, grant, runUrls)).toBe(true);
    // 「帮我搜一篇再导入」这条正当路径不能被自己的护栏封死
    expect(isSourceAllowed({ kind: 'url', value: 'https://news.site/report' }, grant, [])).toBe(false);
  });

  it('url 两侧都过归一化：末尾斜杠 / 跟踪参数不该判成两个地址', () => {
    expect(isSourceAllowed({ kind: 'url', value: 'https://example.com/a/?utm_medium=x' }, grant)).toBe(true);
  });
});

describe('importDeniedLine', () => {
  it('说清是来源问题、列出本轮合法来源、给下一步——不含糊成「导入失败」', () => {
    const line = importDeniedLine({ kind: 'file', value: '/tmp/编的.pdf' }, { filePaths: [PDF], urls: [] });
    expect(line).toContain('import_denied');
    expect(line).toContain(PDF);
    expect(line).toContain('不要自己拼路径');
    expect(line).not.toContain('导入失败');
  });
});

describe('assembleTaskPacket 派生导入沙箱', () => {
  const BASE = {
    books: [{ bookId: 'b1', title: '活着' }],
    taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
    retrievalGrant: { allowedBookIds: ['b1'],
    preferredBookIds: ['b1'], webAllowed: true },
    researchSessionId: 'rs_1',
    conversationId: 'conv_1',
  };

  it('没有附件也没有链接 → 空沙箱 + 工具不下发', () => {
    const packet = assembleTaskPacket({ ...BASE, question: '福贵最后剩下了什么？' });
    expect(packet.importGrant).toEqual({ filePaths: [], urls: [] });
    expect(packet.policy.importAllowed).toBe(false);
  });

  it('用户给过东西 → 沙箱非空 + 工具下发；窗口取的是注入模型的那份近期原文', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      question: '导入',
      recalledMemories: {
        recentTurns: [{ role: 'user', content: `[附件] 深度工作.pdf (${PDF})\n\n` }],
      },
    });
    expect(packet.importGrant.filePaths).toEqual([PDF]);
    expect(packet.policy.importAllowed).toBe(true);
  });
});
