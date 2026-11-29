/**
 * magazineContent：杂志模式按原书样式认出栏目 / 标题 / 导语 / 署名 / 图注，再换成统一版式。
 */
import { describe, expect, it } from 'vitest';
import { detectMagazineRoles, styleMagazineDocument } from '../epub/magazineContent';

// iframe 的文档：和阅读器里一样有自己的 window（认角色要用 getComputedStyle）
function makeDoc(body: string): Document {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.body.style.fontSize = '16px';
  doc.body.innerHTML = body;
  return doc;
}

// 纽约客（calibre 转出）的样子：标题只是字号大的 span
const NEW_YORKER = `
  <p id="kicker"><a href="#">Dept. of Finance</a></p>
  <p id="title"><span style="font-size:28px;font-weight:bold">After a Record Loss, Leopold Aschenbrenner Is Still Betting</span></p>
  <p id="dek">“Next year is the last year that anything in modern life still feels a little normal,” he says.</p>
  <p id="by"><span>By </span><a href="#">Stephen Witt</a></p>
  <p><img src="a.jpg" class="calibre_16"/></p>
  <p id="cap"><span style="font-style:italic">Situational Awareness suffered the largest drawdown this summer.</span></p>
  <p id="credit">Photograph by Carol Rosegg</p>
  <p id="body" class="calibre_3">Leopold Aschenbrenner, the twenty-five-year-old manager of a San Francisco hedge fund, has crammed a lot into a quarter century.</p>
  <ul><li id="li">By Invitation</li></ul>
`;

describe('detectMagazineRoles', () => {
  it('纽约客：栏目、标题、导语、署名、图注、图片署名；正文和目录里的 By 开头链接不算', () => {
    const doc = makeDoc(NEW_YORKER);
    const roles = detectMagazineRoles(doc);
    const role = (id: string) => roles.get(doc.getElementById(id)!);
    expect(role('kicker')).toBe('kicker');
    expect(role('title')).toBe('title');
    expect(role('dek')).toBe('dek');
    expect(role('by')).toBe('byline');
    expect(role('cap')).toBe('caption');
    expect(role('credit')).toBe('credit');
    expect(role('body')).toBeUndefined();
    expect(role('li')).toBeUndefined();
  });

  it('经济学人：h1 标题、h3 导语、日期行', () => {
    const doc = makeDoc(`
      <p><span id="sec">Leaders</span></p>
      <h1 id="title" style="font-size:24px">Robots will have a staggering economic impact</h1>
      <h3 id="dek" style="font-size:18px">Workable humanoids do not look far off</h3>
      <hr/><span id="date">Nov 26th 2026</span><br/>
      <p>Humanoid robots grip the imagination in a way chatbots cannot.</p>`);
    const roles = detectMagazineRoles(doc);
    expect(roles.get(doc.getElementById('title')!)).toBe('title');
    expect(roles.get(doc.getElementById('dek')!)).toBe('dek');
    expect(roles.get(doc.getElementById('date')!)).toBe('date');
  });
});

describe('styleMagazineDocument', () => {
  it('写上角色、去掉书自带的样式表与 class / 行内样式，换上杂志版式（只做一次）', () => {
    const doc = makeDoc(NEW_YORKER);
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'stylesheet.css';
    doc.head.appendChild(link);
    styleMagazineDocument(doc);
    styleMagazineDocument(doc);
    expect(doc.querySelector('link[rel=stylesheet]')).toBeNull();
    expect(doc.querySelectorAll('style#wenji-magazine')).toHaveLength(1);
    expect(doc.getElementById('title')!.getAttribute('data-mag')).toBe('title');
    expect(doc.body.querySelector('[class]')).toBeNull();
    expect(doc.body.querySelector('[style]')).toBeNull();
  });
});

describe('trimImageWhitespace', () => {
  it('太小或还没载入的图不碰', async () => {
    const { trimImageWhitespace } = await import('../epub/magazineContent');
    const img = document.createElement('img');
    expect(trimImageWhitespace(img)).toBe(false);
    expect(img.hasAttribute('data-wenji-trimmed')).toBe(false);
  });
});
