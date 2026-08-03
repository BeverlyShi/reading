/**
 * resumeDelivery.test.ts — 断点恢复结果分流上屏（P1-5）
 *
 * 只测本模块自身：开面板注册表（引用计数）、面板订阅、toast 分流规则、异常隔离。
 * 与 appResume.ts 落库口的接线验证见 appResume.test.ts 的「resumeDelivery 分流上屏」用例。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __resetResumeDeliveryForTest,
  isConversationOpen,
  publishResumeDelivery,
  registerOpenConversation,
  setResumeToastHandler,
  subscribeResumeDeliveries,
  type ResumeDelivery,
} from '../resumeDelivery';

afterEach(() => {
  __resetResumeDeliveryForTest();
});

function delivery(over: Partial<ResumeDelivery> = {}): ResumeDelivery {
  return {
    conversationId: 'book:b1',
    messageId: 'm1',
    content: '回答内容',
    kind: 'answer',
    ...over,
  };
}

describe('resumeDelivery', () => {
  it('register/注销：注册后 isConversationOpen 为 true，注销后 false；引用计数——同会话注册两次注销一次仍 open', () => {
    expect(isConversationOpen('book:b1')).toBe(false);
    const unregisterA = registerOpenConversation('book:b1');
    expect(isConversationOpen('book:b1')).toBe(true);

    const unregisterB = registerOpenConversation('book:b1');
    unregisterA();
    expect(isConversationOpen('book:b1')).toBe(true);

    unregisterB();
    expect(isConversationOpen('book:b1')).toBe(false);
  });

  it('会话开着 + answer → listeners 收到、toastHandler 不被调', () => {
    const unregister = registerOpenConversation('book:b1');
    const listener = vi.fn();
    const toastHandler = vi.fn();
    subscribeResumeDeliveries(listener);
    setResumeToastHandler(toastHandler);

    publishResumeDelivery(delivery({ kind: 'answer' }));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(toastHandler).not.toHaveBeenCalled();
    unregister();
  });

  it('会话没开 + answer → listeners 收到、toastHandler 被调（入参完整）', () => {
    const listener = vi.fn();
    const toastHandler = vi.fn();
    subscribeResumeDeliveries(listener);
    setResumeToastHandler(toastHandler);

    const d = delivery({ kind: 'answer' });
    publishResumeDelivery(d);

    expect(listener).toHaveBeenCalledWith(d);
    expect(toastHandler).toHaveBeenCalledWith(d);
  });

  it('会话没开 + notice → listeners 收到、toastHandler 不被调', () => {
    const listener = vi.fn();
    const toastHandler = vi.fn();
    subscribeResumeDeliveries(listener);
    setResumeToastHandler(toastHandler);

    publishResumeDelivery(delivery({ kind: 'notice' }));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(toastHandler).not.toHaveBeenCalled();
  });

  it('未注册 toastHandler 时 publish 不抛错', () => {
    expect(() => publishResumeDelivery(delivery({ kind: 'answer' }))).not.toThrow();
  });

  it('listener 抛错不影响后续 listener 与 toastHandler', () => {
    const throwingListener = vi.fn(() => { throw new Error('listener boom'); });
    const okListener = vi.fn();
    const toastHandler = vi.fn();
    subscribeResumeDeliveries(throwingListener);
    subscribeResumeDeliveries(okListener);
    setResumeToastHandler(toastHandler);

    expect(() => publishResumeDelivery(delivery({ kind: 'answer' }))).not.toThrow();
    expect(okListener).toHaveBeenCalledTimes(1);
    expect(toastHandler).toHaveBeenCalledTimes(1);
  });

  it('toastHandler 抛错不影响返回（publish 本身不抛出）', () => {
    setResumeToastHandler(() => { throw new Error('toast boom'); });
    expect(() => publishResumeDelivery(delivery({ kind: 'answer' }))).not.toThrow();
  });

  it('退订后不再收到', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeResumeDeliveries(listener);

    publishResumeDelivery(delivery());
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    publishResumeDelivery(delivery());
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
