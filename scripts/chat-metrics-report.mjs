#!/usr/bin/env node
/**
 * chat-metrics-report.mjs — BEV-326 S8 分轮报表脚本
 *
 * 用法：node scripts/chat-metrics-report.mjs <ndjson文件或目录>
 *
 * 输出首轮 vs 追问两列的四项指标：
 * - 校验失败率 = (partial+unsupported) / (supported+partial+unsupported)
 * - claim 删除率 = Σ deletedClaims / Σ totalClaims
 * - 账本复用率 = 直答放行且 validECount>0 的轮次 / 全部直答放行轮次
 * - 闸门打回率 = (直答拦截 + 退出闸门打回) / 总提问轮次
 */

import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

// ── 指标类型定义 ──

export class MetricsCollector {
  constructor() {
    this.metrics = {
      first: {
        verifyRecords: [],      // kind='verify' 的记录
        answerSummaries: [],    // kind='answer_summary' 的记录
        gateSignals: [],        // kind='gate' 的记录
        exitBounces: [],        // kind='exit_bounce' 的记录
        probeContexts: [],      // kind='context' 的记录（BEV-317 D1）
        totalTurns: 0,          // 该轮类型的总轮次（按 turn_start 计）
      },
      followup: {
        verifyRecords: [],
        answerSummaries: [],
        gateSignals: [],
        exitBounces: [],
        probeContexts: [],
        totalTurns: 0,
      },
    };
  }

  addRecord(record) {
    if (!record.turnType) return; // 跳过无 turnType 的旧记录

    const turnType = record.turnType;
    const bucket = this.metrics[turnType];
    if (!bucket) return;

    // 统计轮数（按 turn_start 计）
    if (record.kind === 'turn_start') {
      bucket.totalTurns++;
    }

    // 收集各类指标记录
    if (record.kind === 'verify') {
      bucket.verifyRecords.push(record);
    } else if (record.kind === 'answer_summary') {
      bucket.answerSummaries.push(record);
    } else if (record.kind === 'gate') {
      bucket.gateSignals.push(record);
    } else if (record.kind === 'exit_bounce') {
      bucket.exitBounces.push(record);
    } else if (record.kind === 'context') {
      bucket.probeContexts.push(record);
    }
  }

  computeMetrics() {
    const result = {};
    for (const [turnType, bucket] of Object.entries(this.metrics)) {
      result[turnType] = this._computeForBucket(bucket);
    }
    return result;
  }

