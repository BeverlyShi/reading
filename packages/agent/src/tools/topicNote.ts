/**
 * topicNote.ts — write 写完之后关于「主题」的提示：这次是不是新建了主题、和已有主题重没重名、有没有覆盖已有页面。
 *
 * 模型以前为了不撞名，会先四处 ls、用 bash 翻文件夹（每条 bash 都要用户点允许，一等就是几分钟）。
 * 改成写完由工具对一遍：新建主题时拿名字和已有主题比，相近的点出来，模型自己决定挪不挪；
 * 系统提示词里就可以让它不必先查重名。
 */

import { readdirSync } from 'node:fs';

import type { Lang } from '../prompt.js';

/** wiki 根下不算主题的文件夹 */
const NOT_TOPICS = new Set(['待整理', 'digests', 'assets']);

/** wiki 根下现有的主题文件夹名（隐藏目录、待整理、速递、图片目录除外）；读不了返回空 */
export function topicFolders(wikiRoot: string): string[] {
  try {
    return readdirSync(wikiRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !NOT_TOPICS.has(entry.name))
      .map(entry => entry.name);
  } catch {
    return [];
  }
}

/** 比名字用：去掉空白和标点、转小写 */
function nameKey(name: string): string {
  return name.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 和 name 相近的已有主题：去掉空白标点后相同，或一个包含另一个（至少两个字） */
export function similarTopics(name: string, existing: readonly string[]): string[] {
  const key = nameKey(name);
  if (!key) return [];
  return existing.filter(other => {
    if (other === name) return false;
    const otherKey = nameKey(other);
    if (!otherKey) return false;
    if (otherKey === key) return true;
    const [short, long] = otherKey.length < key.length ? [otherKey, key] : [key, otherKey];
    return Array.from(short).length >= 2 && long.includes(short);
  });
}

export interface TopicWriteFacts {
  /** 写入的 wiki 相对路径 */
  rel: string;
  /** 写之前这个文件就在 */
  existed: boolean;
  /** 写之前 rel 第一段那个文件夹就在 */
  topicExisted: boolean;
  /** 写之前就有的主题文件夹（不含这次新建的） */
  topicsBefore: readonly string[];
  /** write（整篇写）还是 edit */
  tool: string;
}

/** 这次写入是不是新建了一个主题：写进 wiki 根下一个原来没有的文件夹（隐藏目录、待整理这类除外） */
export function isNewTopic(rel: string, topicExisted: boolean): boolean {
  const segs = rel.split('/');
  return segs.length >= 2 && !topicExisted && !NOT_TOPICS.has(segs[0]) && !segs[0].startsWith('.');
}

/** 附在 write / edit 结果后面的提示；没什么要说的返回空串 */
export function topicWriteNote(facts: TopicWriteFacts, lang: Lang = 'zh'): string {
  const en = lang === 'en';
  const segs = facts.rel.split('/');
  const lines: string[] = [];
  if (isNewTopic(facts.rel, facts.topicExisted)) {
    const topic = segs[0];
    const near = similarTopics(topic, facts.topicsBefore);
    if (near.length > 0) {
      const list = near.map(name => (en ? `"${name}"` : `「${name}」`)).join(en ? ', ' : '、');
      lines.push(en
        ? `This created a new Topic "${topic}". Existing Topics with similar names: ${list}. If it is the same Topic, move this page there and delete the new folder; if not, carry on.`
        : `这次新建了主题「${topic}」。已有名字相近的主题：${list}。如果是同一个主题，把这一页挪过去、删掉新建的文件夹；不是就照常继续。`);
    } else {
      lines.push(en
        ? `This created a new Topic "${topic}"; no existing Topic has a similar name. The app adds its topic page and its line in 主题介绍.md on its own; next, read 主题介绍.md and fill in the intro after the colon.`
        : `这次新建了主题「${topic}」，没有名字相近的已有主题。主题页和「主题介绍.md」里那一行由 app 自动补；接着 read「主题介绍.md」，在冒号后补上简介。`);
    }
  }
  if (facts.tool === 'write' && facts.existed) {
    lines.push(en
      ? `Note: ${facts.rel} already existed, and this write replaced its whole content. If you didn't mean to rewrite it, tell the user.`
      : `注意：${facts.rel} 原来就在，这次 write 整篇覆盖了它。如果不是有意重写，告诉用户。`);
  }
  return lines.join('\n');
}

/**
 * bash 跑完之后关于主题的提示：命令前后对一遍 wiki 根下的主题文件夹，删了、改名了、新建了都说一句。
 * 这些收尾（主题介绍那一行、主题页、别处的链接）由 app 的目录监听在后台补，模型刚删完就去查会看到还没改，
 * 以前会自己再改一遍主题介绍（和 app 同时写一个文件）。没有变化返回空串。
 */
export function bashTopicNote(before: readonly string[], after: readonly string[], lang: Lang = 'zh'): string {
  const en = lang === 'en';
  const removed = before.filter(name => !after.includes(name));
  const added = after.filter(name => !before.includes(name));
  const quote = (names: readonly string[]) => names.map(name => (en ? `"${name}"` : `「${name}」`)).join(en ? ', ' : '、');
  if (removed.length === 1 && added.length === 1) {
    return en
      ? `Topic ${quote(removed)} was renamed to ${quote(added)}. The app updates 主题介绍.md and [[${removed[0]}]] links elsewhere in the background; don't edit them or check back.`
      : `主题${quote(removed)}改名成了${quote(added)}：主题介绍.md 和别处的 [[${removed[0]}]] 链接 app 会在后台自动改，不用手动改，也不用回头查。`;
  }
  const lines: string[] = [];
  if (removed.length > 0) {
    lines.push(en
      ? `Deleted Topic ${quote(removed)}. The app removes its line from 主题介绍.md in the background; don't edit it or check back.`
      : `删掉了主题${quote(removed)}：主题介绍.md 里对应的那一行 app 会在后台自动去掉，不用改，也不用回头查。`);
  }
  if (added.length > 0) {
    lines.push(en
      ? `Created Topic ${quote(added)}. The app adds its topic page and its line in 主题介绍.md in the background; don't write them yourself.`
      : `新建了主题${quote(added)}：主题页和主题介绍.md 里那一行 app 会在后台自动补，不用自己写。`);
    for (const name of added) {
      const near = similarTopics(name, before);
      if (near.length > 0) {
        lines.push(en
          ? `Existing Topics with names similar to "${name}": ${quote(near)}. If it is the same Topic, move the files there and delete the new folder.`
          : `已有和「${name}」名字相近的主题：${quote(near)}。如果是同一个主题，把文件挪过去、删掉新建的文件夹。`);
      }
    }
  }
  return lines.join('\n');
}
