/**
 * keychain —— API Key 的系统钥匙串读写（原 src-tauri/src/lib.rs 的 get_api_key/set_api_key）。
 *
 * service 名与 account 口径**必须与 Rust 版逐字一致**（service = `wenji`，
 * account = provider），否则用户已存的 Key 读不出来。改名前的条目存在旧服务名下，
 * 读不到新名时回退读一次并迁过来（与 Rust 版同口径，旧条目不删）。
 */
import { createRequire } from 'node:module';
import type { Entry } from '@napi-rs/keyring';

export const KEYRING_SERVICE = 'wenji';

/** 改名（reading-sby → 问集/wenji）前的服务名，只用于回退读取与一次性迁移。 */
export const LEGACY_KEYRING_SERVICE = 'reading-sby';

/**
 * 冒烟 / e2e 用的隔离开关：设了 `READING_KEYRING_SERVICE` 就改用这个服务名、且不回退旧服务名，
 * 打包后的 app 跑测试时碰不到开发者真实的 Key（读真实条目还会弹钥匙串授权框卡住主线程）。
 * 与 `READING_DATA_DIR` 配套使用；正式使用不设。
 */
function activeService(): string {
  return process.env.READING_KEYRING_SERVICE || KEYRING_SERVICE;
}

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

function readService(service: string, provider: string): string {
  const entry = entryFactory(service, provider);
  try {
    return entry.getPassword() ?? '';
  } catch (e) {
    // 无条目在不同平台上表现为 null 或 NoEntry 异常，两种都归一成空串。
    if (isNoEntry(e)) return '';
    throw e;
  }
}

/**
 * 交进来的 Key：桌面 app 的助手子进程不自己读钥匙串（另一个进程读会再弹一次授权框），由主进程读好交过来。
 * 设了以后 getApiKey 只查这一份，没有就是空串（按「未配置」处理）；null = 照常读钥匙串（命令行、评测台、主进程）。
 */
let handedKeys: Map<string, string> | null = null;

/** 改用交进来的 Key（每次整份替换，空值丢掉）；之后本进程不再碰钥匙串。传 null 恢复读钥匙串（测试用） */
export function setHandedKeys(keys: Record<string, string | undefined> | null): void {
  handedKeys = keys && new Map(Object.entries(keys).filter((e): e is [string, string] => Boolean(e[1])));
}

/** 是否在用交进来的 Key（读方据此别缓存：主进程每次开会话都会交最新的一份） */
export function usingHandedKeys(): boolean {
  return handedKeys !== null;
}

/** 读某个 provider 的 Key；无条目返回空串（与 Rust 的 `Ok(String::new())` 一致）。 */
export function getApiKey(provider: string): string {
  if (handedKeys) return handedKeys.get(provider) ?? '';
  const service = activeService();
  const key = readService(service, provider);
  if (key.length > 0 || service !== KEYRING_SERVICE) return key;
  const legacy = readService(LEGACY_KEYRING_SERVICE, provider);
  if (legacy.length === 0) return '';
  try {
    entryFactory(KEYRING_SERVICE, provider).setPassword(legacy);
  } catch {
    // 迁移失败不影响本次读取，下次再试。
  }
  return legacy;
}

/** 写某个 provider 的 Key；空 key 表示删除条目（无条目时静默通过）。 */
export function setApiKey(provider: string, key: string): void {
  const entry = entryFactory(activeService(), provider);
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
