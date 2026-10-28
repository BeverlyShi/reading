/**
 * transcribePrefs.ts — 转写的单机偏好：转写后要不要用 DeepSeek 整理文字稿。
 * settings 表没有通用 kv，落 localStorage（同侧栏开合、助手固定那套）；读不到默认整理。
 */

const CLEANUP_KEY = 'transcribe.cleanup';

export function getTranscribeCleanup(): boolean {
  try {
    return localStorage.getItem(CLEANUP_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setTranscribeCleanup(on: boolean): void {
  try {
    localStorage.setItem(CLEANUP_KEY, String(on));
  } catch {
    /* 存不了就只管这一次 */
  }
}
