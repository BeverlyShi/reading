/**
 * 收件箱 · rsshub:// 地址
 *
 * 覆盖：认得出 rsshub 协议 / 实例地址规范化（补协议、削尾斜杠、空退默认）/
 * 解析成 https 请求地址（非 rsshub 原样过）/ 实例走 localStorage 存取。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_RSSHUB_INSTANCE,
  getRssHubInstance,
  isRssHubUrl,
  normalizeInstance,
  resolveFeedUrl,
  setRssHubInstance,
} from '../../src/services/feed/rsshub';

beforeEach(() => {
  localStorage.clear();
});

describe('isRssHubUrl', () => {
  it('认协议前缀，忽略大小写与前后空白', () => {
    expect(isRssHubUrl('rsshub://twitter/user/x')).toBe(true);
    expect(isRssHubUrl('  RSSHub://twitter/user/x  ')).toBe(true);
    expect(isRssHubUrl('https://rsshub.app/twitter/user/x')).toBe(false);
    expect(isRssHubUrl('')).toBe(false);
  });
});

describe('normalizeInstance', () => {
  it('没写协议就补 https://', () => {
    expect(normalizeInstance('rsshub.example.com')).toBe('https://rsshub.example.com');
  });

  it('削掉末尾斜杠与前后空白', () => {
    expect(normalizeInstance('  https://rsshub.example.com//  ')).toBe('https://rsshub.example.com');
  });

  it('空串退回公共实例', () => {
    expect(normalizeInstance('   ')).toBe(DEFAULT_RSSHUB_INSTANCE);
  });

  it('http 的自建实例保持原样', () => {
    expect(normalizeInstance('http://192.168.1.9:1200/')).toBe('http://192.168.1.9:1200');
  });
});

describe('resolveFeedUrl', () => {
  it('rsshub:// 换成实例地址', () => {
    expect(resolveFeedUrl('rsshub://twitter/user/x', 'https://rsshub.example.com'))
      .toBe('https://rsshub.example.com/twitter/user/x');
  });

  it('不是 rsshub 地址就原样还回去', () => {
    expect(resolveFeedUrl('https://dengxia.example.com/feed.xml', 'https://rsshub.example.com'))
      .toBe('https://dengxia.example.com/feed.xml');
  });

  it('缺省实例时读 localStorage 里存的那个', () => {
    setRssHubInstance('rsshub.example.com');
    expect(resolveFeedUrl('rsshub://hackernews')).toBe('https://rsshub.example.com/hackernews');
  });

  it('没设过实例就走公共实例', () => {
    expect(resolveFeedUrl('rsshub://hackernews')).toBe(`${DEFAULT_RSSHUB_INSTANCE}/hackernews`);
  });
});

describe('get/setRssHubInstance', () => {
  it('存的是规范化后的值，也原样返回给调用方回填', () => {
    expect(setRssHubInstance(' rsshub.example.com/ ')).toBe('https://rsshub.example.com');
    expect(getRssHubInstance()).toBe('https://rsshub.example.com');
  });

  it('没存过读到默认实例', () => {
    expect(getRssHubInstance()).toBe(DEFAULT_RSSHUB_INSTANCE);
  });
});
