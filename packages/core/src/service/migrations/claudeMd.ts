/**
 * 内容版本 5：wiki 根 CLAUDE.md 分成 app 维护区与用户区（架构 v2 · R2，口径见 wiki/claudeMd.ts）。
 *
 * 版本过了也盯着：CLAUDE.md 被外部改了（维护区被改要挪进用户区）、以及每次服务起来（app 升级后规范变了，维护区换新）
 * 都再跑一遍，幂等。动用户写过的内容之前（老文件拆分、维护区被改过）先把旧文件整份备份到 `.reading/backup/`。
 *
 * 前提：根已经是主题即文件夹布局（老布局迁新布局时要拿 CLAUDE.md 和老版规范逐字比对）。
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { CLAUDE_MD_REL, upgradeClaudeMd } from '../../wiki/claudeMd.js';
import type { ContentMigration } from './types.js';

/** 备份放的目录（隐藏目录：不进页面树、监听不报） */
export const CLAUDE_MD_BACKUP_DIR = '.reading/backup';

function stamp(now: Date): { day: string; file: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return { day, file: `${day}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${String(now.getMilliseconds()).padStart(3, '0')}` };
}

export const claudeMdMigration: ContentMigration = {
  version: 5,
  id: 'claude-md-sections',
  commitMessage: 'wiki: CLAUDE.md 分成 app 维护区与用户区', // i18n-exception: git 提交信息是数据不是界面
  ready: (ctx) => ctx.isLayoutV2(),
  async run(ctx) {
    const text = await ctx.readFile(CLAUDE_MD_REL);
    const now = new Date();
    const { day, file } = stamp(now);
    const next = upgradeClaudeMd(text, ctx.uiLanguage, day);
    if (!next) return;
    if (text !== null && text.trim() && (next.kind === 'split' || next.kind === 'edited')) {
      await mkdir(join(ctx.root, CLAUDE_MD_BACKUP_DIR), { recursive: true });
      await ctx.writeFile(`${CLAUDE_MD_BACKUP_DIR}/CLAUDE-${file}.md`, text);
    }
    await ctx.writeFile(CLAUDE_MD_REL, next.text);
  },
  watch: { matches: (rel) => rel === CLAUDE_MD_REL, onStart: true },
};
