// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';

vi.mock('@/services/wiki/wikiService', () => ({ createFile: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), seedWiki: vi.fn() }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn() }));

const { isUntitledOutputTitle, nextOutputRel, untitledOutputName } = await import('../createOutput');
const { bookPageFileName, untitledBookPageName } = await import('../createKnowledge');
const { researchNoteTitle } = await import('../migrateTopicNote');

describe('新建时的默认名按界面语言', () => {
  it('中文界面取中文名', () => {
    expect(untitledOutputName()).toBe('未命名页面');
    expect(untitledBookPageName()).toBe('未命名资料');
    expect(researchNoteTitle()).toBe('研究笔记');
  });

  it('英文界面取英文名，文件名照样按重名加序号', async () => {
    await i18n.changeLanguage('en');
    expect(untitledOutputName()).toBe('Untitled page');
    expect(nextOutputRel(['输出/Untitled page.md'])).toBe('输出/Untitled page 2.md');
    expect(untitledBookPageName()).toBe('Untitled source');
    expect(bookPageFileName('/:*', [])).toBe('Untitled source');
    expect(researchNoteTitle()).toBe('Research notes');
  });

  it('「是不是自动起的名字」两种语言都认，含序号与旧前缀', async () => {
    for (const lang of ['zh', 'en'] as const) {
      await i18n.changeLanguage(lang);
      for (const title of ['未命名页面', '未命名页面 2', 'Untitled page', 'Untitled page 7', '未命名总结', '未命名总结 2', 'Untitled summary', 'Untitled summary 12', '未命名文档 3']) {
        expect(isUntitledOutputTitle(title)).toBe(true);
      }
      for (const title of ['Untitled summary notes', '我的总结', 'Untitled summary2', 'Untitled page notes', '我的页面']) {
        expect(isUntitledOutputTitle(title)).toBe(false);
      }
    }
  });
});
