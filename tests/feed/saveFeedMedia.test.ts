/**
 * 订阅 · 播客与 YouTube 条目收进主题改道
 *
 * 覆盖：正文有音频链接 → 条目链接是已知平台单集页（小宇宙）按链接导入，否则按音频直链导入成
 * 音视频书（来源能被转写时重新解析）、简介去掉音频段转纯文本；音频地址没后缀时退回按单集页链接导入；
 * YouTube 视频落成音视频资料（importYouTubeVideo，规范链接认旧账）；普通文章不变；重复时按同一个来源地址认旧账。导入全靠注入，不联网不碰库。
 */
import { describe, expect, it, vi } from 'vitest';
import { planSave, saveToLibrary, type SaveToLibraryDeps } from '../../src/services/feed/saveToLibrary';
import { feedAudioParagraph } from '../../src/services/feed/feedMedia';
import { resolvePodcastEpisode } from '../../src/services/podcast';
import type { Feed, FeedItem } from '../../src/services/feed/types';

vi.mock('../../src/services/bookService', () => ({
  importBook: vi.fn(),
  importResolvedPodcastEpisode: vi.fn(),
  importYouTubeVideo: vi.fn(),
  findBookBySourceUrl: vi.fn(),
}));
vi.mock('../../src/services/feed/feedRepo', () => ({ markSaved: vi.fn() }));

const FEED = { id: 'feed-1', title: '三五环', url: 'https://proxy.wavpub.com/35huan.xml' } as Feed;
const AUDIO = 'https://cdn.example.com/35huan/e1.mp3';

function makeItem(patch: Partial<FeedItem> = {}): FeedItem {
  return {
    id: 'item-1', feedId: 'feed-1', guid: 'g1', title: 'No.1 聊聊 AI',
    link: 'https://35huan.example.com/1', summary: null, contentHtml: null,
    publishedAt: null, fetchedAt: 0, status: 'seen', savedBookId: null,
    ...patch,
  };
}

describe('planSave', () => {
  it('播客单集，链接认不出平台：按音频直链导入，简介去掉「收听」转纯文本', async () => {
    const item = makeItem({ contentHtml: `${feedAudioParagraph(AUDIO)}<p>本期聊了 <b>AI</b></p><p>第二段</p>` });
    const plan = planSave(item, FEED);
    expect(plan).toEqual({
      kind: 'episode',
      identity: AUDIO,
      episode: { episodeUrl: AUDIO, audioUrl: AUDIO, title: 'No.1 聊聊 AI', podcastName: '三五环', description: '本期聊了 AI\n\n第二段' },
    });
    // 硬要求：落进 source_url 的地址，转写时能重新解析出同一个音频
    expect((await resolvePodcastEpisode(AUDIO)).audioUrl).toBe(AUDIO);
  });

  it('小宇宙单集：按单集页链接导入（走现有小宇宙适配器）', () => {
    const link = 'https://www.xiaoyuzhoufm.com/episode/6af250f830b2f21e46c12fa0';
    const plan = planSave(makeItem({ link, contentHtml: feedAudioParagraph('https://media.xyzcdn.net/a.mp3') }), FEED);
    expect(plan).toEqual({ kind: 'source', source: { type: 'path', path: link }, identity: link });
  });

  it('音频地址没有后缀：退回按单集页链接导入；连链接都没有就仍按音频地址', () => {
    const odd = 'https://cdn.example.com/stream?id=42';
    expect(planSave(makeItem({ contentHtml: feedAudioParagraph(odd) }), FEED))
      .toMatchObject({ kind: 'source', source: { type: 'path', path: 'https://35huan.example.com/1' } });
    expect(planSave(makeItem({ link: null, contentHtml: feedAudioParagraph(odd) }), FEED))
      .toMatchObject({ kind: 'episode', identity: odd });
  });

  it('YouTube 视频：落成音视频资料，频道名用订阅源名、条目正文当简介，认旧账用规范链接', () => {
    const link = 'https://www.youtube.com/watch?v=2hJkprFnzhY&list=PL123';
    const plan = planSave(makeItem({ link, title: '第 13 讲', contentHtml: '<p>简介</p>' }), FEED);
    expect(plan).toEqual({
      kind: 'youtube',
      identity: 'https://www.youtube.com/watch?v=2hJkprFnzhY',
      video: { videoId: '2hJkprFnzhY', title: '第 13 讲', channel: FEED.title, description: '<p>简介</p>' },
    });
  });

  it('YouTube 视频没有简介也能收：不带简介', () => {
    const link = 'https://youtu.be/2hJkprFnzhY';
    const plan = planSave(makeItem({ link, contentHtml: null }), FEED);
    expect(plan.kind).toBe('youtube');
    expect(plan.kind === 'youtube' && plan.video).toEqual({ videoId: '2hJkprFnzhY', title: 'No.1 聊聊 AI', channel: FEED.title });
  });

  it('普通文章不变：有正文走 extension 载荷', () => {
    const plan = planSave(makeItem({ contentHtml: '<p>正文</p>' }), FEED);
    expect(plan.kind === 'source' && plan.source.type).toBe('extension');
  });
});

