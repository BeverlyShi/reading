/**
 * 反向调用：服务请求「界面」客户端做只有界面能做的事。界面连上时注册这些处理函数；
 * 界面没开时服务收到 unavailable，按各工具自己的降级规则处理。
 * 这一组应当越来越少：能搬进服务的能力都搬走。
 */
import { Type } from 'typebox';

import { query } from '../op.js';

export const UI_OPS = {
  'ui.appContext': query(
    '用户此刻在 app 里看什么（当前页面、选区、打开的资料）——get_app_context 工具的数据源',
    Type.Object({}),
    Type.Unknown(),
    { callers: ['service'] },
  ),
} as const;
