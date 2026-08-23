/**
 * fts-tokenize bin 的逐行契约（移植自 src-tauri/tests/fts_tokenize_bin.rs）：
 * 逐行读 stdin、逐行写 stdout，行数与顺序一一对应，输出与 golden 完全一致。
 * 评测脚本靠这个 bin 保证查询词分词口径与产品建索引/检索一致。
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(here, '../fts-tokenize.ts');
const TSX = resolve(here, '../../../node_modules/.bin/tsx');

const INPUTS = [
  '人工智能的CUDA生态',
  'hello world',
  '人工智能 and CUDA 混排',
  '含标点，逗号、顿号；分号！',
  '20 ng/mL 的剂量',
  '《红楼梦》第五回',
];

const GOLDEN = [
  '人工 智能 人工智能 的 cuda 生态',
  'hello world',
  '人工 智能 人工智能 and cuda 混排',
  '含 标点 ， 逗号 、 顿号 ； 分 号 ！',
  '20 ng / ml 的 剂量',
  '《 红楼 红楼梦 》 第五 五回 第五回',
];

function run(lines: string[]): Promise<string> {
  return new Promise((res, rej) => {
    const child = spawn(TSX, [BIN], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', c => (out += c));
    child.on('error', rej);
    child.on('close', code => (code === 0 ? res(out) : rej(new Error(`退出码 ${code}`))));
    child.stdin.end(lines.map(l => `${l}\n`).join(''));
  });
}

describe('fts-tokenize bin', () => {
  it('输出与 golden 逐行一致', async () => {
    const got = (await run(INPUTS)).split('\n').filter(l => l.length > 0);
    expect(got).toEqual(GOLDEN);
  }, 30_000);
});
