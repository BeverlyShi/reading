/**
 * canvas/articleEvents.ts — 写作过程的进程内事件总线（生成文章 批次B）。
 *
 * 写作执行器在后台跑（由 agent 的 write_article 委托），画布得知道「哪一篇正在写、写到哪了」——
 * 而落库是节流的（约 1s 一次），靠轮询数据库看流式效果只会一顿一顿。所以正文的每个增量都从
 * 这里发出去，画布 store 订阅它做实时渲染，库里那份仍是最终事实来源。
 *
 * 极简到没有 topic 维度的过滤：订阅方自己按 topicId / articleId 挑，同一时刻本来也只有一次写作。
 * 订阅方回调抛错不得影响发布方——写作正在进行，一个渲染层的异常没有资格中断它。
 */
import type { CanvasArticle } from './types';

export type ArticleWriteEvent =
  /** 占位行已落库，产出物节点可以先渲染出来（status=generating） */
  | { type: 'begin'; article: CanvasArticle }
  /** 流式增量；content 是**累计全文**，订阅方直接整段替换即可，不必自己拼 */
  | { type: 'delta'; articleId: string; topicId: string; content: string }
  /** 终态：done 正常写完 / aborted 用户中途停止（半篇保留）/ error 出错（已写的部分保留） */
  | {
      type: 'finish';
      articleId: string;
      topicId: string;
      status: 'done' | 'aborted' | 'error';
      content: string;
    };

type ArticleWriteListener = (event: ArticleWriteEvent) => void;

const listeners = new Set<ArticleWriteListener>();

/** 发布一条写作事件。订阅方抛错只记一条警告，不往上传。 */
export function emitArticleWrite(event: ArticleWriteEvent): void {
  // 迭代前拷贝一份：回调里退订（finish 之后取消订阅是常规写法）不会打断本次分发
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (e) {
      console.warn('[article] 写作事件订阅方处理失败:', e);
    }
  }
}

/** 订阅写作事件，返回退订函数。 */
export function onArticleWrite(cb: ArticleWriteListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
