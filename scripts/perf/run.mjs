#!/usr/bin/env node
/**
 * 性能预算：用正式构建的真 app 跑 7 个场景，和预算表对比（见 README.md）。
 *
 *   pnpm perf                    构建 + 全部场景（默认每个场景 3 轮）
 *   pnpm perf --skip-build       用现成的 dist/ 与 packages/desktop/dist/
 *   pnpm perf --only typing,pdf  只跑这几个
 *   pnpm perf --rounds 5
 *
 * Linux 无显示器时套 xvfb-run：xvfb-run -a pnpm perf
 * 结果打到终端，并写进 scripts/perf/.results/<时间>.json（不进 git）。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMeters, launchFresh, longTasksSince, now, paths, prepareGolden, REPO, dismissOnboarding, electronBinary, startTrace, keyBusyFromTrace } from './app.mjs';
import { BIG_PAGE, BIG_SECTIONS, BIG_TOPIC, PDF_TITLE } from './fixture.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');

// ── 参数 ──
const argv = process.argv.slice(2);
const flag = n => argv.includes(`--${n}`);
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const ROUNDS = Number(opt('rounds', 3));
// 冷启动画出概览后等多久再测交互（ms）。启动期的迁移、建索引、后台补文字版（挂载后 5s / 8s 才起）会落进这段，
// 冷启动变快后它们相对场景的时间点会挪：比较前后两版时加 --settle 12000 让它们都跑完再测，避免互相污染。
const SETTLE_MS = Number(opt('settle', 4000));
const ONLY = opt('only', '')?.split(',').filter(Boolean);
const WORK = opt('work', path.join(os.tmpdir(), 'reading-perf'));
const want = name => !ONLY?.length || ONLY.includes(name);
/** 在 xvfb（软件光栅、没有真显示器）下跑：击键到下一帧几乎总要等满一帧，按放宽的预算判 */
const XVFB = process.platform === 'linux' && !!process.env.DISPLAY && (process.env.XAUTHORITY ?? '').includes('xvfb') || flag('xvfb');

/** 预算（ms）。typing 取 p95；longtasks 是次数 */
export const BUDGETS = {
  typing: { label: '打字：击键到下一帧（p95）', budget: 16, xvfbBudget: 20 },
  typingBusy: { label: '打字：每键主线程忙碌（p95）', budget: 8 },
  switchTab: { label: '切页面标签（点击到内容画完）', budget: 100 },
  openTopic: { label: '打开一个主题（点击到文件树与正文就绪）', budget: 300 },
  agentStream: { label: '助手流式输出，20 轮历史（每 token）', budget: 4 },
  openPdf: { label: '打开 500 页 PDF（点击到第一页画出）', budget: 500 },
  // PDF 按字划选：在第一页上按住往下拖（60Hz 移动），每次移动之间界面主线程的忙碌（同打字的 tracing 口径）。
  // 预算一帧：选区每帧最多算一次，跟手与否看这一帧里做不做得完
  pdfDragBusy: { label: 'PDF 拖选：每次移动主线程忙碌（p95）', budget: 16 },
  coldStart: { label: '冷启动（启动到可操作）', budget: 1500 },
  longTasks: { label: '日常操作中超过 50ms 的长任务（次数）', budget: 0 },
  // 任务 9b：助手直接写盘连写 20 页（界面开着这个主题），界面只收服务推来的批次
  agentWrites: { label: '助手连写 20 页：界面超过 50ms 的长任务（次数/轮）', budget: 0 },
  agentWritesVisible: { label: '助手连写 20 页：第一页落盘到 20 页都进文件树', budget: null },
  // 侧栏切栏目（2026-12-09）：概览 → 订阅 → 主题循环点，订阅里有本地造的 480 条（首屏一批）。
  // 反馈 = 点击事件到侧栏高亮换过去的那一帧；最长一帧 = 这次切换期间界面主线程最长的顶层任务（tracing），取 p95
  sidebarFeedback: { label: '侧栏切栏目：点击到侧栏高亮（中位）', budget: 50 },
  sidebarSwitchLongest: { label: '侧栏切栏目：期间最长一帧（p95）', budget: 50 },
  sidebarSwitchContent: { label: '侧栏切栏目：点击到新页画出（中位）', budget: null },
  // 固定场景，暂无预算（另有任务专门处理），只记数字
  openBigPage: { label: '打开 200 节大页面（点击到整页挂上）', budget: null },
  // 知识库服务的 wiki 索引（任务 9a），不起界面：service-index.ts
  serviceIndexCold: { label: '服务冷启动建好索引（无头，固定测试库 117 页）', budget: 500 },
  serviceIndexChange: { label: '外部改一页到变更批次到达（含 300ms 防抖，p95）', budget: 400 },
  // 服务排队（任务 B1），不起界面：service-queue.ts。预算：交互请求排队等待 p95 ≤ 50ms（小请求本身毫秒级，延迟 ≈ 排队）
  searchOpenPage: { label: '全库检索中打开一页（请求延迟 p95）', budget: 50 },
  backupSaveProgress: { label: '每日备份中存进度（请求延迟 p95）', budget: 50 },
};

