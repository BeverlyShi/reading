import { describe, expect, it } from 'vitest';
import { appNotRunning } from '../packages/mcp/src/appBridge';

describe('reading-mcp App bridge 错误文案', () => {
  it('import_article 说清为什么要 app 在跑，以及重试方式', () => {
    const message = appNotRunning('import_article');
    expect(message).toContain('抓取正文');
    expect(message).toContain('再重试');
  });

  it('兜底文案点明只读工具照常可用，模型才不会以为整套工具都废了', () => {
    const message = appNotRunning('import_article');
    expect(message).toContain('browse_library');
    expect(message).toContain('app 关着也能用');
    // 大纲与画布呈现已退役，文案里不该再提它们
    expect(message).not.toContain('read_outline');
    expect(message).not.toContain('inspect_canvas_presentation');
  });
});
