/**
 * cli.ts — 命令行里和助手对话（`pnpm agent`），A1 验收与日常调试用。
 *
 *   pnpm agent "最近订阅有什么新东西"     问一句就退出
 *   pnpm agent                            连续对话，空行或 Ctrl+D 退出
 *   --pro            用 V4 Pro（默认 V4.1 Flash）
 *   --continue       接着最近一次会话
 *   --memory         不落盘
 *   --background     按后台任务的规矩跑（只能新建）
 *   --lang en        英文
 *
 * 回复正文走 stdout；工具调用、页面卡片、整理与用量走 stderr，方便只把回复重定向出去。
 */

import { createInterface } from 'node:readline/promises';

import { createWenjiAgent, type SessionChoice } from './agent.js';
import type { SessionMode } from './guard.js';
import { MODEL_LABELS, type WenjiModelId } from './models.js';
import type { WenjiToolDetails } from './tools.js';

const dim = (s: string) => (process.stderr.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
const note = (s: string) => process.stderr.write(`${s}\n`);

function parseArgs(argv: string[]) {
  const flags = new Set(argv.filter(a => a.startsWith('--')));
  const langAt = argv.indexOf('--lang');
  const lang = langAt >= 0 && argv[langAt + 1] === 'en' ? 'en' as const : undefined;
  const words = argv.filter((a, i) => !a.startsWith('--') && !(langAt >= 0 && i === langAt + 1));
  const model: WenjiModelId = flags.has('--pro') ? 'deepseek-v4-pro' : 'deepseek-flash';
  const session: SessionChoice = flags.has('--memory') ? 'memory' : flags.has('--continue') ? 'continue' : 'new';
  const mode: SessionMode = flags.has('--background') ? 'background' : 'chat';
  return { question: words.join(' ').trim(), model, session, mode, lang };
}

function brief(args: unknown): string {
  const text = JSON.stringify(args ?? {});
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

const ACTION_LABEL = { create: '新建了', edit: '修改了', delete: '删除了' } as const;

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const agent = await createWenjiAgent({ model: opts.model, session: opts.session, mode: opts.mode, lang: opts.lang });
  const { session } = agent;
  note(dim(`深读助手 · ${MODEL_LABELS[agent.model]} · wiki: ${agent.wikiRoot}`));
  note(dim(`工具：${agent.tools.join(' / ')}${opts.mode === 'background' ? ' · 后台模式' : ''}`));
  if (session.sessionFile) note(dim(`会话：${session.sessionFile}`));

  let midLine = false;
  session.subscribe(e => {
    switch (e.type) {
      case 'message_update': {
        const a = e.assistantMessageEvent;
        if (a.type === 'text_delta') {
          process.stdout.write(a.delta);
          midLine = !a.delta.endsWith('\n');
        }
        break;
      }
      case 'tool_execution_start':
        if (midLine) process.stdout.write('\n');
        midLine = false;
        note(dim(`· ${e.toolName} ${brief(e.args)}`));
        break;
      case 'tool_execution_end': {
        const result = e.result as { content?: Array<{ type: string; text?: string }>; details?: unknown } | undefined;
        if (e.isError) {
          const text = result?.content?.find(c => c.type === 'text')?.text ?? '';
          note(dim(`  ✗ ${text.slice(0, 300)}`));
          break;
        }
        const details = result?.details as Partial<WenjiToolDetails> | undefined;
        for (const page of details?.pageChanges ?? []) {
          if (page.action === 'delete') continue; // 删除不出卡
          note(`▸ 页面卡片：${ACTION_LABEL[page.action]}「${page.title}」${page.kind ? ` · ${page.kind}` : ''} → ${page.path}${page.anchor ? `（定位：${page.anchor}）` : ''}`);
        }
        break;
      }
      case 'compaction_start':
        note(dim('正在整理较早内容…'));
        break;
      case 'compaction_end':
        note(dim(e.aborted || e.errorMessage ? `整理没成功：${e.errorMessage ?? '已取消'}` : '—— 较早内容已整理 ——'));
        break;
      case 'auto_retry_start':
        note(dim(`正在重试（${e.attempt}/${e.maxAttempts}）：${e.errorMessage}`));
        break;
      default:
        break;
    }
  });

  const ask = async (text: string) => {
    await session.prompt(text);
    if (midLine) process.stdout.write('\n');
    midLine = false;
    const stats = session.getSessionStats();
    note(dim(`（累计 ${stats.tokens.total} tokens · $${stats.cost.toFixed(4)}）`));
  };

  try {
    if (opts.question) {
      await ask(opts.question);
      return;
    }
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      for (;;) {
        const line = (await rl.question('\n你：').catch(() => '')).trim();
        if (!line) break;
        await ask(line);
      }
    } finally {
      rl.close();
    }
  } finally {
    agent.dispose();
  }
}

main().catch(e => {
  note(`出错了：${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
