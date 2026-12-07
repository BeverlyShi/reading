import { Type } from 'typebox';

import { command, query } from '../op.js';

const LegacyKey = Type.String({ minLength: 1, description: '一次性修复标记、API Key 历史明文行、知识地图 v4 的键（服务按白名单拒绝其余）' });
const Key = Type.String({ minLength: 1, description: 'SETTINGS 里的键，或 SETTING_FAMILIES 的 `前缀:参数`' });

export const SETTINGS_OPS = {
  'settings.get': query('读一个设置；没设过为 null', Type.Object({ key: Key }), Type.Unknown()),
  'settings.getMany': query(
    '批量读；结果按键给，没设过的为 null',
    Type.Object({ keys: Type.Array(Key) }),
    Type.Record(Type.String(), Type.Unknown()),
  ),
  'settings.set': command('写一个设置（值按登记的 schema 校验）', Type.Object({ key: Key, value: Type.Unknown() }), Type.Null(), {
    emits: ['setting'],
  }),
  'settings.remove': command('删回默认', Type.Object({ key: Key }), Type.Null(), { emits: ['setting'] }),
  // 1.11.0（架构 v2 任务 B5）：不进登记表的老行（一次性修复标记、API Key 历史明文行、知识地图 v4），键有白名单，只给界面
  'settings.legacyGet': query('读一条不进登记表的老行的原始文本；没有为 null', Type.Object({ key: LegacyKey }), Type.Union([Type.String(), Type.Null()]), {
    callers: ['ui'],
  }),
  'settings.legacySet': command('写一条不进登记表的老行（原始文本）', Type.Object({ key: LegacyKey, value: Type.String() }), Type.Null(), {
    callers: ['ui'],
  }),
  'settings.legacyRemove': command('删一条不进登记表的老行', Type.Object({ key: LegacyKey }), Type.Null(), { callers: ['ui'] }),
} as const;
