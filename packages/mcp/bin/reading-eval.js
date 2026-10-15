#!/usr/bin/env node
/**
 * bin/reading-eval.js — 工具评测台（`pnpm eval run` / `pnpm eval serve`）的入口。
 *
 * 写法照 reading-mcp.js：先挂 tsx 的 ESM 加载器再进 TS 源码，cwd 钉到本包。用户在命令行里给的
 * 相对路径（--cases / --system）按调用时的目录解析，所以钉 cwd 之前先记下来。
 */
import { register } from 'tsx/esm/api';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// pnpm 跑脚本时 cwd 已是仓库根，INIT_CWD 才是用户敲命令的目录
process.env.READING_EVAL_CWD = process.env.INIT_CWD ?? process.cwd();

// tsx 从 cwd 向上找 tsconfig：钉死 cwd 到本包，免得 @reading/core 别名解析到别的检出
process.chdir(dirname(fileURLToPath(import.meta.url)));

register();
await import('../src/eval/cli.ts');
