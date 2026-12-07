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
}
