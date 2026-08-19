/**
 * canvasArticles.test.ts — 生成文章产出物的数据层验收（write_article 批次一）
 *
 * 骨架同 canvasMaterials.block.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-新建：begin 落一行 generating，字段照传入落库。
 *   AC-覆盖复用：同范围二次 begin 复用同一行（id / created_at 不变），正文清空、状态回 generating。
 *   AC-范围隔离：整纲（islandId 缺省 → ''）与单章是两个范围，互不覆盖。
 *   AC-收尾：finish 写终态与最终全文。
 *   AC-按主题读：loadArticles 只回本主题的行，created_at 升序。
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { getDb } from '../db';
import {
  beginArticleWrite, deleteArticle, finishArticleWrite, loadArticles, updateArticleContent,
} from '../canvas/articles';

beforeAll(async () => {
  await getDb();
});

describe('开始写作', () => {
  it('AC-新建：落一行 generating，字段照传入', async () => {
    const article = await beginArticleWrite({
      topicId: 'prj-new', title: '压力如何拖垮注意力', instruction: '写得口语一点',
    });

    expect(article.status).toBe('generating');
    expect(article.islandId).toBe('');
    const [row] = await loadArticles('prj-new');
    expect(row).toEqual(article);
    expect(row.title).toBe('压力如何拖垮注意力');
    expect(row.instruction).toBe('写得口语一点');
    expect(row.content).toBe('');
  });

  it('AC-覆盖复用：同范围二次 begin 不换身份，正文清空、状态回 generating', async () => {
    const first = await beginArticleWrite({ topicId: 'prj-redo', title: '初稿' });
    await updateArticleContent(first.id, '写到一半的正文');
    await finishArticleWrite(first.id, { content: '写完的正文', status: 'done' });

    const second = await beginArticleWrite({ topicId: 'prj-redo', title: '重写的标题', instruction: '换个角度' });

    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);
    const rows = await loadArticles('prj-redo');
    expect(rows).toHaveLength(1); // 覆盖不是新增：同范围永远只有一行
    expect(rows[0].content).toBe('');
    expect(rows[0].status).toBe('generating');
    expect(rows[0].title).toBe('重写的标题');
    expect(rows[0].instruction).toBe('换个角度');
  });

  it('AC-范围隔离：整纲与单章是两个范围，互不覆盖', async () => {
    const whole = await beginArticleWrite({ topicId: 'prj-scope', title: '整纲成文' });
    const chapter = await beginArticleWrite({ topicId: 'prj-scope', islandId: 'isl-1', title: '第一章成文' });
    const another = await beginArticleWrite({ topicId: 'prj-scope', islandId: 'isl-2', title: '第二章成文' });

    expect(new Set([whole.id, chapter.id, another.id]).size).toBe(3);
    const rows = await loadArticles('prj-scope');
    expect(rows.map(r => r.islandId)).toEqual(['', 'isl-1', 'isl-2']);
    expect(rows.map(r => r.title)).toEqual(['整纲成文', '第一章成文', '第二章成文']);

    // 重写单章不动整纲那行
    await finishArticleWrite(whole.id, { content: '整纲全文', status: 'done' });
    await beginArticleWrite({ topicId: 'prj-scope', islandId: 'isl-1', title: '第一章重写' });
    const after = await loadArticles('prj-scope');
    expect(after.find(r => r.islandId === '')).toMatchObject({ id: whole.id, content: '整纲全文', status: 'done' });
    expect(after.find(r => r.islandId === 'isl-1'))
      .toMatchObject({ id: chapter.id, title: '第一章重写', content: '', status: 'generating' });
  });
});

describe('写作收尾', () => {
  it('AC-终态落库：done / aborted 都带着写到当下的正文', async () => {
    const done = await beginArticleWrite({ topicId: 'prj-finish', title: '正常收尾' });
    await finishArticleWrite(done.id, { content: '完整全文', status: 'done' });

    const aborted = await beginArticleWrite({ topicId: 'prj-finish', islandId: 'isl-a', title: '中途叫停' });
    await updateArticleContent(aborted.id, '写了一半');
    await finishArticleWrite(aborted.id, { content: '写了一半', status: 'aborted' });

    const rows = await loadArticles('prj-finish');
    expect(rows.map(r => [r.status, r.content])).toEqual([
      ['done', '完整全文'],
      ['aborted', '写了一半'],
    ]);
    expect(rows[0].updatedAt).toBeGreaterThanOrEqual(rows[0].createdAt);
  });
});

describe('按主题读取与删除', () => {
  it('AC-只回本主题的行', async () => {
    await beginArticleWrite({ topicId: 'prj-a', title: 'A 的文章' });
    await beginArticleWrite({ topicId: 'prj-b', title: 'B 的文章' });

    expect((await loadArticles('prj-a')).map(r => r.title)).toEqual(['A 的文章']);
    expect((await loadArticles('prj-b')).map(r => r.title)).toEqual(['B 的文章']);
    expect(await loadArticles('prj-none')).toEqual([]);
  });

  it('AC-删除：删掉后该范围可重新开写，拿到新身份', async () => {
    const first = await beginArticleWrite({ topicId: 'prj-del', title: '待删' });
    await deleteArticle(first.id);
    expect(await loadArticles('prj-del')).toEqual([]);

    const fresh = await beginArticleWrite({ topicId: 'prj-del', title: '重开' });
    expect(fresh.id).not.toBe(first.id);
    expect((await loadArticles('prj-del')).map(r => r.title)).toEqual(['重开']);
  });
});
