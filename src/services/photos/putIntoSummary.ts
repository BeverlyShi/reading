/**
 * putIntoSummary — 把一批照片「放进总结页」（照片集页面工具条、总结页照片模块共用的入口）。
 *
 * 照片不复制：总结页里落一个照片模块（`reading-photos` 围栏），只记用了哪些照片、顺序、分组。
 * target 'new' = 在照片集所在主题下新建一篇总结，名字自动取「<照片集名> · 挑选」；传 rel = 追加到已有的那篇末尾
 * （开着编辑器就走编辑器事务，没开着写盘，同 citeTo.appendCiteToPage）。
 * 返回落到的总结页 rel，调用方据此开标签、播动效。
 */
export interface PutPhotosArgs {
  albumId: string;
  photoIds: string[];
  /** 新建一篇，或追加到已有总结页的 rel */
  target: 'new' | { rel: string };
  /** 照片集所在主题（新建时用来定目录与页头 topic） */
  topicRel: string;
}

export async function putPhotosIntoSummary(_args: PutPhotosArgs): Promise<string> {
  // 实现见批 2-A（照片模块节点落地后在这里接上）
  throw new Error('putPhotosIntoSummary: not implemented yet');
}
