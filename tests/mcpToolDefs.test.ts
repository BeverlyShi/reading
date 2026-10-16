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
 *
 * 工具说明有中英两版（TOOLS / TOOLS_EN）：中文版的断言照旧，英文版守住「与中文版只差说明文字」
 * ——工具集、参数结构、枚举值、必填项一处都不能漂移；英文说明里除了原样保留的中文数据值不许夹中文。
 *
 * 说明分两层（工具面 V3 批 2b）：源定义是 summary（参数层）+ rules（规则层），发给宿主时由
 * `toolDefs(lang, { layout })` 拼成 description。内容断言都对默认 'mcp' 拼法（= 线上 Claude 看到的）做；
 * 另有一条回归把 'mcp' 拼法钉在批 2a 的原文上：拆两层只切分、不改一个字。
 * fixture `tests/fixtures/mcp-tool-descriptions-2a.json` 的生成办法：取
 * `git show 20eae627:packages/core/src/tools/defs.ts` 存成临时文件，用 tsx 导入它的 TOOLS / TOOLS_EN，
 * 写成 `{ zh: { 工具名: description }, en: { … } }`（JSON.stringify 两格缩进）。
 */

import { describe, it, expect } from 'vitest';

import {
  TOOLS, TOOLS_EN, toolDefs, toolDefSources, toolRulesPrompt, MCP_TOOLS, LOCAL_MCP_TOOLS, PENDING_TOOLS,
  pendingToolError, type McpJsonSchema, type McpToolDefOut,
} from '@reading/core/tools';
import descriptions2a from './fixtures/mcp-tool-descriptions-2a.json';
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS, TOOLS_EN as BRIDGE_TOOLS_EN, toolsFor } from '../mcpb-bridge/bridge.js';
import { listTools } from '../packages/mcp/src/listTools';

/** 会真实写入用户数据的三件（edit_page 还管写速递，只写 digests/，同样是写） */
const WRITE_TOOLS = ['manage_feeds', 'manage_topics', 'edit_page'];
/** 只读三件：action 必传、都有精简 / 详细两档 */
const READ_TOOLS = ['check_feeds', 'browse_topics', 'get_relation_map'];
/** 带删除动作的三件（取消关注 / 删主题 / 删页面），description 必须要求先跟用户确认 */
const DELETE_TOOLS = ['manage_feeds', 'manage_topics', 'edit_page'];

/** 默认 'mcp' 拼法的中文版：线上 Claude 看到的样子 */
const ZH = toolDefs('zh');
const EN = toolDefs('en');
const tool = (name: string) => ZH.find(item => item.name === name)!;