// ── 小工具 ──
const sorted = xs => [...xs].sort((a, b) => a - b);
const pct = (xs, p) => (xs.length ? sorted(xs)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
const median = xs => pct(xs, 0.5);
const r1 = x => Math.round(x * 10) / 10;
const stats = xs => ({ n: xs.length, median: r1(median(xs)), p95: r1(pct(xs, 0.95)), max: r1(Math.max(...xs)) });
const log = (...a) => console.log('[perf]', ...a);

function build() {
  log('构建界面（vite 正式构建）…');
  execFileSync('pnpm', ['vite', 'build'], { cwd: REPO, stdio: 'inherit' });
  log('构建主进程…');
  execFileSync('node', ['scripts/build.mjs'], { cwd: path.join(REPO, 'packages/desktop'), stdio: 'inherit' });
}

/** 打开主题页：主题总览 → 点卡片 */
async function openTopicsGrid(page) {
  await page.getByText('主题', { exact: true }).first().click();
  await page.locator('section[aria-label="全部主题"]').waitFor({ timeout: 30_000 });
}
const topicCard = page =>
  page.locator('section[aria-label="全部主题"] > *').filter({ hasText: BIG_TOPIC }).locator('div.cursor-pointer.rounded-xl').first();
const treeItem = (page, name) => page.getByText(name, { exact: true }).first();
const tab = (page, name) => page.getByRole('tab', { name }).first();

/** 条件（在页面里求值的表达式）：大页面正文已经整页挂上 */
const BIG_PAGE_READY = `(() => { const pm = [...document.querySelectorAll('.ProseMirror')].find(p => p.textContent.includes('第 ${BIG_SECTIONS} 节')); return pm && pm.isConnected && pm.checkVisibility(); })()`;
const TREE_READY = `[...document.querySelectorAll('*')].some(e => e.childElementCount === 0 && e.textContent === ${JSON.stringify(BIG_PAGE)} && e.offsetParent !== null)`;
const PDF_READY = `(() => { const c = [...document.querySelectorAll('canvas')].find(c => c.width > 300 && c.offsetParent !== null); if (!c) return false;
  const x = c.getContext('2d', { willReadFrequently: true }); if (!x) return true; const d = x.getImageData(0, 0, c.width, Math.min(c.height, 300)).data;
  for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 200) return true; return false; })()`;

/** 点一下并量到条件成立（含下一帧） */
async function clickAndMeasure(page, locator, until) {
  await locator.waitFor({ timeout: 30_000 });
  await page.evaluate(() => /** @type {any} */ (window).__perf.mark());
  const pending = page.evaluate(src => /** @type {any} */ (window).__perf.until(src), until);
  await locator.click();
  return pending;
}

// ── 场景：冷启动 + 打开主题 + 打字 + 切标签 + 打开 PDF，同一次启动里依次做 ──
async function appRound(round, out) {
  const { app, page, t0 } = await launchFresh(WORK);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    // 冷启动：从拉起进程到侧栏和概览画出来
    await page.getByText('概览', { exact: true }).first().waitFor({ timeout: 60_000 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))));
    out.coldStart.push(Date.now() - t0);
    out.coldStartRenderer.push(await now(page));
    await dismissOnboarding(page);
    await installMeters(page);
    // 首屏的加载、迁移、建索引都算启动；让它跑完再测交互，避免互相污染
    await page.waitForTimeout(SETTLE_MS);

    // 打开主题
    await openTopicsGrid(page);
    await page.waitForTimeout(500);
    let since = await now(page);
    out.openTopic.push(await clickAndMeasure(page, topicCard(page), TREE_READY));
    await page.waitForTimeout(800);
    out.longTasks.openTopic.push(...(await longTasksSince(page, since)));

    // 打开 200 节大页面（不在预算表里，记作参考）
    since = await now(page);
    out.openBigPage.push(await clickAndMeasure(page, treeItem(page, BIG_PAGE), BIG_PAGE_READY));
    await page.waitForTimeout(800);
    out.longTasks.openBigPage.push(...(await longTasksSince(page, since)));

    // 先等提示条都收掉：测试库打开时会弹「研究笔记转成页面」，它几秒后淡出的那几帧原先落在打字里，
    // 算进了每键忙碌（与编辑器无关）
    await page.locator('[data-sonner-toast]').first().waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
    // 打字：点进第 3 节的正文段落末尾，逐字输入 60 个字符（间隔 60ms，接近正常打字速度）
    const para = page.locator('.ProseMirror p').filter({ hasText: '第 3 节第 1 段' }).first();
    await para.click();
    await page.keyboard.press('End');
    await page.evaluate(() => /** @type {any} */ (window).__perf.recordKeys(true));
    since = await now(page);
    const stopTrace = await startTrace(page);
    const text = 'typing perf 打字测试 abcdefghij'.padEnd(60, 'x');
    for (const ch of text) await page.keyboard.type(ch, { delay: 0 }).then(() => page.waitForTimeout(60));
    await page.waitForTimeout(1500); // 等自动保存
    const traceEvents = await stopTrace();
    if (process.env.PERF_DUMP_TRACE) await fs.writeFile(process.env.PERF_DUMP_TRACE, JSON.stringify(traceEvents));
    out.typingBusy.push(...keyBusyFromTrace(traceEvents));
    out.longTasks.typing.push(...(await longTasksSince(page, since)));
    out.typing.push(...(await page.evaluate(() => {
      const p = /** @type {any} */ (window).__perf;
      p.recordKeys(false);
      return p.keys.splice(0);
    })));

    // 切标签：文件树单击开的是预览标签（斜体，下一次单击会被替换），双击标签把它留下；
    // 留下大页面后再开一个普通页面，在两个标签间来回切
    await tab(page, BIG_PAGE).dblclick();
    await treeItem(page, `${BIG_TOPIC} 页面 3`).click();
    await page.waitForTimeout(1000);
    const tabs = await page.getByRole('tab').count();
    if (tabs >= 2) {
      since = await now(page);
      for (let i = 0; i < 3; i++) {
        out.switchTab.push(await clickAndMeasure(page, tab(page, BIG_PAGE), BIG_PAGE_READY));
        await page.waitForTimeout(400);
        await tab(page, `${BIG_TOPIC} 页面 3`).click();
        await page.waitForTimeout(600);
      }
      out.longTasks.switchTab.push(...(await longTasksSince(page, since)));
    } else {
      out.notes.add(`第 ${round + 1} 轮：只有 ${tabs} 个标签，切标签场景跳过`);
    }

    // 打开 PDF：在文件树里点那本书，量到第一页画出来（不是白屏）
    since = await now(page);
    out.openPdf.push(await clickAndMeasure(page, treeItem(page, PDF_TITLE), PDF_READY));
    await page.waitForTimeout(1500);
    out.longTasks.openPdf.push(...(await longTasksSince(page, since)));

    // PDF 拖选：从第一页左上按下，60Hz 往下拖到视野底部附近，量每次移动的主线程忙碌；
    // 松手后应该出现选区色块和操作条（「复制」），不出现记一条说明
    await page.waitForTimeout(800);
    since = await now(page);
    const first = page.locator('[data-pdf-page="1"]');
    await first.waitFor({ timeout: 30_000 });
    const box = await first.boundingBox();
    if (box) {
      const view = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
      const sx = box.x + box.width * 0.15, sy = box.y + box.height * 0.12;
      const ex = box.x + box.width * 0.7, ey = Math.min(view[1] - 60, box.y + box.height * 0.95);
      const stopDragTrace = await startTrace(page);
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      const STEPS = 60;
      for (let i = 1; i <= STEPS; i++) {
        await page.mouse.move(sx + ((ex - sx) * i) / STEPS, sy + ((ey - sy) * i) / STEPS);
        await page.waitForTimeout(16);
      }
      await page.mouse.up();
      await page.waitForTimeout(300);
      const events = await stopDragTrace();
      out.pdfDragBusy.push(...keyBusyFromTrace(events, 'mousemove'));
      const ok = await page.evaluate(() => document.querySelectorAll('.pdf-sel').length > 0 && [...document.querySelectorAll('button')].some(b => b.textContent?.includes('复制')));
      if (!ok) out.notes.add(`第 ${round + 1} 轮：PDF 拖选后没看到选区色块或操作条`);
      await page.keyboard.press('Escape');
    }
    out.longTasks.pdfDrag.push(...(await longTasksSince(page, since)));

    // 助手连写 20 页（任务 9b）：像助手子进程那样直接写盘（不经 app 的写盘命令，算外部改动），
    // 每页链到大主题的一页（反链跟着变），间隔 150ms（一次工具调用的量级）。界面开着这个主题，
    // 量第一页落盘到 20 页都出现在文件树里的时间，以及这段时间里界面的长任务。
    // 文件树是虚拟列表，第 20 页在视口外不画：每次检查前把文件树滚到底，再找这一行
    await page.waitForTimeout(1000);
    since = await now(page);
    const topicDir = path.join(paths(WORK).work, 'wiki', BIG_TOPIC);
    const agentPage = i => `助手连写 ${String(i).padStart(2, '0')}`;
    const AGENT_WAIT_MS = 180_000;
    // 先打点再开始等：until 从上一次 mark 起算，顺序反了会拿上个场景的时间点算超时
    await page.evaluate(() => /** @type {any} */ (window).__perf.mark());
    const lastVisible = page
      .evaluate(([src, ms]) => /** @type {any} */ (window).__perf.until(src, ms), [`(() => { const t = document.querySelector('[aria-label="主题文件"]'); const sc = t && [t, ...t.querySelectorAll('*')].find(e => e.clientHeight > 50 && e.scrollHeight > e.clientHeight + 4); if (sc) sc.scrollTop = sc.scrollHeight; return !!t && [...t.querySelectorAll('*')].some(e => e.childElementCount === 0 && e.textContent === ${JSON.stringify(agentPage(20))}); })()`, AGENT_WAIT_MS])
      .catch(e => {
        out.notes.add(`第 ${round + 1} 轮：助手连写的 20 页 ${AGENT_WAIT_MS / 1000} 秒内没有全部出现在文件树里，按 ${AGENT_WAIT_MS / 1000} 秒记（${String(e?.message ?? e).slice(0, 80)}）`);
        return AGENT_WAIT_MS;
      });
    for (let i = 1; i <= 20; i++) {
      await fs.writeFile(path.join(topicDir, `${agentPage(i)}.md`), `---\ntopic: ${BIG_TOPIC}\n---\n助手写的第 ${i} 页，参见 [[${BIG_TOPIC} 页面 ${(i % 19) + 1}]]。\n\n${'正文一段。'.repeat(40)}\n`);
      await new Promise(r => setTimeout(r, 150));
    }
    out.agentWritesVisible.push(await lastVisible);
    await page.waitForTimeout(1500);
    out.longTasks.agentWrites.push(...(await longTasksSince(page, since)));
  } catch (e) {
    const shot = path.join(HERE, '.results', `fail-${Date.now()}.png`);
    await fs.mkdir(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot }).catch(() => {});
    throw new Error(`第 ${round + 1} 轮失败（截图 ${shot}）：${e.message}`);
  } finally {
    if (errors.length) out.notes.add(`界面报错：${[...new Set(errors)].slice(0, 3).join(' | ')}`);
    await app.close();
  }
}

