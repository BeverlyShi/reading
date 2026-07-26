/**
 * refs.test.ts — ref 命名约定（BEV-361 §3.0）
 */
import { describe, it, expect } from 'vitest';
import { bookRef, chapterRef, messageRef, parseRef, selectionRef, topicRef } from '../protocol';

describe('refs', () => {
  it('构造与解析往返', () => {
    expect(parseRef(bookRef('b-1'))).toEqual({ kind: 'book', id: 'b-1' });
    expect(parseRef(messageRef('m-1'))).toEqual({ kind: 'message', id: 'm-1' });
    expect(parseRef(selectionRef('task-1'))).toEqual({ kind: 'selection', id: 'task-1' });
    expect(parseRef(topicRef('t-1'))).toEqual({ kind: 'topic', id: 't-1' });
  });

  it('章节 ref 带 spine href，href 里的冒号不被切断', () => {
    const ref = chapterRef('b-1', 'text/chap:01.xhtml');
    expect(parseRef(ref)).toEqual({ kind: 'chapter', id: 'b-1', extra: 'text/chap:01.xhtml' });
  });

  it('不合约定的 ref 返回 null（模型编造的 ID 是预期输入，不抛错）', () => {
    expect(parseRef('book-1')).toBeNull();      // 漂移中的旧写法
    expect(parseRef('novel:x')).toBeNull();     // 未知 kind
    expect(parseRef('book:')).toBeNull();       // 空 id
    expect(parseRef(':b-1')).toBeNull();
    expect(parseRef('chapter:b-1')).toBeNull(); // 缺 href
  });
});
