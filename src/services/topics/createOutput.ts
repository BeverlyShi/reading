/**
 * createOutput — 主题工作区「新建产出」的落盘口径（主题书架合并 · 批 4）。
 *
 * 产出 = `输出/` 下的一篇 markdown，页头 `relations.parent` 写主题：产出挂在哪个主题，看的是这一条
 * 并上正文里链到主题的 `[[…]]`（见 outputTopicRels），正文本身开局是空的。
 * 文件名从「未命名产出」起，重名依次试「未命名产出 2」「未命名产出 3」……
 * 刷新文件树、索引与开标签留给调用方。
 */

import { markUserEdit } from '@/services/wiki/pageAttribution';
import { OUTPUT_DIR } from '@/services/wiki/wikiIndex';
import { createFile } from '@/services/wiki/wikiService';

export const UNTITLED_OUTPUT = '未命名产出';

/** 盘上已知路径之外，createFile 撞上重名时最多再往后试几个名字 */
const CREATE_RETRIES = 5;

/** 第一个没被占用的产出路径 */
export function nextOutputRel(taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const rel = `${OUTPUT_DIR}/${n === 1 ? UNTITLED_OUTPUT : `${UNTITLED_OUTPUT} ${n}`}.md`;
    if (!used.has(rel)) return rel;
  }
}

/**
 * relations 列表项里的一个值：页头解析器（parseYamlSubset）对 `- item` 只做去空白 + 去一层引号，
 * 所以多数标题原样写就能读回来；首尾有空白、自带外层引号、或带 `#`（改名回写会当行尾注释）的才包一层引号。
 */
function yamlListValue(value: string): string {
  const plain = value !== '' && value.trim() === value && !/^['"]/.test(value) && !/(^|[ \t])#/.test(value);
  if (plain) return value;
  const quote = value.includes('"') ? "'" : '"';
  return `${quote}${value}${quote}`;
}

/** 新产出的初始内容：页头 relations.parent 写主题，正文留空 */
export function outputFileContent(topicTitle: string): string {
  return `---\nrelations:\n  parent:\n    - ${yamlListValue(topicTitle)}\n---\n\n`;
}

/** 落一篇新产出，返回它的 rel。taken = 调用方已知占用的路径（索引 + 文件树） */
export async function createTopicOutput(root: string, topicTitle: string, taken: Iterable<string>): Promise<string> {
  const used = new Set(taken);
  const content = outputFileContent(topicTitle);
  let lastError: unknown;
  for (let attempt = 0; attempt <= CREATE_RETRIES; attempt++) {
    const rel = nextOutputRel(used);
    try {
      await createFile(root, rel, content);
    } catch (e) {
      // 索引与文件树之外还有同名文件（外部刚建的）：换下一个名字再试
      lastError = e;
      used.add(rel);
      continue;
    }
    await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
    return rel;
  }
  throw lastError instanceof Error ? lastError : new Error('新建产出失败，请重试');
}
