/**
 * research/tools/financeQuery.ts — 行情类 query 的代码侧分类（特斯拉方案 2）
 *
 * 为什么在代码侧判而不是让模型给：SearchAction 协议一直有 topic/freshness 两个字段
 * （protocol/researchProcess.ts），webSearchService 也一直按 topic='finance' 强制走
 * Tavily 主通道（webSearchService.ts 的 forceTavilyPrimary——博查没有行情领域参数，
 * 中文行情题按语言路由走博查，网页快照滞后 1–3 天，当日行情基本搜不到）。但架构演进成
 * 「Gate 产 query、Runtime 执行」之后，Gate 的输出协议（sufficiencyGate.ts 的 nextQueries）
 * 里没有这两个字段，生产路径上它们恒为 undefined，那条 Tavily finance 路由成了死代码。
 * 补回来有两条路：给 Gate 加字段多要一次模型判断，或在 Runtime 侧机械分类。这是确定性的
 * 路由决策（「这条 query 是不是问行情」几乎不需要语义理解），不值得多一次模型往返，也不该
 * 让 Gate 的输出协议为一个供应商参数变宽——故放在这里，纯函数、无 IO、无模型调用。
 *
 * 判定取向是「宁可漏判不可错判」：漏判只是维持现状（按语言路由），错判会把非行情题也强推到
 * Tavily finance 通道，伤害面更大。因此中文关键词带尾字守卫（「他的市值观」不算行情），
 * 裸股票代码必须有金融上下文词伴随才认，只有 $TSLA / 600519.SH 这类无歧义形态可以独立命中。
 *
 * freshness 的判据是「query 里的明确日期是不是就是今天」，不是「有没有『最新』这类词」——
 * 这是个反直觉但必须踩住的坑：toolDefinitions.ts 的 SEARCH_WEB_DESCRIPTION 明令禁止 query
 * 出现「昨天/今天/最新/latest」等相对时间词，要求一律按 task.currentDate 换算成明确日期。
 * 若按时效词判定，合规 query（`Tesla closing price 2026-08-11`）永远拿不到 freshness，
 * 只有违规 query（`Tesla latest closing price`）才触发——模型越守规矩越失效，方向是反的。
 * 因此改判日期本身：解析出的日期 == 传入的 now 当天即视为「问当日行情」。时效词那条规则保留
 * 作兜底，覆盖 Gate 产出、coverage 合成动作等不受该工具描述约束的 query。
 *
 * 反过来，日期不等于今天时一律不给 freshness：freshness='day' 是硬过滤，「8 月 7 日收盘价」
 * 「2024 年财报」这类历史行情题一旦带上就会被过滤成空。
 *
 * now 从外部传入（默认 new Date() 只为调用方省事），函数体内不读时钟，保持纯函数可测。
 * 默认值与模型看到的「今天」同源：currentDate.ts formatCurrentDateLine 也是本地时区
 * new Date()，模型据以换算出的日期与这里的比较基准一致。
 */

import type { SearchAction } from '../../protocol';

export interface FinanceSearchHints {
  topic?: SearchAction['topic'];
  freshness?: SearchAction['freshness'];
}

/**
 * 单独出现即可判定为行情/财务题的中文词。收录标准是「日常语境里几乎不会作它用」——
 * 「价值」「苹果」「利润」这类高频歧义词一律不收。
 */
const STRONG_TERMS_ZH = [
  '股价', '股票', '股市', '大盘', '行情', '收盘', '开盘', '涨跌', '涨幅', '跌幅',
  '市值', '财报', '季报', '年报', '财务数据', '每股收益', '市盈率', '市净率',
  '成交量', '成交额', '换手率', '分红', '派息', '除权', '除息', '增发', '回购',
  'A股', 'a股', '港股', '美股', '新股', '个股', '上证', '深证', '恒生', '创业板', '科创板',
  '纳斯达克', '道琼斯', '标普', '沪深', '证券交易所', 'K线', 'k线',
];

/**
 * 单独出现即可判定的英文词。英文一律按词边界匹配（asciiTermPattern），不能用子串——
 * 子串匹配会让 'now' 命中 'know'、'market' 命中 'marketing' 这类误判。
 */
const STRONG_TERMS_EN = [
  'stock price', 'share price', 'stock quote', 'closing price', 'opening price',
  'close price', 'open price', 'market cap', 'market capitalization', 'ticker',
  'earnings report', 'earnings call', 'earnings per share', 'quarterly results',
  'stock market', 'share buyback', 'dividend yield', 'price-to-earnings',
  'nasdaq', 'nyse', 'dow jones', 's&p 500', 'shanghai stock exchange',
  'hang seng', 'pre-market', 'after-hours trading',
];

