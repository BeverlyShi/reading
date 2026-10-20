/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Dev-only: 当前 git 分支名，启动 dev server 时由 vite.config.ts 注入，右下角分支角标用于区分多 worktree 窗口 */
  readonly VITE_GIT_BRANCH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
