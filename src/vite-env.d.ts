/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_EMBEDDING_PROXY_URL: string;
  /** Dev-only: proxy token fallback when Keychain is unavailable in unsigned dev builds */
  readonly VITE_PROXY_TOKEN?: string;
  /** Dev-only: 当前 git 分支名，启动 `pnpm tauri dev` 时注入，右下角分支角标用于区分多 worktree 窗口 */
  readonly VITE_GIT_BRANCH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