describe('saveToLibrary 播客分支', () => {
  it('调播客单集导入、带上 feedId，标已收录', async () => {
    const importEpisode = vi.fn(async () => ({ id: 'book-p' }));
    const markSaved = vi.fn(async () => undefined);
    const deps: SaveToLibraryDeps = { importEpisode, markSaved, importBook: vi.fn() };
    const result = await saveToLibrary(makeItem({ contentHtml: feedAudioParagraph(AUDIO) }), FEED, deps);
    expect(result).toEqual({ bookId: 'book-p', created: true });
    expect(importEpisode).toHaveBeenCalledWith(expect.objectContaining({ audioUrl: AUDIO }), 'feed-1');
    expect(deps.importBook).not.toHaveBeenCalled();
    expect(markSaved).toHaveBeenCalledWith('item-1', 'book-p');
  });

  it('早先导入过同一期：按音频地址认下已有那本', async () => {
    const findBookBySourceUrl = vi.fn(async () => ({ id: 'book-old' }));
    const deps: SaveToLibraryDeps = {
      importEpisode: vi.fn(async () => { throw new Error('DUPLICATE'); }),
      findBookBySourceUrl,
      markSaved: vi.fn(async () => undefined),
    };
    const result = await saveToLibrary(makeItem({ contentHtml: feedAudioParagraph(AUDIO) }), FEED, deps);
    expect(result).toEqual({ bookId: 'book-old', created: false });
    expect(findBookBySourceUrl).toHaveBeenCalledWith(AUDIO);
  });
});

describe('saveToLibrary YouTube 分支', () => {
  const link = 'https://www.youtube.com/watch?v=2hJkprFnzhY';

  it('调 YouTube 导入、带上 feedId，不走 importBook', async () => {
    const importYouTube = vi.fn(async () => ({ id: 'book-y' }));
    const deps: SaveToLibraryDeps = { importYouTube, importBook: vi.fn(), markSaved: vi.fn(async () => undefined) };
    const result = await saveToLibrary(makeItem({ link, contentHtml: '<p>简介</p>' }), FEED, deps);
    expect(result).toEqual({ bookId: 'book-y', created: true });
    expect(importYouTube).toHaveBeenCalledWith(expect.objectContaining({ videoId: '2hJkprFnzhY' }), 'feed-1');
    expect(deps.importBook).not.toHaveBeenCalled();
  });

  it('早先从别处导入过同一视频：按规范链接认下已有那本', async () => {
    const findBookBySourceUrl = vi.fn(async () => ({ id: 'book-old' }));
    const deps: SaveToLibraryDeps = {
      importYouTube: vi.fn(async () => { throw new Error('DUPLICATE'); }),
      findBookBySourceUrl,
      markSaved: vi.fn(async () => undefined),
    };
    const result = await saveToLibrary(makeItem({ link: `${link}&t=42s` }), FEED, deps);
    expect(result).toEqual({ bookId: 'book-old', created: false });
    expect(findBookBySourceUrl).toHaveBeenCalledWith(link);
  });
});
