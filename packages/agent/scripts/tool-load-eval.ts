/**
 * 中途加载应用工具两种接法的实测（逻辑在 src/toolLoadEval.ts）。
 *
 *   cd packages/agent && npx tsx scripts/tool-load-eval.ts [--repeats 5] [--mode activate|inline] [--model deepseek-v4-pro] [--faux] [--out result.json]
 *
 * Key：环境变量 DEEPSEEK_API_KEY，没有就读钥匙串。--faux 换成脚本化的假模型，只验流程、不发请求。
 */

import { writeFileSync } from 'node:fs';

import { isModelId } from '../src/models.js';
import { runToolLoadEval, type ToolLoadRecord } from '../src/toolLoadEval.js';
import { TOOL_LOAD_MODES, type ToolLoadMode } from '../src/tools/toolSearch.js';

const argv = process.argv.slice(2);
const value = (flag: string) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};

const mode = value('--mode');
if (mode && !(TOOL_LOAD_MODES as readonly string[]).includes(mode)) throw new Error(`--mode 只能是 ${TOOL_LOAD_MODES.join(' / ')}`);
const model = value('--model');
if (model && !isModelId(model)) throw new Error(`--model 只能是 deepseek-flash / deepseek-v4-pro`);

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const line = (r: ToolLoadRecord) => {
  const hit = r.requests.map(q => `${q.cacheRead}/${q.prompt}${q.afterLoad ? '*' : ''}`).join(' ');
  return `${r.mode.padEnd(8)} ${r.caseId.padEnd(11)} #${r.repeat} 调到=${r.called} 参数对=${r.argsOk} 先加载=${r.loadedFirst} 失败=${r.failedCalls} 缓存(命中/输入，*=加载后) ${hit}${r.error ? ` 出错：${r.error}` : ''}`;
};

const { records, summary } = await runToolLoadEval({
  modes: mode ? [mode as ToolLoadMode] : undefined,
  repeats: Number(value('--repeats') ?? 3),
  model: model as never,
  faux: argv.includes('--faux'),
  onRecord: r => console.log(line(r)),
});

console.log('\n接法      遍数  调到    参数对  先加载  缓存命中  加载后缓存命中');
for (const s of summary) {
  console.log(`${s.mode.padEnd(8)}  ${String(s.runs).padEnd(4)}  ${pct(s.calledRate).padEnd(6)}  ${pct(s.argsOkRate).padEnd(6)}  ${pct(s.loadedFirstRate).padEnd(6)}  ${pct(s.cacheHitRate).padEnd(8)}  ${pct(s.cacheHitRateAfterLoad)}`);
}
const out = value('--out');
if (out) writeFileSync(out, JSON.stringify({ records, summary }, null, 2));
