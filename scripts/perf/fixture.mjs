/**
 * 固定测试知识库：每次跑预算前在临时目录里重新生成一份，内容完全确定（不随机、不联网）。
 *
 *  - 「性能测试 · 大主题」：一个 200 节的大页面（每节标题 + 两段正文 + 三条要点 + 一段引用 + 小表格），另有 19 个普通页面
 *  - 另外 6 个主题、每个 15 页，全库 110 个页面 + 7 个主题正文
 *  主题正文只放一句简介：正文写长了 app 会把它迁成单独的「研究笔记」页（见主题正文迁移），测的就不是同一个东西了。
 *  - 一本 500 页的 PDF（纯文字 + 线框，自己拼的 PDF 1.4，不嵌字体）；设 PERF_PDF=/path/to.pdf 可换成真书
 *
 * 用法：import { buildFixture } from './fixture.mjs'; const fx = await buildFixture('/tmp/xxx');
 */

import fs from 'node:fs/promises';
import path from 'node:path';

export const BIG_TOPIC = '性能测试 · 大主题';
export const SMALL_TOPICS = ['机器学习基础', '中国近代史', '认知科学', '写作方法', '城市规划', '投资入门'];
export const BIG_SECTIONS = 200;
export const BIG_PAGE = '大页面 · 200 节';
export const PDF_PAGES = 500;
export const PDF_TITLE = '性能测试 · 五百页的书';

const para = (i, k) =>
  `第 ${i} 节第 ${k} 段：这是一段模拟真实主题页的正文，中文为主，夹着 English words and some inline code 之类的内容，` +
  '长度和用户实际写的笔记差不多。'.repeat(3);

const TOPIC_DOC = JSON.stringify({
  format: 'reading-topic',
  version: 1,
  head: '---\nstatus: 未解答\n---\n\n',
  doc: { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: 'perf0001' }, content: [{ type: 'text', text: '性能测试用的主题。' }] }] },
});

function bigPageMarkdown(sections) {
  const out = ['---\ncreated_at: 2026-12-01\n---\n'];
  for (let i = 1; i <= sections; i++) {
    out.push(
      `## 第 ${i} 节 · 小标题\n\n${para(i, 1)}\n\n${para(i, 2)}\n\n` +
        [1, 2, 3].map(k => `- 要点 ${k}：${'说明文字'.repeat(8)}`).join('\n') +
        `\n\n> 引用：${'引文内容'.repeat(10)}\n\n| 列 A | 列 B | 列 C |\n|---|---|---|\n| ${i} | 2 | 3 |\n| 4 | 5 | 6 |\n`,
    );
  }
  return out.join('\n');
}

function pageMarkdown(topic, i) {
  const body = Array.from({ length: 4 }, (_, k) => `## 小节 ${k + 1}\n\n${para(i, k)}\n\n- 要点一\n- 要点二\n`).join('\n');
  return `---\ncreated_at: 2026-12-01\n---\n\n# ${topic} · 页面 ${i}\n\n${body}\n相关：[[${topic} 页面 ${(i % 15) + 1}]]\n`;
}

/** 拼一个 n 页的最小 PDF：每页几十行 Helvetica 文字 + 几个线框。返回 Buffer */
export function makePdf(pages) {
  const objs = [];
  const add = body => objs.push(body) && objs.length; // 返回对象号
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  for (let n = 1; n <= pages; n++) {
    const lines = [];
    lines.push('BT /F1 18 Tf 72 740 Td (Chapter ' + Math.ceil(n / 20) + ' - Page ' + n + ') Tj ET');
    for (let l = 0; l < 40; l++) {
      lines.push(`BT /F1 10 Tf 72 ${710 - l * 15} Td (Line ${l + 1}: The quick brown fox jumps over the lazy dog. Lorem ipsum dolor sit amet ${n}.) Tj ET`);
    }
    lines.push('0.6 w 60 60 492 680 re S 72 100 200 40 re S 320 100 220 40 re S');
    const stream = lines.join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export async function buildFixture(dir) {
  await fs.rm(dir, { recursive: true, force: true });
  const wikiRoot = path.join(dir, 'wiki');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(wikiRoot, { recursive: true });

  const writeTopic = async (name, pages) => {
    const t = path.join(wikiRoot, name);
    await fs.mkdir(t, { recursive: true });
    await fs.writeFile(path.join(t, '主题.tiptap.json'), TOPIC_DOC);
    for (let i = 1; i <= pages; i++) await fs.writeFile(path.join(t, `${name} 页面 ${i}.md`), pageMarkdown(name, i));
  };
  await writeTopic(BIG_TOPIC, 19);
  await fs.writeFile(path.join(wikiRoot, BIG_TOPIC, `${BIG_PAGE}.md`), bigPageMarkdown(BIG_SECTIONS));
  for (const name of SMALL_TOPICS) await writeTopic(name, 15);

  // 原文件放在主题文件夹里（主题即文件夹的布局），和用户导入的书一样出现在主题的文件树里
  const pdfRel = `${BIG_TOPIC}/${PDF_TITLE}.pdf`;
  const pdfPath = path.join(wikiRoot, pdfRel);
  if (process.env.PERF_PDF) await fs.copyFile(process.env.PERF_PDF, pdfPath);
  else await fs.writeFile(pdfPath, makePdf(PDF_PAGES));

  const real = await fs.realpath(wikiRoot);
  return { dir, wikiRoot: real, dataDir, pdfPath: path.join(real, pdfRel), pdfRel };
}
