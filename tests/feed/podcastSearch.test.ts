// @vitest-environment node
/**
 * 订阅 · 苹果播客搜索
 *
 * 覆盖：同时搜 cn 和 us、请求参数；按 feedUrl 去重合并（cn 在前，协议 / 末尾斜杠不同也算同一档）；
 * 没有 feedUrl 的丢掉；字段取法（节目名、作者、封面、分类、集数）；一区失败另一区照用、两区都失败给空；
 * 空词不发请求。假 fetch，不联网。
 */
import { describe, expect, it, vi } from 'vitest';
import { podcastSearchUrl, searchPodcasts } from '../../src/services/feed/podcastSearch';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const SANWUHUAN = {
  wrapperType: 'track', kind: 'podcast', collectionName: '三五环', trackName: '三五环', artistName: '刘飞Lufy',
  feedUrl: 'https://proxy.wavpub.com/35huan.xml', trackCount: 231, primaryGenreName: '科技',
  artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', artworkUrl600: 'https://is1-ssl.mzstatic.com/a/600x600bb.jpg',
};
const LEX = {
  collectionName: 'Lex Fridman Podcast', artistName: 'Lex Fridman', feedUrl: 'https://lexfridman.com/feed/podcast/',
  trackCount: 500, primaryGenreName: 'Technology', artworkUrl100: 'https://is1-ssl.mzstatic.com/l/100x100bb.jpg',
};
const EXCLUSIVE = { collectionName: '苹果独家', artistName: 'Apple' };

function regionFetch(byRegion: Record<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const country = new URL(String(input)).searchParams.get('country') ?? '';
    const hit = byRegion[country];
    return hit ? hit() : new Response('', { status: 500 });
  });
}

describe('searchPodcasts', () => {
  it('请求地址：media/entity=podcast、limit=25、带区与搜索词', () => {
    const u = new URL(podcastSearchUrl('三五环', 'cn'));
    expect(u.origin + u.pathname).toBe('https://itunes.apple.com/search');
    expect(Object.fromEntries(u.searchParams)).toEqual({ media: 'podcast', entity: 'podcast', limit: '25', country: 'cn', term: '三五环' });
  });

  it('同时搜 cn 和 us，按 feedUrl 去重合并（cn 在前），没有 feedUrl 的丢掉', async () => {
    const fetchImpl = regionFetch({
      cn: () => json({ results: [SANWUHUAN, EXCLUSIVE, LEX] }),
      us: () => json({ results: [{ ...LEX, feedUrl: 'http://lexfridman.com/feed/podcast' }, { ...SANWUHUAN }] }),
    });
    const results = await searchPodcasts(' lex ', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const regions = fetchImpl.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('country')).sort();
    expect(regions).toEqual(['cn', 'us']);
    expect(results.map(r => r.title)).toEqual(['三五环', 'Lex Fridman Podcast']);
    expect(results[0]).toEqual({
      feedUrl: 'https://proxy.wavpub.com/35huan.xml', title: '三五环', author: '刘飞Lufy',
      artworkUrl: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', genre: '科技', episodeCount: 231,
    });
  });

  it('一区失败另一区照用；两区都失败给空，不抛', async () => {
    expect((await searchPodcasts('lex', { fetchImpl: regionFetch({ us: () => json({ results: [LEX] }) }) })).map(r => r.title))
      .toEqual(['Lex Fridman Podcast']);
    expect(await searchPodcasts('lex', { fetchImpl: vi.fn(async () => { throw new Error('offline'); }) })).toEqual([]);
  });

  it('空词不发请求', async () => {
    const fetchImpl = vi.fn();
    expect(await searchPodcasts('   ', { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
