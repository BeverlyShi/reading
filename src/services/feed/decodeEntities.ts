/**
 * feed/decodeEntities.ts — 把 HTML 字符实体解回字符，不依赖 DOM。
 *
 * feedsmith 只解 XML 一层转义，下面几种情况实体会原样漏到界面上：
 *   ① Atom 的 `<title type="html"><![CDATA[The Verge&#8217;s]]></title>`——CDATA 里的内容
 *      原样返回，`&#8217;` 没人解；
 *   ② RSS 里双重转义写成 `&amp;#8217;`，解一层后仍剩 `&#8217;`（`&amp;amp;` 剩 `&amp;`）；
 *   ③ 修复之前已入库的旧条目带着未解码实体，读侧也要用它兜底。
 *
 * 所以这里多轮解码（最多 3 轮，结果不变就停），只认带分号的数字实体与一张常用命名实体表；
 * 表外的、非法码点的原样保留——宁可显示原文，也不把正常的 `&` 吃掉。纯函数，node/jsdom 都能跑。
 */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', shy: '­', zwj: '‍', zwnj: '‌',
  ensp: ' ', emsp: ' ', thinsp: ' ',
  hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  sbquo: '‚', bdquo: '„', laquo: '«', raquo: '»',
  lsaquo: '‹', rsaquo: '›', middot: '·', bull: '•',
  copy: '©', reg: '®', trade: '™', times: '×', divide: '÷',
  deg: '°', plusmn: '±', para: '¶', sect: '§',
  euro: '€', pound: '£', yen: '¥', cent: '¢',
  eacute: '\u00e9', Eacute: '\u00c9',
  egrave: '\u00e8', Egrave: '\u00c8',
  ecirc: '\u00ea', Ecirc: '\u00ca',
  euml: '\u00eb', Euml: '\u00cb',
  aacute: '\u00e1', Aacute: '\u00c1',
  agrave: '\u00e0', Agrave: '\u00c0',
  acirc: '\u00e2', Acirc: '\u00c2',
  auml: '\u00e4', Auml: '\u00c4',
  atilde: '\u00e3', Atilde: '\u00c3',
  aring: '\u00e5', Aring: '\u00c5',
  ccedil: '\u00e7', Ccedil: '\u00c7',
  iacute: '\u00ed', Iacute: '\u00cd',
  igrave: '\u00ec', Igrave: '\u00cc',
  icirc: '\u00ee', Icirc: '\u00ce',
  iuml: '\u00ef', Iuml: '\u00cf',
  ntilde: '\u00f1', Ntilde: '\u00d1',
  oacute: '\u00f3', Oacute: '\u00d3',
  ograve: '\u00f2', Ograve: '\u00d2',
  ocirc: '\u00f4', Ocirc: '\u00d4',
  ouml: '\u00f6', Ouml: '\u00d6',
  otilde: '\u00f5', Otilde: '\u00d5',
  oslash: '\u00f8', Oslash: '\u00d8',
  uacute: '\u00fa', Uacute: '\u00da',
  ugrave: '\u00f9', Ugrave: '\u00d9',
  ucirc: '\u00fb', Ucirc: '\u00db',
  uuml: '\u00fc', Uuml: '\u00dc',
  yacute: '\u00fd', Yacute: '\u00dd',
  yuml: '\u00ff', Yuml: '\u0178',
  szlig: '\u00df',
};

const ENTITY_RE = /&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

/** 最多解几轮：三重转义（`&amp;amp;#8217;`）已是现实里见过的上限。 */
const MAX_ROUNDS = 3;

function decodeOnce(text: string): string {
  return text.replace(ENTITY_RE, (whole, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return whole;
      }
      return String.fromCodePoint(code);
    }
    return Object.prototype.hasOwnProperty.call(NAMED, body) ? NAMED[body] : whole;
  });
}

export function decodeEntities(text: string): string {
  let current = text;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    if (!current.includes('&')) break;
    const next = decodeOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}
