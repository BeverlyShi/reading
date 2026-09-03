/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Dev-only: 当前 git 分支名，启动 `pnpm tauri dev` 时注入，右下角分支角标用于区分多 worktree 窗口 */
  readonly VITE_GIT_BRANCH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
