/**
 * transcribePrefs.ts — 「转写后用模型整理文字稿」开关。
 *
 * 2026-12（任务 15）起存在 settings.transcribe_cleanup：转写搬进了知识库服务，服务要读它（缺省 = 整理）。
 * 以前存在 localStorage 的 `transcribe.cleanup`，第一次读时一次性迁进设置并删掉旧值（设置里已有值就以设置为准）。
 */
import { getApi } from '@/services/api';

const LEGACY_KEY = 'transcribe.cleanup';
const SETTING_KEY = 'transcribe_cleanup';

let migrated: Promise<void> | null = null;

function readLegacy(): boolean | null {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    return raw === null ? null : raw !== 'false';
  } catch {
    return null;
  }
}

/** 把 localStorage 的旧值搬进设置（只搬一次；失败下次再试） */
export function migrateTranscribeCleanup(): Promise<void> {
  migrated ??= (async () => {
    const legacy = readLegacy();
    if (legacy === null) return;
    const current = await getApi().call('settings.get', { key: SETTING_KEY });
    if (current === null || current === undefined) await getApi().call('settings.set', { key: SETTING_KEY, value: legacy });
    try {
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* 删不了下次还会再看一眼，设置里已有值就不会覆盖 */
    }
  })().catch(err => {
    migrated = null;
    console.warn('[transcribePrefs] migrate legacy cleanup flag failed', err);
  });
  return migrated;
}

/** 读开关；没设过 = 整理 */
export async function getTranscribeCleanup(): Promise<boolean> {
  await migrateTranscribeCleanup();
  try {
    const v = await getApi().call('settings.get', { key: SETTING_KEY });
    return v !== false;
  } catch {
    return readLegacy() ?? true;
  }
}

export async function setTranscribeCleanup(on: boolean): Promise<void> {
  await migrateTranscribeCleanup();
  await getApi().call('settings.set', { key: SETTING_KEY, value: on });
}

/** 仅测试用 */
export function __resetTranscribePrefsForTests(): void {
  migrated = null;
}
