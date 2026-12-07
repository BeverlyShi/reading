/**
 * 反向调用：服务请求「界面」客户端做只有界面能做的事。界面连上时注册这些处理函数；
 * 界面没开时服务收到 unavailable，按各工具自己的降级规则处理。
 * 这一组应当越来越少：能搬进服务的能力都搬走。
 */
import { Type } from 'typebox';

import type { McpImagePreview, McpPlacedImport } from '../../tools/types.js';
import { query, command } from '../op.js';
import { DirRel, Id, Nullable, Opaque } from '../schema.js';

const ImagePreview = Nullable(Opaque<McpImagePreview>('McpImagePreview'));

export const UI_OPS = {
  'ui.appContext': query(
    '用户此刻在 app 里看什么（当前页面、选区、打开的资料）——get_app_context 工具的数据源',
    Type.Object({}),
    Type.Unknown(),
    { callers: ['service'] },
  ),
  // 1.3.0（任务 14b，主题工具在服务里执行）：服务进程没有 canvas、也没有导入管线，这三件还要界面做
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
} as const;
