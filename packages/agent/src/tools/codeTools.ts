/**
 * codeTools.ts — 写文件与执行命令：write / edit / bash（Agent 系统重构第 1 批起 wiki 页面直接用它们写）。
 *
 *  - write / edit：能写 wiki 根目录（.git 除外）和工作区，相对路径按 wiki 根目录解析，底层操作再查一遍真实路径；
 *    wiki 里的页面、主题介绍、速递、组件页、CLAUDE.md 经 wikiWriter.ts 落盘（app 里 = 服务的 pages.write，带指纹防撞写）。
 *    落盘前在内存里跑和 edit_page 同一套检查（core 的 checkWikiFile）：问题不拦写入，附在结果里；
 *    速递写的是规范化后的全文（角标换成完整 ID、补页头），一次落盘。覆盖已有页面前必须 read 过（ReadVersions）。
 *    页面的新建 / 修改认出来放进 details.pageChanges，界面据此出页面卡片。
 *    后台会话没有 edit，write 只能新建文件（guard.ts 先拦一道，这里再拦一道）；
 *  - bash：只在对话里给，工作目录是 wiki 根目录（Pi 默认用会话目录，这里在 spawnHook 里再钉一次）；
 *    macOS 上包进沙箱（见 sandbox.ts），缓存目录指进工作区，免得 npm / pip 往家目录写被拦。
 *    跑完列一遍 wiki 目录，有变化就请服务对账（挪动改键、改反链、主题收尾），做了什么附在结果后面（topicAware、bashReconcile.ts）。
 *
 * 和 guard.ts 的拦截是两道关：拦截按模型给的参数判断，这里按真正要动的绝对路径判断。
 */

