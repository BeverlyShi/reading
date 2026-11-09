/**
 * toolImages — 工具结果里的图片怎么带出去。
 *
 * core 工具的返回对象可以带顶层字段 `images: McpToolImage[]`（base64）。出口有四条：无头 MCP 服务
 * （packages/mcp/src/server.ts）、云端中转（packages/desktop/src/relay.ts）、.mcpb 薄桥（mcpb-bridge/server.js，
 * 不依赖 core，自带一份同样的拆法）与 app 内助手（packages/agent/src/tools/tools.ts）。它们都先用 splitToolImages
 * 把图片拆出来，其余部分照旧序列化成一段文字，再各自转成自己的图片内容块。
 * MCP 的图片块与 Pi 的 ImageContent 正好同一个形状：`{ type: 'image', data, mimeType }`。
 */

import type { McpToolImage } from './types.js';

export type McpTextContent = { type: 'text'; text: string };
export type McpImageContent = { type: 'image'; data: string; mimeType: string };
export type McpContent = McpTextContent | McpImageContent;

function isImage(value: unknown): value is McpToolImage {
  if (!value || typeof value !== 'object') return false;
  const { mime, data } = value as Record<string, unknown>;
  return typeof mime === 'string' && typeof data === 'string' && data.length > 0;
}

/**
 * 把顶层 images 从结果里拆出来：返回去掉 images 的结果与图片清单。
 * 结果不是对象、或没有 images 时原样返回、图片为空；images 里形状不对的项丢掉。
 */
export function splitToolImages(result: unknown): { result: unknown; images: McpToolImage[] } {
  if (!result || typeof result !== 'object' || Array.isArray(result) || !('images' in result)) {
    return { result, images: [] };
  }
  const { images, ...rest } = result as Record<string, unknown>;
  const list = Array.isArray(images) ? images.filter(isImage).map(image => ({ mime: image.mime, data: image.data })) : [];
  return { result: rest, images: list };
}

/** 结果的文字部分：字符串原样，其余 JSON 串 */
export function toolResultText(result: unknown): string {
  return typeof result === 'string' ? result : JSON.stringify(result ?? null);
}

/** 一次工具结果 → MCP 内容块：先一段文字（去掉 images 的结果，一律 JSON 串，同改版前的口径），再每张图一个 image 块 */
export function mcpToolContent(result: unknown): McpContent[] {
  const split = splitToolImages(result);
  return [
    { type: 'text', text: JSON.stringify(split.result ?? null) },
    ...split.images.map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mime })),
  ];
}
