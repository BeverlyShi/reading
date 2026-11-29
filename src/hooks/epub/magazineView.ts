/**
 * magazineView — 杂志模式的章节视图：在 epub.js 量页数、定位、显示一章之前，就把这一章的版式换好、图片缩好。
 *
 * 为什么不放在 rendition.hooks.content / 'rendered' 里做：epub.js 是先 display（算好页数、按目标位置滚过去、
 * 把这一章亮出来），再触发 hooks.content。版式在那之后才换、图片在解码之后才缩，这一章就会在眼前
 * 先按原样排一遍再跳一下（闪），页数和位置也是按换版式之前算的——往回翻过章节边界落不到上一篇的最后一页、
 * 从目录跳过去会差页，宽度变了又触发一轮 expand / 重排（卡）。
 *
 * 这里换掉 epub.js 默认的 IframeView：
 *   - load：iframe 文档一载入，认角色、换杂志版式（styleMagazineDocument）；
 *   - render：epub.js 分好栏之后，先写上阅读设置（字体、字号、行距、边距，本来是 hooks.content 才写到 body 上的），
 *     等图片解码（最多等 IMAGE_WAIT_MS），裁掉图自带的白边（trimImageWhitespace），按当页剩余空间缩图
 *     （fitMagazineImages），最后重量一次宽度。
 * 这两步都在这一章亮出来、定位之前，所以亮出来就是最终的样子，定位也按最终的版式算。
 */
import { fitMagazineImages, styleMagazineDocument, trimImageWhitespace } from './magazineContent';

/** 图片解码最多等这么久：本地 epub 里的图一般几十毫秒就好，坏图不该把整章卡住 */
const IMAGE_WAIT_MS = 1500;

type ThemesLike = { overrides?: (contents: unknown) => void };

function waitForImages(doc: Document): Promise<void> {
  const decoding = Promise.all(Array.from(doc.images).map(img => img.decode().catch(() => {})));
  return Promise.race([decoding.then(() => {}), new Promise<void>(r => setTimeout(r, IMAGE_WAIT_MS))]);
}

/**
 * 造杂志模式的视图类，交给 `book.renderTo(el, { view })`。
 * getThemes 取 rendition.themes（视图先于 rendition 构造完拿不到，用时再取）。
 */
export async function createMagazineView(getThemes: () => ThemesLike | undefined): Promise<unknown> {
  // epub.js 的默认视图类；用时再载，测试里 mock 掉 epubjs 的不受影响
  const { default: IframeView } = await import('epubjs/src/managers/views/iframe');

  return class MagazineView extends IframeView {
    load(contents: unknown) {
      return super.load(contents).then((loaded: unknown) => {
        const doc: Document | undefined = this.document;
        if (doc) styleMagazineDocument(doc);
        return loaded;
      });
    }

    render(request: unknown, show?: unknown) {
      return super.render(request, show).then(async () => {
        const doc: Document | undefined = this.document;
        if (!doc) return;
        // 阅读设置要写在 epub.js 分栏（它也往 body 上写边距）之后，和 hooks.content 里那一遍的结果一致，
        // 不然亮出来之后边距再变一次，整章又重排
        try {
          getThemes()?.overrides?.(this.contents);
        } catch { /* hooks.content 里还会再写一遍 */ }
        await waitForImages(doc);
        // 先裁掉图自带的白边，再按裁过的尺寸缩图
        doc.querySelectorAll('img').forEach(img => trimImageWhitespace(img));
        const pageWidth = this.layout?.delta;
        if (pageWidth) fitMagazineImages(doc, pageWidth);
        this.expand();
      });
    }
  };
}
