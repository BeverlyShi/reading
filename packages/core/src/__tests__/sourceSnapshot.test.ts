/** 原文快照的判定（R2：AI 写它由服务拒绝） */
import { describe, expect, it } from 'vitest';

import { isSourceSnapshotText } from '../wikiWrite/messages.js';

describe('isSourceSnapshotText', () => {
  it('新布局页头 type: source 的才算；老布局 sources/ 下的内容总结、摘录、总结不算', () => {
    expect(isSourceSnapshotText('AI/文章.md', '---\ntype: source\nbook_id: b1\n---\n正文')).toBe(true);
    expect(isSourceSnapshotText('AI/文章.md', '---\nbook_id: b1\ntype: "source"\n---\n')).toBe(true);
    expect(isSourceSnapshotText('sources/文章.md', '---\ntype: source\n---\n')).toBe(false);
    expect(isSourceSnapshotText('AI/文章 摘录.md', '---\ntype: excerpt\n---\n')).toBe(false);
    expect(isSourceSnapshotText('AI/总结.md', '正文里写 type: source 不算\n')).toBe(false);
    expect(isSourceSnapshotText('AI/新.md', null)).toBe(false);
  });
});
