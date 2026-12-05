/**
 * 工具：助手、本地 MCP、云端中转的统一入口。每个工具都是上面命令 / 查询的薄外壳：
 * 参数解析与给模型的文字在 core/tools，落地全部调本契约的操作——工具不直接碰 SQLite、文件或界面的 store。
 */
import { Type } from 'typebox';

import type { McpToolDefOut } from '../../tools/defs.js';
import { query, command } from '../op.js';
import { Opaque, UiLanguage } from '../schema.js';

const EXTERNAL = ['ui', 'agent', 'mcp', 'relay', 'service'] as const;

export const TOOLS_OPS = {
  'tools.list': query(
    '某个客户端可见的工具清单（名字、说明、参数 schema），说明按语言出',
    Type.Object({
      set: Type.Union([Type.Literal('mcp'), Type.Literal('localMcp'), Type.Literal('agent')]),
      lang: Type.Optional(UiLanguage),
    }),
    Opaque<McpToolDefOut[]>('McpToolDefOut[]'),
    { callers: EXTERNAL },
  ),
  'tools.call': command(
    '调一个工具。工具的参数校验与错误文字由工具自己负责（结果里给模型看），' +
      '所以工具层面的失败也是正常返回；只有工具不存在（unknown_op）、超时、取消才走错误',
    Type.Object({ name: Type.String({ minLength: 1 }), args: Type.Record(Type.String(), Type.Unknown()) }),
    /** 工具的原始结果；可带顶层 images（McpToolImage[]），各出口自己转成图片内容块 */
    Type.Unknown(),
    { callers: EXTERNAL },
  ),
} as const;
