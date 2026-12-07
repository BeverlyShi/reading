import type { WikiEntry, WikiPathStat } from '../../wiki/index.js';
import type { Planner } from '../../wikiWrite/planner.js';
import type { WikiScan } from './scan.js';

export type UiLanguage = 'zh' | 'en';

/** 一个迁移跑的时候能用的东西（都限定在当前 wiki 根里） */
export interface MigrationContext {
  root: string;
  uiLanguage: UiLanguage;
  /** 根是不是已经整理成主题即文件夹布局 */
  isLayoutV2(): Promise<boolean>;
  /** 全库扫描（本迁移内缓存一次） */
  scan(): Promise<WikiScan>;
  /** 读一个文件；不存在或读不出为 null */
  readFile(rel: string): Promise<string | null>;
  /** 直接写一个不进索引、没有指纹的文件（CLAUDE.md 这类）；计入改动 */
  writeFile(rel: string, content: string): Promise<void>;
  /**
   * 改写一页：读盘 → transform → 经意图日志写回并推指纹（transform 同时用来改写审查快照）。
   * 单页失败不抛，记进本次失败（版本不前进，下次启动再迁）。
   */
  rewrite(rel: string, transform: (text: string) => string): Promise<void>;
  /** 当前文件树（wikiListTree：文件夹与 .md） */
  tree(): Promise<WikiEntry[]>;
  /** 盘上这些路径是什么（任意文件，含 `.data/` 下的） */
  stat(rels: string[]): Promise<WikiPathStat[]>;
  /**
   * 一条规划型写入（挪文件、建文件、改反链、状态改键，任务 14a 的规划器）：和写入命令排同一条队，
   * 规划 → 经意图日志执行（要么全成要么全回滚）→ 动到的路径进索引、发变更批次（origin service）。
   * 失败抛错，调用方记失败；服务里没有写入命令（测试不给）时抛错。
   * 盯着的重跑里第一条之前先打 git 回滚点（opts.snapshot === false 不打：只改登记表这类）。
   */
  plan<T>(message: string | null, fn: (p: Planner) => Promise<T>, opts?: { snapshot?: boolean }): Promise<T>;
  /** 记一笔失败（单页 / 单个主题）：版本不前进，下次再迁 */
  fail(rel: string | null, error: unknown): void;
  /** 这一项本次会话（重跑里）失败过，先不碰，下次启动再迁 */
  skip(rel: string): boolean;
}

/** 规划型写入的执行口（wikiWriteHandlers.runPlan）：root 与服务当前根对不上时抛错 */
export type PlanRunner = <T>(root: string, message: string | null, fn: (p: Planner) => Promise<T>) => Promise<T>;

/** 迁到这一版之后仍要盯着的东西：盘上又冒出老结构（外部 AI 照老规矩写的）、或文件挪了要对回登记 */
export interface MigrationWatch {
  /** 文件监听报上来的路径里有这些就再跑一遍 */
  matches(rel: string): boolean;
  /** 有挪动 / 改名（任意来源的变更批次里带 move）也再跑一遍 */
  onMoves?: boolean;
  /** 每个根在服务起来后（第一轮）也再跑一遍：内容跟着 app 版本走的（CLAUDE.md 维护区） */
  onStart?: boolean;
}

export interface ContentMigration {
  /** 内容版本号：迁完这一个，根的内容版本就到这里。严格递增 */
  version: number;
  id: string;
  /** 有改动时统一提交一次 git 的说明 */
  commitMessage: string;
  /** 前提不满足就跳过、停在这一版之前（下次启动再看），不算失败 */
  ready?(ctx: MigrationContext): Promise<boolean>;
  /** 必须幂等：迁过的内容再跑一遍什么都不变 */
  run(ctx: MigrationContext): Promise<void>;
  /** 版本过了之后也盯着（见 MigrationWatch）；盯到了只重跑这一个迁移，版本号不动 */
  watch?: MigrationWatch;
}
