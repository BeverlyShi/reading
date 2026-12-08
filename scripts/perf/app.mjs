/**
 * 拉起真 app（Electron 主进程 + 正式构建的界面）给预算脚本用。
 *
 * 前提：仓库根已 `pnpm build`（界面产物在 dist/），packages/desktop 已 `node scripts/build.mjs`（主进程在 packages/desktop/dist/）。
 * 主进程按「未打包」启动（只影响日志目录、不连中转），界面是 vite 正式构建：没有 StrictMode 双渲染、代码已压缩，
 * 和用户日常用的正式版一个口径。
 *
 * 每次启动都从一份「金样」目录完整复制一份工作目录：知识库、数据库、Electron 的 userData 都是新的，
 * 场景之间互不影响（打字会写盘、打开过的页会被记住）。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixture, PDF_TITLE } from './fixture.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DESKTOP = path.join(REPO, 'packages/desktop');
const require = createRequire(import.meta.url);
const { _electron } = require('playwright-core');

export function electronBinary() {
  return require(path.join(DESKTOP, 'node_modules/electron'));
}

export const PERF_BOOK_ID = 'perf_book_pdf';

/**
 * 金样与工作目录用固定路径：数据库里存的是知识库的绝对路径，复制后路径不变才对得上。
 */
export function paths(root) {
  return { golden: path.join(root, 'golden'), work: path.join(root, 'work') };
}

async function launchAt(dir, { width = 1280, height = 900 } = {}) {
  const env = {
    ...process.env,
    READING_DATA_DIR: path.join(dir, 'data'),
    // Electron 的 userData（localStorage 等）落在 HOME 下，跟着工作目录走才是全新的
    HOME: path.join(dir, 'home'),
    XDG_CONFIG_HOME: path.join(dir, 'home/.config'),
    WENJI_RELAY: '0',
    LANG: 'zh_CN.UTF-8',
  };
  delete env.WENJI_RENDERER_URL;
  const t0 = Date.now();
  const app = await _electron.launch({
    executablePath: electronBinary(),
    // 固定中文界面（用户日常口径），脚本里按中文文案找按钮
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--lang=zh-CN', DESKTOP],
    env,
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width, height }).catch(() => {});
  return { app, page, t0 };
}

/** 跳过首次启动的「先填两个 Key」提示 */
export async function dismissOnboarding(page) {
  await page.getByRole('button', { name: '稍后' }).first().click({ timeout: 2500 }).catch(() => {});
}

/**
 * 生成金样：固定测试库 + 跑一次 app 建好数据库、登记知识库路径与那本 PDF。
 */
export async function prepareGolden(root) {
  const { golden, work } = paths(root);
  // 金样必须在工作目录同一路径下生成（数据库里记的是绝对路径），生成完再挪成金样
  const fx = await buildFixture(work);
  const { app, page } = await launchAt(work);
  await page.waitForSelector('nav, aside', { timeout: 60_000 });
  await page.evaluate(
    async ({ root, pdf, rel, title, id }) => {
      // 界面没有直连数据库（任务 B5 起），一律走服务契约：window.wenji.api.call(操作, 参数, 调用号)
      const w = /** @type {any} */ (window).wenji;
      let callId = 1;
      const call = async (op, args) => {
        const env = await w.api.call(op, args, callId++);
        if (!env?.ok) throw new Error(`${op}: ${JSON.stringify(env?.error ?? env)}`);
        return env.result;
      };
      // 等服务起来（首次启动在跑迁移）
      for (let i = 0; i < 300; i++) {
        try { await call('settings.get', { key: 'wiki_root' }); break; } catch { await new Promise(r => setTimeout(r, 200)); }
      }
      await new Promise(r => setTimeout(r, 1000));
      await call('settings.set', { key: 'wiki_root', value: root });
      await call('settings.legacySet', { key: 'wiki_layout_v2_done:' + root, value: String(Date.now()) });
      await w.invoke('wiki_seed', { root });
      await call('books.create', { book: { id, filePath: pdf, title, format: 'pdf', createdAt: Date.now() } });
      await call('books.patch', { id, patch: { relPath: rel } });
    },
    { root: fx.wikiRoot, pdf: fx.pdfPath, rel: fx.pdfRel, title: PDF_TITLE, id: PERF_BOOK_ID },
  );
  await app.close();
  // 再开一次让 app 把首次打开知识库要做的迁移、建索引做完，金样里就是「老用户」的状态
  const second = await launchAt(work);
  await dismissOnboarding(second.page);
  await second.page.waitForTimeout(8000);
  await second.app.close();
  await fs.rm(golden, { recursive: true, force: true });
  await fs.rename(work, golden);
  return fx;
}

