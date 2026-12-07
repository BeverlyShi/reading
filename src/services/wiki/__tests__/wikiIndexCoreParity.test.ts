// @vitest-environment node
/**
 * 界面与知识库服务的索引口径一致（任务 9a）：同一份原生主题文档，界面用编辑器的 docToMarkdown 转正文、
 * 服务用 core 的轻量转写，算出来的链接、悬空链接、摘要、引用资料必须一样。
 */
import { describe, expect, it } from 'vitest';
import { buildWikiIndex as coreBuildWikiIndex } from '@reading/core/wikiIndex';
import { serializeModuleFence } from '@reading/core/wikiModuleFence';
import { serializePhotoFence } from '@reading/core/wikiPhotoFence';
import { buildWikiIndex, type WikiIndexPorts } from '../wikiIndex';
import { serializeNativeTopic } from '../nativeTopic';
import { migrateTopicMarkdown } from '../topicDocument';

function ports(files: Record<string, string>): WikiIndexPorts {
  const dirs = new Set<string>();
  for (const rel of Object.keys(files)) dirs.add(rel.split('/')[0]);
  return {
    listTree: async () => [
      ...[...dirs].map(d => ({ relPath: d, name: d, isDir: true })),
      ...Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
    ],
    readFile: async rel => files[rel],
  };
}

const MODULE = serializeModuleFence({ version: 1, title: '小测验', format: 'html', html: '<p>[[不是链接]]</p>', layout: 'block', width: 100 });
const PHOTOS = serializePhotoFence({ version: 1, album: 'album1', since: 0, photos: ['p1'], groups: null, keep: [], layout: 'block', width: 100 });

const BODIES: Record<string, string> = {
  plain: '研究 [[工作记忆]] 与 [[注意力|注意]]，还有 [[不存在]]。\n\n第二段 [[book:b1?pos=x]]',
  heading: '# 小标题\n\n- 列表 [[工作记忆]]\n- 第二项 [外链](https://example.com) [相对](工作记忆.md)\n\n> 引用 [[注意力]]',
  code: '```\n[[代码里的]]\n```\n\n行内 `[[也不算]]` 正文 [[注意力]] ^abc123',
  modules: `${MODULE}\n\n正文跟在模块后面 [[工作记忆]]\n\n${PHOTOS}`,
  photosFirst: `${PHOTOS}\n\n照片之后`,
  excerpt: ':::excerpt{src=工作记忆.md}\n原话\n:::\n\n**粗体** *斜体* 收尾 [[feed:item1]]',
  table: '| a | b |\n|---|---|\n| [[注意力]] | 2 |\n\n表格后',
  math: '公式 $E=mc^2$ 与 [[工作记忆]]\n\n$$\nx^2\n$$',
};

describe('原生主题文档：界面与服务算出的索引一致', () => {
  for (const [name, body] of Object.entries(BODIES)) {
    it(name, async () => {
      const topic = serializeNativeTopic(migrateTopicMarkdown(`---\nstatus: 部分回答\n---\n${body}\n`));
      const files = {
        '认知/主题.md': topic,
        '认知/工作记忆.md': '工作记忆。\n',
        '认知/注意力.md': '注意力。\n',
      };
      const ui = (await buildWikiIndex(ports(files))).byRel.get('认知/主题.md')!;
      const core = (await coreBuildWikiIndex(ports(files))).byRel.get('认知/主题.md')!;
      // 夹具确实有东西可比（防止两边都是空的也算过）
      expect(ui.linkNames.length + ui.summary.length).toBeGreaterThan(0);
      expect(core.outLinks).toEqual(ui.outLinks);
      expect(core.danglingLinks).toEqual(ui.danglingLinks);
      expect(core.linkNames).toEqual(ui.linkNames);
      expect(core.summary).toBe(ui.summary);
      expect(core.referenceBooks).toEqual(ui.referenceBooks);
      expect(core.status).toBe(ui.status);
    });
  }
});
