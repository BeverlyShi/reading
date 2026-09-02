import { describe, expect, it } from 'vitest';
import { appNotRunning } from '../packages/mcp/src/appBridge';

describe('reading-mcp App bridge 错误文案', () => {
  it('import_article 说清 app 未在运行、为什么要 app 在跑，以及重试方式', () => {
    const message = appNotRunning('import_article');
    expect(message).toContain('未在运行');
    expect(message).toContain('抓取正文');
    expect(message).toContain('打开 Reading app 后重试');
  });

  it('兜底文案点明书库浏览照常可用，模型才不会以为整套工具都废了', () => {
    const message = appNotRunning('import_article');
    expect(message).toContain('browse_library');
    expect(message).toContain('app 关着也能用');
    // 大纲、画布呈现已退役，检索两件已下架，文案里都不该再提
    expect(message).not.toContain('read_outline');
    expect(message).not.toContain('search_library');
    expect(message).not.toContain('read_source_context');
  });
});
