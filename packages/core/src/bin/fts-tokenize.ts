#!/usr/bin/env node
/**
 * fts-tokenize —— 把产品侧 FTS 分词器暴露给评测（替代 Rust 的同名 bin，BEV-378 A1）。
 *
 * 逐行读 stdin，对每行调 `ftsTokenize`（与产品建索引/查询同一份实现），逐行写 stdout
 * ——行数与顺序都与输入一一对应。
 */
import { createInterface } from 'node:readline';
import { ftsTokenize } from '../fts/index.js';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  process.stdout.write(`${ftsTokenize(line)}\n`);
}