import { constants, existsSync } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import type {
  createBashToolDefinition as CreateBash,
  createEditToolDefinition as CreateEdit,
  createWriteToolDefinition as CreateWrite,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { WikiFileCheck } from '@reading/core/tools';

import { collapseCarriageReturns } from '../events.js';
import { expandToAbsolute, realPathLoose, writeTargetIssue } from '../extensions/guard.js';
import type { Lang } from '../prompt.js';
import { wrapInSandbox } from '../sandbox.js';
import { pageChangesOf, topicChange, type ToolOverride, type WenjiToolDetails } from './tools.js';
import { bashTopicNote, isNewTopic, topicFolders, topicWriteNote } from './topicNote.js';
import { changedPaths, reconcileBash, reconcileNote, snapshotTree } from './bashReconcile.js';
import {
  createWikiWriter,
  ReadVersions,
  textHash,
  unreadText,
  wikiPageRel,
  wikiServiceClient,
  type ServiceClient,
  type WikiWriter,
} from './wikiWriter.js';

export interface CodeToolFactories {
  createBashToolDefinition: typeof CreateBash;
  createWriteToolDefinition: typeof CreateWrite;
  createEditToolDefinition: typeof CreateEdit;
}

export interface CodeToolOptions {
  wikiRoot: string;
  /** 工作区：下载、中间文件；bash 的缓存目录也在这里。没有 = 不给 bash */
  workspace: string | null;
  /** 沙箱规则文件；null = 不套沙箱 */
  sandboxProfile: string | null;
  /** 后台会话：不给 edit，write 只能新建 */
  createOnly?: boolean;
  /** wiki 里一个 .md 落盘前的检查（agent.ts 接 core 的 checkWikiFile）；不给就不查 */
  checkWikiFile?: (rel: string, content: string, before: string | null) => Promise<WikiFileCheck>;
  /** 这个会话读过的版本（read 工具记、这里查）；不给 = 自己建一张（只认本组工具里 edit 读过、写过的） */
  versions?: ReadVersions;
  /** wiki 页面的落盘口；不给 = createWikiWriter（有服务端口走服务，否则直写） */
  writer?: WikiWriter;
  /** bash 之后对账用的服务端口；不给 = host 登记的（wikiServiceClient），null = 不对账（测试） */
  reconcileClient?: ServiceClient | null;
  /** 换掉一次调用的执行（评测台 dry 模式拦写入） */
  override?: ToolOverride;
  lang?: Lang;
}

/** GUI 启动的 app 拿到的 PATH 很短，补上 Homebrew 等常见位置，ffmpeg / python3 才找得到 */
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin'];

function assertWritable(absolutePath: string, opts: CodeToolOptions): void {
  const issue = writeTargetIssue(absolutePath, opts.wikiRoot, opts.workspace ?? undefined);
  if (issue) throw new Error(issue);
}

/** 命令的环境：缓存进工作区、PATH 补常见位置 */
export function commandEnv(env: NodeJS.ProcessEnv, workspace: string): NodeJS.ProcessEnv {
  const cache = join(workspace, '.cache');
  const path = (env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of EXTRA_PATH) if (!path.includes(dir)) path.push(dir);
  return {
    ...env,
    PATH: path.join(delimiter),
    XDG_CACHE_HOME: cache,
    npm_config_cache: join(cache, 'npm'),
    PIP_CACHE_DIR: join(cache, 'pip'),
    PUPPETEER_CACHE_DIR: join(cache, 'puppeteer'),
  };
}

/** 检查结果 → 附在工具结果后面的一段话 */
export function checkText(check: WikiFileCheck, lang: Lang = 'zh'): string {
  const lines: string[] = [];
  if (check.problems.length > 0) {
    lines.push(lang === 'en'
      ? 'The file was written, but the checks found problems. Fix them with edit (read the file first):'
      : '文件已经写进去了，但检查发现下面的问题，照着用 edit 改掉（先 read 一遍原文）：');
    for (const problem of check.problems) lines.push(`- ${problem}`);
  }
  if (check.rewrite) {
    lines.push(lang === 'en'
      ? 'Checks passed; the briefing was normalized (full item IDs in citations, frontmatter added). Open Feeds › Daily digest in the app to see it.'
      : '检查通过，已把速递规范化（角标换成完整条目 ID、补上页头）。在 app 的「订阅 › 每日速递」能看到。');
  }
  lines.push(...check.notes);
  return lines.join('\n');
}

/** 一次写入落盘前检查的结果：附在工具结果后面的话（按 rel 交给 wikiAware） */
type CheckNotes = Map<string, string>;

/**
 * write / edit 的外层：相对路径按 wiki 根目录展开；评测台 dry 模式整件拦下；写完 wiki 里的 .md 把落盘前检查的结果、
 * 主题变化附上，认出页面变化。
 */
function wikiAware(def: ToolDefinition, opts: CodeToolOptions, notes: CheckNotes): ToolDefinition {
  const inner = def.execute.bind(def);
  const name = def.name;
  return {
    ...def,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const p = params as Record<string, unknown>;
      const raw = typeof p.path === 'string' ? p.path : '';
      const absolute = raw ? expandToAbsolute(raw, opts.wikiRoot) : '';
      const next = (raw ? { ...p, path: absolute } : p) as typeof params;
      const dry = opts.override?.(name, p);
      if (dry) {
        const result = await dry;
        const details: WenjiToolDetails = { tool: name, result, pageChanges: [] };
        return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }], details };
      }
      const wiki = realPathLoose(opts.wikiRoot);
      const rel = absolute ? wikiPageRel(absolute, opts.wikiRoot) : null;
      if (!rel) return inner(toolCallId, next, signal, onUpdate, ctx);
      const existed = existsSync(absolute);
      // 写之前的主题文件夹：写完对一遍是不是新建了主题、和已有的重没重名（见 topicNote.ts）
      const topicsBefore = topicFolders(wiki);
      const topicExisted = existsSync(join(wiki, rel.split('/')[0]));

      notes.delete(rel);
      const result = await inner(toolCallId, next, signal, onUpdate, ctx);
      const checked = notes.get(rel) ?? '';
      notes.delete(rel);

      const extra = [checked, topicWriteNote({ rel, existed, topicExisted, topicsBefore, tool: name }, opts.lang)].filter(Boolean).join('\n');
      const pageChanges = pageChangesOf(name, p, { path: rel, created: !existed });
      if (isNewTopic(rel, topicExisted)) pageChanges.unshift(topicChange(rel.split('/')[0]));
      const content = extra ? [...result.content, { type: 'text' as const, text: extra }] : result.content;
      return { ...result, content, details: { ...((result.details ?? {}) as object), pageChanges } };
    },
  } as ToolDefinition;
}

/**
 * bash 的外层：命令前后各列一遍 wiki 目录，有变化就请服务对账（files.reconcile：认挪动、改反链、主题收尾、原文位置），
 * 做了什么附在结果后面（见 bashReconcile）。没有服务端口、目录太大、服务没响应时退回只对主题文件夹（topicNote.bashTopicNote）。
 * 命令报错时变化也可能已经发生（rm 成功、后面一步失败），对账与说明照样做、附在报错后面。
 */
function topicAware(def: ToolDefinition, opts: CodeToolOptions): ToolDefinition {
  const inner = def.execute.bind(def);
  return {
    ...def,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const wiki = realPathLoose(opts.wikiRoot);
      const topicsBefore = topicFolders(wiki);
      const client = opts.reconcileClient === undefined ? wikiServiceClient() : opts.reconcileClient;
      const treeBefore = client ? snapshotTree(wiki) : null;
      const note = async (): Promise<string> => {
        if (treeBefore) {
          const treeAfter = snapshotTree(wiki);
          if (treeAfter) {
            const paths = changedPaths(treeBefore, treeAfter);
            if (paths.length === 0) return '';
            const result = await reconcileBash(client, treeBefore, paths);
            if (result) return reconcileNote(result, topicsBefore, opts.lang);
          }
        }
        return bashTopicNote(topicsBefore, topicFolders(wiki), opts.lang);
      };
      let result: Awaited<ReturnType<typeof inner>>;
      try {
        result = await inner(toolCallId, params, signal, onUpdate, ctx);
      } catch (e) {
        const extra = await note();
        if (!extra) throw e;
        throw new Error(`${e instanceof Error ? e.message : String(e)}\n\n${extra}`);
      }
      const extra = await note();
      return extra ? { ...result, content: [...result.content, { type: 'text' as const, text: extra }] } : result;
    },
  } as ToolDefinition;
}