/**
 * 单独不足以判定、但与股票代码同现即可判定的上下文词。裸代码（TSLA）本身太像普通大写缩写，
 * 必须有这类词伴随才认。这里不收「价」「股」这种单字——它们在「评价」「一股脑」里到处都是，
 * 配上任意大写缩写就会误判。
 */
const TICKER_CONTEXT_TERMS_ZH = ['涨', '跌', '盘', '行情', '走势', '市值', '财报', '多少钱', '报价', '持仓', '成交', '股价', '股票'];
const TICKER_CONTEXT_TERMS_EN = [
  'price', 'quote', 'stock', 'stocks', 'share', 'shares', 'trading', 'chart',
  'valuation', 'earnings', 'dividend', 'eps',
];

/** $TSLA / $BRK.B —— 带美元前缀的代码，无歧义 */
const CASHTAG_PATTERN = /\$[A-Za-z]{1,6}(\.[A-Za-z]{1,2})?\b/;

/** 600519.SH / 00700.HK —— 带交易所后缀的代码，无歧义 */
const SUFFIXED_CODE_PATTERN = /\b\d{4,6}\.(SH|SZ|SS|HK|BJ|SI|TW|KS|T)\b/i;

/** 裸代码形态：2–5 个连续大写字母，需配合上下文词才认 */
const BARE_TICKER_PATTERN = /\b[A-Z]{2,5}\b/g;

/** 常见的非股票大写缩写，避免裸代码规则误伤 */
const BARE_TICKER_STOPWORDS = new Set([
  'THE', 'AND', 'FOR', 'NOT', 'BUT', 'ALL', 'ANY', 'HOW', 'WHY', 'WHO', 'WHAT', 'WHEN',
  'USA', 'US', 'UK', 'EU', 'UN', 'CEO', 'CFO', 'CTO', 'GDP', 'CPI', 'PPI', 'AI', 'API',
  'PDF', 'HTML', 'HTTP', 'URL', 'FAQ', 'DIY', 'OK', 'TV', 'PC', 'IT', 'HR', 'PR',
]);

/**
 * 中文关键词的尾字守卫：命中词后紧跟这些字时，说明它被并进了另一个词
 * （「市值观」「财报道」），不算行情语境。
 */
const ZH_TERM_BLOCKING_SUFFIXES = new Set(['观', '念', '感', '论', '主', '道']);

/**
 * 时效词。只作兜底：受 SEARCH_WEB_DESCRIPTION 约束的模型 query 里不该出现这些词，
 * 但 Gate 产出与 coverage 合成动作不受那份工具描述约束，仍可能带。
 */
const RECENCY_TERMS_ZH = ['最新', '今天', '今日', '当前', '当下', '目前', '实时', '现在', '此刻', '盘中', '即时'];
const RECENCY_TERMS_EN = ['latest', 'today', 'current', 'currently', 'now', 'real-time', 'realtime', 'live'];

/**
 * 粗粒度的时点指向：年份、月份、季度、财年。解析不出具体某一天，但足以说明题目问的是
 * 某个历史区间——这类一律不给 freshness（哪怕同时出现时效词），宁可不过滤，不可过滤掉答案。
 */
const COARSE_DATE_PATTERNS = [
  /\b(19|20)\d{2}\b/,
  /\d{2,4}\s*年/,
  /\d{1,2}\s*月份?/,
  /\b\d{1,2}[/-]\d{1,2}\b/,
  /\bq[1-4]\b/i,
  /\bfy\d{2,4}\b/i,
];

const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** 2026-08-11 / 2026/08/11 / 2026.08.11 */
const ISO_DATE_PATTERN = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
/** 2026 年 8 月 11 日 / 8月11日（省略年份时按 now 的年份补，这是合理默认） */
const ZH_DATE_PATTERN = /(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g;
/** Aug 11 / August 11, 2026 */
const EN_DATE_PATTERN = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/gi;
/** 11 Aug 2026 / 11 August */
const EN_DATE_REVERSED_PATTERN = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*(\d{4}))?\b/gi;

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

