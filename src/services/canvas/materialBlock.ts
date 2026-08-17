/**
 * canvas/materialBlock.ts — 材料的积木（大纲 2.0 · 批次二「材料积木化」）
 *
 * 一条材料 = 一个主题 = 一个积木：积木 JSON（canvas_materials.block_json）是**事实源**，
 * content 纯文本列降级为写入时由本模块压平出来的文本——文章生成、向量召回等旧读取方零改动。
 *
 * 积木形状直接沿用节点内积木 Section（文本 / 清单 / 对比表 / 时间线 / 引用五种），形状校验复用
 * detail.validateSection：两处各写一套契约迟早漂移。模型侧的字段名（content / steps）与存储侧
 * （body / items）不同，名字翻译抄 cardExtractService.blockToSection 的既有口径。
 *
 * 本组函数**永不抛错**：积木填坏了降级成文本积木保住内容，不整批驳回（本期既定决策 #12）。
 */
import { validateSection } from './detail';
import type { Section } from './types';

/**
 * 模型侧的积木形状（= 提交工具 schema 里的 content.block，逐字对齐旧提炼链路的 BLOCK_CONTRACT）。
 * 与存储侧 Section 的差别只在字段名：正文叫 content、时间线的步骤叫 steps。
 */
export interface MaterialBlockInput {
  type?: string;
  /** 材料的主题标题（画布 / 内容卡上的小标题，也是后续判断「并入哪个主题」的比对依据）。 */
  title?: string;
  /** text 的正文 / quote 的原文摘录。 */
  content?: string;
  /** list 的条目。 */
  items?: string[];
  /** table 的表头与数据行。 */
  headers?: string[];
  rows?: string[][];
  /** timeline 的步骤与回环说明。 */
  steps?: Array<{ time?: string; label?: string }>;
  loop?: string;
  /** quote 的出处。 */
  source?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimmed = (v: unknown): string => str(v).trim();

/** 时间线步骤：宽容接受 {time,label} 对象或纯字符串（字符串 → time 留空，同 cardExtract 口径）。 */
function stepToItem(raw: unknown): { time: string; label: string } | null {
  if (typeof raw === 'string') {
    const label = raw.trim();
    return label ? { time: '', label } : null;
  }
  if (raw && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    const label = trimmed(o.label) || trimmed(o.text) || trimmed(o.content);
    return label ? { time: trimmed(o.time), label } : null;
  }
  return null;
}

/** 步骤 → 一行「时间：事件」（没有时间点就只出事件）。 */
const stepLine = (step: { time: string; label: string }): string =>
  (step.time ? `${step.time}：${step.label}` : step.label);

/** 数组里能认出来的文字：字符串原样、表格行按格拼、步骤对象按「时间：事件」。 */
function textsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (Array.isArray(item)) {
      const line = item.map(trimmed).filter(Boolean).join(' | ');
      if (line) out.push(line);
      continue;
    }
    if (typeof item === 'string') {
      if (item.trim()) out.push(item.trim());
      continue;
    }
    const step = stepToItem(item);
    if (step) out.push(stepLine(step));
  }
  return out;
}

/** 结构填坏时的兜底正文：把这块积木里还认得出的文字全捞出来，逐条一行——内容不能凭空消失。 */
function salvageText(o: Record<string, unknown>): string {
  const lines: string[] = [];
  const body = trimmed(o.content) || trimmed(o.body) || trimmed(o.text);
  if (body) lines.push(body);
  lines.push(...textsOf(o.items));
  const headers = textsOf(o.headers).join(' | ');
  if (headers) lines.push(headers);
  lines.push(...textsOf(o.rows), ...textsOf(o.steps));
  const loop = trimmed(o.loop);
  if (loop) lines.push(`回环：${loop}`);
  return lines.join('\n');
}

