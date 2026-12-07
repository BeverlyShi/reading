/** wiki 目录操作（左栏文件树与 manage_files 同一套） */
import { Type } from 'typebox';

import type { McpAliasOutcome, McpDeleteOutcome, McpMoveOutcome, McpPlacedImport } from '../../tools/types.js';
import { command, query } from '../op.js';
import { DirRel, Id, Nullable, Opaque, Rel, WikiEntry } from '../schema.js';

const RelMoveT = Type.Object({ from: Rel, to: Rel });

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
  'files.noteLocalChanges': command(
    '1.8：界面自己经主进程改了盘（还没改走写入命令的那些流程）之后，把库那一侧的记账一个事务做完：' +
      'userEdits = 用户 / app 替用户写的页（打「用户」标，指纹与审查快照推到这一版）；snapshots = 只改审查快照（审查里「保留」）；' +
      'appRewrites = app 替用户改写（改链接、同步状态）：标位不动，指纹正是 before 的推到 after，给了 snapshot（调用方按 pages.reviewState 读到的快照改写好的）就把审查快照换成它，库里本来没有快照的不补；' +
      'moves = 挪了文件 / 文件夹（页面状态改键、原文位置换前缀）；removed = 删了的文件 / 文件夹（落在里面的原文位置置空，页面状态留着）。' +
      '按 userEdits → snapshots → appRewrites → moves → removed 的顺序做',
    Type.Object({
      userEdits: Type.Optional(Type.Array(Type.Object({ rel: Rel, content: Type.String() }))),
      snapshots: Type.Optional(Type.Array(Type.Object({ rel: Rel, snapshot: Type.String() }))),
      appRewrites: Type.Optional(
        Type.Array(Type.Object({ rel: Rel, before: Type.String(), after: Type.String(), snapshot: Type.Optional(Nullable(Type.String())) })),
      ),
      moves: Type.Optional(Type.Array(RelMoveT)),
      removed: Type.Optional(Type.Array(Rel)),
    }),
    Type.Null(),
    { callers: ['ui'], atomic: true, emits: ['page', 'book'] },
  ),
  'files.reconcile': command(
    '1.6.0：外部改动（访达、内置助手的 bash、外部客户端直接改盘）之后对账：按 paths（盘上动过的 rel）认出挪动 / 改名 / 新增 / 删除，' +
      '把盘与库那一侧的收尾（状态改键、原文位置、改链接、主题改名 / 删 / 收养、主题介绍状态同步、原文指纹）作为一个事务做完，' +
      '返回认出的计划与改写了的页，界面据此做自己那份（界面状态改键、通知重读、导入新放进来的原文、提示文件不见了）。' +
      'known = 改动之前调用方知道的文件与文件夹（不给就按服务的索引）。同一批改动先后被两方对账只做一次。只在新布局下做事',
    Type.Object({
      paths: Type.Array(Rel),
      known: Type.Optional(Type.Object({ files: Type.Array(Rel), dirs: Type.Array(Rel) })),
    }),
    Type.Object({
      moves: Type.Array(RelMoveT),
      renames: Type.Array(RelMoveT),
      imports: Type.Array(Rel),
      missingBooks: Type.Array(Type.Object({ id: Id, title: Type.String(), rel: Rel })),
      removed: Type.Array(Rel),
      modifiedPages: Type.Array(Rel),
      addedPages: Type.Array(Rel),
      newTopics: Type.Array(Type.String()),
      removedTopics: Type.Array(Type.String()),
      /** 收尾改写了的页（当前位置） */
      rewritten: Type.Array(Rel),
      /** 有增删挪：界面全量刷新树 */
      structural: Type.Boolean(),
    }),
    { callers: ['ui', 'agent'], emits: ['entry', 'page', 'backlinks', 'topic', 'book'] },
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
