/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_EMBEDDING_PROXY_URL: string;
  /** Dev-only: proxy token fallback when Keychain is unavailable in unsigned dev builds */
  readonly VITE_PROXY_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
