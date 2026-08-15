/**
 * legacyExtractUnreferenced.test.ts — 旧提炼链路「留在仓库但零引用」的守卫（大纲 2.0 阶段 4）
 *
 * 阶段 4 只断引用、阶段 5 才物理删除，中间这段时间旧链路是唯一的回滚保险（回滚办法写在
 * useChatPanel 头注释里）。所以这里同时钉两头：
 *   ① 四个旧文件必须还在——被顺手删掉，保险就没了；
 *   ② 生产代码（测试之外）必须一处都不 import 它们——漏一处就等于两条提炼链路同时活着，
 *      画布会出现「新链路写了一份、旧链路又落一张」的重影。
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(process.cwd(), 'src');

/**
 * 旧链路模块（相对 src 的无扩展名路径）。
 * 注意不含 canvasDedupService / cardExtractService——它们还被留用资产
 * canvas/materialMerge 引用（judgeDuplicate / callModel 等），阶段 5 部分删除时才处置。
 */
const LEGACY = [
  'components/ChatPanel/hooks/useCanvasExtract',
  'components/ChatPanel/extractFlow',
  'components/ChatPanel/landing',
  'components/ChatPanel/placement',
  'services/canvasPlacementService',
  'services/clusterEmbeddingService',
  'services/prompts/placement',
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      // 测试自己可以继续引用旧链路（阶段 5 与实现一起删）
      if (entry === '__tests__' || entry === '__evals__') continue;
      out.push(...sourceFiles(full));
      continue;
    }
    if (/\.tsx?$/.test(entry) && !entry.endsWith('.test.ts') && !entry.endsWith('.test.tsx')) out.push(full);
  }
  return out;
}

/** 一个文件里所有 import / export-from 的模块路径，归一成相对 src 的无扩展名路径。 */
function importedModules(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  const specs = [...code.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  const out: string[] = [];
  for (const spec of specs) {
    const abs = spec.startsWith('@/')
      ? path.join(SRC, spec.slice(2))
      : spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : null;
    if (abs) out.push(path.relative(SRC, abs).replace(/\.tsx?$/, ''));
  }
  return out;
}

describe('旧提炼链路（阶段 5 才删）', () => {
  it('旧链路文件仍在仓库里——它们是本阶段唯一的回滚保险', () => {
    for (const mod of LEGACY) {
      expect(existsSync(path.join(SRC, `${mod}.ts`)), `${mod} 被删了，回滚保险没了`).toBe(true);
    }
  });

  it('生产代码零引用：提炼入口已整体切到新链路', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const self = path.relative(SRC, file).replace(/\.tsx?$/, '');
      if (LEGACY.includes(self)) continue; // 旧链路内部互相引用不算
      for (const mod of importedModules(file)) {
        if (LEGACY.includes(mod)) offenders.push(`${self} → ${mod}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
