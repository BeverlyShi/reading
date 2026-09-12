import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Update } from '@tauri-apps/plugin-updater';

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  check: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('../env', () => ({ isTauri: mocks.isTauri }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: mocks.check }));
vi.mock('../errorLogSink', () => ({ logError: mocks.logError }));

import { checkForUpdate, checkForUpdateResult } from '../updater';

/** 只有 version 字段被用到，够 UI 与本测试使用 */
const fakeUpdate = { version: '0.9.1', body: '修了几个 bug' } as unknown as Update;

describe('updater', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isTauri.mockReturnValue(true);
    // 守卫里看的是「非开发态」，测试进程默认 DEV=true，得先关掉
    vi.stubEnv('DEV', false);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('浏览器预览（非 Tauri）不查更新', async () => {
    mocks.isTauri.mockReturnValue(false);
    await expect(checkForUpdateResult()).resolves.toEqual({ status: 'latest' });
    await expect(checkForUpdate()).resolves.toBeNull();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it('开发态不查更新', async () => {
    vi.stubEnv('DEV', true);
    await expect(checkForUpdateResult()).resolves.toEqual({ status: 'latest' });
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it('有新版本时返回 available', async () => {
    mocks.check.mockResolvedValue(fakeUpdate);
    await expect(checkForUpdateResult()).resolves.toEqual({ status: 'available', update: fakeUpdate });
    await expect(checkForUpdate()).resolves.toBe(fakeUpdate);
  });

  it('没有新版本时返回 latest', async () => {
    mocks.check.mockResolvedValue(null);
    await expect(checkForUpdateResult()).resolves.toEqual({ status: 'latest' });
    await expect(checkForUpdate()).resolves.toBeNull();
  });

  it('查不动时返回 error 并记一条错误日志', async () => {
    const error = new Error('network down');
    mocks.check.mockRejectedValue(error);
    await expect(checkForUpdateResult()).resolves.toEqual({ status: 'error', error });
    // 静默检查那条通道把失败吞成 null，不打扰用户
    await expect(checkForUpdate()).resolves.toBeNull();
    expect(mocks.logError).toHaveBeenCalled();
  });
});
