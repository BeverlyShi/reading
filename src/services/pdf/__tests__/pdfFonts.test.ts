import { describe, expect, it, vi } from 'vitest';
import { localFileUrl } from '@reading/core/localFileUrl';
import { fontCandidates, fontPlatform, systemFontFallback } from '../pdfFonts';

const GB2312 = 134;

describe('fontPlatform', () => {
  it('按 UA 认平台', () => {
    expect(fontPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
    expect(fontPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('win');
    expect(fontPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });
});

describe('fontCandidates', () => {
  it('Windows 的候选补上字体目录', () => {
    expect(fontCandidates('win', GB2312, 'D:\\Win\\Fonts')[0]).toBe('D:\\Win\\Fonts\\msyh.ttc');
  });

  it('没配的字符集没有候选', () => {
    expect(fontCandidates('mac', 0)).toEqual([]);
  });
});

describe('systemFontFallback', () => {
  it('中日韩字符集都配上了，地址是 sysfont: 占位', () => {
    const config = systemFontFallback('mac', () => null);
    expect(config.fonts[GB2312 as keyof typeof config.fonts]).toBe('sysfont:134');
    expect(Object.keys(config.fonts).sort()).toEqual(['128', '129', '134', '136']);
  });

  it('按顺序试候选，第一个读得到的就用', () => {
    const [first, second] = fontCandidates('mac', GB2312);
    const font = new Uint8Array([1, 2, 3]);
    const read = vi.fn((url: string) => (url === localFileUrl(second) ? font : null));
    const { fontLoader } = systemFontFallback('mac', read);
    expect(fontLoader('sysfont:134')).toBe(font);
    expect(read.mock.calls.map(call => call[0])).toEqual([localFileUrl(first), localFileUrl(second)]);
  });

  it('都读不到、或不是 sysfont: 的地址，给 null', () => {
    const { fontLoader } = systemFontFallback('mac', () => null);
    expect(fontLoader('sysfont:134')).toBeNull();
    expect(fontLoader('https://cdn.example/font.otf')).toBeNull();
  });

  it('asset 地址把整条路径编码进去', () => {
    expect(localFileUrl('/System/Library/Fonts/STHeiti Light.ttc')).toBe('asset://localhost/%2FSystem%2FLibrary%2FFonts%2FSTHeiti%20Light.ttc');
  });
});