/** 从金样复制一份全新的工作目录并启动 app，等到侧栏出现 */
export async function launchFresh(root, opts) {
  const { golden, work } = paths(root);
  await fs.rm(work, { recursive: true, force: true });
  // cp -a 比 fs.cp 快不少，也保留 git 目录的权限
  execFileSync('cp', ['-a', golden, work]);
  const r = await launchAt(work, opts);
  return r;
}

/**
 * 在页面里装测量工具：
 *  - __perf.until(pred)：每帧检查一次，条件成立后再等一帧（算画出来），返回从 __perf.mark() 到那一刻的毫秒数
 *  - __perf.keys：每次按键从事件发生到下一帧画完的耗时
 */
export async function installMeters(page) {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    if (w.__perf) return;
    const afterPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    w.__perf = {
      t0: 0,
      keys: [],
      mark() {
        this.t0 = performance.now();
      },
      async until(src, timeoutMs = 30_000) {
        const pred = new Function(`return (${src})`);
        const start = this.t0 || performance.now();
        for (;;) {
          let ok = false;
          try {
            ok = !!pred();
          } catch {
            /* 元素还没出来 */
          }
          if (ok) break;
          if (performance.now() - start > timeoutMs) throw new Error('timeout: ' + src);
          await new Promise(r => requestAnimationFrame(r));
        }
        await afterPaint();
        return performance.now() - start;
      },
      recordKeys(on) {
        if (on && !this._kl) {
          this._kl = e => {
            const ts = e.timeStamp;
            requestAnimationFrame(() => setTimeout(() => this.keys.push(performance.now() - ts), 0));
          };
          window.addEventListener('keydown', this._kl, true);
        } else if (!on && this._kl) {
          window.removeEventListener('keydown', this._kl, true);
          this._kl = null;
        }
      },
    };
  });
}

/** 取出长任务探针缓冲里 since（performance.now 时间轴）之后的条目 */
export function longTasksSince(page, since) {
  return page.evaluate(s => (/** @type {any} */ (window).__longTasks ?? []).filter(e => e.start >= s), since);
}

export const now = page => page.evaluate(() => performance.now());

/**
 * 用 Chrome tracing 量主线程忙碌：开始录 → 做操作 → 停下拿事件。
 * 只开 toplevel（RunTask）和 devtools.timeline（EventDispatch 等），开销很小。
 */
export async function startTrace(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: { includedCategories: (process.env.PERF_TRACE_CATS ?? 'toplevel,devtools.timeline').split(','), recordMode: 'recordAsMuchAsPossible' },
  });
  return async () => {
    const done = new Promise(r => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.end');
    const { stream } = /** @type {any} */ (await done);
    let text = '';
    for (;;) {
      const chunk = await cdp.send('IO.read', { handle: stream });
      text += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data;
      if (chunk.eof) break;
    }
    await cdp.send('IO.close', { handle: stream });
    await cdp.detach().catch(() => {});
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : parsed.traceEvents;
  };
}

/**
 * 每次按键界面主线程忙了多久（ms）：以 keydown 的 EventDispatch 为界，把相邻两次按键之间
 * 界面主线程上所有顶层任务（RunTask）的耗时加起来。和「击键到下一帧」不同，它不受帧节拍影响
 * （xvfb 软件光栅下下一帧几乎总要等满一帧），反映的是这次按键实际让主线程干了多少活。
 */
export function keyBusyFromTrace(events, type = 'keydown') {
  const keys = events.filter(e => e.name === 'EventDispatch' && e.args?.data?.type === type);
  if (!keys.length) return [];
  const { pid, tid } = keys[0];
  // 顶层任务的名字随 Chromium 版本变（RunTask / ThreadControllerImpl::RunTask），按后缀认；可能嵌套，先合并成不相交区间
  const raw = events
    .filter(e => e.ph === 'X' && e.pid === pid && e.tid === tid && /(^|::)RunTask$/.test(e.name))
    .map(e => [e.ts, e.ts + e.dur])
    .sort((a, b) => a[0] - b[0]);
  const tasks = [];
  for (const [s, e] of raw) {
    const last = tasks[tasks.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else tasks.push([s, e]);
  }
  const ks = keys.filter(k => k.pid === pid && k.tid === tid).map(k => k.ts).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ks.length; i++) {
    const start = ks[i];
    // 最后一键：窗口长度取前一个间隔
    const end = i + 1 < ks.length ? ks[i + 1] : start + (i > 0 ? start - ks[i - 1] : 100_000);
    let busy = 0;
    for (const [ts, te] of tasks) {
      if (te <= start) continue;
      if (ts >= end) break;
      // 跨窗口边界的任务只算落在窗口内的部分（含按键本身那个任务）
      busy += Math.min(te, end) - Math.max(ts, start);
    }
    out.push(busy / 1000);
  }
  return out;
}
