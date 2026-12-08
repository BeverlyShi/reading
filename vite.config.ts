import path from "path";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { reactModulePlugin } from "./scripts/react-module-plugin";

// wiki 公式的样式：顶层 katex 是 0.18（内部类名都带 katex- 前缀），而 rehype-katex 7 自带的是
// katex 0.16（类名不带前缀）——直接 `import "katex/dist/katex.min.css"` 引到的是 0.18 那份，
// 与 rehype-katex 渲染出来的 markup 对不上，公式会散架。这里顺着 rehype-katex 自己的解析链
// 定位它那份 CSS，源码里用别名 `katex-rehype.css` 引（vitest.config.ts 有同一条）。
const katexCssForRehype = (() => {
  const req = createRequire(path.join(__dirname, "vite.config.ts"));
  return createRequire(req.resolve("rehype-katex")).resolve("katex/dist/katex.min.css");
})();

/** 本检出 node_modules 的真实位置（worktree 里是指回主仓库的软链；没装依赖时退回原路径） */
function realNodeModules(): string {
  const nm = path.resolve(__dirname, "node_modules");
  try {
    return realpathSync(nm);
  } catch {
    return nm;
  }
}

// 多 worktree 并行开发时用 VITE_DEV_PORT 给各 worktree 分配独立端口，避免 1420 抢占串台；缺省仍为 1420
// @ts-expect-error process is a nodejs global
const devPort = Number(process.env.VITE_DEV_PORT) || 1420;

// 右下角分支角标（BEV-190）：启动时自动读当前 git 分支，多 worktree 并行验收时一眼可辨窗口身份。
// 显式 VITE_GIT_BRANCH 优先；非 git 环境兜底空串（App 里回落显示 'dev'）。
function currentGitBranch(): string {
  // @ts-expect-error process is a nodejs global
  if (process.env.VITE_GIT_BRANCH) return process.env.VITE_GIT_BRANCH;
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// React Compiler：编译期自动给组件和 hook 做记忆化（等于处处 memo/useMemo/useCallback），
// 父组件重渲时没变的子树直接跳过。违反 React 规则（渲染中读写 ref、改 props 等）的组件编译器会整个跳过、照旧运行，
// eslint 的 react-hooks 编译器规则（eslint.config.js）把这些点出来。
// REACT_COMPILER=0 关掉（对比前后渲染次数、排查是不是编译器引起的问题时用）。
// @ts-expect-error process is a nodejs global
const reactCompiler = process.env.REACT_COMPILER !== "0";

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [
    react(reactCompiler ? { babel: { plugins: [["babel-plugin-react-compiler", { target: "19" }]] } } : {}),
    tailwindcss(),
    reactModulePlugin(),
  ],
  // 后台线程都按 ES 模块起（new Worker(..., { type: 'module' })）；markdown 解析线程的依赖里有动态 import，
  // 默认的 iife 格式不支持拆块
  worker: { format: 'es' as const },
  // 预构建缓存放在当前检出自己的目录里，不用默认的 node_modules/.vite：worktree / 预览目录的
  // node_modules 是整体软链回主仓库的，默认位置等于全仓共用一份 deps。别处起停一次 vite 就会
  // 重建或清掉它，正在跑的预览之后的懒加载全部 504（2026-10-15 交互模块「显示」报
  // 「Importing a module script failed」就是 deps 目录被删）。vite 会自动把 cacheDir 排除出监听。
  cacheDir: path.resolve(__dirname, ".vite-cache"),
  // 自定义模块的编译器（reactModuleCompiler）是点「显示」时才懒加载的，它的依赖启动时扫不到；
  // 第一次用才被发现会触发重新预构建，正在进行的那次 import 拿到 504，报「Importing a module script failed」
  optimizeDeps: {
    // epub.js 的章节视图是杂志模式用时才 import 的子路径（hooks/epub/magazineView）：先预构建好，
    // 不然开发版第一次打开外刊时 Vite 现去优化依赖、整页重载一次
    include: ["sucrase", "tailwindcss", "epubjs/src/managers/views/iframe"],
  },
  define: {
    "import.meta.env.VITE_GIT_BRANCH": JSON.stringify(currentGitBranch()),
  },
  resolve: {
    alias: {
      // workspace 包必须解析到**当前这份检出**自己的 packages/core，不能走 node_modules。
      // 原因：worktree / 预览目录的 node_modules 是整体软链回主仓库的，而主仓库的
      // node_modules/@reading/core 是相对软链 ../../packages/core——顺着链走回去，拿到的
      // 是主仓库 main 的 core，于是分支上新加的导出在浏览器里报 "does not provide an
      // export named ..."。别名按 __dirname 定位，检出在哪就用哪一份；主仓库自己跑时
      // 指向的仍是它自己的 packages/core，解析结果不变。
      //
      // 前缀别名同时覆盖裸包名与子路径（@reading/core/tools 等），目标即 package.json
      // exports 的落点：子目录走 index.ts，单文件（paths / refs）由扩展名补全解析。
      "@reading/core": path.resolve(__dirname, "./packages/core/src"),
      "@": path.resolve(__dirname, "./src"),
      "katex-rehype.css": katexCssForRehype,
    },
  },

  // 和 Electron 主进程的日志混在一个终端里，别清屏
  clearScreen: false,
  // Electron 开发版按固定端口加载界面（packages/desktop/scripts/dev.mjs），端口被占就直接失败
  server: {
    port: devPort,
    strictPort: true,
    fs: {
      // 预览（_preview）和 dev:branch 的 worktree 里 node_modules 是软链回主仓库的：CSS 里 url() 引的字体
      // （KaTeX 的 woff/ttf）按真实路径走 /@fs/，落在 worktree 之外，默认白名单不认，整批 403、公式退回系统字体。
      // 把 node_modules 的真实位置加进白名单；主仓库自己跑时它就在项目里，等于没加。
      allow: [searchForWorkspaceRoot(__dirname), realNodeModules()],
    },
  },
}));
