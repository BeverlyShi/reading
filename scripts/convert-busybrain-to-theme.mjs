#!/usr/bin/env node
/**
 * 一次性转换脚本：busybrain 检索层题集（scripts/rag-eval-busybrain.json）→ 覆盖集判官
 * 能吃的主题文件格式（{ name, topicName, questions[] }，见 A4 方案第三节）。
 *
 * 字段映射：
 *  - q → question（直接重命名）
 *  - sourceMode：busybrain 完全没有此字段，25 题全部映射为「单书」——语料是单本英文书，
 *    D5/D6 的跨章题不等于跨书
 *  - focusTitle / needsWeb / trapCheck：不给（原因见方案第三节表格）
 *  - dimension / expectedAnswer / anchors[] / id / trap：透传
 *  - B23（无答案题）在 gradingFocus 末尾补一句处理方案 5.2 的坑（citationValidity 白丢分）：
 *    "指出题目不在书中的同时，须引用书中确有的相关表述"
 *
 * 不改 rag-eval-busybrain.json 本身。
 *
 * 用法：
 *   node scripts/convert-busybrain-to-theme.mjs [--in <busybrain.json>] [--out <theme.json>]
 *   不传 --out 时打印到 stdout（便于先审查再落盘）。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

function readArg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const inPath = readArg('--in') ?? join(HERE, 'rag-eval-busybrain.json');
const outPath = readArg('--out');

// B23 无答案题：合格答案本就该带引用（expectedAnswer 明确要求"可转述书中确有的统计与常见
// 症状"），但 judge 对零引用角标的回答会白扣 citationValidity 5 分——不改判官逻辑，在
// gradingFocus 里显式补一句要求（方案 5.2）。
const NO_ANSWER_CITATION_HINT = '指出题目不在书中的同时，须引用书中确有的相关表述';

function convertQuestion(raw) {
  const { q, ...rest } = raw;
  const question = {
    ...rest,
    sourceMode: '单书',
    question: q,
  };
  if (question.id === 'B23') {
    question.gradingFocus = `${question.gradingFocus}；${NO_ANSWER_CITATION_HINT}`;
  }
  return question;
}

async function main() {
  const source = JSON.parse(await readFile(inPath, 'utf8'));
  if (!Array.isArray(source.questions) || source.questions.length === 0) {
    throw new Error(`${inPath} 缺少非空的 questions 数组`);
  }
  const topicName = source.topic;
  if (typeof topicName !== 'string' || !topicName.trim()) {
    throw new Error(`${inPath} 缺少字符串字段 topic`);
  }

  const theme = {
    // 方案 6.2：name 与 topicName 统一为「与」，文件名/slug 与 topicName 一致。
    name: topicName,
    topicName,
    questions: source.questions.map(convertQuestion),
  };

  const text = JSON.stringify(theme, null, 2);
  if (outPath) {
    await writeFile(outPath, text);
    console.log(`[convert-busybrain-to-theme] 写入 ${outPath}（${theme.questions.length} 题）`);
  } else {
    console.log(text);
  }
}

main().catch(error => {
  console.error(`[convert-busybrain-to-theme] 失败：${error.message}`);
  process.exitCode = 1;
});
