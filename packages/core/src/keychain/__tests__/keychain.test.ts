/**
 * 钥匙串读写：只验参数映射与空 key 语义，**不碰真实钥匙串**（CI 上没有，也不该写）。
 * service/account 口径一旦漂移，用户已存的 Key 就读不出来，故单列一条断言盯死。
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  KEYRING_SERVICE,
  getApiKey,
  setApiKey,
  setEntryFactory,
  setHandedKeys,
  usingHandedKeys,
  type KeychainEntry,
} from '../index.js';

interface Call {
  service: string;
  account: string;
}

function fakeStore(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  const calls: Call[] = [];
  setEntryFactory((service, account): KeychainEntry => {
    calls.push({ service, account });
    const key = `${service}::${account}`;
    return {
      getPassword: () => store.get(key) ?? null,
      setPassword: (password: string) => {
        store.set(key, password);
      },
      deletePassword: () => store.delete(key),
    };
  });
  return { store, calls };
}

afterEach(() => {
  setHandedKeys(null);
  setEntryFactory(null);
  delete process.env.READING_KEYRING_SERVICE;
});

describe('keychain', () => {
  it('service 名与 account 口径与 Rust 版一致（service=wenji，account=provider）', () => {
    const { calls } = fakeStore();
    getApiKey('siliconflow');
    expect(KEYRING_SERVICE).toBe('wenji');
    expect(calls[0]).toEqual({ service: 'wenji', account: 'siliconflow' });
  });

  it('新服务名读不到时回退旧服务名，并迁移一次', () => {
    const { store } = fakeStore({ 'reading-sby::siliconflow': 'sk-old' });
    expect(getApiKey('siliconflow')).toBe('sk-old');
    // 迁移后新名下也有了，旧条目保留
    expect(store.get('wenji::siliconflow')).toBe('sk-old');
    expect(store.get('reading-sby::siliconflow')).toBe('sk-old');
  });

  it('设了 READING_KEYRING_SERVICE 就只读写隔离服务名，不碰真实条目也不回退旧名', () => {
    process.env.READING_KEYRING_SERVICE = 'wenji-smoke';
    const { store, calls } = fakeStore({ 'wenji::siliconflow': 'sk-real', 'reading-sby::siliconflow': 'sk-old' });
    expect(getApiKey('siliconflow')).toBe('');
    setApiKey('siliconflow', 'sk-test');
    expect(getApiKey('siliconflow')).toBe('sk-test');
    expect(calls.every(c => c.service === 'wenji-smoke')).toBe(true);
    expect(store.get('wenji::siliconflow')).toBe('sk-real');
  });

  it('无条目时返回空串', () => {
    fakeStore();
    expect(getApiKey('siliconflow')).toBe('');
  });

  it('写入后能读回', () => {
    fakeStore();
    setApiKey('siliconflow', 'sk-123');
    expect(getApiKey('siliconflow')).toBe('sk-123');
  });

  it('空 key 表示删除条目', () => {
    const { store } = fakeStore();
    setApiKey('siliconflow', 'sk-123');
    setApiKey('siliconflow', '');
    expect(store.size).toBe(0);
    expect(getApiKey('siliconflow')).toBe('');
  });

  it('删除不存在的条目不报错', () => {
    fakeStore();
    expect(() => setApiKey('never-set', '')).not.toThrow();
  });

  it('交进来的 Key：只查这一份、缺的当未配置，完全不碰钥匙串', () => {
    const { calls } = fakeStore({ 'wenji::deepseek': 'sk-real', 'wenji::siliconflow': 'sk-real' });
    setHandedKeys({});
    expect(usingHandedKeys()).toBe(true);
    expect(getApiKey('deepseek')).toBe('');
    setHandedKeys({ deepseek: 'sk-handed', siliconflow: '' });
    expect(getApiKey('deepseek')).toBe('sk-handed');
    expect(getApiKey('siliconflow')).toBe('');
    expect(calls).toEqual([]);
    setHandedKeys(null);
    expect(usingHandedKeys()).toBe(false);
    expect(getApiKey('deepseek')).toBe('sk-real');
  });

  it('NoEntry 以外的错误原样抛出', () => {
    setEntryFactory(() => ({
      getPassword: () => {
        throw new Error('keychain locked');
      },
      setPassword: () => {},
      deletePassword: () => true,
    }));
    expect(() => getApiKey('siliconflow')).toThrow(/keychain locked/);
  });
});
