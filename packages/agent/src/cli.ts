/**
 * cli.ts — 命令行里和助手对话（`pnpm agent`），验收与日常调试用。界面事件照 events.ts 打印，
 * 确认和提问在命令行里答，和将来面板走的是同一套。
 *
 *   pnpm agent "最近订阅有什么新东西"     问一句就退出
 *   pnpm agent                            连续对话，空行或 Ctrl+D 退出
 *   --pro            用 V4 Pro（默认 V4.1 Flash）
 *   --continue       接着最近一次会话
 *   --memory         不落盘
 *   --background     按后台任务的规矩跑（只能新建，不能提问）
 *   --bash           打开「执行命令」（每条都会问你）
 *   --list           列出会话
 *   --lang en        英文
 *
 * 回复正文走 stdout；工具调用、页面卡片、整理与用量走 stderr，方便只把回复重定向出去。
 */

import { createInterface } from 'node:readline/promises';

import { createWenjiAgent, type SessionChoice } from './agent.js';
import type { AskAnswer } from './tools/askUser.js';
import type { SessionMode } from './extensions/guard.js';
import { MODEL_LABELS, type WenjiModelId } from './models.js';
import { listSessions } from './sessions.js';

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
  return { question: words.join(' ').trim(), model, session, mode, lang, bash: flags.has('--bash'), list: flags.has('--list') };
}

function brief(args: unknown): string {
  const text = JSON.stringify(args ?? {});
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

const ACTION_LABEL = { create: '新建了', edit: '修改了', delete: '删除了' } as const;

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.list) {
    for (const s of await listSessions()) {
      note(`${s.modified.toLocaleString()}  ${s.title}  (${s.messageCount} 条) ${dim(s.path)}`);
    }
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const agent = await createWenjiAgent({
    model: opts.model, session: opts.session, mode: opts.mode, lang: opts.lang, allowBash: opts.bash,
  });
  note(dim(`深读助手 · ${MODEL_LABELS[agent.model]} · wiki: ${agent.wikiRoot}`));
  note(dim(`工具：${agent.tools.join(' / ')}${opts.mode === 'background' ? ' · 后台模式' : ''}`));
  if (agent.session.sessionFile) note(dim(`会话：${agent.session.sessionFile}`));

  let midLine = false;
  const breakLine = () => {
    if (midLine) process.stdout.write('\n');
    midLine = false;
  };
  agent.subscribe(e => {
    switch (e.type) {
      case 'text':
        process.stdout.write(e.delta);
        midLine = !e.delta.endsWith('\n');
        break;
      case 'tool_start':
        breakLine();
        note(dim(`· ${e.tool} ${brief(e.args)}`));
        break;
      case 'tool_end':
        if (!e.ok) note(dim(`  ✗ ${(e.error ?? '').slice(0, 300)}`));
        break;
      case 'page_change': {
        const p = e.change;
        note(`▸ 页面卡片：${ACTION_LABEL[p.action]}「${p.title}」${p.kind ? ` · ${p.kind}` : ''} → ${p.path}${p.anchor ? `（定位：${p.anchor}）` : ''}`);
        break;
      }
      case 'confirm_request':
        breakLine();
        void rl.question(`${e.kind === 'app' ? `${e.text ?? e.command}？` : `要执行这条命令吗？\n  ${e.command}`}\n允许输入 y${e.allowAll ? '，本次对话都允许输入 a' : ''}：`).then(
          a => {
            const v = a.trim().toLowerCase();
            agent.answer(e.id, v === 'a' && e.allowAll ? 'session' : v === 'y');
          },
          () => agent.answer(e.id, false),
        );
        break;
      case 'question':
        breakLine();
        void (async () => {
          const answers: AskAnswer[] = [];
          for (const q of e.questions) {
            const opts = q.options?.length ? `\n${q.options.map((o, i) => `  ${i + 1}. ${o}`).join('\n')}\n` : '\n';
            const raw = (await rl.question(`${q.question}${opts}回答（选项填序号${q.multiple ? '，可多个用逗号分开' : ''}，空着跳过）：`)).trim();
            const pick = (s: string) => {
              const n = Number(s);
              return Number.isInteger(n) && q.options?.[n - 1] ? q.options[n - 1] : s;
            };
            answers.push(!raw ? null : q.multiple ? raw.split(/[,，]/).map(s => pick(s.trim())).filter(Boolean) : pick(raw));
          }
          agent.answer(e.id, answers);
        })().catch(() => agent.answer(e.id, null));
        break;
      case 'compaction_start':
        note(dim('正在整理较早内容…'));
        break;
      case 'compaction_end':
        note(dim(e.ok ? '—— 较早内容已整理 ——' : `整理没成功：${e.error ?? '已取消'}`));
        break;
      case 'retry':
        note(dim(`正在重试（${e.attempt}/${e.maxAttempts}）：${e.error}`));
        break;
      case 'error':
        breakLine();
        note(`出错了（${e.kind}）：${e.message}`);
        break;
      case 'done':
        breakLine();
        note(dim(`（${e.aborted ? '已停止 · ' : ''}累计 ${e.tokens} tokens · $${e.cost.toFixed(4)}）`));
        break;
      default:
        break;
    }
  });

  try {
    if (opts.question) {
      await agent.send(opts.question);
      return;
    }
    for (;;) {
      const line = (await rl.question('\n你：').catch(() => '')).trim();
      if (!line) break;
      await agent.send(line);
    }
  } finally {
    rl.close();
    agent.dispose();
  }
}

main().catch(e => {
  note(`出错了：${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
