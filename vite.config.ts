import path from "path";
import { execSync } from "node:child_process";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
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

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  define: {
    "import.meta.env.VITE_GIT_BRANCH": JSON.stringify(currentGitBranch()),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: devPort,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: devPort + 1,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