function toDay(year: number, month: number, day: number): CalendarDay | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/** 抽出 query 里所有能定位到「某一天」的日期；没写年份的按 now 的年份补 */
function extractCalendarDays(query: string, now: Date): CalendarDay[] {
  const days: CalendarDay[] = [];
  const push = (day: CalendarDay | null) => { if (day) days.push(day); };
  const fallbackYear = now.getFullYear();

  for (const m of query.matchAll(ISO_DATE_PATTERN)) {
    push(toDay(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  for (const m of query.matchAll(ZH_DATE_PATTERN)) {
    push(toDay(m[1] ? Number(m[1]) : fallbackYear, Number(m[2]), Number(m[3])));
  }
  for (const m of query.matchAll(EN_DATE_PATTERN)) {
    push(toDay(m[3] ? Number(m[3]) : fallbackYear, EN_MONTHS.indexOf(m[1].toLowerCase()) + 1, Number(m[2])));
  }
  for (const m of query.matchAll(EN_DATE_REVERSED_PATTERN)) {
    push(toDay(m[3] ? Number(m[3]) : fallbackYear, EN_MONTHS.indexOf(m[2].toLowerCase()) + 1, Number(m[1])));
  }
  return days;
}

function isSameDay(day: CalendarDay, now: Date): boolean {
  return day.year === now.getFullYear()
    && day.month === now.getMonth() + 1
    && day.day === now.getDate();
}

/** 英文词一律按词边界匹配；首/尾非字母数字的词（如以 '$' 开头）自动省掉那一侧的 \b */
function asciiTermPattern(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = /^[a-z0-9]/i.test(term) ? '\\b' : '';
  const suffix = /[a-z0-9]$/i.test(term) ? '\\b' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`, 'i');
}

const STRONG_PATTERNS_EN = STRONG_TERMS_EN.map(asciiTermPattern);
const TICKER_CONTEXT_PATTERNS_EN = TICKER_CONTEXT_TERMS_EN.map(asciiTermPattern);
const RECENCY_PATTERNS_EN = RECENCY_TERMS_EN.map(asciiTermPattern);

/** 中文词按子串匹配，但要过尾字守卫：「市值观」「财报道」不算行情语境 */
function hasZhTerm(query: string, term: string): boolean {
  let from = 0;
  for (;;) {
    const idx = query.indexOf(term, from);
    if (idx < 0) return false;
    const next = query[idx + term.length];
    if (!next || !ZH_TERM_BLOCKING_SUFFIXES.has(next)) return true;
    from = idx + 1;
  }
}

function hasTickerForm(query: string): boolean {
  if (CASHTAG_PATTERN.test(query) || SUFFIXED_CODE_PATTERN.test(query)) return true;

  const bare = query.match(BARE_TICKER_PATTERN)?.filter(token => !BARE_TICKER_STOPWORDS.has(token));
  if (!bare || bare.length === 0) return false;
  return TICKER_CONTEXT_TERMS_ZH.some(term => query.includes(term))
    || TICKER_CONTEXT_PATTERNS_EN.some(pattern => pattern.test(query));
}

function isFinanceQuery(query: string): boolean {
  if (STRONG_TERMS_ZH.some(term => hasZhTerm(query, term))) return true;
  if (STRONG_PATTERNS_EN.some(pattern => pattern.test(query))) return true;
  // $TSLA / 600519.SH 独立成立；裸代码要求上下文词伴随，两者都在 hasTickerForm 内区分。
  return hasTickerForm(query);
}

/**
 * 对 query 做行情类分类，命中则返回可直接并进 SearchAction 的路由提示。
 * 未命中返回空对象——调用方只在模型没给显式 topic/freshness 时才用它兜底。
 *
 * now 只用来判断 query 里的日期是不是「今天」，以及给省略年份的日期补年份。
 */
export function financeSearchHints(query: string, now: Date = new Date()): FinanceSearchHints {
  const trimmed = query.trim();
  if (!trimmed) return {};

  if (!isFinanceQuery(trimmed)) return {};

  const days = extractCalendarDays(trimmed, now);
  // 日期即今天 → 问的就是当日行情，给 freshness；日期不是今天 → 历史题，绝不给。
  if (days.some(day => isSameDay(day, now))) return { topic: 'finance', freshness: 'day' };
  if (days.length > 0) return { topic: 'finance' };

  const hasCoarseDate = COARSE_DATE_PATTERNS.some(pattern => pattern.test(trimmed));
  if (hasCoarseDate) return { topic: 'finance' };

  const wantsLatest = RECENCY_TERMS_ZH.some(term => trimmed.includes(term))
    || RECENCY_PATTERNS_EN.some(pattern => pattern.test(trimmed));
  return wantsLatest ? { topic: 'finance', freshness: 'day' } : { topic: 'finance' };
}
