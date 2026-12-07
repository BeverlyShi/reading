/**
 * 数据目录解析：默认必须指向 Tauri 时代的目录（换壳后用户数据零迁移）。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { APP_IDENTIFIER, articleImagesDir, dbPath, extensionTokenPath, getAppDataDir } from '../paths.js';

const original = process.env.READING_DATA_DIR;
afterEach(() => {
  if (original === undefined) delete process.env.READING_DATA_DIR;
  else process.env.READING_DATA_DIR = original;
});

describe('paths', () => {
  it('数据目录名沿用换壳前的 bundle id（改了就找不到老数据）', () => {
    expect(APP_IDENTIFIER).toBe('com.tauri-app.reading-sby');
  });

  it('默认目录带上 bundle id', () => {
    delete process.env.READING_DATA_DIR;
    expect(getAppDataDir()).toContain(APP_IDENTIFIER);
  });

  it('READING_DATA_DIR 优先', () => {
    process.env.READING_DATA_DIR = '/tmp/reading-test';
    expect(getAppDataDir()).toBe('/tmp/reading-test');
    expect(dbPath()).toBe('/tmp/reading-test/reading-sby.db');
    expect(extensionTokenPath()).toBe('/tmp/reading-test/extension_token.txt');
    expect(articleImagesDir()).toBe('/tmp/reading-test/article_images');
  });

  it('显式 dataDir 覆盖 env', () => {
    process.env.READING_DATA_DIR = '/tmp/reading-test';
    expect(dbPath('/other')).toBe('/other/reading-sby.db');
  });
});
