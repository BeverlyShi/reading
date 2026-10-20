// @vitest-environment node
/**
 * 收件箱 · HTML 实体解码
 *
 * 覆盖：数字/命名实体、多重转义逐轮解开、表外/无分号/非法码点原样保留。
 */
import { describe, it, expect } from 'vitest';
import { decodeEntities } from '../../src/services/feed/decodeEntities';

describe('decodeEntities', () => {
  it('十进制与十六进制数字实体', () => {
    expect(decodeEntities('The Verge&#8217;s')).toBe('The Verge’s');
    expect(decodeEntities('&#x2019;')).toBe('’');
    expect(decodeEntities('&#X2019;')).toBe('’');
  });

  it('命名实体', () => {
    expect(decodeEntities('&rsquo;&lsquo;&hellip;&amp;&lt;&gt;&quot;&nbsp;')).toBe('’‘…&<>" ');
    expect(decodeEntities('caf&eacute; &Eacute;cole')).toBe('café École');
  });

  it('多重转义逐轮解开', () => {
    expect(decodeEntities('&amp;#8217;')).toBe('’');
    expect(decodeEntities('&amp;amp;#8217;')).toBe('’');
    expect(decodeEntities('AT&amp;amp;T')).toBe('AT&T');
  });

  it('表外实体、无分号、裸 & 原样保留', () => {
    expect(decodeEntities('&foo;')).toBe('&foo;');
    expect(decodeEntities('&#8217')).toBe('&#8217');
    expect(decodeEntities('A & B')).toBe('A & B');
  });

  it('非法码点原样保留', () => {
    expect(decodeEntities('&#0;')).toBe('&#0;');
    expect(decodeEntities('&#xD800;')).toBe('&#xD800;');
    expect(decodeEntities('&#1114112;')).toBe('&#1114112;');
  });

  it('中文与无实体文本原样返回', () => {
    expect(decodeEntities('为什么我们记不住读过的书')).toBe('为什么我们记不住读过的书');
    expect(decodeEntities('plain text')).toBe('plain text');
    expect(decodeEntities('')).toBe('');
  });
});
