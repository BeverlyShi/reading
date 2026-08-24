/**
 * keychain —— API Key 的系统钥匙串读写（原 src-tauri/src/lib.rs 的 get_api_key/set_api_key）。
 *
 * service 名与 account 口径**必须与 Rust 版逐字一致**（service = `reading-sby`，
 * account = provider），否则用户已存的 Key 读不出来。
 */
import { createRequire } from 'node:module';
import type { Entry } from '@napi-rs/keyring';

export const KEYRING_SERVICE = 'reading-sby';

/** 钥匙串条目的最小接口，便于单测注入假实现（不碰真实钥匙串）。 */
export interface KeychainEntry {
  getPassword(): string | null;
  setPassword(password: string): void;
  deletePassword(): boolean;
}

export type EntryFactory = (service: string, account: string) => KeychainEntry;

/**
 * 懒加载原生模块：单测注入假 Entry 工厂时完全不该碰 `@napi-rs/keyring`
 * （CI 上没有钥匙串/密钥环服务，提前加载徒增崩的可能）。
 */
const requireCjs = createRequire(import.meta.url);
let EntryCtor: (new (service: string, account: string) => Entry) | null = null;

const defaultFactory: EntryFactory = (service, account) => {
  if (!EntryCtor) {
    EntryCtor = requireCjs('@napi-rs/keyring').Entry as new (
      service: string,
      account: string
    ) => Entry;
  }
  return new EntryCtor(service, account);
};

let entryFactory: EntryFactory = defaultFactory;

/** 注入 Entry 工厂（测试用）。传 null 恢复默认（真实钥匙串）。 */
export function setEntryFactory(factory: EntryFactory | null): void {
  entryFactory = factory ?? defaultFactory;
}

function isNoEntry(e: unknown): boolean {
  return /no.?entry|not.?found/i.test(String(e));
}

/** 读某个 provider 的 Key；无条目返回空串（与 Rust 的 `Ok(String::new())` 一致）。 */
export function getApiKey(provider: string): string {
  const entry = entryFactory(KEYRING_SERVICE, provider);
  try {
    return entry.getPassword() ?? '';
  } catch (e) {
    // 无条目在不同平台上表现为 null 或 NoEntry 异常，两种都归一成空串。
    if (isNoEntry(e)) return '';
    throw e;
  }
}

/** 写某个 provider 的 Key；空 key 表示删除条目（无条目时静默通过）。 */
export function setApiKey(provider: string, key: string): void {
  const entry = entryFactory(KEYRING_SERVICE, provider);
  if (key.length === 0) {
    try {
      entry.deletePassword();
    } catch (e) {
      // 条目本就不存在（NoEntry）视为成功，与 Rust 版同口径；其余错误原样抛出。
      if (!isNoEntry(e)) throw e;
    }
    return;
  }
  entry.setPassword(key);
}
