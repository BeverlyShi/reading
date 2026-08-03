#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';

function readArg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv.includes('--help')) {
  console.log(`用法：
  pnpm eval:investment
  pnpm eval:investment -- --only Q08
  pnpm eval:investment -- --agent v2 --skip-judge

选项：
  --only Q01..Q15/B01..  只运行指定题号（字母前缀+两位以上数字，逗号分隔多个）
  --agent v2         选择 Agent adapter（BEV-379：legacy/V1 已退役）
  --skip-judge       只运行回答链路，不调用判官`);
  process.exit(0);
}

const only = readArg('--only')?.toUpperCase();
const agent = readArg('--agent') ?? 'v2';
const skipJudge = process.argv.includes('--skip-judge');

// 支持逗号分隔多题号：--only Q08,Q11,Q14,Q15
// A4：题号格式不再局限内置集的 Q01–Q15——busybrain 等题集用 B01 起的题号，
// 放宽为「字母前缀 + 两位以上数字」的通用格式，两套题号都能过。
if (only && !only.split(',').every(id => /^[A-Z]\d{2,}$/.test(id.trim()))) {
  console.error(`[Investment Coverage] 无效题号：${only}`);
  process.exit(1);
}
if (!['v2'].includes(agent)) { // BEV-379：V1（legacy）已退役
  console.error(`[Investment Coverage] 无效 Agent：${agent}`);
  process.exit(1);
}

let codeVersion = 'unknown';
try {
  codeVersion = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }).trim();
} catch {
  // 非 Git 环境保留 unknown。
}

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const child = spawn(command, ['tauri', 'dev'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    VITE_INVESTMENT_COVERAGE_EVALS: '1',
    VITE_EVAL_ONLY: only ?? '',
    VITE_EVAL_AGENT: agent,
    VITE_EVAL_SKIP_JUDGE: skipJudge ? '1' : '0',
    VITE_EVAL_CODE_VERSION: codeVersion,
  },
  stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('error', error => {
  console.error(`[Investment Coverage] 无法启动 Tauri dev：${error.message}`);
  process.exitCode = 1;
});

child.on('exit', code => {
  process.exitCode = code ?? 1;
});
