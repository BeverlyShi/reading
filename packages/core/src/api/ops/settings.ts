import { Type } from 'typebox';

import { command, query } from '../op.js';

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
} as const;