// ── 场景：侧栏切栏目（独立启动一次 app，订阅里放本地 RSS 造的条目） ──
/** 本地 RSS：8 个源各 60 条（标题两行、带图和几段摘要），像真实订阅那样让订阅页首屏是满的 */
function serveFeeds() {
  const N_FEEDS = 8, N_ITEMS = 60;
  const img = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="#8ab"/></svg>';
  const rss = (base, f) => {
    const items = Array.from({ length: N_ITEMS }, (_, i) => `<item><title>源${f} 条目 ${i} 一个比较长的标题用来占两行的文字内容测试</title>`
      + `<link>${base}/p/${f}/${i}</link><guid>f${f}-${i}</guid><pubDate>${new Date(Date.now() - (f * N_ITEMS + i) * 3600e3).toUTCString()}</pubDate>`
      + `<description><![CDATA[<p><img src="${base}/img/${f}-${i}.svg"/></p>${'<p>这是一段摘要正文，模拟真实订阅里的文字内容，长度大概几十个字到一百字。</p>'.repeat(4)}]]></description></item>`).join('');
    return `<?xml version="1.0"?><rss version="2.0"><channel><title>测试源 ${f}</title><link>${base}/</link>${items}</channel></rss>`;
  };
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${srv.address().port}`;
      if (req.url.startsWith('/img/')) return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(img);
      const m = req.url.match(/^\/feed\/(\d+)/);
      if (m) return res.writeHead(200, { 'content-type': 'application/rss+xml' }).end(rss(base, Number(m[1])));
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>x</body></html>');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, urls: Array.from({ length: N_FEEDS }, (_, f) => `http://127.0.0.1:${srv.address().port}/feed/${f}`) }));
  });
}

