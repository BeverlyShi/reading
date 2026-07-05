/**
 * dsmlGuard 单测 —— 样本取自线上泄漏截图（2026-07-05，书籍问答「第一周到第八周」）：
 * 模型把 4 个 search_book_content 调用写成走样 DSML 标记，服务端未解析、当正文流出。
 */
import { describe, it, expect } from 'vitest';
import { containsDsml, stripDsml, salvageDsmlToolCalls, DsmlStreamFilter } from '../dsmlGuard';

// 线上截图同款（全角双竖线、parameter 带走样的 string="true" 属性）
const LEAKED = '<｜｜DSML｜｜tool_calls> <｜｜DSML｜｜invoke name="search_book_content"> '
  + '<｜｜DSML｜｜parameter name="query" string="true">"week 1" brainSHIFT protocol microhabit</｜｜DSML｜｜parameter> '
  + '</｜｜DSML｜｜invoke> <｜｜DSML｜｜invoke name="search_book_content"> '
  + '<｜｜DSML｜｜parameter name="query" string="true">"week 2" brainSHIFT 7-day sleep challenge</｜｜DSML｜｜parameter> '
  + '</｜｜DSML｜｜invoke> </｜｜DSML｜｜tool_calls>';

// 单竖线变体
const LEAKED_SINGLE_BAR = '<｜DSML｜tool_calls><｜DSML｜invoke name="search_book_content">'
  + '<｜DSML｜parameter name="query">主角的动机</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>';

describe('containsDsml', () => {
  it('识别全角双竖线泄漏样本', () => {
    expect(containsDsml(LEAKED)).toBe(true);
  });
  it('识别单竖线与闭合标记', () => {
    expect(containsDsml(LEAKED_SINGLE_BAR)).toBe(true);
    expect(containsDsml('</｜DSML｜tool_calls>')).toBe(true);
  });
  it('普通正文不误报（含 <、|、DSML 字样但不成标记）', () => {
    expect(containsDsml('a < b，管道符 | 和 DSML 这个词都正常')).toBe(false);
    expect(containsDsml('第一周做微习惯，第二周做睡眠挑战')).toBe(false);
  });
});

describe('stripDsml', () => {
  it('纯标记 → 空串', () => {
    expect(stripDsml(LEAKED)).toBe('');
  });
  it('正文 + 尾部标记 → 保留正文', () => {
    expect(stripDsml(`我先查一下书。\n${LEAKED}`)).toBe('我先查一下书。');
  });
  it('无标记原样返回', () => {
    const s = '第一周：建立微习惯。';
    expect(stripDsml(s)).toBe(s);
  });
});

describe('salvageDsmlToolCalls', () => {
  it('从截图样本抢救出 2 个 search 调用', () => {
    const calls = salvageDsmlToolCalls(LEAKED);
    expect(calls).toHaveLength(2);
    expect(calls[0].function.name).toBe('search_book_content');
    // 值仅两端成对引号才剥（此样本引号在中间，原样保留）
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ query: '"week 1" brainSHIFT protocol microhabit' });
    expect(JSON.parse(calls[1].function.arguments).query).toContain('week 2');
    expect(calls[0].id).not.toBe(calls[1].id);
  });
  it('值被成对引号整体包裹时剥去引号', () => {
    const calls = salvageDsmlToolCalls('<｜DSML｜invoke name="f"><｜DSML｜parameter name="q">"整体包裹"</｜DSML｜parameter></｜DSML｜invoke>');
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ q: '整体包裹' });
  });
  it('单竖线变体可解析', () => {
    const calls = salvageDsmlToolCalls(LEAKED_SINGLE_BAR);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ query: '主角的动机' });
  });
  it('不含 invoke 的残缺标记 → 空数组（调用方降级）', () => {
    expect(salvageDsmlToolCalls('</｜DSML｜tool_calls>')).toEqual([]);
  });
});

describe('DsmlStreamFilter', () => {
  const drain = (tokens: string[]) => {
    const f = new DsmlStreamFilter();
    let out = '';
    for (const t of tokens) out += f.push(t);
    const { safeTail, suppressed } = f.finalize();
    return { out: out + safeTail, suppressed, f };
  };

  it('纯正文完整透传（含 < 与 | 字符）', () => {
    const tokens = ['第一周：', '建立 a < b 的', '微习惯 | 记录', '，第二周睡眠挑战。'];
    const { out, suppressed } = drain(tokens);
    expect(out).toBe(tokens.join(''));
    expect(suppressed).toBe('');
  });

  it('标记被切在两个 token 之间也不漏出', () => {
    const { out, suppressed } = drain(['结论是<｜DS', 'ML｜tool_calls><｜DSML｜invoke name="x">']);
    expect(out).toBe('结论是');
    expect(out).not.toContain('DSML');
    expect(suppressed).toContain('tool_calls');
  });

  it('确认标记后进入截留态，后续 token 全部截留', () => {
    const f = new DsmlStreamFilter();
    f.push('<｜DSML｜tool_calls>');
    expect(f.isSuppressing).toBe(true);
    expect(f.push('随后的一切')).toBe('');
    expect(f.finalize().suppressed).toContain('随后的一切');
  });

  it('逐字符流式（极端切分）不漏任何标记片段', () => {
    const text = `查到了。${'<｜DSML｜invoke name="search_book_content">'}`;
    const { out } = drain([...text]);
    expect(out).toBe('查到了。');
  });
});
