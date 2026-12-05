/** wiki 目录操作（左栏文件树与 manage_files 同一套） */
import { Type } from 'typebox';

import type { McpAliasOutcome, McpDeleteOutcome, McpMoveOutcome, McpPlacedImport } from '../../tools/types.js';
import { command, query } from '../op.js';
import { DirRel, Id, Opaque, Rel, WikiEntry } from '../schema.js';

const FileEntry = Type.Object({
  kind: Type.Union([Type.Literal('book'), Type.Literal('page'), Type.Literal('folder'), Type.Literal('alias')]),
  rel: Rel,
  bookId: Type.Optional(Id),
});

export const FILES = {
  'files.list': query(
    '一个目录里的文件与文件夹（隐藏项、锁文件跳过）；recursive 连子目录平铺',
    Type.Object({ dir: DirRel, recursive: Type.Optional(Type.Boolean()) }),
    Type.Array(WikiEntry),
  ),
  'files.aliases': query(
    '全库的替身（rel → 指向的资料）',
    Type.Object({}),
    Type.Array(Type.Object({ rel: Rel, bookId: Id })),
  ),

  'files.mkdir': command(
    '在 dir 里建文件夹（路径必须空着，否则 already_exists）',
    Type.Object({ dir: DirRel, name: Type.String({ minLength: 1 }) }),
    Type.Object({ rel: Rel }),
    { emits: ['entry'] },
  ),
  'files.move': command(
    '把一批东西挪进 targetDir；每一项单独原子，结局逐项返回',
    Type.Object({ entries: Type.Array(FileEntry, { minItems: 1 }), targetDir: DirRel }),
    Opaque<McpMoveOutcome[]>('McpMoveOutcome[]'),
    { atomic: true, emits: ['entry', 'page', 'backlinks', 'book', 'topic'] },
  ),
  'files.rename': command(
    '改名：页面连反链一起改；文件夹同层撞名拒绝',
    Type.Object({ entry: FileEntry, newName: Type.String({ minLength: 1 }) }),
    Type.Object({ rel: Rel, linkedPages: Type.Integer() }),
    { atomic: true, emits: ['entry', 'page', 'backlinks', 'book'] },
  ),
  'files.delete': command(
    '删一批东西：资料没有别的主题在用才真删；文件夹不空要 withContents',
    Type.Object({ entries: Type.Array(FileEntry, { minItems: 1 }), withContents: Type.Boolean() }),
    Opaque<McpDeleteOutcome[]>('McpDeleteOutcome[]'),
    { atomic: true, emits: ['entry', 'page', 'backlinks', 'book'] },
  ),
  'files.addAliases': command(
    '在 destDir 放这几份资料的替身',
    Type.Object({ bookIds: Type.Array(Id, { minItems: 1 }), destDir: DirRel }),
    Opaque<McpAliasOutcome[]>('McpAliasOutcome[]'),
    { emits: ['entry'] },
  ),
  'files.removeAliases': command(
    '删替身，资料本身不动',
    Type.Object({ rels: Type.Array(Rel, { minItems: 1 }) }),
    Opaque<McpAliasOutcome[]>('McpAliasOutcome[]'),
    { emits: ['entry'] },
  ),
  'files.import': command(
    '从外部导入进 destDir：网址、本机文件 / 文件夹、订阅条目。去重同界面；waitMs 内导不完的转后台（结局里 status=background，进度走 job）',
    Type.Object({
      sources: Type.Array(
        Type.Object({
          kind: Type.Union([Type.Literal('url'), Type.Literal('file'), Type.Literal('feed')]),
          value: Type.String({ minLength: 1 }),
        }),
        { minItems: 1 },
      ),
      destDir: DirRel,
      waitMs: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    Opaque<McpPlacedImport[]>('McpPlacedImport[]'),
    { job: true, emits: ['book', 'entry', 'page', 'job'] },
  ),
} as const;
