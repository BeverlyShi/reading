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
import { deleteArticle } from '@/services/canvas/articles';
import { abortArticleWrite } from '@/services/articleDraftService';
import type { CanvasSlice, CanvasStore } from './types';

type ArticlesSlice = Pick<CanvasStore, 'setArticles' | 'applyArticleEvent' | 'removeArticle'>;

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

  removeArticle: async (articleId) => {
    // 生成中也照删：先掐掉在飞的那次写作，否则执行器还会照着节流往这一行写回去。
    // 不必等它收尾——节流与终态都是 UPDATE，落到已删的行上是空转；finish 事件也只更新
    // 已有行，不会把删掉的这篇又添回内存。
    abortArticleWrite(articleId);
    await deleteArticle(articleId);
    // 只删这一行：范围虚线框与那条连线是渲染时按文章现算的（见 articleOverlay），
    // 文章一没就跟着没了；框里圈住的节点/簇/边一概不碰。
    set(s => ({ articles: s.articles.filter(a => a.id !== articleId) }));
  },
});
