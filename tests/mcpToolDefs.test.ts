/**
 * 工具清单只有一份来源（`@reading/core/tools` 的 defs.ts）。
 *
 * mcpb-bridge 是独立打包的纯 JS 包（`mcpb pack` 只收自己目录下的文件），没法直接 import
 * core 的 TS 源码，故它带一份由 `pnpm gen:mcp-defs` 生成的副本。本测试把两边钉死：改了
 * core（或工具描述的 md）忘了重新生成，CI 立刻红。薄桥随批 6 的 .mcpb 改造删除后，本测试
 * 一并删掉。
 *
 * 另一半职责是把「description 是提示词」这件事变成门禁：写工具必须点明会写数据、删除动作
 * 必须要求先跟用户确认——这些话一旦被顺手删掉，模型就会当成只读工具随手调。
 */

import { describe, it, expect } from 'vitest';

import {
  TOOLS, MCP_TOOLS, LOCAL_MCP_TOOLS, PENDING_TOOLS, pendingToolError,
} from '@reading/core/tools';
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS } from '../mcpb-bridge/bridge.js';

/** 会真实写入用户数据的四件（write_feed_digest 只写 digests/，但同样是写） */
const WRITE_TOOLS = ['manage_feeds', 'manage_topics', 'edit_page', 'write_feed_digest'];
/** 只读三件：靠传哪个参数定档、都有精简 / 详细两档 */
const READ_TOOLS = ['check_feeds', 'browse_topics', 'get_relation_map'];
/** 带删除动作的三件（取消关注 / 删主题 / 删页面），description 必须要求先跟用户确认 */
const DELETE_TOOLS = ['manage_feeds', 'manage_topics', 'edit_page'];

const tool = (name: string) => TOOLS.find(item => item.name === name)!;

describe('MCP 工具定义', () => {
  it('薄桥的 TOOLS 与 core 的 defs 逐字一致', () => {
    expect(BRIDGE_TOOLS).toEqual(TOOLS);
  });

  it('对外七件工具，按 app 的 tab 排：订阅三件、主题三件、地图一件', () => {
    expect(MCP_TOOLS).toEqual([
      'check_feeds', 'manage_feeds', 'write_feed_digest',
      'browse_topics', 'manage_topics', 'edit_page',
      'get_relation_map',
    ]);
  });

  it('可本地执行（先探 app、没开在无头侧跑）：读三件 + 写速递；其余写工具只能转发给 app', () => {
    expect(LOCAL_MCP_TOOLS).toEqual(['check_feeds', 'browse_topics', 'get_relation_map', 'write_feed_digest']);
    for (const name of ['manage_feeds', 'manage_topics', 'edit_page']) {
      expect(LOCAL_MCP_TOOLS as readonly string[]).not.toContain(name);
    }
  });

  it('已下架的工具不在清单里（实现仍留在代码里等后面批次复用）', () => {
    for (const gone of ['browse_library', 'import_article', 'search_library', 'read_source_context']) {
      expect(MCP_TOOLS).not.toContain(gone);
    }
  });

  it('每件的 description 都是一整篇提示词，不是一句话说明', () => {
    for (const item of TOOLS) expect(item.description.length).toBeGreaterThan(200);
  });

  it('写入工具点明会写数据，否则模型会当成只读工具随手调', () => {
    for (const name of WRITE_TOOLS) expect(tool(name).description).toMatch(/写入/);
  });

  it('带删除动作的工具要求先跟用户确认——客户端的授权提示不算闸门', () => {
    for (const name of DELETE_TOOLS) expect(tool(name).description).toMatch(/确认/);
  });

  it('精简 / 详细两档在三件读工具上都摆出来，取值只有这两个', () => {
    for (const name of READ_TOOLS) {
      expect(tool(name).inputSchema.properties.format).toBeDefined();
    }
    for (const item of TOOLS) {
      const format = item.inputSchema.properties.format;
      if (format) expect(format.enum).toEqual(['concise', 'detailed']);
    }
  });

  it('browse_topics 的 status 只筛第 1 档的三种状态，description 里也写明了', () => {
    expect(tool('browse_topics').inputSchema.properties.status.enum)
      .toEqual(['待研究', '研究中', '阶段完成']);
    expect(tool('browse_topics').description).toMatch(/只想看某个状态的主题/);
  });

  it('动作型工具把 action 做成必填枚举，不靠参数组合隐式判断', () => {
    for (const [name, actions] of [
      ['manage_feeds', ['directory', 'list', 'follow', 'unfollow']],
      ['manage_topics', ['create', 'rename', 'set_status', 'delete', 'move']],
      ['edit_page', ['create', 'edit', 'append', 'replace', 'set_meta', 'delete']],
    ] as const) {
      expect(tool(name).inputSchema.required).toEqual(['action']);
      expect(tool(name).inputSchema.properties.action.enum).toEqual([...actions]);
    }
  });

  it('manage_topics 写明目标主题不存在时不自作主张新建——防手误建出一堆近似主题', () => {
    expect(tool('manage_topics').description).toMatch(/不会自动新建/);
    expect(tool('manage_topics').inputSchema.properties.new_topic).toBeDefined();
  });

  it('get_relation_map 只看不改：改关系转去 edit_page，并写明要 app 在运行', () => {
    expect(tool('get_relation_map').description).toMatch(/edit_page/);
    expect(tool('get_relation_map').description).toMatch(/app 在运行/);
    expect(tool('get_relation_map').inputSchema.properties.hops).toBeDefined();
  });

  it('七件全部接线：待实现表已空（函数留着，下一轮再先放后做）', () => {
    expect(PENDING_TOOLS).toEqual({});
    for (const name of MCP_TOOLS) expect(PENDING_TOOLS[name]).toBeUndefined();
    expect(pendingToolError('将来某件').message).toMatch(/还在开发中/);
  });

  it('读工具靠传哪个参数定档，一个必填都没有', () => {
    for (const name of READ_TOOLS) {
      expect(tool(name).inputSchema.required ?? []).toEqual([]);
    }
  });

  it('check_feeds 四档：分类、只读不标已看、速递素材三个参数都摆出来', () => {
    const props = tool('check_feeds').inputSchema.properties;
    expect(props.category).toBeDefined();
    expect(props.mark_seen.type).toBe('boolean');
    expect(props.digest.type).toBe('boolean');
    expect(tool('check_feeds').description).toMatch(/四档/);
  });

  it('write_feed_digest 只要 markdown 必传，写明角标写法与「用户编辑过就停」', () => {
    const def = tool('write_feed_digest');
    expect(def.inputSchema.required).toEqual(['markdown']);
    expect(def.description).toMatch(/\[\[feed:短ID\]\]/);
    expect(def.description).toMatch(/用户编辑过就停/);
  });
});
