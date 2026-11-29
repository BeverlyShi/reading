/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Dev-only: 当前 git 分支名，启动 dev server 时由 vite.config.ts 注入，右下角分支角标用于区分多 worktree 窗口 */
  readonly VITE_GIT_BRANCH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// epub.js 的默认章节视图（杂志模式继承它，见 hooks/epub/magazineView）；包里的类型没导出这条路径
declare module 'epubjs/src/managers/views/iframe' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const IframeView: any;
  export default IframeView;
}
