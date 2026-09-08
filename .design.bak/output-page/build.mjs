// 把 parts/<Name>.html（画板正文片段，第一行可以是 <style>…</style> 私有样式）
// 包成合规的 <Name>.dc.html。共享外观在 _base.css，改一处全部画板跟着走。
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const base = readFileSync('_base.css', 'utf8');
const files = readdirSync('parts').filter(f => f.endsWith('.html')).sort();

for (const f of files) {
  const name = f.replace(/\.html$/, '');
  const raw = readFileSync(`parts/${f}`, 'utf8');
  const m = raw.match(/^\s*<style>([\s\S]*?)<\/style>\s*/);
  const extra = m ? m[1] : '';
  const body = m ? raw.slice(m[0].length) : raw;
  const out = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
  <style>
${base.trimEnd()}
${extra.trimEnd()}
  </style>
</helmet>
${body.trim()}
</x-dc>
</body>
</html>
`;
  writeFileSync(`${name}.dc.html`, out);
  console.log(`${name}.dc.html  ${out.length}b`);
}
