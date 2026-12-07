/**
 * 知识库服务的 wiki 索引（任务 9a）性能：用 pnpm perf 同一份固定测试库（7 个主题 110 页 + 200 节大页面 + 500 页 PDF），
 * 不起 Electron、不起界面，直接起服务（与 utilityProcess 里跑的是同一份 startKnowledgeService），量两件事：
 *
 *   - 冷启动建索引：起服务到索引建完（含开库、schema 已迁好的空跑、读设置 / 书库 / 页面状态、扫盘解析装配），
 *     另记索引本身（fullBuild）耗时。
 *   - 外部改一页到变更批次到达：用别的程序的方式（直接写盘）改一个普通页 / 200 节大页面，量写完到服务推出
 *     含这一页的批次。含文件监听的 300ms 防抖（产品里就是这么配的），另报扣掉防抖后服务自己的处理时间。
 *
 * 跑法：run.mjs 的 serviceIndexCold / serviceIndexChange 场景调它（pnpm perf --only serviceIndexCold,serviceIndexChange）；
 * 也可以单独：pnpm --filter @reading/core exec tsx ../../scripts/perf/service-index.ts --rounds 3
 * 结果以一行 JSON 打在 stdout 最后一行。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import type { ChangeMessage } from '../../packages/core/src/api/index.js';
import { startKnowledgeService } from '../../packages/core/src/service/node/runtime.js';
import { WATCH_DEBOUNCE_MS } from '../../packages/core/src/wiki/watch.js';
// @ts-expect-error 固定测试库是 .mjs
import { BIG_PAGE, BIG_TOPIC, SMALL_TOPICS, buildFixture } from './fixture.mjs';

const argv = process.argv.slice(2);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const ROUNDS = Number(opt('rounds', '3'));
const WORK = opt('work', path.join(os.tmpdir(), 'reading-perf-service'));
const CHANGES = Number(opt('changes', '5'));

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function round() {
  const fx = await buildFixture(path.join(WORK, 'work'));
  const dbFile = path.join(fx.dataDir, 'app.db');
  // 第一次起：建库、登记 wiki 根（相当于用户已经用过 app），关掉
  const first = await startKnowledgeService({ appVersion: 'perf', dataDir: fx.dataDir, dbFile, wikiIndex: { watch: false } });
  await first.repo.db.execute("INSERT INTO settings (key, value) VALUES ('wiki_root', ?)", [fx.wikiRoot]);
  await first.wiki.ready;
  first.close();

  // 冷启动：无头，没有任何客户端
  const t0 = performance.now();
  const svc = await startKnowledgeService({ appVersion: 'perf', dataDir: fx.dataDir, dbFile });
  const serviceReady = performance.now() - t0;
  await svc.wiki.ready;
  const cold = performance.now() - t0;
  const pages = (await svc.wiki.snapshot()).pages.length;
  const build = svc.wiki.lastBuildMs;

  // 改页：每次改完等含这一页的批次
  const change = async (rel: string, mutate: (text: string) => string) => {
    const abs = path.join(fx.wikiRoot, rel);
    const text = await fs.readFile(abs, 'utf8');
    let got = -1;
    const done = new Promise<void>(resolve => {
      const off = svc.bus.subscribe((m: ChangeMessage) => {
        if (m.type === 'changes' && m.changes.some(c => c.entity === 'page' && c.key === rel)) {
          got = performance.now();
          off();
          resolve();
        }
      });
    });
    await fs.writeFile(abs, mutate(text));
    const wrote = performance.now();
    await Promise.race([done, sleep(5000)]);
    if (got < 0) throw new Error(`等不到 ${rel} 的变更批次`);
    return got - wrote;
  };
  const small: number[] = [];
  const big: number[] = [];
  for (let i = 0; i < CHANGES; i++) {
    const topic = SMALL_TOPICS[i % SMALL_TOPICS.length];
    small.push(await change(`${topic}/${topic} 页面 ${1 + (i % 15)}.md`, t => `${t}\n追加一句 ${i}，见 [[${topic} 页面 ${1 + ((i + 1) % 15)}]]。\n`));
    await sleep(50);
    big.push(await change(`${BIG_TOPIC}/${BIG_PAGE}.md`, t => `${t}\n追加 ${i}\n`));
    await sleep(50);
  }
  svc.close();
  return { cold, serviceReady, build, pages, small, big };
}

async function main() {
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) rounds.push(await round());
  await fs.rm(WORK, { recursive: true, force: true });
  console.log(JSON.stringify({ debounceMs: WATCH_DEBOUNCE_MS, rounds }));
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
