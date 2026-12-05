/**
 * pdfFonts — PDF 里没内嵌字体的中日韩文字，PDFium 自己没有字可用（wasm 里看不到系统字体），会画成空白。
 * 这里给它配「缺哪种文字就借一个系统字体」：按平台列几个候选，第一次用到时同步读进来（后台线程里，不卡界面）。
 *
 * 读系统字体走 asset 协议，主进程只放行系统字体目录下的字体文件（packages/desktop/src/protocol.ts systemFontAllowed）。
 * 不连网：EmbedPDF 默认会去 CDN 拉 Noto 字体，本地应用不该这样。
 */

import type { FontCharset } from '@embedpdf/models';

type Platform = 'mac' | 'win' | 'other';

/** FontCharset 的取值（models 里是 const enum 的声明，这边直接用数） */
const SHIFTJIS = 128;
const HANGEUL = 129;
const GB2312 = 134;
const CHINESEBIG5 = 136;

const CANDIDATES: Record<Platform, Partial<Record<number, string[]>>> = {
  mac: {
    [GB2312]: ['/System/Library/Fonts/Hiragino Sans GB.ttc', '/System/Library/Fonts/STHeiti Light.ttc', '/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Supplemental/Songti.ttc'],
    [CHINESEBIG5]: ['/System/Library/Fonts/STHeiti Light.ttc', '/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Supplemental/Songti.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc'],
    [SHIFTJIS]: ['/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc'], // i18n-exception: macOS 系统字体的文件名
    [HANGEUL]: ['/System/Library/Fonts/AppleSDGothicNeo.ttc'],
  },
  win: {
    [GB2312]: ['msyh.ttc', 'simsun.ttc', 'simhei.ttf'],
    [CHINESEBIG5]: ['msjh.ttc', 'mingliu.ttc', 'msyh.ttc'],
    [SHIFTJIS]: ['YuGothR.ttc', 'meiryo.ttc', 'msgothic.ttc'],
    [HANGEUL]: ['malgun.ttf', 'gulim.ttc'],
  },
  other: {
    [GB2312]: ['/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'],
    [CHINESEBIG5]: ['/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'],
    [SHIFTJIS]: ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'],
    [HANGEUL]: ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'],
  },
};

export function fontPlatform(userAgent: string): Platform {
  if (/Mac/i.test(userAgent)) return 'mac';
  if (/Win/i.test(userAgent)) return 'win';
  return 'other';
}

/** 候选字体的完整路径（Windows 的只写了文件名，补上字体目录） */
export function fontCandidates(platform: Platform, charset: number, winFontsDir = 'C:\\Windows\\Fonts'): string[] {
  const list = CANDIDATES[platform][charset] ?? [];
  return platform === 'win' ? list.map(name => `${winFontsDir}\\${name}`) : list;
}

const PREFIX = 'sysfont:';

export function assetUrl(path: string): string {
  return `asset://localhost/${encodeURIComponent(path)}`;
}

/** 给 createPdfiumEngine 的 fontFallback：字体「地址」是 sysfont:<字符集>，真正读哪个文件由 fontLoader 挨个试 */
export function systemFontFallback(platform: Platform, read: (url: string) => Uint8Array | null) {
  const fonts: Partial<Record<FontCharset, string>> = {};
  for (const charset of [GB2312, CHINESEBIG5, SHIFTJIS, HANGEUL]) {
    if (fontCandidates(platform, charset).length) fonts[charset as FontCharset] = `${PREFIX}${charset}`;
  }
  return {
    fonts,
    fontLoader: (key: string): Uint8Array | null => {
      if (!key.startsWith(PREFIX)) return null;
      for (const file of fontCandidates(platform, Number(key.slice(PREFIX.length)))) {
        const data = read(assetUrl(file));
        if (data && data.byteLength > 0) return data;
      }
      return null;
    },
  };
}

/** 后台线程里同步读一个地址（PDFium 要字时是同步回调） */
export function readSync(url: string): Uint8Array | null {
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    xhr.responseType = 'arraybuffer';
    xhr.send();
    return xhr.status >= 200 && xhr.status < 300 && xhr.response ? new Uint8Array(xhr.response as ArrayBuffer) : null;
  } catch {
    return null;
  }
}