  _computeForBucket(bucket) {
    // 1. 校验失败率
    let totalSupported = 0, totalPartial = 0, totalUnsupported = 0;
    for (const rec of bucket.verifyRecords) {
      totalSupported += rec.verifySupported || 0;
      totalPartial += rec.verifyPartial || 0;
      totalUnsupported += rec.verifyUnsupported || 0;
    }
    const totalVerify = totalSupported + totalPartial + totalUnsupported;
    const verifyFailureRate = totalVerify > 0
      ? (((totalPartial + totalUnsupported) / totalVerify) * 100).toFixed(1)
      : 'N/A';

    // 2. claim 删除率
    let totalClaims = 0, totalDeleted = 0;
    for (const rec of bucket.answerSummaries) {
      totalClaims += rec.answerTotalClaims || 0;
      totalDeleted += rec.answerDeletedClaims || 0;
    }
    const claimDeleteRate = totalClaims > 0
      ? (((totalDeleted / totalClaims) * 100).toFixed(1))
      : 'N/A';

    // 3. 账本复用率（直答放行且 validECount>0）
    let directAnswerReleasedCount = 0;
    let directAnswerWithReusedECount = 0;
    for (const rec of bucket.gateSignals) {
      if (rec.gateWhere === 'direct') {
        if (!rec.gateWouldIntercept) {
          // 放行（gateWouldIntercept=false 表示放行）
          directAnswerReleasedCount++;
          if ((rec.gateValidECount || 0) > 0) {
            directAnswerWithReusedECount++;
          }
        }
      }
    }
    const ledgerReuseRate = directAnswerReleasedCount > 0
      ? (((directAnswerWithReusedECount / directAnswerReleasedCount) * 100).toFixed(1))
      : 'N/A';

    // 4. 闸门打回率（直答拦截 + 退出闸门打回）
    let directAnswerIntercepted = 0;
    for (const rec of bucket.gateSignals) {
      if (rec.gateWhere === 'direct' && rec.gateWouldIntercept) {
        directAnswerIntercepted++;
      }
    }
    const exitBounceCount = bucket.exitBounces.length;
    const bounceRate = bucket.totalTurns > 0
      ? (((directAnswerIntercepted + exitBounceCount) / bucket.totalTurns) * 100).toFixed(1)
      : 'N/A';

    // 5. 探测轮上下文均值（BEV-317 D1）
    let totalCtxChars = 0, totalSystemChars = 0, totalHistoryChars = 0;
    const ctxCount = bucket.probeContexts.length;
    for (const rec of bucket.probeContexts) {
      totalCtxChars += rec.ctxTotalChars || 0;
      totalSystemChars += rec.ctxSystemChars || 0;
      totalHistoryChars += rec.ctxHistoryChars || 0;
    }
    const avgProbeCtxChars = ctxCount > 0 ? Math.round(totalCtxChars / ctxCount) : 'N/A';
    const avgProbeSystemChars = ctxCount > 0 ? Math.round(totalSystemChars / ctxCount) : 'N/A';
    const avgProbeHistoryChars = ctxCount > 0 ? Math.round(totalHistoryChars / ctxCount) : 'N/A';

    return {
      verifyFailureRate,
      claimDeleteRate,
      ledgerReuseRate,
      bounceRate,
      // 辅助信息
      verifyRecordCount: bucket.verifyRecords.length,
      answerSummaryCount: bucket.answerSummaries.length,
      gateSignalCount: bucket.gateSignals.length,
      exitBounceCount: bucket.exitBounces.length,
      probeContextCount: bucket.probeContexts.length,
      avgProbeCtxChars,
      avgProbeSystemChars,
      avgProbeHistoryChars,
      totalTurns: bucket.totalTurns,
    };
  }
}

// ── 文件读取与解析 ──

async function readNDJSON(filePath) {
  const records = [];
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (line.trim()) {
      try {
        records.push(JSON.parse(line));
      } catch (e) {
        console.warn(`[警告] 行解析失败，跳过: ${line.slice(0, 100)}`);
      }
    }
  }

  return records;
}

async function processFiles(pathArg) {
  const stat = fs.statSync(pathArg);
  let files = [];

  if (stat.isFile()) {
    files = [pathArg];
  } else if (stat.isDirectory()) {
    const allFiles = fs.readdirSync(pathArg);
    files = allFiles
      .filter(f => f.endsWith('.ndjson'))
      .map(f => path.join(pathArg, f));
  } else {
    console.error(`错误：${pathArg} 既非文件也非目录`);
    process.exit(1);
  }

  const collector = new MetricsCollector();

  for (const file of files) {
    console.log(`[读取] ${file}`);
    const records = await readNDJSON(file);
    for (const rec of records) {
      collector.addRecord(rec);
    }
  }

  return collector;
}

// ── 输出与决策 ──

