import { describe, expect, it } from 'vitest';
import { localFileUrl, localFileUrlToPath } from '../localFileUrl.js';

describe('localFileUrl', () => {
  it('格式钉死：正文里存着这种地址，改了老图片就显示不了', () => {
    expect(localFileUrl('/Users/a/Library/Application Support/com.tauri-app.reading-sby/article_images/x 1.png'))
      .toBe('asset://localhost/%2FUsers%2Fa%2FLibrary%2FApplication%20Support%2Fcom.tauri-app.reading-sby%2Farticle_images%2Fx%201.png');
  });

  it('来回转换得回原路径（含中文、空格、#、?）', () => {
    for (const p of ['/tmp/a.png', '/Users/a/文档/图 #1?.jpg', 'C:\\Users\\a\\b.png']) {
      expect(localFileUrlToPath(localFileUrl(p))).toBe(p);
    }
  });
});