/** 各栏目的「新页画出」条件 */
const SIDEBAR_READY = {
  概览: `!!document.querySelector('aside[aria-label="待办与最近"]')?.checkVisibility()`,
  订阅: `[...document.querySelectorAll('#app-page-panel [data-feed-item]')].some(e => e.checkVisibility())`,
  主题: `!!document.querySelector('section[aria-label="全部主题"]')?.checkVisibility()`,
};

async function sidebarRound(round, out) {
  // 服务拉本地 RSS 不能走代理
  process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  process.env.no_proxy = process.env.NO_PROXY;
  const { srv, urls } = await serveFeeds();
  const { app, page } = await launchFresh(WORK);
  try {
    await page.getByText('概览', { exact: true }).first().waitFor({ timeout: 60_000 });
    await dismissOnboarding(page);
    await page.evaluate(async urls => {
      const w = /** @type {any} */ (window).wenji;
      let callId = 1;
      const call = async (op, args) => {
        const env = await w.api.call(op, args, callId++);
        if (!env?.ok) throw new Error(`${op}: ${JSON.stringify(env?.error ?? env)}`);
        return env.result;
      };
      const ids = [];
      for (const [i, url] of urls.entries()) ids.push((await call('feeds.add', { title: `测试源 ${i}`, url })).id);
      await call('feeds.refresh', { feedIds: ids });
    }, urls);
    await installMeters(page);
    await page.waitForTimeout(SETTLE_MS);
    const item = name => page.getByText(name, { exact: true }).first();
    // 每个栏目先各进一次（首进要等按需加载的屏），再开始量
    for (const name of ['订阅', '主题', '概览']) {
      await item(name).click();
      await page.evaluate(src => /** @type {any} */ (window).__perf.until(src), SIDEBAR_READY[name]);
      await page.waitForTimeout(800);
    }
    const since = await now(page);
    for (let c = 0; c < 3; c++) {
      for (const name of ['订阅', '主题', '概览']) {
        const stop = await startTrace(page);
        // 从点击事件本身起算（不含 Playwright 送点击的往返）：高亮 = 被点那一项 aria-current 换过去之后的第一帧，
        // 新页 = 新页条件成立后再过一帧
        const timing = page.evaluate(([name, ready]) => new Promise((resolve, reject) => {
          const btn = [...document.querySelectorAll('[data-sidebar="menu-button"]')].find(b => b.textContent.trim().startsWith(name));
          const pred = new Function(`return (${ready})`);
          let clickAt = 0, feedback = 0;
          btn.addEventListener('click', e => { clickAt = e.timeStamp; }, { capture: true, once: true });
          const deadline = performance.now() + 30_000;
          // 用 performance.now() 而不是 rAF 给的时间戳：后者是这一帧的垂直同步时刻，长任务卡住时它会早于任务结束
          const tick = () => {
            const now = performance.now();
            if (now > deadline) return reject(new Error('timeout: ' + name));
            if (clickAt) {
              if (!feedback && btn.getAttribute('aria-current') === 'page') feedback = now - clickAt;
              let ok = false;
              try { ok = !!pred(); } catch { /* 还没出来 */ }
              if (ok && feedback) return requestAnimationFrame(() => resolve({ feedback, content: performance.now() - clickAt }));
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }), [name, SIDEBAR_READY[name]]);
        await item(name).click();
        const t = await timing;
        await page.waitForTimeout(600);
        const events = await stop();
        const mains = new Set(events.filter(e => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map(e => `${e.pid}:${e.tid}`));
        const longest = Math.max(0, ...events
          .filter(e => e.ph === 'X' && mains.has(`${e.pid}:${e.tid}`) && /(^|::)RunTask$/.test(e.name) && e.dur)
          .map(e => e.dur / 1000));
        out.sidebarFeedback.push(t.feedback);
        out.sidebarSwitchContent.push(t.content);
        out.sidebarSwitchLongest.push(longest);
      }
    }
    out.longTasks.sidebarSwitch.push(...(await longTasksSince(page, since)));
  } catch (e) {
    const shot = path.join(HERE, '.results', `fail-sidebar-${Date.now()}.png`);
    await fs.mkdir(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot }).catch(() => {});
    throw new Error(`侧栏切栏目第 ${round + 1} 轮失败（截图 ${shot}）：${e.message}`);
  } finally {
    await app.close();
    srv.close();
  }
}

// ── 场景：助手流式输出（独立页面，绕开模型） ──
function serve(dir) {
  return new Promise(resolve => {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
    const srv = http.createServer(async (req, res) => {
      const p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!p.startsWith(dir)) return res.writeHead(403).end();
      try {
        const body = await fs.readFile(p);
        res.writeHead(200, { 'content-type': types[path.extname(p)] ?? 'application/octet-stream' }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function agentScenario(out) {
  const dist = path.join(WORK, 'pages');
  if (!flag('skip-build') || !(await fs.stat(dist).catch(() => null))) {
    log('构建助手场景页面…');
    execFileSync('pnpm', ['vite', 'build', '-c', 'scripts/perf/vite.perf.config.ts', '--outDir', dist], { cwd: REPO, stdio: 'inherit' });
  }
  const srv = await serve(dist);
  const url = `http://127.0.0.1:${srv.address().port}/scripts/perf/pages/agent.html`;
  const app = await _electron.launch({
    executablePath: electronBinary(),
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), path.join(HERE, 'page-host.cjs'), url],
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => /** @type {any} */ (window).__ready && /** @type {any} */ (window).bench, null, { timeout: 60_000 });
    for (let r = 0; r < ROUNDS; r++) {
      for (const [turns, kind] of [[20, 'text'], [20, 'thinking'], [0, 'text']]) {
        const res = await page.evaluate(([t, k]) => /** @type {any} */ (window).bench(t, 200, k), [turns, kind]);
        out.agent.push(res);
      }
    }
  } finally {
    await app.close();
    srv.close();
  }
}

/** 服务索引场景：tsx 跑 service-index.ts（同一份固定测试库，直接起服务，不起 Electron） */
async function serviceIndexScenario(out) {
  log('知识库服务索引场景…');
  const res = spawnSync('pnpm', ['--filter', '@reading/core', 'exec', 'tsx', path.join(HERE, 'service-index.ts'), '--rounds', String(ROUNDS), '--work', path.join(WORK, 'service')], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`service-index.ts 失败：${res.stderr}`);
  const last = res.stdout.trim().split('\n').pop();
  out.serviceIndex = JSON.parse(last);
}

/** 服务排队场景：tsx 跑 service-queue.ts（合成真实库大小的书库，直接起服务，界面一侧在 worker 线程里） */
async function serviceQueueScenario(out) {
  log('知识库服务排队场景…');
  const res = spawnSync('pnpm', ['--filter', '@reading/core', 'exec', 'tsx', path.join(HERE, 'service-queue.ts'), '--rounds', String(ROUNDS), '--work', path.join(WORK, 'queue')], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(`service-queue.ts 失败：${res.stderr}`);
  const last = res.stdout.trim().split('\n').pop();
  out.serviceQueue = JSON.parse(last);
}

function serviceQueueSummary(sq) {
  if (!sq) return {};
  const pick = (k) => sq.rounds.map(r => r[k]).filter(x => x && !x.skipped);
  const one = (k) => {
    const xs = pick(k);
    if (!xs.length) return null;
    return {
      value: r1(median(xs.map(x => x.lat.p95))),
      max: r1(Math.max(...xs.map(x => x.lat.max))),
      loopMax: r1(Math.max(...xs.map(x => x.loopMax))),
      taskMax: r1(Math.max(...xs.map(x => x.taskMax))),
      workMs: r1(median(xs.map(x => x.workMs))),
      dbMB: sq.rounds[0]?.dbMB,
    };
  };
  return { searchOpenPage: one('search'), backupSaveProgress: one('daily'), backupManualSaveProgress: one('manual'), queueIdle: one('idle') };
}

// ── 汇总 ──
function summarize(out) {
  const lt = Object.fromEntries(Object.entries(out.longTasks).map(([k, v]) => [k, { count: v.length, perRound: r1(v.length / Math.max(1, out.rounds)), max: v.length ? Math.max(...v.map(e => e.duration)) : 0 }]));
  const agent20 = out.agent.filter(a => a.turns === 20 && a.kind === 'text');
  const res = {
    typing: out.typing.length ? { ...stats(out.typing), value: r1(pct(out.typing, 0.95)) } : null,
    typingBusy: out.typingBusy.length ? { ...stats(out.typingBusy), value: r1(pct(out.typingBusy, 0.95)) } : null,
    switchTab: out.switchTab.length ? { ...stats(out.switchTab), value: r1(median(out.switchTab)) } : null,
    openTopic: out.openTopic.length ? { ...stats(out.openTopic), value: r1(median(out.openTopic)) } : null,
    agentStream: agent20.length ? { value: r1(median(agent20.map(a => a.avg))), p95: r1(median(agent20.map(a => a.p95))), detail: out.agent } : null,
    openPdf: out.openPdf.length ? { ...stats(out.openPdf), value: r1(median(out.openPdf)) } : null,
    pdfDragBusy: out.pdfDragBusy.length ? { ...stats(out.pdfDragBusy), value: r1(pct(out.pdfDragBusy, 0.95)) } : null,
    coldStart: out.coldStart.length ? { ...stats(out.coldStart), value: r1(median(out.coldStart)), rendererMedian: r1(median(out.coldStartRenderer)) } : null,
    // 助手连写单列一行（agentWrites）、侧栏切栏目有自己的「最长一帧」，都不并进这个总数：和之前的基线保持同一口径
    longTasks: out.rounds ? { value: r1(Object.entries(out.longTasks).filter(([k]) => k !== 'agentWrites' && k !== 'sidebarSwitch').reduce((a, [, v]) => a + v.length, 0) / out.rounds), byScenario: lt } : null,
    openBigPage: out.openBigPage.length ? { ...stats(out.openBigPage), value: r1(median(out.openBigPage)), } : null,
    agentWrites: out.rounds ? { value: r1(out.longTasks.agentWrites.length / out.rounds), max: out.longTasks.agentWrites.length ? Math.max(...out.longTasks.agentWrites.map(e => e.duration)) : 0 } : null,
    agentWritesVisible: out.agentWritesVisible.length ? { ...stats(out.agentWritesVisible), value: r1(median(out.agentWritesVisible)) } : null,
    sidebarFeedback: out.sidebarFeedback.length ? { ...stats(out.sidebarFeedback), value: r1(median(out.sidebarFeedback)) } : null,
    sidebarSwitchLongest: out.sidebarSwitchLongest.length ? { ...stats(out.sidebarSwitchLongest), value: r1(pct(out.sidebarSwitchLongest, 0.95)) } : null,
    sidebarSwitchContent: out.sidebarSwitchContent.length ? { ...stats(out.sidebarSwitchContent), value: r1(median(out.sidebarSwitchContent)) } : null,
    ...serviceIndexSummary(out.serviceIndex),
    ...serviceQueueSummary(out.serviceQueue),
  };
  return res;
}

function serviceIndexSummary(si) {
  if (!si) return {};
  const cold = si.rounds.map(r => r.cold);
  const change = si.rounds.flatMap(r => [...r.small, ...r.big]);
  return {
    serviceIndexCold: { ...stats(cold), value: r1(median(cold)), buildMedian: r1(median(si.rounds.map(r => r.build))), pages: si.rounds[0]?.pages },
    serviceIndexChange: {
      ...stats(change),
      value: r1(pct(change, 0.95)),
      debounceMs: si.debounceMs,
      // 扣掉防抖：服务自己从收到监听那一批到推出批次的时间（含读盘、解析、装配、diff）
      processingP95: r1(pct(change, 0.95) - si.debounceMs),
      bigPageP95: r1(pct(si.rounds.flatMap(r => r.big), 0.95)),
    },
  };
}

async function main() {
  const appScenarios = ['typing', 'typingBusy', 'switchTab', 'openTopic', 'openPdf', 'pdfDragBusy', 'coldStart', 'longTasks', 'openBigPage', 'agentWrites', 'agentWritesVisible'];
  const sidebarScenarios = ['sidebarFeedback', 'sidebarSwitchLongest', 'sidebarSwitchContent'];
  if (!flag('skip-build') && (appScenarios.some(want) || sidebarScenarios.some(want) || want('agentStream'))) build();
  const out = {
    rounds: 0,
    coldStart: [], coldStartRenderer: [], openTopic: [], openBigPage: [], typing: [], typingBusy: [], switchTab: [], openPdf: [], pdfDragBusy: [], agent: [], agentWritesVisible: [],
    sidebarFeedback: [], sidebarSwitchLongest: [], sidebarSwitchContent: [],
    longTasks: { openTopic: [], openBigPage: [], typing: [], switchTab: [], openPdf: [], pdfDrag: [], agentWrites: [], sidebarSwitch: [] },
    serviceIndex: null,
    serviceQueue: null,
    notes: new Set(),
  };
  if (appScenarios.some(want) || sidebarScenarios.some(want)) {
    log('生成固定测试库…');
    await prepareGolden(WORK);
  }
  if (appScenarios.some(want)) {
    for (let r = 0; r < ROUNDS; r++) {
      log(`真 app 第 ${r + 1}/${ROUNDS} 轮…`);
      await appRound(r, out);
      out.rounds++;
    }
  }
  if (sidebarScenarios.some(want)) {
    for (let r = 0; r < ROUNDS; r++) {
      log(`侧栏切栏目第 ${r + 1}/${ROUNDS} 轮…`);
      await sidebarRound(r, out);
    }
  }
  if (want('agentStream')) await agentScenario(out);
  if (want('serviceIndexCold') || want('serviceIndexChange')) await serviceIndexScenario(out);
  if (want('searchOpenPage') || want('backupSaveProgress')) await serviceQueueScenario(out);

  const res = summarize(out);
  const meta = {
    at: new Date().toISOString(),
    commit: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim(),
    platform: `${process.platform} ${os.release()} ${process.arch}`,
    cpu: os.cpus()[0]?.model,
    cpus: os.cpus().length,
    memGB: r1(os.totalmem() / 2 ** 30),
    rounds: ROUNDS,
    xvfb: XVFB,
  };
  console.log('\n场景                                          实测       预算    结论');
  for (const [k, b] of Object.entries(BUDGETS)) {
    const { label } = b;
    const budget = XVFB && b.xvfbBudget != null ? b.xvfbBudget : b.budget;
    const v = res[k]?.value;
    const verdict = v == null || Number.isNaN(v) ? '未测' : budget == null ? '记录' : v <= budget ? '达标' : '超出';
    console.log(`${label.padEnd(36, '　')} ${String(v ?? '—').padStart(8)} ${String(budget ?? '—').padStart(8)}    ${verdict}`);
  }
  for (const n of out.notes) console.log('注：' + n);

  const file = path.join(HERE, '.results', `${meta.at.replace(/[:.]/g, '-')}.json`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ meta, budgets: BUDGETS, results: res, notes: [...out.notes], raw: { ...out, notes: undefined } }, null, 2));
  log('结果写到', path.relative(REPO, file));
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