function printReport(collector) {
  const metrics = collector.computeMetrics();

  console.log('\n' + '='.repeat(70));
  console.log('BEV-326 S8 首轮 vs 追问分轮报表');
  console.log('='.repeat(70) + '\n');

  console.log(
    '指标\t\t\t首轮（first）\t追问（followup）'
  );
  console.log('-'.repeat(70));

  const firstMetrics = metrics.first;
  const followupMetrics = metrics.followup;

  console.log(
    `校验失败率\t\t${firstMetrics.verifyFailureRate}%\t\t${followupMetrics.verifyFailureRate}%`
  );
  console.log(
    `claim 删除率\t\t${firstMetrics.claimDeleteRate}%\t\t${followupMetrics.claimDeleteRate}%`
  );
  console.log(
    `账本复用率\t\t${firstMetrics.ledgerReuseRate}%\t\t${followupMetrics.ledgerReuseRate}%`
  );
  console.log(
    `闸门打回率\t\t${firstMetrics.bounceRate}%\t\t${followupMetrics.bounceRate}%`
  );

  console.log('\n' + '-'.repeat(70));
  console.log('探测轮上下文均值（字符数）：');
  console.log(`首轮：总 ${firstMetrics.avgProbeCtxChars} 字（system ${firstMetrics.avgProbeSystemChars} / 历史 ${firstMetrics.avgProbeHistoryChars}）`);
  console.log(`追问：总 ${followupMetrics.avgProbeCtxChars} 字（system ${followupMetrics.avgProbeSystemChars} / 历史 ${followupMetrics.avgProbeHistoryChars}）`);

  console.log('\n' + '-'.repeat(70));
  console.log('样本量统计：');
  console.log(`首轮：${firstMetrics.totalTurns} 轮 | 校验 ${firstMetrics.verifyRecordCount} 条 | 作答汇总 ${firstMetrics.answerSummaryCount} 条 | 守门 ${firstMetrics.gateSignalCount} 条 | 退出打回 ${firstMetrics.exitBounceCount} 条 | 探测上下文 ${firstMetrics.probeContextCount} 条`);
  console.log(`追问：${followupMetrics.totalTurns} 轮 | 校验 ${followupMetrics.verifyRecordCount} 条 | 作答汇总 ${followupMetrics.answerSummaryCount} 条 | 守门 ${followupMetrics.gateSignalCount} 条 | 退出打回 ${followupMetrics.exitBounceCount} 条 | 探测上下文 ${followupMetrics.probeContextCount} 条`);

  console.log('\n' + '='.repeat(70));
  console.log('收紧规则决策参考：');
  console.log('-'.repeat(70));

  // 决策逻辑：追问失败率 > 首轮失败率 × 1.5 且样本 ≥10 → 提示「建议收紧」
  const firstFailureRate = parseFloat(firstMetrics.verifyFailureRate);
  const followupFailureRate = parseFloat(followupMetrics.verifyFailureRate);
  const minSample = 10;

  if (
    followupMetrics.verifyRecordCount >= minSample &&
    !isNaN(firstFailureRate) &&
    !isNaN(followupFailureRate) &&
    followupFailureRate > firstFailureRate * 1.5
  ) {
    console.log('⚠ 建议收紧规则');
    console.log(`  理由：追问校验失败率 ${followupFailureRate}% > 首轮 ${firstFailureRate}% × 1.5，样本 ${followupMetrics.verifyRecordCount} 条 ≥ 10`);
    console.log('  决策："新问题出现账本外实体时强制检索" 规则可考虑预加');
  } else {
    console.log('✓ 维持现状');
    console.log(`  追问校验失败率 ${followupFailureRate}% vs 首轮 ${firstFailureRate}% × 1.5 阈值，样本 ${followupMetrics.verifyRecordCount} 条`);
  }

  console.log('='.repeat(70) + '\n');
}

// ── 主入口 ──

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('使用: node scripts/chat-metrics-report.mjs <ndjson文件或目录>');
    console.log('');
    console.log('示例:');
    console.log('  node scripts/chat-metrics-report.mjs trace.ndjson');
    console.log('  node scripts/chat-metrics-report.mjs /path/to/trace/dir/');
    process.exit(0);
  }

  const pathArg = args[0];

  if (!fs.existsSync(pathArg)) {
    console.error(`错误：文件或目录不存在: ${pathArg}`);
    process.exit(1);
  }

  try {
    const collector = await processFiles(pathArg);
    printReport(collector);
  } catch (err) {
    console.error(`错误：${err.message}`);
    process.exit(1);
  }
}

// 直接执行时才跑 CLI（被 import 时仅导出 MetricsCollector 供测试）
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
