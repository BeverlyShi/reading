/** 助手的主题工具交给知识库服务执行（任务 14b）：接上服务端口就走 tools.call，其余照旧交给 app */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@reading/core/api';
import { McpToolError } from '@reading/core/tools';

import { routeToolCalls, setToolServiceClient } from '../toolService.js';

afterEach(() => setToolServiceClient(null));

describe('routeToolCalls', () => {
  it('没有服务端口：一律交给 app', async () => {
    const callApp = vi.fn().mockResolvedValue('app');
    await expect(routeToolCalls(callApp)('edit_page', { action: 'edit' })).resolves.toBe('app');
    expect(callApp).toHaveBeenCalledWith('edit_page', { action: 'edit' });
  });

  it('接上服务：主题四件走 tools.call，速递与别的工具照旧交给 app', async () => {
    const call = vi.fn().mockResolvedValue({ ok: 1 });
    setToolServiceClient({ call } as never);
    const callApp = vi.fn().mockResolvedValue('app');
    const route = routeToolCalls(callApp);

    await expect(route('browse_topics', { action: 'read', title: 'x' })).resolves.toEqual({ ok: 1 });
    expect(call).toHaveBeenCalledWith('tools.call', { name: 'browse_topics', args: { action: 'read', title: 'x' } }, undefined);
    await expect(route('edit_page', { action: 'create', kind: '速递' })).resolves.toBe('app');
    await expect(route('check_feeds', {})).resolves.toBe('app');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('服务回的工具层面失败还原成 McpToolError（文字原样给模型）', async () => {
    const call = vi.fn().mockRejectedValue(new ApiError('precondition_failed', '找不到这一页', { reason: 'tool' }));
    setToolServiceClient({ call } as never);
    const err = await routeToolCalls(vi.fn())('edit_page', { action: 'edit' }).catch(e => e as Error);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as Error).message).toBe('找不到这一页');
  });
});
