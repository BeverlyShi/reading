/**
 * feeds/dom.ts — 有 DOM（界面）就用 DOMParser，没有（知识库服务）就退回正则。
 * core 的 tsconfig 不带 DOM 类型，这里只声明用到的那几个成员。
 */
export interface MiniElement {
  getAttribute(name: string): string | null;
  textContent: string | null;
}

export interface MiniDocument {
  body: MiniElement | null;
  querySelector(selector: string): MiniElement | null;
}

type DomParserCtor = new () => { parseFromString(text: string, type: string): MiniDocument };

/** 当 HTML 解析；没有 DOMParser 返回 null（调用方走正则） */
export function parseHtmlDocument(html: string): MiniDocument | null {
  const Parser = (globalThis as { DOMParser?: DomParserCtor }).DOMParser;
  return Parser ? new Parser().parseFromString(html, 'text/html') : null;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

/**
 * 页面里全部 `<link …>` 标签的属性（名字小写，值去引号、解常见实体），按出现顺序。
 * 自动发现只看 <link>，它没有子节点、属性写法也规矩，正则足够，两个宿主同一口径。
 */
export function linkTags(html: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const tag of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const m of tag[1].matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      const value = m[2] ?? m[3] ?? m[4] ?? '';
      attrs[m[1].toLowerCase()] = value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ENTITY[e]);
    }
    out.push(attrs);
  }
  return out;
}
