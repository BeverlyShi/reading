/**
 * nativeDoc — 原生主题文档（`主题.tiptap.json`，信封 `{ format: 'reading-topic', version: 1, head, doc }`）在索引里怎么读。
 *
 * 索引只要正文里的两样：链接（extractLinks）与首段摘要（summaryFromBody）。界面有编辑器那套 docToMarkdown
 * （逐字节保真，拖着 TipTap 与 React），知识库服务进程里没有编辑器，所以这里另有一份**轻量转写**：
 * 按节点吐出与 docToMarkdown 同形的 markdown——链接节点吐原文 `raw`、原样块吐 `raw`、模块与照片吐同一副围栏、
 * 段落 / 标题 / 列表 / 引用 / 代码块按常规写法——不追求逐字节一致（列表缩进、表格列宽之类），只保证
 * 链接与摘要算出来一样。界面经 NativeReader 注入自己的那套，行为不变。
 */

import { serializeModuleFence, type ModuleFenceAttrs } from '../wikiModuleFence.js';
import { serializePhotoFence, type PhotoModuleAttrs } from '../wikiPhotoFence.js';

/** TipTap JSON 节点（只声明这里用到的；与 @tiptap/core 的 JSONContent 同形） */
export interface DocNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
}

export interface NativeTopicEnvelope {
  format: 'reading-topic';
  version: 1;
  /** 完整旧页头（含围栏） */
  head: string;
  doc: DocNode;
  /** 研究笔记已删、主题保留 */
  noResearchNote?: true;
  materials?: unknown;
}

/** 原生文档 → 页头 + markdown 正文；不是原生文档返回 null */
export type NativeReader = (text: string) => { head: string; body: string } | null;

/**
 * 认出原生信封：不是 JSON / 不是 reading-topic 返回 null；是但形状不对抛错（与界面同口径：不降级当 markdown 读）。
 * 资料夹（materials）的细校验不在这里做——索引用不到它，界面打开时自己校验。
 */
export function parseNativeTopicEnvelope(text: string): NativeTopicEnvelope | null {
  if (!text.trimStart().startsWith('{')) return null;
  let value: NativeTopicEnvelope;
  try {
    value = JSON.parse(text) as NativeTopicEnvelope;
  } catch {
    return null;
  }
  if (value?.format !== 'reading-topic') return null;
  if (value.version !== 1 || typeof value.head !== 'string' || value.doc?.type !== 'doc' || !Array.isArray(value.doc.content)) {
    // i18n-exception: 索引诊断信息
    throw new Error('主题原生文档格式无效');
  }
  return value;
}

// ── 轻量转写 ─────────────────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

function photoAttrs(attrs: Record<string, unknown>): PhotoModuleAttrs {
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  const groups = Array.isArray(attrs.groups)
    ? (attrs.groups as Array<{ name?: unknown; photos?: unknown }>).flatMap(g =>
      g && typeof g.name === 'string' ? [{ name: g.name, photos: list(g.photos) }] : [])
    : null;
  return {
    ...(attrs as unknown as PhotoModuleAttrs),
    version: 1,
    album: str(attrs.album),
    since: typeof attrs.since === 'number' && Number.isFinite(attrs.since) ? attrs.since : 0,
    photos: list(attrs.photos),
    groups,
    keep: list(attrs.keep),
  };
}

function inline(nodes: readonly DocNode[] | undefined): string {
  let out = '';
  for (const node of nodes ?? []) {
    switch (node.type) {
      case 'text': {
        let text = node.text ?? '';
        for (const mark of node.marks ?? []) {
          if (mark.type === 'code') text = `\`${text}\``;
          else if (mark.type === 'bold') text = `**${text}**`;
          else if (mark.type === 'italic') text = `*${text}*`;
          else if (mark.type === 'strike') text = `~~${text}~~`;
          else if (mark.type === 'link') text = `[${text}](${str(mark.attrs?.href)})`;
        }
        out += text;
        break;
      }
      case 'hardBreak':
        out += '\n';
        break;
      case 'wikiLink':
        out += str(node.attrs?.raw) || `[[${str(node.attrs?.target)}]]`;
        break;
      case 'mathInline':
      case 'wikiRawInline':
        out += str(node.attrs?.raw);
        break;
      case 'image':
        out += `![${str(node.attrs?.alt)}](${str(node.attrs?.src)})`;
        break;
      default:
        out += inline(node.content);
    }
  }
  return out;
}

function withBlockId(text: string, node: DocNode): string {
  const id = node.attrs?.blockId;
  return typeof id === 'string' && id ? `${text} ^${id}` : text;
}

function prefixLines(text: string, first: string, rest: string): string {
  return text.split('\n').map((line, i) => (i === 0 ? first : rest) + line).join('\n');
}

function block(node: DocNode): string {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case 'paragraph':
      return withBlockId(inline(node.content), node);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(attrs.level) || 1));
      return withBlockId(`${'#'.repeat(level)} ${inline(node.content)}`, node);
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return (node.content ?? []).map((item, i) => {
        const marker = node.type === 'orderedList' ? `${Number(attrs.start ?? 1) + i}. ` : node.type === 'taskList'
          ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : '- ';
        return prefixLines(blocks(item.content), marker, ' '.repeat(marker.length));
      }).join('\n');
    case 'blockquote':
      return prefixLines(blocks(node.content), '> ', '> ');
    case 'codeBlock':
      return `\`\`\`${str(attrs.language)}\n${inline(node.content)}\n\`\`\``;
    case 'horizontalRule':
      return '---';
    case 'wikiRawBlock':
    case 'wikiRawHtml':
    case 'mathBlock':
      return str(attrs.raw);
    case 'wikiContainer': {
      const raw = str(attrs.raw);
      if (raw) return raw;
      const fence = str(attrs.fence) || ':::';
      return `${fence}${str(attrs.name)}${str(attrs.attrsRaw)}\n${blocks(node.content)}\n${fence}`;
    }
    case 'interactiveModule':
      return serializeModuleFence(attrs as ModuleFenceAttrs);
    case 'photoModule':
      return serializePhotoFence(photoAttrs(attrs));
    case 'table': {
      const raw = str(attrs.raw);
      if (raw) return raw;
      return (node.content ?? []).map(row => `| ${(row.content ?? []).map(cell => blocks(cell.content).replace(/\n/g, ' ')).join(' | ')} |`).join('\n');
    }
    default:
      return node.content ? blocks(node.content) : inline([node]);
  }
}

function blocks(nodes: readonly DocNode[] | undefined): string {
  return (nodes ?? []).map(block).join('\n\n');
}

/** 原生文档的正文 → markdown（索引口径，见文件头） */
export function nativeDocToIndexMarkdown(doc: DocNode): string {
  return blocks(doc.content).replace(/\s+$/, '');
}

/** core 默认的 NativeReader：轻量转写 */
export const readNativeTopicForIndex: NativeReader = text => {
  const native = parseNativeTopicEnvelope(text);
  return native ? { head: native.head, body: nativeDocToIndexMarkdown(native.doc) } : null;
};
