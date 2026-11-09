// @vitest-environment node
/**
 * reading-mcp 无头侧的「app 没开」文案（工具面 V2 · 批 0）。
 *
 * 这句话是模型唯一的线索：说不清为什么要 app 在跑，它就会拿别的工具硬凑；不点明读的三件
 * 照常可用，它会以为整套工具都废了。三件写工具各有各的理由，逐条钉住。
 */

import { describe, expect, it } from 'vitest';
import { appNotRunning } from '../packages/mcp/src/appBridge';

const WRITE_TOOLS = ['manage_feeds', 'manage_topics', 'manage_files', 'edit_page', 'transcribe_media'];

describe('reading-mcp App bridge 错误文案', () => {
  it.each(WRITE_TOOLS)('%s 说清 app 未在运行、要 app 做什么、以及重试方式', tool => {
    const message = appNotRunning(tool);
    expect(message).toContain(tool);
    expect(message).toContain('未在运行');
    expect(message).toContain('打开 Reading app 后重试');
  });

  it('每件写工具给的是它自己的理由，不是同一句套话', () => {
    expect(appNotRunning('manage_feeds')).toContain('发现订阅地址');
    expect(appNotRunning('manage_topics')).toContain('主题文件');
    expect(appNotRunning('manage_files')).toContain('抓取解析');
    expect(appNotRunning('edit_page')).toContain('索引');
    expect(appNotRunning('transcribe_media')).toContain('百炼 Key');
  });

  it('文案点明读的两件照常可用，模型才不会以为整套工具都废了', () => {
    const message = appNotRunning('manage_topics');
    expect(message).toContain('check_feeds');
    expect(message).toContain('browse_topics');
    expect(message).toContain('map 要 app 开着');
    expect(message).toContain('app 关着也能用');
    // check_feeds 这时只读库不拉新，不说清模型会以为拉过一遍了
    expect(message).toContain('不拉新');
  });

  it('已下架 / 已退役的工具名不该再出现在文案里', () => {
    const message = appNotRunning('manage_topics');
    for (const gone of ['import_article', 'browse_library', 'read_outline', 'search_library', 'get_relation_map']) {
      expect(message).not.toContain(gone);
    }
  });

  it('不在字典里的工具走兜底，同样带工具名与下一步', () => {
    const message = appNotRunning('某件没登记的工具');
    expect(message).toContain('某件没登记的工具');
    expect(message).toContain('打开 Reading app 后重试');
  });
});
