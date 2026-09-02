/**
 * remarkWikiBlocks — 正文里的容器块（问题导向知识库 · 批 2c）
 *
 * remark-directive 把 `:::name{attrs}` 解析成 containerDirective，本插件只认四个名字：
 * grid / card / note / excerpt，其余名字当普通内容渲染（不报错、不丢内容）。
 * 语义只挂在容器指令上：`:name`（textDirective）与 `::name`（leafDirective）按原样还原成
 * 文本——否则正文里普通的 `:word` 会被指令语法悄悄吃掉。
 *
 * 插件只产出结构（div + data 属性），样式在 WikiMarkdown 的 div 组件里给。
 *
 * 类型说明：mdast / vfile / mdast-util-directive 都不是本仓库的直接依赖（装不进来就别引），
 * 所以节点形状就地声明，插件入参收成 unknown 再转——够用且不牵扯额外依赖。
 */

import { visit } from 'unist-util-visit';

/** 认得的容器块名字 */
export const WIKI_BLOCK_NAMES = ['grid', 'card', 'note', 'excerpt'] as const;

/** grid 列数：缺省 2 列，上限 4（再多在 720px 宽的正文里没法看） */
export const GRID_DEFAULT_COLS = 2;
export const GRID_MAX_COLS = 4;

type Point = { line: number; column: number; offset?: number | undefined };

type MdNode = {
  type: string;
  name?: string;
  value?: string;
  attributes?: Record<string, string | null | undefined> | null | undefined;
  data?: { hName?: string; hProperties?: Record<string, string> } | undefined;
  position?: { start: Point; end: Point } | undefined;
  children?: MdNode[] | undefined;
};

/** 围栏上的属性：`key=值`，值可以裸写，也可以用单/双引号括起来（有空格时必须括） */
const BLOCK_ATTR = /([A-Za-z][\w-]*)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"'{}]+))/g;

/**
 * 拆围栏属性 `{cols=2}` / `{src=概念/提取练习.md block=k3f9a2}`。
 * 通用的 key=value，不认得的键原样收着——引用块的出处（src/block）与 grid 的 cols 共用这一套。
 */
export function parseBlockAttrs(attrsRaw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!attrsRaw) return out;
  for (const m of attrsRaw.matchAll(BLOCK_ATTR)) out[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

/** 反向：拼回 `{k=v}`。值里有空格或引号才括起来，`{cols=2}` 这种保持素净 */
export function formatBlockAttrs(attrs: Record<string, string>): string {
  const pairs = Object.entries(attrs).filter(([, value]) => value !== '');
  if (pairs.length === 0) return '';
  const body = pairs
    .map(([key, value]) => (/[\s"'{}]/.test(value) ? `${key}="${value.replace(/"/g, '')}"` : `${key}=${value}`))
    .join(' ');
  return `{${body}}`;
}

export function clampGridCols(raw: string | null | undefined): number {
  const n = Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return GRID_DEFAULT_COLS;
  return Math.min(Math.max(n, 1), GRID_MAX_COLS);
}

export function remarkWikiBlocks() {
  return (tree: unknown, file: unknown) => {
    const source = String(file);

    // 三个参数都显式标注：就地声明的节点类型推不出 visit 内部那套后代类型
    visit(tree as MdNode, (node: MdNode, index?: number, parent?: MdNode) => {
      if (node.type === 'containerDirective') {
        const name = node.name ?? '';
        const data = node.data ?? (node.data = {});
        data.hName = 'div';
        data.hProperties = (WIKI_BLOCK_NAMES as readonly string[]).includes(name)
          ? {
              'data-wiki-block': name,
              ...(name === 'grid'
                ? { 'data-cols': String(clampGridCols(node.attributes?.cols)) }
                : {}),
            }
          : {};
        return;
      }

      // 行内 / 单行指令不给语义：原样还原成写在文件里的那串字符
      if (node.type === 'textDirective' || node.type === 'leafDirective') {
        if (!parent?.children || index === undefined) return;
        const raw = rawSource(source, node);
        parent.children[index] = node.type === 'textDirective'
          ? { type: 'text', value: raw }
          : { type: 'paragraph', children: [{ type: 'text', value: raw }] };
        return index + 1;
      }
    });
  };
}

/** 按位置切回原文；没有位置信息（极少见）时退回最小还原 `:name` */
function rawSource(source: string, node: MdNode): string {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (typeof start === 'number' && typeof end === 'number') return source.slice(start, end);
  return `:${node.name ?? ''}`;
}
