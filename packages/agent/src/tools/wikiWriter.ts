/**
 * wikiWriter.ts — 助手写 wiki 的唯一落盘口（架构 v2 · 助手写入经服务 W1）。
 *
 * write / edit 改 wiki 里的页面、主题介绍、速递、组件页、根目录 CLAUDE.md（core 的 wikiFileKind 认得的 .md）时，
 * 桌面 app 里经助手自己的服务端口（origin = agent，见 host.connectModelService）调 pages.write：
 * 服务排队、比对指纹（撞写防护）、原子落盘、记意图日志、记成 AI 编辑、按发起方发变更批次，和外部 Claude 走同一条写入路径。
 * 命令行、评测台、测试没有服务端口，照旧直接写盘。工作区文件、wiki 里的其他文件（图片、json…）一直直写。
 *
 * 指纹（sha256 hex，同服务 hashText）：
 *  - 「读过的版本」表 ReadVersions：read 读 wiki 文件、edit 读原文、写成功后各记一笔（rel → 指纹）。
 *  - write 覆盖已有页面：用表里的指纹；表里没有 = 没读过，拒绝（不能凭记忆整页重写，冲掉用户刚改的）。
 *  - edit：用 edit 自己这次读到的版本（精确替换本身已保证改的是当前内容，指纹守住读与写之间）。
 *  - write 新建：不带指纹（落盘前再确认一遍不存在）。
 * 指纹对不上 = 读过之后这页又被改了（用户在编辑器里、bash、外部 Claude），服务回 conflict，告诉模型重读再改。
 *
 * 服务暂时连不上（重启约 0.6 秒）：等 1 秒重试一次；仍不行就报错给模型，不退回直写——退回直写等于绕过实例锁。
 * 断线时那次写可能已经落盘：盘上已经是要写的内容就当写成了。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { relative } from 'node:path';

import type { ApiClient } from '@reading/core/api';
import { wikiFileKind } from '@reading/core/tools';

import { isInside, realPathLoose } from '../extensions/guard.js';
import type { Lang } from '../prompt.js';

/** 与服务的 hashText / contentHash 同口径：utf-8 文本的 sha256 hex */
export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 绝对路径 → 走服务写的 wiki 文件的 rel（相对 wiki 根、/ 分隔）；不在 wiki 里、或不是页面 / 主题介绍 / 速递 / 组件页 / CLAUDE.md 的返回 null
 */
export function wikiPageRel(absolute: string, wikiRoot: string): string | null {
  const wiki = realPathLoose(wikiRoot);
  const target = realPathLoose(absolute);
  if (!isInside(target, wiki)) return null;
  const rel = relative(wiki, target).split('\\').join('/');
  return rel && wikiFileKind(rel) ? rel : null;
}

/** 这一个会话读过 / 写过的 wiki 文件版本：rel（相对 wiki 根）→ 指纹 */
export class ReadVersions {
  private readonly map = new Map<string, string>();

  note(rel: string, content: string): void {
    this.map.set(rel, textHash(content));
  }

  noteHash(rel: string, hash: string): void {
    this.map.set(rel, hash);
  }

  get(rel: string): string | undefined {
    return this.map.get(rel);
  }

  forget(rel: string): void {
    this.map.delete(rel);
  }
}

export type ServiceClient = Pick<ApiClient, 'call'>;

let serviceClient: ServiceClient | null = null;

/** host 接上服务端口后登记；null = 撤掉（测试）。没登记 = 命令行 / 评测台，直写 */
export function setWikiWriteClient(next: ServiceClient | null): void {
  serviceClient = next;
}

/** host 登记的服务端口（没有 = 命令行 / 评测台） */
export function wikiServiceClient(): ServiceClient | null {
  return serviceClient;
}

/** 写一页的方式：服务（origin agent）或直写 */
export interface WikiPageWrite {
  /** wiki 根下的绝对路径 */
  absolute: string;
  /** 相对 wiki 根（/ 分隔） */
  rel: string;
  content: string;
  /** 写之前读到的指纹；null = 新建（要求此前不存在） */
  baseHash: string | null;
}

export interface WikiWriter {
  /** 写一页，返回写后的指纹；撞写、服务不可用时抛错（文字给模型看） */
  writePage(w: WikiPageWrite): Promise<string>;
  /** 这次写走的是不是服务（测试、诊断用） */
  readonly viaService: boolean;
}

