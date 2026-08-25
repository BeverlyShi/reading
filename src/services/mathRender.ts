import renderMathInElement from 'katex/contrib/auto-render';

// 技术博客（lilianweng.github.io 之类）的公式在 HTML 里就是裸 LaTeX 文本，原站靠 MathJax
// 在浏览器端渲染；我们导入时把脚本剥掉了，正文里剩下源码。渲染放在阅读器侧现场做，
// 导入链路与消毒白名单都不动。

// `$$` 必须排在 `$` 前面，否则块级公式会被行内规则先吃掉半个。
const DELIMITERS = [
  { left: '$$', right: '$$', display: true },
  { left: '\\[', right: '\\]', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false },
];

// 代码块里的 $ 是 shell 提示符、模板变量，不是公式；链接文本也不该被改写。
const IGNORED_TAGS = ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option', 'a'] as const;

/**
 * 正文里出现任一定界符才值得跑 KaTeX——不含公式的文章零开销。
 * 美元金额（"$5"、"$100 million"）的误伤交给 KaTeX 自身的配对启发，不追求完美。
 */
export function hasMathDelimiters(html: string): boolean {
  return html.includes('$') || html.includes('\\(') || html.includes('\\[');
}

/** 就地把 el 子树里的 LaTeX 文本换成 KaTeX 节点；单条公式失败保留原文，不抛。 */
export function renderMathIn(el: HTMLElement): void {
  renderMathInElement(el, {
    delimiters: DELIMITERS,
    ignoredTags: IGNORED_TAGS,
    throwOnError: false,
  });
}
