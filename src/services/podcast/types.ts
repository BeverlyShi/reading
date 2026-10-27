/**
 * 播客适配器层类型（BEV-250）。
 *
 * 「通用的是后半段，前半段是按平台写的适配器」——每个平台一个 PodcastAdapter，
 * 负责把「单集页面链接」解析成「音频公网直链 + 标题/时长/封面」。后半段（下载 → 异步
 * ASR 带说话人分离 → 转写阅读）复用 BEV-209 的句表 / 阅读器。
 */

/** 适配器解析出的单集元数据。 */
export interface ResolvedEpisode {
  /** 单集页面 URL——落 books.source_url，作 provenance + 转写重试时的「重新解析」锚点。 */
  episodeUrl: string;
  /** 音频公网直链——喂 ASR（paraformer file_urls）/ 下载到本地供点句跳播。 */
  audioUrl: string;
  /** 单集标题。 */
  title: string;
  /** 播客（节目）名——落 books.author。 */
  podcastName: string;
  /** 时长（毫秒，可选）——卡片副文案/费用预估用。 */
  durationMs?: number;
  /** 封面（base64 dataURL，可选）。 */
  coverData?: string | null;
  /** 单集简介（show notes，纯文本、保留换行）——落 content_raw.raw_text，阅读页当「简介」显示，里面的时间点可点 */
  description?: string;
}

/** 单个平台适配器。新增平台 = 多一个实现并注册进 registry。 */
export interface PodcastAdapter {
  readonly id: string;
  /** 仅凭 URL 的廉价判定：本适配器是否处理该链接（不联网）。 */
  match(url: string): boolean;
  /** 拉取并解析单集元数据 + 音频直链。失败抛错（错误信息透出给用户提示）。 */
  resolve(url: string): Promise<ResolvedEpisode>;
}
