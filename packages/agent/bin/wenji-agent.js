#!/usr/bin/env node
/**
 * bin/wenji-agent.js — `pnpm agent` 的入口：先挂 tsx 的 ESM 加载器再进 TS 源码（写法同 reading-eval.js），
 * cwd 钉到本包，免得 tsx 向上找 tsconfig 时把 @reading/core 解析到别的检出。
 */
import { register } from 'tsx/esm/api';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(dirname(fileURLToPath(import.meta.url)));

register();
await import('../src/cli.ts');
