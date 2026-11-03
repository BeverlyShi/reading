import { beforeEach, describe, expect, it } from 'vitest';
import {
  __resetWikiLayoutV2Cache, isWikiLayoutV2, loadWikiLayoutV2, setWikiLayoutV2Cached, topicRelForRoot, wikiLayoutV2Key,
} from '../wikiLayoutFlag';

beforeEach(() => __resetWikiLayoutV2Cache());

describe('wikiLayoutFlag', () => {
  it('没读过 / 非桌面环境一律按没迁：新主题照旧落 questions/', async () => {
    expect(isWikiLayoutV2('/wiki')).toBe(false);
    expect(await loadWikiLayoutV2('/wiki')).toBe(false);
    expect(topicRelForRoot('/wiki', '题')).toBe('questions/题.md');
    expect(topicRelForRoot(null, '题')).toBe('questions/题.md');
  });

  it('迁过的根落 <题>/主题.md，按根分开记', () => {
    setWikiLayoutV2Cached('/wiki', true);
    expect(topicRelForRoot('/wiki', '题')).toBe('题/主题.md');
    expect(topicRelForRoot('/other', '题')).toBe('questions/题.md');
    expect(wikiLayoutV2Key('/wiki')).toBe('wiki_layout_v2_done:/wiki');
  });
});
