/**
 * feed/fetchFullContent.ts — 按原文地址抓一篇全文（只给摘要的源在阅读页现抓）。
 *
 * 不自己解析：直接借资料库导入那条链路的 ArticleParser（Readability + 白名单消毒，
 * 知乎 / X 的特例也一并吃下），拿它 quickParse 出来的 rawText——那已经是消过毒的 HTML。
 *
 * ArticleParser 拖着 readability、DOM 处理一起进来，静态引它会把整条收件箱链路（连只读
 * 红点的 inboxStore）都绑上这坨东西，所以真要抓时才现取（同 saveToLibrary 的做法）。
 * 抓不动一律返回 null，由调用方退化，不往上抛。
 */
export async function fetchFullContent(url: string): Promise<string | null> {
  try {
    const { ArticleParser } = await import('../parsers/article');
    const result = await new ArticleParser().quickParse({ type: 'path', path: url });
    return result.rawText?.trim() || null;
  } catch {
    return null;
  }
}
