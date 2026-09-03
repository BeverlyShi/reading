// parts/<Name>.html（画板正文，第一行可选 <style> 私有样式，之后是标记 + <script data-dc-script>）
// → <Name>.dc.html。共享外观 _shared.css、共享假数据 _graph.js、共享方法 _helpers.js。
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const css = readFileSync('_shared.css', 'utf8').trimEnd();
const graph = readFileSync('_graph.js', 'utf8').trimEnd();
const helpers = readFileSync('_helpers.js', 'utf8').trimEnd();
const doc = readFileSync('_doc.html', 'utf8').trimEnd();

for (const f of readdirSync('parts').filter(f => f.endsWith('.html')).sort()) {
  const name = f.replace(/\.html$/, '');
  const raw = readFileSync(`parts/${f}`, 'utf8');
  const m = raw.match(/^\s*<style>([\s\S]*?)<\/style>\s*/);
  const extra = m ? m[1].trimEnd() : '';
  const rest = (m ? raw.slice(m[0].length) : raw).trim()
    .replace('/*GRAPH*/', graph)
    .replace('/*HELPERS*/', helpers)
    .replace('<!--DOC-->', doc);
  const i = rest.indexOf('<script data-dc-script');
  const markup = (i >= 0 ? rest.slice(0, i) : rest).trim();
  const script = i >= 0 ? rest.slice(i).trim() : '';
  writeFileSync(`${name}.dc.html`, `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
  <style>
${css}
${extra}
  </style>
</helmet>
${markup}
</x-dc>
${script}
</body>
</html>
`);
  console.log(`${name}.dc.html  ${markup.length}b markup`);
}