/** 命令结果里的进度条（\r 反复重写的那种）只留最后一次，免得几百次刷新全塞给模型 */
function collapseProgress(def: ToolDefinition): ToolDefinition {
  const inner = def.execute.bind(def);
  return {
    ...def,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await inner(toolCallId, params, signal, onUpdate, ctx);
      const content = result.content.map(c => (c.type === 'text' ? { ...c, text: collapseCarriageReturns(c.text) } : c));
      return { ...result, content };
    },
  } as ToolDefinition;
}

export function createCodeTools(pi: CodeToolFactories, opts: CodeToolOptions): ToolDefinition[] {
  const { wikiRoot, workspace, sandboxProfile } = opts;
  const lang = opts.lang ?? 'zh';
  const versions = opts.versions ?? new ReadVersions();
  const writer = opts.writer ?? createWikiWriter(wikiRoot, lang);
  const notes: CheckNotes = new Map();
  /** edit 这次读到的原文（绝对路径 → 全文）：它的指纹就是这次写的 baseHash */
  const editBase = new Map<string, string>();

  /** 落盘前检查 → 一次写进去；检查结果按 rel 交给 wikiAware */
  const writePage = async (absolute: string, rel: string, content: string, before: string | null, baseHash: string | null) => {
    let final = content;
    let note = '';
    if (opts.checkWikiFile) {
      try {
        const check = await opts.checkWikiFile(rel, content, before);
        if (check.rewrite) final = check.rewrite;
        note = checkText(check, lang);
      } catch (e) {
        note = `${lang === 'en' ? 'Pre-write check failed to run' : '写前检查没跑成'}：${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const hash = await writer.writePage({ absolute, rel, content: final, baseHash });
    versions.noteHash(rel, hash);
    notes.set(rel, note);
  };

  const write = pi.createWriteToolDefinition(wikiRoot, {
    operations: {
      writeFile: async (p, content) => {
        assertWritable(p, opts);
        const existed = existsSync(p);
        if (opts.createOnly && existed) throw new Error(`后台任务只能新建文件，${p} 已经存在。`);
        const rel = wikiPageRel(p, wikiRoot);
        if (!rel) {
          await writeFile(p, content, 'utf8');
          return;
        }
        if (!existed) return writePage(p, rel, content, null, null);
        // 覆盖已有页面：必须读过，带读到的那一版的指纹
        const base = versions.get(rel);
        if (!base) throw new Error(unreadText(rel, lang));
        const before = await readFile(p, 'utf8').catch(() => null);
        return writePage(p, rel, content, before, base);
      },
      mkdir: async dir => {
        assertWritable(dir, opts);
        await mkdir(dir, { recursive: true });
      },
    },
  });
  const tools: ToolDefinition[] = [wikiAware(write as ToolDefinition, opts, notes)];
  if (!opts.createOnly) {
    const edit = pi.createEditToolDefinition(wikiRoot, {
      operations: {
        readFile: async p => {
          assertWritable(p, opts);
          const buf = await readFile(p);
          const rel = wikiPageRel(p, wikiRoot);
          if (rel) {
            const text = buf.toString('utf8');
            editBase.set(realPathLoose(p), text);
            versions.note(rel, text);
          }
          return buf;
        },
        writeFile: async (p, content) => {
          assertWritable(p, opts);
          const rel = wikiPageRel(p, wikiRoot);
          if (!rel) {
            await writeFile(p, content, 'utf8');
            return;
          }
          const key = realPathLoose(p);
          const before = editBase.get(key);
          editBase.delete(key);
          if (before === undefined) throw new Error(unreadText(rel, lang));
          return writePage(p, rel, content, before, textHash(before));
        },
        access: async p => {
          assertWritable(p, opts);
          await access(p, constants.R_OK | constants.W_OK);
        },
      },
    });
    tools.push(wikiAware(edit as ToolDefinition, opts, notes));
  }
  if (workspace) {
    const bash = pi.createBashToolDefinition(wikiRoot, {
      spawnHook: ctx => ({
        cwd: wikiRoot,
        env: commandEnv(ctx.env, workspace),
        command: sandboxProfile ? wrapInSandbox(ctx.command, sandboxProfile) : ctx.command,
      }),
    });
    tools.unshift(topicAware(collapseProgress(bash as ToolDefinition), opts));
  }
  return tools;
}