const RETRY_MS = 1000;

function codeOf(e: unknown): string | undefined {
  return e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : undefined;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function conflictText(rel: string, created: boolean, lang: Lang): string {
  if (created) {
    return lang === 'en'
      ? `${rel} already exists (it was created after you checked). read it first, then use edit to change only what needs changing.`
      : `${rel} 已经有了（刚被别处建出来）。先 read 它，再用 edit 只改需要改的地方。`;
  }
  return lang === 'en'
    ? `${rel} changed after you last read it (the user or another tool edited it). Nothing was written. read it again, then use edit to change only what needs changing.`
    : `${rel} 在你读过之后又被改过（用户或别的工具改的），这次没有写进去。重新 read 一遍，再用 edit 只改需要改的地方。`;
}

export function unreadText(rel: string, lang: Lang): string {
  return lang === 'en'
    ? `${rel} already exists and you haven't read it in this conversation. read it first; to change part of it use edit instead of rewriting the whole page.`
    : `${rel} 已经存在，这次对话里你还没 read 过它。覆盖已有页面前先 read；只改一部分就用 edit，不要整页重写。`;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * client 不给 = 每次写时看 host 登记的服务端口（setWikiWriteClient）；给 null = 一律直写（测试）
 */
export function createWikiWriter(wikiRoot: string, lang: Lang = 'zh', client?: ServiceClient | null): WikiWriter {
  const current = () => (client === undefined ? serviceClient : client);
  const root = realPathLoose(wikiRoot);

  const direct = async ({ absolute, rel, content, baseHash }: WikiPageWrite): Promise<string> => {
    // 直写也守同样的指纹规矩：读过之后被改了就不写
    const disk = await readFile(absolute, 'utf8').catch(() => null);
    if (baseHash === null ? disk !== null : disk === null || textHash(disk) !== baseHash) {
      throw new Error(conflictText(rel, baseHash === null, lang));
    }
    await writeFile(absolute, content, 'utf8');
    return textHash(content);
  };

  const once = async (c: ServiceClient, { absolute, rel, content, baseHash }: WikiPageWrite): Promise<string> => {
    const info = await c.call('system.info', {});
    if (!info.wikiRoot || realPathLoose(info.wikiRoot) !== root) {
      throw new Error(lang === 'en'
        ? 'The app’s wiki folder has changed since this conversation started. Nothing was written; ask the user to start a new conversation.'
        : 'app 的知识库目录在这次对话开始后换过了，这次没有写进去。请用户开一个新对话再试。');
    }
    // 新建：baseHash null 在服务那边是「明知覆盖」，所以落盘前这里再确认一遍不存在
    if (baseHash === null && existsSync(absolute)) throw Object.assign(new Error('exists'), { code: 'conflict' });
    const out = await c.call('pages.write', { rel, content, baseHash, commit: false });
    return out.hash;
  };

  const viaService = async (c: ServiceClient, w: WikiPageWrite): Promise<string> => {
    let attempt = 0;
    for (;;) {
      try {
        return await once(c, w);
      } catch (e) {
        const code = codeOf(e);
        if (code === 'conflict') {
          // 断线重连后重试撞上的「冲突」可能就是自己上一次已经写进去了
          if (attempt > 0) {
            const disk = await readFile(w.absolute, 'utf8').catch(() => null);
            if (disk === w.content) return textHash(disk);
          }
          throw new Error(conflictText(w.rel, w.baseHash === null, lang));
        }
        if (code === 'unavailable' && attempt === 0) {
          attempt += 1;
          await sleep(RETRY_MS);
          const disk = await readFile(w.absolute, 'utf8').catch(() => null);
          if (disk === w.content) return textHash(disk);
          continue;
        }
        if (code === 'unavailable') {
          throw new Error(lang === 'en'
            ? `The app’s knowledge service isn’t responding right now, so ${w.rel} was not written. Wait a moment and try again. (${messageOf(e)})`
            : `app 的知识库服务暂时没响应，${w.rel} 没有写进去。稍等一下再试。（${messageOf(e)}）`);
        }
        throw e;
      }
    }
  };

  return {
    get viaService() {
      return current() !== null;
    },
    writePage(w) {
      const c = current();
      return c ? viaService(c, w) : direct(w);
    },
  };
}
