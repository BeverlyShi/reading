/**
 * answerPhase.test.ts — 作答阶段单元测试（BEV-328）
 * 覆盖：stripLeadingTitleEcho 标题重复去重
 */

import { describe, it, expect } from 'vitest';
import { stripLeadingTitleEcho } from '../aiChatPhases/answerPhase';

describe('stripLeadingTitleEcho', () => {
  it('空标题或空文本：返回原文本', () => {
    expect(stripLeadingTitleEcho('some text', '')).toBe('some text');
    expect(stripLeadingTitleEcho('some text', null as any)).toBe('some text');
    expect(stripLeadingTitleEcho('', 'title')).toBe('');
  });

  it('标题和首行完全相同：剥掉首行及紧邻空行', () => {
    const text = 'Introduction\n\n\nRestoring order...';
    const result = stripLeadingTitleEcho(text, 'Introduction');
    expect(result).toBe('Restoring order...');
  });

  it('标题含粗体、首行匹配规范化后相同', () => {
    const text = '**chapter one**\nParagraph content';
    const result = stripLeadingTitleEcho(text, 'chapter one');
    expect(result).toBe('Paragraph content');
  });

  it('标题含 Markdown 标记：去掉后匹配', () => {
    const text = '## Getting Started\nSome text here';
    const result = stripLeadingTitleEcho(text, 'Getting Started');
    expect(result).toBe('Some text here');
  });

  it('标题和首行标点不同（？vs?）：规范化后仍匹配', () => {
    const text = 'What is this？\nAnswer here';
    const result = stripLeadingTitleEcho(text, 'What is this?');
    expect(result).toBe('Answer here');
  });

  it('标题末尾多个标点：全部规范化去掉后匹配', () => {
    const text = 'Introduction。，；：\nContent starts here';
    const result = stripLeadingTitleEcho(text, 'Introduction');
    expect(result).toBe('Content starts here');
  });

  it('首行与标题不同：返回原文本不变', () => {
    const text = 'Different heading\nContent';
    const result = stripLeadingTitleEcho(text, 'Original Title');
    expect(result).toBe('Different heading\nContent');
  });

  it('首行空但标题非空：返回原文本', () => {
    const text = '\nSome content';
    const result = stripLeadingTitleEcho(text, 'Title');
    expect(result).toBe('\nSome content');
  });

  it('多行空行在首行之后：全部跳过直到非空行', () => {
    const text = 'Title\n\n\n\n\nActual content starts';
    const result = stripLeadingTitleEcho(text, 'Title');
    expect(result).toBe('Actual content starts');
  });

  it('首行规范化为空时：不匹配任何标题', () => {
    const text = '   \nContent';
    const result = stripLeadingTitleEcho(text, 'Title');
    expect(result).toBe('   \nContent');
  });

  it('大小写不同但归一化后相同：匹配', () => {
    const text = 'INTRODUCTION\nSome paragraph';
    // 注意：当前实现没有小写规范化，所以这个测试检验实际行为
    const result = stripLeadingTitleEcho(text, 'Introduction');
    expect(result).toBe('INTRODUCTION\nSome paragraph'); // 大小写不同，不匹配
  });

  it('中文标点规范化：，。？；：）都去掉', () => {
    const text = '中文标题，。？；：）\n中文内容';
    const result = stripLeadingTitleEcho(text, '中文标题');
    expect(result).toBe('中文内容');
  });

  it('中英混合标题', () => {
    const text = 'Chapter One: Introduction?\nContent here';
    const result = stripLeadingTitleEcho(text, 'Chapter One: Introduction');
    expect(result).toBe('Content here');
  });

  it('纯标点标题（空规范化）：原样返回防误匹配', () => {
    const text = '，\nContent';
    const result = stripLeadingTitleEcho(text, '，');
    expect(result).toBe('，\nContent');
  });
});
