/** 助手的工具交给知识库服务执行（任务 14b 起主题四件，架构 v2 任务 B5 起全部）：接上服务端口就走 tools.call */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@reading/core/api';
import { McpToolError } from '@reading/core/tools';

import { routeToolCalls, serviceDeps, setToolServiceClient } from '../toolService.js';

afterEach(() => setToolServiceClient(null));

describe('routeToolCalls', () => {
  it('没有服务端口：一律交给 app', async () => {
    const callApp = vi.fn().mockResolvedValue('app');
    await expect(routeToolCalls(callApp)('edit_page', { action: 'edit' })).resolves.toBe('app');
    expect(callApp).toHaveBeenCalledWith('edit_page', { action: 'edit' });
  });

  it('接上服务：对外的工具全部走 tools.call，不认识的工具名交给 app 报错', async () => {
    const call = vi.fn().mockResolvedValue({ ok: 1 });
    setToolServiceClient({ call } as never);
    const callApp = vi.fn().mockResolvedValue('app');
    const route = routeToolCalls(callApp);

    await expect(route('browse_topics', { action: 'read', title: 'x' })).resolves.toEqual({ ok: 1 });
    expect(call).toHaveBeenCalledWith('tools.call', { name: 'browse_topics', args: { action: 'read', title: 'x' } }, undefined);
    await expect(route('edit_page', { action: 'create', kind: '速递' })).resolves.toEqual({ ok: 1 });
    await expect(route('check_feeds', {})).resolves.toEqual({ ok: 1 });
    await expect(route('get_app_context', {})).resolves.toEqual({ ok: 1 });
    await expect(route('no_such_tool', {})).resolves.toBe('app');
    expect(call).toHaveBeenCalledTimes(4);
  });

  it('服务回的工具层面失败还原成 McpToolError（文字原样给模型）', async () => {
    const call = vi.fn().mockRejectedValue(new ApiError('precondition_failed', '找不到这一页', { reason: 'tool' }));
    setToolServiceClient({ call } as never);
    const err = await routeToolCalls(vi.fn())('edit_page', { action: 'edit' }).catch(e => e as Error);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as Error).message).toBe('找不到这一页');
  });
});

describe('serviceDeps', () => {
  it('识字回写逐页文字：接上服务走 books.savePages，没接上调原来的实现', async () => {
    const local = vi.fn().mockResolvedValue(undefined);
    const deps = serviceDeps({ saveBookPages: local } as never);
    await deps.saveBookPages!('b1', [{ page: 1, text: '一' }]);
    expect(local).toHaveBeenCalledTimes(1);

    const call = vi.fn().mockResolvedValue(null);
    setToolServiceClient({ call } as never);
    await deps.saveBookPages!('b1', [{ page: 2, text: '二' }]);
    expect(call).toHaveBeenCalledWith('books.savePages', { id: 'b1', pages: [{ page: 2, text: '二' }] });
    expect(local).toHaveBeenCalledTimes(1);
  });
});
