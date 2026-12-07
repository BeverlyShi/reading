/**
 * 反向调用：服务请求「界面」客户端做只有界面能做的事。界面连上时注册这些处理函数；
 * 界面没开时服务收到 unavailable，按各工具自己的降级规则处理。
 * 这一组应当越来越少：能搬进服务的能力都搬走。
 */
import { Type } from 'typebox';

import type { McpDirectoryFeed, McpImagePreview, McpPlacedImport, McpStartTranscriptionResult } from '../../tools/types.js';
import { query, command } from '../op.js';
import { DirRel, Id, Nullable, Opaque } from '../schema.js';

const ImagePreview = Nullable(Opaque<McpImagePreview>('McpImagePreview'));

export const UI_OPS = {
  'ui.appContext': query(
    '用户此刻在 app 里看什么（当前页面、选区、打开的资料）——get_app_context 工具的数据源；full 要选中文字全文（只有内置助手带）',
    // 1.10.0：加可选 full（工具全部进服务，get_app_context 也经服务反问界面）
    Type.Object({ full: Type.Optional(Type.Boolean()) }),
    Type.Unknown(),
    { callers: ['service'] },
  ),
  // 1.4.0（任务 14b，主题工具在服务里执行）：服务进程没有 canvas、也没有导入管线，这三件还要界面做
  'ui.imagePreview': query(
    '把一份图片资料转成给模型看的图（长边 maxEdge）；转不出来返回 null',
    Type.Object({ bookId: Id, maxEdge: Type.Integer({ minimum: 1 }) }),
    ImagePreview,
    { callers: ['service'] },
  ),
  'ui.renderPdfPage': query(
    '把 PDF 资料的一页画成图（长边 maxEdge）；画不出来返回 null',
    Type.Object({ bookId: Id, page: Type.Integer({ minimum: 1 }), maxEdge: Type.Integer({ minimum: 1 }) }),
    ImagePreview,
    { callers: ['service'] },
  ),
  'ui.importInto': command(
    '从外部导入进 destDir（manage_files import 的落地）：网址、本机文件 / 文件夹、订阅条目，走界面的导入管线',
    Type.Object({
      sources: Type.Array(
        Type.Object({
          kind: Type.Union([Type.Literal('url'), Type.Literal('file'), Type.Literal('feed')]),
          value: Type.String({ minLength: 1 }),
        }),
        { minItems: 1 },
      ),
      destDir: DirRel,
    }),
    Opaque<McpPlacedImport[]>('McpPlacedImport[]'),
    { callers: ['service'] },
  ),
  // 1.10.0（架构 v2 任务 B5，工具不再回界面执行）：转写的准备步骤（YouTube 取字幕、播客解析直链）、
  // 订阅的内置目录（跟界面语言）与现抓全文（正文解析要 DOM）还在界面
  'ui.startTranscription': command(
    '开一次转写（transcribe_media）：找书、核对音视频与百炼 Key、没在跑才在后台开跑，立即返回',
    Type.Object({ bookId: Id, cleanup: Type.Optional(Type.Boolean()), force: Type.Optional(Type.Boolean()) }),
    Opaque<McpStartTranscriptionResult>('McpStartTranscriptionResult'),
    { callers: ['service'] },
  ),
  'ui.transcribeState': query(
    '界面这边一份音视频的转写准备状态（取字幕、解析直链这些还在界面做的步骤）',
    Type.Object({ bookId: Id }),
    Type.Object({
      state: Type.Union([Type.Literal('idle'), Type.Literal('transcribing'), Type.Literal('failed')]),
      label: Nullable(Type.String()),
    }),
    { callers: ['service'] },
  ),
  'ui.feedDirectory': query(
    '订阅的内置精选目录（跟着界面语言出）',
    Type.Object({}),
    Opaque<McpDirectoryFeed[]>('McpDirectoryFeed[]'),
    { callers: ['service'] },
  ),
  'ui.fetchFullContent': query(
    '现抓一篇全文（正文解析器要 DOM）；抓不动为 null',
    Type.Object({ url: Type.String({ minLength: 1 }) }),
    Nullable(Type.String()),
    { callers: ['service'] },
  ),
} as const;
