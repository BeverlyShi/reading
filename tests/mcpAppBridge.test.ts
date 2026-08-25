import { describe, expect, it } from 'vitest';
import { appNotRunning } from '../packages/mcp/src/appBridge';

describe('reading-mcp App bridge 错误文案', () => {
  it('present_outline 说清零写入、重试方式和仍可用的只读工具', () => {
    const message = appNotRunning('present_outline');
    expect(message).toContain('没有产生任何写入');
    expect(message).toContain('同一份 plan');
    expect(message).toContain('inspect_canvas_presentation');
  });

  it('revise_outline 不再声称会触发画布重渲', () => {
    const message = appNotRunning('revise_outline');
    expect(message).toContain('一条都没生效');
    expect(message).not.toContain('画布重渲');
  });
});
