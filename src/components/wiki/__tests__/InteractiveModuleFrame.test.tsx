import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractiveModuleFrame } from '../InteractiveModuleFrame';
import { createModuleRuntime, MODULE_CHANNEL } from '../interactiveModuleRuntime';

vi.mock('../interactiveModuleRuntime', () => ({
  MODULE_CHANNEL: 'reading-module-v1',
  createModuleRuntime: vi.fn(() => ({ url: 'about:blank', dispose: vi.fn() })),
}));
afterEach(() => vi.clearAllMocks());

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
    expect(iframe.style.height).toBe('1200px');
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
});
