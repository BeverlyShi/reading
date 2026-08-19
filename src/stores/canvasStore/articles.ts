/**
 * canvasStore/articles.ts — 生成文章产出物的内存态（生成文章 批次C）。
 *
 * 库里那份（canvas_articles）仍是事实来源，这里只持有画布渲染要用的那一份快照：
 * 范围、标题、状态、正文。写作过程经 articleEvents 广播进来，画布据此把节点从
 * 「生成中」翻到终态。
 *
 * 一条纪律：**delta 不进 store**。正文每来一个 token 就换一次 articles 数组身份，
 * 会把整块画布（几十个节点）拖着一起重渲；流式正文只有阅读面板要看，由面板自己
 * 订阅事件渲染即可。
 */
import type { CanvasSlice, CanvasStore } from './types';

type ArticlesSlice = Pick<CanvasStore, 'setArticles' | 'applyArticleEvent'>;

export const createArticlesSlice: CanvasSlice<ArticlesSlice> = (set) => ({
  setArticles: (articles) => set({ articles }),

  applyArticleEvent: (event) => {
    if (event.type === 'delta') return;

    if (event.type === 'begin') {
      // upsert：同范围重写复用同一行 id（见 beginArticleWrite），命中就整行替换，
      // 不能追加成两个节点
      set(s => {
        const idx = s.articles.findIndex(a => a.id === event.article.id);
        if (idx < 0) return { articles: [...s.articles, event.article] };
        const next = s.articles.slice();
        next[idx] = event.article;
        return { articles: next };
      });
      return;
    }

    set(s => ({
      articles: s.articles.map(a => (
        a.id === event.articleId
          ? { ...a, status: event.status, content: event.content, updatedAt: Date.now() }
          : a
      )),
    }));
  },
});