/** 按声明的类型翻译字段名并校验形状；形状不合格返回 null（由调用方降级）。 */
function typedBlock(o: Record<string, unknown>, type: string, title: string): Section | null {
  const body = trimmed(o.content) || trimmed(o.body) || trimmed(o.text);
  switch (type) {
    case 'text':
      return validateSection({ type, title, body });
    case 'list':
      return validateSection({ type, title, items: o.items });
    case 'table':
      return validateSection({ type, title, headers: o.headers, rows: o.rows });
    case 'timeline': {
      const steps = Array.isArray(o.steps) ? o.steps : Array.isArray(o.items) ? o.items : [];
      const items = steps.map(stepToItem).filter(Boolean);
      return validateSection({ type, title, items, loop: trimmed(o.loop) });
    }
    case 'quote':
      return validateSection({ type, title, body, source: o.source });
    default:
      return null;
  }
}

/**
 * 模型给的积木 → 存储侧 Section。字段名翻译（content→body、steps→items）+ 形状校验。
 * 类型未知或结构填坏（如对比表少了表头）时**降级为文本积木保住内容**，不整批驳回：
 * 优先用调用方给的备选正文（content.text），没有就把这块积木里认得出的文字捞成正文。
 * 一个字都捞不出来才返回 null，由调用方回落纯文本。
 */
export function normalizeMaterialBlock(raw: unknown, fallbackText = ''): Section | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const title = trimmed(o.title);
  const typed = typedBlock(o, trimmed(o.type), title);
  if (typed) return typed;
  return validateSection({ type: 'text', title, body: fallbackText.trim() || salvageText(o) });
}

/** 一段纯文本 → 文本积木（存量材料与「模型只给了正文」时的降级形态）。空文本 → null。 */
export function textMaterialBlock(content: string, title = ''): Section | null {
  return validateSection({ type: 'text', title: title.trim(), body: content.trim() });
}

/** 落库的积木 JSON → Section；解析失败 / 空 / 形状不合法一律 null（读取永不抛错）。 */
export function parseMaterialBlockJson(raw: string | null | undefined): Section | null {
  if (!raw) return null;
  try {
    return validateSection(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * 读取侧的降级入口：有合法积木 JSON 就用它，否则（存量行 / 坏 JSON）把 content 当文本积木。
 * 正文也空时给一块空文本积木——调用方拿到的永远是一个积木，不必各自兜底。
 */
export function materialBlockOf(blockJson: string | null | undefined, content: string): Section {
  return parseMaterialBlockJson(blockJson)
    ?? textMaterialBlock(content)
    ?? { type: 'text', title: '', body: '' };
}

/** markdown 表格的一行：`| a | b |`（单元格内的竖线转义，免得把表格撑破）。 */
const tableRow = (cells: string[]): string => `| ${cells.map(c => c.replace(/\|/g, '\\|')).join(' | ')} |`;

/**
 * 积木 → 压平纯文本（写入 content 列时自动生成，供文章生成 / 向量召回照旧读取）。
 * 主题标题作为首行带上：下游只看 content，丢了标题等于丢了这条材料讲的是哪个主题。
 * 对比表压成 markdown 表格（旧链路的「a | b；c | d」是有损格式，本期定案换掉）。
 */
export function flattenMaterialBlock(block: Section): string {
  const body = ((): string => {
    switch (block.type) {
      case 'text':
      case 'quote':
        return block.body.trim();
      case 'list':
        return block.items.filter(Boolean).join('\n');
      case 'table':
        return [
          tableRow(block.headers),
          tableRow(block.headers.map(() => '---')),
          ...block.rows.map(tableRow),
        ].join('\n');
      case 'timeline': {
        const lines = block.items.map(stepLine);
        if (block.loop?.trim()) lines.push(`回环：${block.loop.trim()}`);
        return lines.join('\n');
      }
      default:
        return '';
    }
  })();
  const title = block.title?.trim();
  return [title, body].filter(Boolean).join('\n');
}
