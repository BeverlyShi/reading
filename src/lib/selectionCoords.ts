/**
 * selectionCoords.ts
 * 选区矩形（视口坐标）→ 阅读器根元素坐标 的换算。
 *
 * 选区操作条与翻译气泡都是 position:absolute 挂在阅读区的 relative 容器里，
 * 上报坐标必须是容器坐标系（见 bubblePosition.ts）。阅读器嵌在侧栏 / 页头之后时，
 * 直接把 range.getBoundingClientRect() 的视口坐标报上去，弹层就会整体偏出一个容器原点。
 */

interface RectLike {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

/**
 * @param rangeRect 选区矩形（视口坐标，range.getBoundingClientRect()）
 * @param rootRect  阅读器根元素矩形（视口坐标），根元素铺满 relative 容器，故根坐标 = 容器坐标
 * @returns x 锚点水平中心、y 锚点顶部、yBottom 锚点底部（均为容器坐标系）
 */
export function toContainerCoords(rangeRect: RectLike, rootRect: { left: number; top: number }) {
  return {
    x: rangeRect.left - rootRect.left + rangeRect.width / 2,
    y: rangeRect.top - rootRect.top,
    yBottom: rangeRect.bottom - rootRect.top,
  };
}