describe('MCP 工具定义', () => {
  it('薄桥的 TOOLS 与 core 的 toolDefs(\'zh\')（mcp 拼法）逐字一致', () => {
    expect(BRIDGE_TOOLS).toEqual(ZH);
  });

  it('薄桥的英文版 TOOLS_EN 也与 core 的 toolDefs(\'en\') 逐字一致', () => {
    expect(BRIDGE_TOOLS_EN).toEqual(EN);
  });

  it('对外七件工具，按 app 的 tab 排：订阅两件、主题三件、地图一件（速递并进 edit_page），最后是看现场的 get_app_context', () => {
    expect(MCP_TOOLS).toEqual([
      'check_feeds', 'manage_feeds',
      'browse_topics', 'manage_topics', 'edit_page',
      'get_relation_map',
      'get_app_context',
    ]);
  });

  it('可本地执行（先探 app、没开在无头侧跑）：读三件与 get_app_context；写工具整件只能转发（edit_page 的速递档在 dispatch 里按入参放行）', () => {
    expect(LOCAL_MCP_TOOLS).toEqual(['check_feeds', 'browse_topics', 'get_relation_map', 'get_app_context']);
    for (const name of ['manage_feeds', 'manage_topics', 'edit_page']) {
      expect(LOCAL_MCP_TOOLS as readonly string[]).not.toContain(name);
    }
  });

  it('已下架的工具不在清单里（实现仍留在代码里等后面批次复用）', () => {
    for (const gone of ['browse_library', 'import_article', 'search_library', 'read_source_context', 'write_feed_digest']) {
      expect(MCP_TOOLS).not.toContain(gone);
    }
  });

  it('每件的 description 都是一整篇提示词，不是一句话说明', () => {
    for (const item of ZH) expect(item.description.length).toBeGreaterThan(200);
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
    for (const item of ZH) {
      const format = item.inputSchema.properties.format;
      if (format) expect(format.enum).toEqual(['concise', 'detailed']);
    }
  });

  it('browse_topics 的 status 只筛 list(kind=主题) 的三种状态，description 里也写明了', () => {
    expect(tool('browse_topics').inputSchema.properties.status.enum)
      .toEqual(['待研究', '研究中', '阶段完成']);
    expect(tool('browse_topics').description).toMatch(/只看某个状态加/);
  });

  it('六件都把 action 做成必填枚举，不靠参数组合隐式判断', () => {
    for (const [name, actions] of [
      ['check_feeds', ['overview', 'list', 'read', 'digest_material']],
      ['browse_topics', ['list', 'search', 'read', 'module_guide']],
      ['get_relation_map', ['overview', 'neighborhood']],
      ['manage_feeds', ['directory', 'list', 'follow', 'unfollow']],
      ['manage_topics', ['create', 'rename', 'set_status', 'delete', 'move']],
      ['edit_page', ['create', 'edit', 'append', 'replace', 'set_meta', 'delete', 'edit_module']],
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

  it('六件全部接线：待实现表已空（函数留着，下一轮再先放后做）', () => {
    expect(PENDING_TOOLS).toEqual({});
    for (const name of MCP_TOOLS) expect(PENDING_TOOLS[name]).toBeUndefined();
    expect(pendingToolError('将来某件').message).toMatch(/还在开发中/);
  });

  it('check_feeds：分类、只读不标已看、速递日期都摆出来；digest 布尔参数已由 action=digest_material 取代', () => {
    const props = tool('check_feeds').inputSchema.properties;
    expect(props.category).toBeDefined();
    expect(props.mark_seen.type).toBe('boolean');
    expect(props.date.type).toBe('string');
    expect(props.digest).toBeUndefined();
  });

  it('browse_topics 的模块写作规范是单独的 action，module 参数不再认 "guide"', () => {
    expect(tool('browse_topics').description).toMatch(/module_guide/);
    expect(tool('browse_topics').description).not.toMatch(/module: "guide"/);
  });

  it('edit_page 的 create 能建速递：kind 多一个「速递」、带 date，说明指向 digest_material 并写明用户改过就拒绝', () => {
    const def = tool('edit_page');
    expect(def.inputSchema.properties.kind.enum).toEqual(['总结', '概念页', '实体页', '速递']);
    expect(def.inputSchema.properties.date.type).toBe('string');
    expect(def.description).toMatch(/check_feeds\(action=digest_material\)/);
    expect(def.description).toMatch(/用户在 app 里改过那一天的速递，`create` 会被拒绝/);
  });

  it('kind 词汇统一：browse_topics / get_relation_map 六个固定值，「主题总结」「总结页」不再出现在任何说明里', () => {
    const KINDS = ['主题', '原文', '总结', '概念', '实体', '摘录'];
    expect(tool('browse_topics').inputSchema.properties.kind.enum).toEqual(KINDS);
    expect(tool('get_relation_map').inputSchema.properties.kind.enum).toEqual(KINDS);
    for (const lang of ['zh', 'en'] as const) {
      const text = JSON.stringify(toolDefs(lang));
      expect(text, lang).not.toMatch(/主题总结|总结页|read_page|read_book|action=topic|action=overview/);
    }
  });

  it('六件都填了注解：读工具标只读，带删除的标破坏性', () => {
    const flags = (name: string) => {
      const { title: _title, ...rest } = tool(name).annotations ?? {};
      return rest;
    };
    expect(flags('check_feeds')).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(flags('manage_feeds')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(flags('browse_topics')).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(flags('manage_topics')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(flags('edit_page')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    expect(flags('get_relation_map')).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(flags('get_app_context')).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool('check_feeds').annotations?.title).toBe('看订阅');
    expect(tool('get_app_context').annotations?.title).toBe('看 app 现场');
  });

  it('get_app_context 无参、无 action：说明写明何时调（指代不清先调）、app 没开要问、提一句采集时间', () => {
    const def = tool('get_app_context');
    expect(def.inputSchema).toEqual({ type: 'object', properties: {} });
    expect(def.description).toMatch(/没有参数/);
    expect(def.description).toMatch(/「这个」/);
    expect(def.description).toMatch(/先调它/);
    expect(def.description).toMatch(/不要每轮都调/);
    expect(def.description).toMatch(/app_running: false/);
    expect(def.description).toMatch(/captured_at/);
    expect(def.description).toMatch(/按 app 里当前打开的/);
  });
});

/** 去掉所有 description 字段（递归），只剩结构：type / properties / items / required / enum … */
function stripDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDescriptions);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => key !== 'description')
      .map(([key, inner]) => [key, stripDescriptions(inner)]));
  }
  return value;
}

/** 一件工具里所有的说明文字：工具本身 + 每一层参数的 description */
function allDescriptions(def: McpToolDefOut): string[] {
  const out = [def.description];
  const walk = (schema: McpJsonSchema) => {
    if (typeof schema.description === 'string') out.push(schema.description);
    for (const inner of Object.values(schema.properties ?? {})) walk(inner);
    if (schema.items) walk(schema.items);
  };
  walk(def.inputSchema);
  return out;
}

/**
 * 英文说明里允许原样出现的中文数据值：主题状态、kind 取值、特殊主题 / 分类名、系统文档名——
 * 照原值传才认，写成英文会被当成不命中或静默落到默认值。长的排前面，免得被短的先剔掉一截。
 */
const KEPT_CJK_VALUES = [
  '主题介绍', '阶段完成', '待研究', '研究中', '未归类', '未分类',
  '概念页', '实体页', '主题', '原文', '总结', '概念', '实体', '摘录', '速递',
];
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;

describe('MCP 工具定义 · 中英两版', () => {
  const en = (name: string) => EN.find(item => item.name === name)!;

  it('英文版与中文版同样六件、同名同序', () => {
    expect(EN.map(item => item.name)).toEqual(ZH.map(item => item.name));
  });

  it('每件工具的 inputSchema 去掉 description 后两版深度相等（参数、枚举值、必填项一处不漂）', () => {
    for (const zh of ZH) {
      expect(stripDescriptions(en(zh.name).inputSchema), zh.name).toEqual(stripDescriptions(zh.inputSchema));
    }
  });

  it('两版的每个 description 都在、都不同：英文版没有漏翻的参数说明', () => {
    for (const zh of ZH) {
      const zhTexts = allDescriptions(zh);
      const enTexts = allDescriptions(en(zh.name));
      expect(enTexts.length, zh.name).toBe(zhTexts.length);
      enTexts.forEach((text, i) => {
        expect(text.length, `${zh.name} #${i}`).toBeGreaterThan(0);
        expect(text, `${zh.name} #${i}`).not.toBe(zhTexts[i]);
      });
    }
  });

  it('英文说明里除了原样保留的中文数据值，不夹中文', () => {
    for (const def of EN) {
      for (const text of allDescriptions(def)) {
        const rest = KEPT_CJK_VALUES.reduce((acc, value) => acc.split(value).join(''), text);
        const hit = rest.match(CJK);
        expect(hit, `${def.name}: …${hit ? rest.slice(Math.max(0, hit.index! - 20), hit.index! + 20) : ''}…`)
          .toBeNull();
      }
    }
  });

  it('中文枚举值在英文说明里配了英文解释并提醒照原值传', () => {
    for (const name of ['browse_topics', 'manage_topics']) {
      expect(en(name).description).toMatch(/"待研究"\S* \(To research\)/);
      expect(en(name).description).toMatch(/exactly as written/);
    }
    expect(en('edit_page').description).toMatch(/"概念页"\S* \(concept page\)/);
    expect(en('get_relation_map').description).toMatch(/"摘录"\S* \(excerpts\)/);
  });

  it('英文版也守住硬规则：写工具点明写数据、删除先确认、不自动新建主题', () => {
    for (const name of WRITE_TOOLS) expect(en(name).description).toMatch(/really writes/);
    for (const name of DELETE_TOOLS) expect(en(name).description).toMatch(/[Cc]onfirm with the user/);
    expect(en('manage_topics').description).toMatch(/not created automatically/);
    expect(en('get_relation_map').description).toMatch(/needs the Reading app running/);
  });

  it('注解两版都有：title 中英不同，其余布尔值一致', () => {
    for (const zh of ZH) {
      const enDef = en(zh.name);
      expect(zh.annotations?.title, zh.name).toBeTruthy();
      expect(enDef.annotations?.title, zh.name).toBeTruthy();
      expect(enDef.annotations?.title, zh.name).not.toBe(zh.annotations?.title);
      expect(enDef.annotations?.title, zh.name).not.toMatch(CJK);
      expect({ ...enDef.annotations, title: '' }, zh.name).toEqual({ ...zh.annotations, title: '' });
    }
  });

  it('英文版速递入口：edit_page 的 kind 写明 "速递" (Briefing)，素材指向 digest_material', () => {
    const text = en('edit_page').description;
    expect(text).toMatch(/"速递"\S* \(Briefing\)/);
    expect(text).toMatch(/check_feeds\(action=digest_material\)/);
    expect(en('check_feeds').description).toMatch(/kind="速递"/);
  });

  it('按语言取版本：en 给英文版，其余给中文版；薄桥同一口径', () => {
    expect(toolDefSources('en')).toBe(TOOLS_EN);
    expect(toolDefSources('zh')).toBe(TOOLS);
    expect(toolDefs('en')).toBe(EN);
    expect(toolDefs('zh', { layout: 'mcp' })).toBe(ZH);
    expect(toolDefs('en').map(def => def.name)).toEqual(TOOLS_EN.map(def => def.name));
    expect(toolsFor('en')).toBe(BRIDGE_TOOLS_EN);
    expect(toolsFor('zh')).toBe(BRIDGE_TOOLS);
  });

  it('reading-mcp 的 ListTools 跟界面语言走，每次现读', async () => {
    let lang: 'zh' | 'en' = 'en';
    const deps = { uiLanguage: async () => lang };
    expect((await listTools(deps)).tools).toBe(EN);
    lang = 'zh';
    expect((await listTools(deps)).tools).toBe(ZH);
  });
});

describe('MCP 工具定义 · 说明两层（summary / rules）', () => {
  const LANGS = ['zh', 'en'] as const;

  it('两版源定义结构一致：六件同名同序、summary / rules 都非空、注解布尔值一致', () => {
    expect(TOOLS_EN.map(def => def.name)).toEqual(TOOLS.map(def => def.name));
    TOOLS.forEach((zh, i) => {
      const enDef = TOOLS_EN[i];
      for (const def of [zh, enDef]) {
        expect(def.summary.trim().length, def.name).toBeGreaterThan(0);
        expect(def.rules.trim().length, def.name).toBeGreaterThan(0);
        // 按段切：两段首尾都不带空白，拼接处恰好一个空行
        expect(def.summary, def.name).not.toMatch(/^\s|\s$/);
        expect(def.rules, def.name).not.toMatch(/^\s|\s$/);
      }
      expect(enDef.summary, zh.name).not.toBe(zh.summary);
      expect(enDef.rules, zh.name).not.toBe(zh.rules);
      expect({ ...enDef.annotations, title: '' }, zh.name).toEqual({ ...zh.annotations, title: '' });
    });
  });

  it('\'mcp\' 拼法（默认）= summary + 两个换行 + rules，字段只有 name / description / inputSchema / annotations', () => {
    for (const lang of LANGS) {
      const out = toolDefs(lang);
      toolDefSources(lang).forEach((src, i) => {
        expect(out[i].description, src.name).toBe(`${src.summary}\n\n${src.rules}`);
        expect(Object.keys(out[i]), src.name).toEqual(['name', 'description', 'inputSchema', 'annotations']);
        expect(out[i].inputSchema).toBe(src.inputSchema);
      });
    }
  });

  it('\'split\' 拼法 = 只有 summary', () => {
    for (const lang of LANGS) {
      const out = toolDefs(lang, { layout: 'split' });
      toolDefSources(lang).forEach((src, i) => {
        expect(out[i].name).toBe(src.name);
        expect(out[i].description, src.name).toBe(src.summary);
      });
    }
  });

  it('toolRulesPrompt：六件按工具顺序各有一行「## 工具名」小标题，规则层原样在内', () => {
    for (const lang of LANGS) {
      const prompt = toolRulesPrompt(lang);
      let last = -1;
      for (const src of toolDefSources(lang)) {
        const at = prompt.indexOf(`## ${src.name}\n\n${src.rules}`);
        expect(at, `${lang} ${src.name}`).toBeGreaterThan(last);
        last = at;
      }
    }
  });

  // 批 3 起按评测结果重写措辞的工具不再比快照（browse_topics 2026-10-16 重设计为 list / search / read / module_guide；
  // 批 3b 把 kind 词汇统一成「总结」、调法换成新动作名，manage_topics / edit_page / get_relation_map 随之改词）
  const REWRITTEN_SINCE_2A = new Set(['browse_topics', 'manage_topics', 'edit_page', 'get_relation_map']);

  it('回归：拆两层只切分、不改一个字——快照里有的六件，mcp 拼法与批 2a 的 description 逐字相同（批 3 重写过的除外）', () => {
    for (const lang of LANGS) {
      const snapshot = descriptions2a[lang] as Record<string, string>;
      const names = toolDefs(lang).map(def => def.name);
      expect(names.filter(name => name in snapshot)).toEqual(Object.keys(snapshot));
      for (const def of toolDefs(lang).filter(item => item.name in snapshot && !REWRITTEN_SINCE_2A.has(item.name))) {
        expect(def.description, `${lang} ${def.name}`).toBe(snapshot[def.name]);
      }
    }
  });

  it('快照之后新加的只有 get_app_context（批 2c）：只查结构——两层都在、拼法照旧', () => {
    for (const lang of LANGS) {
      const snapshot = descriptions2a[lang] as Record<string, string>;
      const added = toolDefSources(lang).filter(def => !(def.name in snapshot));
      expect(added.map(def => def.name)).toEqual(['get_app_context']);
      const [src] = added;
      expect(src.summary.length).toBeGreaterThan(0);
      expect(src.rules.length).toBeGreaterThan(0);
      expect(toolDefs(lang).find(def => def.name === src.name)!.description).toBe(`${src.summary}\n\n${src.rules}`);
    }
  });
});
