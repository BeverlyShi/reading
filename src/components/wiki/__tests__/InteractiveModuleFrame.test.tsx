import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractiveModuleFrame } from '../InteractiveModuleFrame';
import { createModuleRuntime, MODULE_CHANNEL } from '../interactiveModuleRuntime';
import { __resetModulePermissions } from '@/services/wiki/modulePermissions';
import { __resetTopicData, reloadTopicDataFile, writeTopicData } from '@/services/wiki/topicData';
import { useWikiStore } from '@/stores/wikiStore';

vi.mock('../interactiveModuleRuntime', () => ({
  MODULE_CHANNEL: 'reading-module-v1',
  createModuleRuntime: vi.fn(() => ({ url: 'about:blank', dispose: vi.fn() })),
}));
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: disk.has(rel) ? 'file' : null, size: null, mtimeMs: null })),
  readFile: async (_root: string, rel: string) => disk.get(rel) ?? '',
  ensureDir: async () => {},
  writeFile: async (_root: string, rel: string, content: string) => { disk.set(rel, content); },
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index: { byRel: new Map([['AI/第一周.md', {}]]) } }) },
}));
afterEach(() => {
  vi.clearAllMocks();
  __resetModulePermissions();
  __resetTopicData();
  disk.clear();
});

describe('模块消息与生命周期', () => {
  it('校验消息来源和会话；有效状态才保存，回流和撤销不重启 iframe', () => {
    const onStateChange = vi.fn();
    const props = { html: '<p>模块</p>', title: '测试模块', state: { count: 0 }, onStateChange };
    const view = render(<InteractiveModuleFrame {...props} />);
    const iframe = screen.getByTitle('测试模块') as HTMLIFrameElement;
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    const send = (value: unknown, source: MessageEventSource | null = iframe.contentWindow, key = token, type = 'state') => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data: { channel: MODULE_CHANNEL, token: key, type, value } }));
    });
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
    send({ count: 1 }, window);
    send({ count: 1 }, iframe.contentWindow, 'wrong');
    send([]);
    expect(onStateChange).not.toHaveBeenCalled();
    send({ count: 1 });
    expect(onStateChange).toHaveBeenCalledWith({ count: 1 });
    view.rerender(<InteractiveModuleFrame {...props} state={{ count: 1 }} />);
    send({ count: 1 });
    expect(onStateChange).toHaveBeenCalledTimes(1);
    view.rerender(<InteractiveModuleFrame {...props} state={{ count: 0 }} />);
    expect(createModuleRuntime).toHaveBeenCalledTimes(1);
    send(99999, iframe.contentWindow, token, 'height');
    expect(iframe.style.height).toBe('8000px');
    const dispose = vi.mocked(createModuleRuntime).mock.results[0].value.dispose;
    view.unmount();
    expect(dispose).toHaveBeenCalledOnce();
    send({ count: 2 });
    expect(onStateChange).toHaveBeenCalledTimes(1);
  });

  it('文字消息校验并同步模式与撤销；切换模式不重载，禁用写入后拒绝回流', () => {
    const onTextsChange = vi.fn();
    const props = { html: '', title: '文字模块', state: {}, texts: {}, textEditing: true, onTextsChange };
    const view = render(<InteractiveModuleFrame {...props} />);
    const iframe = screen.getByTitle('文字模块') as HTMLIFrameElement;
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    const send = (type: string, value: unknown, source: MessageEventSource | null = iframe.contentWindow) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data: { channel: MODULE_CHANNEL, token, type, value } }));
    });
    send('ready', null);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'textEditing', value: true }), '*');
    send('texts', { title: '错误来源' }, window);
    send('texts', { title: 3 });
    expect(onTextsChange).not.toHaveBeenCalled();
    send('texts', { title: '标题' });
    expect(onTextsChange).toHaveBeenCalledWith({ title: '标题' });
    view.rerender(<InteractiveModuleFrame {...props} texts={{ title: '撤销结果' }} textEditing={false} />);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'texts', value: { title: '撤销结果' } }), '*');
    expect(createModuleRuntime).toHaveBeenCalledTimes(1);
    view.rerender(<InteractiveModuleFrame {...props} onTextsChange={undefined} />);
    expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'textEditing', value: false }), '*');
    send('texts', { title: '只读修改' });
    expect(onTextsChange).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('快速输入的旧保存确认不回灌 iframe，但真正的外部撤销仍同步', () => {
    const onTextsChange = vi.fn();
    const props = { html: '', title: '连续输入', state: {}, texts: {}, textEditing: true, onTextsChange };
    const view = render(<InteractiveModuleFrame {...props} />);
    const iframe = screen.getByTitle('连续输入') as HTMLIFrameElement;
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    const send = (type: string, value: unknown) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { channel: MODULE_CHANNEL, token, type, value } }));
    });
    send('ready', null);
    post.mockClear();
    const a = { title: 'A' };
    const ab = { title: 'AB' };
    send('texts', a);
    send('texts', ab);
    view.rerender(<InteractiveModuleFrame {...props} texts={a} onTextsChange={value => onTextsChange(value)} />);
    expect(post).not.toHaveBeenCalled();
    view.rerender(<InteractiveModuleFrame {...props} texts={ab} />);
    expect(post).not.toHaveBeenCalled();
    const again = { title: 'A' };
    send('texts', a);
    send('texts', ab);
    send('texts', again);
    view.rerender(<InteractiveModuleFrame {...props} texts={again} />);
    expect(post).not.toHaveBeenCalled();
    view.rerender(<InteractiveModuleFrame {...props} texts={{ title: 'A' }} />);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'texts', value: { title: 'A' } }), '*');
    view.unmount();
  });

  it('只读/预览可交互但不持久化状态，运行错误可见', () => {
    const view = render(<InteractiveModuleFrame html="<p>模块</p>" title="只读模块" state={{ count: 0 }} />);
    const iframe = screen.getByTitle('只读模块') as HTMLIFrameElement;
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { channel: MODULE_CHANNEL, token, type: 'error', value: '语法错误' } }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('语法错误');
    view.unmount();
  });
  it('文字模式里模块请求结束（回车 / Esc）时才通知宿主退出', () => {
    const onFinishTextEditing = vi.fn();
    const props = { html: '', title: '完成模块', state: {}, texts: {}, textEditing: true, onTextsChange: vi.fn(), onFinishTextEditing };
    const view = render(<InteractiveModuleFrame {...props} />);
    const iframe = screen.getByTitle('完成模块') as HTMLIFrameElement;
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    const send = (source: MessageEventSource | null) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data: { channel: MODULE_CHANNEL, token, type: 'finishTextEditing', value: true } }));
    });
    send(window);
    expect(onFinishTextEditing).not.toHaveBeenCalled();
    send(iframe.contentWindow);
    expect(onFinishTextEditing).toHaveBeenCalledOnce();
    view.rerender(<InteractiveModuleFrame {...props} textEditing={false} />);
    send(iframe.contentWindow);
    expect(onFinishTextEditing).toHaveBeenCalledOnce();
    view.unmount();
  });

  it('模块调用 app 动作：只认本 iframe 与会话；首次用权限弹确认；回 callResult；同主题共享数据广播进 iframe', async () => {
    useWikiStore.setState({ root: '/r' });
    disk.set('AI/.data/demo.json', '{"n":1}');
    const onOpenPage = vi.fn();
    const view = render(<InteractiveModuleFrame html="" title="计数器" state={{}} page="AI/路线.md" topic="AI" moduleId="counter"
      permissions={['data']} onOpenPage={onOpenPage} />);
    const iframe = screen.getByTitle('计数器') as HTMLIFrameElement;
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    expect(vi.mocked(createModuleRuntime).mock.calls[0][5]).toEqual({ page: 'AI/路线.md', topic: 'AI', id: 'counter' });
    const message = (data: Record<string, unknown>, source: MessageEventSource | null = iframe.contentWindow, key = token) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source, data: { channel: MODULE_CHANNEL, token: key, ...data } }));
    });
    const result = (callId: number) => post.mock.calls.map(([data]) => data as Record<string, unknown>)
      .find(data => data.type === 'callResult' && data.callId === callId);
    message({ type: 'ready' });
    message({ type: 'call', callId: 1, action: 'page.open', params: { path: '第一周' } }, window);
    message({ type: 'call', callId: 1, action: 'page.open', params: { path: '第一周' } }, iframe.contentWindow, 'wrong');
    message({ type: 'call', callId: 2, action: 'page.open', params: { path: '第一周' } });
    await waitFor(() => expect(result(2)).toMatchObject({ ok: true, value: null, token }));
    expect(result(1)).toBeUndefined();
    expect(onOpenPage).toHaveBeenCalledWith('AI/第一周.md', undefined);

    message({ type: 'call', callId: 3, action: 'data.read', params: { name: 'demo' } });
    const allow = await screen.findByRole('button', { name: '允许' });
    expect(screen.getByText('这个模块想读写本主题的数据')).toBeInTheDocument();
    expect(screen.getByText(/「计数器」请求：读取本主题数据 demo/)).toBeInTheDocument();
    fireEvent.click(allow);
    await waitFor(() => expect(result(3)).toMatchObject({ ok: true, value: { n: 1 } }));

    await act(() => writeTopicData('/r', 'AI', 'demo', { n: 2 }));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: 'data', name: 'demo', value: { n: 2 }, token }), '*');
    message({ type: 'call', callId: 4, action: 'files.createPage', params: {} });
    await waitFor(() => expect(result(4)).toMatchObject({ ok: false, error: expect.stringContaining('files.createPage') }));
    view.unmount();
    useWikiStore.setState({ root: null });
  });

  it('确认框勾「本主题其他模块也允许」：同主题另一个模块直接放行；页面不在主题里时不出勾选框', async () => {
    useWikiStore.setState({ root: '/r' });
    disk.set('AI/.data/demo.json', '{"n":1}');
    const open = (moduleId: string) => {
      const view = render(<InteractiveModuleFrame html="" title={moduleId} state={{}} page="AI/路线.md" topic="AI" moduleId={moduleId} permissions={['data']} />);
      const iframe = screen.getByTitle(moduleId) as HTMLIFrameElement;
      const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
      const calls = vi.mocked(createModuleRuntime).mock.calls;
      const token = calls[calls.length - 1][1];
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { channel: MODULE_CHANNEL, token, type: 'call', callId: 1, action: 'data.read', params: { name: 'demo' } } }));
      });
      const result = () => post.mock.calls.map(([data]) => data as Record<string, unknown>).find(data => data.type === 'callResult');
      return { view, result };
    };
    const first = open('first');
    await screen.findByRole('button', { name: '允许' });
    fireEvent.click(screen.getByRole('checkbox', { name: '这个主题里的其他模块也允许，不再询问' }));
    fireEvent.click(screen.getByRole('button', { name: '允许' }));
    await waitFor(() => expect(first.result()).toMatchObject({ ok: true }));
    first.view.unmount();

    const second = open('second');
    await waitFor(() => expect(second.result()).toMatchObject({ ok: true, value: { n: 1 } }));
    expect(screen.queryByRole('button', { name: '允许' })).toBeNull();
    second.view.unmount();
    useWikiStore.setState({ root: null });
  });

  it('拒绝后报错给模块，本次会话不再弹', async () => {
    useWikiStore.setState({ root: '/r' });
    const view = render(<InteractiveModuleFrame html="" title="计数器" state={{}} page="AI/路线.md" topic="AI" permissions={['data']} />);
    const iframe = screen.getByTitle('计数器') as HTMLIFrameElement;
    const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
    const token = vi.mocked(createModuleRuntime).mock.calls[0][1];
    const call = (callId: number) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { channel: MODULE_CHANNEL, token, type: 'call', callId, action: 'data.read', params: { name: 'demo' } } }));
    });
    const result = (callId: number) => post.mock.calls.map(([data]) => data as Record<string, unknown>)
      .find(data => data.type === 'callResult' && data.callId === callId);
    call(1);
    fireEvent.click(await screen.findByRole('button', { name: '不允许' }));
    await waitFor(() => expect(result(1)).toMatchObject({ ok: false, error: '已拒绝这个模块的请求' }));
    call(2);
    await waitFor(() => expect(result(2)).toMatchObject({ ok: false, error: '已拒绝这个模块的请求' }));
    expect(screen.queryByRole('button', { name: '允许' })).toBeNull();
    view.unmount();
    useWikiStore.setState({ root: null });
  });

  it('助手直接改了模块用过的共享数据：同页只在先用到它的模块上方出批注卡，保留后消失、撤销写回改前', async () => {
    useWikiStore.setState({ root: '/r' });
    disk.set('AI/.data/plan.json', '{"hoursPerWeek":6}');
    const view = render(<>
      <InteractiveModuleFrame html="" title="总览" state={{}} page="AI/指南.md" topic="AI" moduleId="overview" permissions={['data']} />
      <InteractiveModuleFrame html="" title="单元" state={{}} page="AI/指南.md" topic="AI" moduleId="units" permissions={['data']} />
    </>);
    const frames = ['总览', '单元'].map(title => screen.getByTitle(title) as HTMLIFrameElement);
    const tokens = vi.mocked(createModuleRuntime).mock.calls.map(c => c[1]);
    const read = (i: number, callId: number) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { source: frames[i].contentWindow, data: { channel: MODULE_CHANNEL, token: tokens[i], type: 'call', callId, action: 'data.read', params: { name: 'plan' } } }));
    });
    read(0, 1);
    fireEvent.click(await screen.findByRole('button', { name: '允许' }));
    read(1, 1);
    fireEvent.click(await screen.findByRole('button', { name: '允许' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    disk.set('AI/.data/plan.json', '{"hoursPerWeek":4}');
    await act(() => reloadTopicDataFile('/r', 'AI/.data/plan.json'));
    expect(screen.getAllByText(/助手改了本主题的数据「plan」/)).toHaveLength(1);
    expect(screen.getByText(/改了 hoursPerWeek/)).toBeInTheDocument();

    // 确认框在 jsdom 里收不完（没有动画结束事件），背后的内容被标成 aria-hidden，按标签找
    fireEvent.click(screen.getByLabelText('撤销这次改动'));
    await waitFor(() => expect(screen.queryByText(/助手改了本主题的数据/)).toBeNull());
    expect(JSON.parse(disk.get('AI/.data/plan.json')!)).toEqual({ hoursPerWeek: 6 });

    disk.set('AI/.data/plan.json', '{"hoursPerWeek":5}');
    await act(() => reloadTopicDataFile('/r', 'AI/.data/plan.json'));
    fireEvent.click(screen.getByLabelText('保留这次改动'));
    expect(screen.queryByText(/助手改了本主题的数据/)).toBeNull();
    view.unmount();
    useWikiStore.setState({ root: null });
  });
});
