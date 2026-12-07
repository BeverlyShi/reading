/**
 * CLAUDE.md 分区（R2）：新格式、历史模板整份换新、改过的老文件按节拆、规范更新只换维护区、维护区被改过挪进用户区、用户区读取。
 */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { wikiRules } from '../../rules/index.js';
import { claudeMdUserArea, freshClaudeMd, managedBlock, managedBody, upgradeClaudeMd } from '../claudeMd.js';
import { SEED_CLAUDE, SEED_CLAUDE_EN, SEED_CLAUDE_LEGACY } from '../seed.js';

const DAY = '2026-12-08';

describe('CLAUDE.md 分区', () => {
  it('新格式：维护区是规范全文，用户区只有空的「记住的事」；已是最新不改', () => {
    const text = freshClaudeMd('zh');
    expect(text).toContain(wikiRules('zh'));
    expect(claudeMdUserArea(text)).toBe('## 记住的事');
    expect(upgradeClaudeMd(text, 'zh', DAY)).toBeNull();
    expect(claudeMdUserArea(freshClaudeMd('en'))).toBe('## Things to remember');
    expect(claudeMdUserArea(SEED_CLAUDE)).toBeNull();
  });

  it('没有文件：新建', () => {
    expect(upgradeClaudeMd(null, 'en', DAY)).toEqual({ text: freshClaudeMd('en'), kind: 'fresh' });
  });

  it('逐字等于历史模板：整份换新，语言跟着模板', () => {
    expect(upgradeClaudeMd(SEED_CLAUDE, 'en', DAY)).toEqual({ text: freshClaudeMd('zh'), kind: 'template' });
    expect(upgradeClaudeMd(SEED_CLAUDE_EN, 'zh', DAY)).toEqual({ text: freshClaudeMd('en'), kind: 'template' });
    expect(upgradeClaudeMd(SEED_CLAUDE_LEGACY, 'zh', DAY)?.kind).toBe('template');
  });

  it('改过的老文件：认识的节换新，不认识的节与「记住的事」原样进用户区，改过的开头说明留下', () => {
    const edited = SEED_CLAUDE
      .replace('本目录是「问题导向知识库」。', '本目录是我的读书笔记库。')
      .replace('## 铁律\n', '## 铁律\n\n- 我自己加的一条铁律\n')
      + '\n## 我的习惯\n\n- 总结先写结论\n\n## 记住的事\n\n- 英文资料总结用中文写\n';
    const out = upgradeClaudeMd(edited, 'zh', DAY)!;
    expect(out.kind).toBe('split');
    const user = claudeMdUserArea(out.text)!;
    expect(user).toContain('本目录是我的读书笔记库。');
    expect(user).not.toContain('# Wiki 维护规范（schema 层）');
    expect(user).toContain('## 我的习惯\n\n- 总结先写结论');
    expect(user).toContain('## 记住的事\n\n- 英文资料总结用中文写');
    expect(user).not.toContain('## 铁律');
    expect(user).not.toContain('## 链接（关系图的数据契约）');
    expect(out.text.startsWith(managedBlock('zh'))).toBe(true);
    // 再跑一遍不变
    expect(upgradeClaudeMd(out.text, 'zh', DAY)).toBeNull();
  });

  it('代码块里的 ## 不切节', () => {
    const text = '## 我的模板\n\n```\n## 不是标题\n```\n';
    expect(claudeMdUserArea(upgradeClaudeMd(text, 'zh', DAY)!.text)).toBe(text.trim());
  });

  it('规范更新：只换维护区，用户区一字不动', () => {
    const stale = freshClaudeMd('zh').replace(/v=[0-9a-f]{12}/, 'v=000000000000').replace(managedBody('zh'), '# 旧规范');
    // 指纹按旧正文重算，模拟上个版本 app 写的
    const old = stale.replace('v=000000000000', `v=${createHash('sha256').update('# 旧规范', 'utf8').digest('hex').slice(0, 12)}`)
      + '\n- 我的规矩\n';
    const out = upgradeClaudeMd(old, 'zh', DAY)!;
    expect(out.kind).toBe('refresh');
    expect(out.text.startsWith(managedBlock('zh'))).toBe(true);
    expect(claudeMdUserArea(out.text)).toBe('## 记住的事\n\n- 我的规矩');
  });

  it('维护区被改过：改过的那份降级标题挪进用户区（注明日期），再换新', () => {
    const tampered = freshClaudeMd('zh').replace('## 写入的分寸', '## 写入的分寸\n- 我插的一条');
    const out = upgradeClaudeMd(tampered, 'zh', DAY)!;
    expect(out.kind).toBe('edited');
    const user = claudeMdUserArea(out.text)!;
    expect(user.startsWith(`## 维护区里改过的内容（${DAY} 挪出，以上方维护区为准）`)).toBe(true);
    expect(user).toContain('#### 写入的分寸\n- 我插的一条');
    expect(user).toContain('### Wiki 维护规范');
    expect(user.endsWith('## 记住的事')).toBe(true);
    expect(upgradeClaudeMd(out.text, 'zh', DAY)).toBeNull();
  });

  it('标记被弄丢了（编辑器存掉了注释）：维护区的节认得，不会复制一份进用户区', () => {
    const lost = freshClaudeMd('zh').replace(/^<!-- reading:rules:.*-->\n/gm, '') + '\n- 我的规矩\n';
    const out = upgradeClaudeMd(lost, 'zh', DAY)!;
    expect(out.kind).toBe('split');
    expect(claudeMdUserArea(out.text)).toBe('## 记住的事\n\n- 我的规矩');
  });
});
