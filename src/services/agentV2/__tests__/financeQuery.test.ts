/**
 * financeQuery.test.ts — 行情类 query 代码侧分类的纯函数测试（特斯拉方案 2）
 *
 * 三条硬要求各自成组：
 *  1. 中英文行情题必须命中 topic=finance（否则中文行情题走博查，快照滞后 1–3 天）；
 *  2. freshness='day' 的判据是「query 里的日期就是今天」，不是「有没有『最新』」——
 *     工具描述禁止 query 出现相对时间词，靠时效词判定等于只在模型违规时才生效；
 *  3. 宁可漏判不可错判，反例一条都不许命中。
 *
 * now 一律显式传固定日期，不依赖跑测试当天的时钟。
 */
import { describe, expect, it } from 'vitest';
import { financeSearchHints } from '../research/tools/financeQuery';
import { searchRouteHints } from '../research/toolExecutor';

/** 2026-08-11（本地时区），全文件的「今天」 */
const NOW = new Date(2026, 7, 11, 10, 30);
const TOMORROW = new Date(2026, 7, 12, 10, 30);

const hints = (query: string, now: Date = NOW) => financeSearchHints(query, now);

describe('financeSearchHints · 命中 topic=finance', () => {
  it('中文行情/财务关键词', () => {
    for (const query of [
      '特斯拉 2026 年 8 月 7 日收盘价',
      '贵州茅台最近一期财报的营业收入',
      '腾讯控股港股市值',
      '纳斯达克指数 8 月 7 日涨跌幅',
      'A股半导体板块行情',
      '苹果公司股价走势',
    ]) {
      expect(hints(query).topic, query).toBe('finance');
    }
  });

  it('英文行情/财务关键词', () => {
    for (const query of [
      'Tesla stock price on August 7 2026',
      'Apple closing price last Friday',
      'Nvidia market cap',
      'Alibaba earnings report Q2 2026',
      'NASDAQ composite index performance',
      'Berkshire Hathaway share price',
    ]) {
      expect(hints(query).topic, query).toBe('finance');
    }
  });

  it('无歧义的股票代码形态独立命中（$TSLA / 600519.SH / 00700.HK）', () => {
    expect(hints('$TSLA').topic).toBe('finance');
    expect(hints('600519.SH 的表现如何').topic).toBe('finance');
    expect(hints('00700.HK 近况').topic).toBe('finance');
  });

  it('裸代码需要金融上下文词伴随才命中', () => {
    expect(hints('TSLA quote').topic).toBe('finance');
    expect(hints('TSLA 走势').topic).toBe('finance');
    // 同样是裸大写词，没有金融上下文 → 不命中
    expect(hints('TSLA 的自动驾驶方案')).toEqual({});
    expect(hints('GPT 的评价如何')).toEqual({});
  });
});

describe('financeSearchHints · freshness 判据是「日期就是今天」', () => {
  it('合规 query（相对时间词已换算成明确日期）也能拿到 freshness', () => {
    // 本次修复的核心用例：SEARCH_WEB_DESCRIPTION 要求模型把「最新」换算成绝对日期，
    // 换算后的合规 query 必须仍能触发 freshness，否则模型越守规矩越拿不到当日行情。
    expect(hints('Tesla closing price 2026-08-11')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('Tesla closing price 2026/08/11')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('特斯拉 8月11日 收盘价')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('特斯拉 2026年8月11日 收盘价')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('Tesla closing price Aug 11')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('Tesla closing price on August 11, 2026')).toEqual({ topic: 'finance', freshness: 'day' });
  });

  it('同一条 query 换个「今天」→ 日期不再是今天，不给 freshness', () => {
    expect(hints('Tesla closing price 2026-08-11', TOMORROW)).toEqual({ topic: 'finance' });
    expect(hints('特斯拉 8月11日 收盘价', TOMORROW)).toEqual({ topic: 'finance' });
  });

  it('历史日期不给 freshness（给了会把答案过滤没）', () => {
    expect(hints('特斯拉 8月7日 收盘价')).toEqual({ topic: 'finance' });
    expect(hints('Tesla closing price on August 7')).toEqual({ topic: 'finance' });
    expect(hints('Tesla closing price 2025-08-11')).toEqual({ topic: 'finance' });
  });

  it('粗粒度时点（年/季度/财年）同样不给 freshness', () => {
    expect(hints('贵州茅台 2024 年财报')).toEqual({ topic: 'finance' });
    expect(hints('Apple earnings report Q1 2025')).toEqual({ topic: 'finance' });
  });

  it('时效词作兜底：无日期时仍给 freshness（Gate / coverage 合成 query 不受工具描述约束）', () => {
    expect(hints('特斯拉最新股价')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('今天 A股 大盘行情')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('current Tesla stock price')).toEqual({ topic: 'finance', freshness: 'day' });
    expect(hints('Nvidia stock price right now')).toEqual({ topic: 'finance', freshness: 'day' });
  });

  it('时效词与历史日期同现 → 日期说了算，不给 freshness', () => {
    expect(hints('特斯拉 2026 年 8 月 7 日的最新收盘价')).toEqual({ topic: 'finance' });
  });

  it('既无日期也无时效词 → 只给 topic', () => {
    expect(hints('腾讯控股市值')).toEqual({ topic: 'finance' });
  });

  it('时效词的英文匹配按词边界，不被 know / nowadays 这类词误触发', () => {
    expect(hints('how do I know the Tesla stock price formula')).toEqual({ topic: 'finance' });
  });
});

describe('financeSearchHints · 反例一律不命中', () => {
  it('非行情题', () => {
    for (const query of [
      '苹果的营养价值',
      '他的市值观是怎么形成的',
      '这本书对财报道德困境的讨论',
      '如何评价特斯拉的自动驾驶技术路线',
      '心流理论的核心主张',
      'how does the author define deep work',
      'nutritional value of apples',
      '',
      '   ',
    ]) {
      expect(hints(query), query).toEqual({});
    }
  });
});

describe('searchRouteHints · 分类器只在模型没给时兜底', () => {
  it('search_web + 模型未给 → 注入分类结果', () => {
    expect(searchRouteHints('search_web', '特斯拉最新股价', {}))
      .toEqual({ topic: 'finance', freshness: 'day' });
  });

  it('模型显式给了 topic/freshness → 一律不覆盖', () => {
    expect(searchRouteHints('search_web', '特斯拉最新股价', { topic: 'news', freshness: 'week' }))
      .toEqual({ topic: 'news', freshness: 'week' });
    // 只给一半时，另一半仍由分类器兜底
    expect(searchRouteHints('search_web', '特斯拉最新股价', { topic: 'news' }))
      .toEqual({ topic: 'news', freshness: 'day' });
    expect(searchRouteHints('search_web', '特斯拉最新股价', { freshness: 'month' }))
      .toEqual({ topic: 'finance', freshness: 'month' });
  });

  it('非法值视同未给，走分类器兜底', () => {
    expect(searchRouteHints('search_web', '特斯拉最新股价', { topic: 'stocks', freshness: 'hour' }))
      .toEqual({ topic: 'finance', freshness: 'day' });
  });

  it('search_books 不受分类器影响', () => {
    expect(searchRouteHints('search_books', '特斯拉最新股价', {}))
      .toEqual({ topic: undefined, freshness: undefined });
  });

  it('非行情 query 保持原样', () => {
    expect(searchRouteHints('search_web', '心流理论的核心主张', {}))
      .toEqual({ topic: undefined, freshness: undefined });
  });
});
