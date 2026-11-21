// @vitest-environment node
/**
 * 工具清单只有一份来源（`@reading/core/tools` 的 defs.ts）。
 *
 * mcpb-bridge 是独立打包的纯 JS 包（`mcpb pack` 只收自己目录下的文件），没法直接 import
 * core 的 TS 源码，故它带一份由 `pnpm gen:mcp-defs` 生成的副本。本测试把两边钉死：改了
 * core（或工具描述的 md）忘了重新生成，CI 立刻红。薄桥随批 6 的 .mcpb 改造删除后，本测试
 * 一并删掉。
 *
 * 另一半职责是把「description 是提示词」这件事变成门禁：写工具必须点明会写数据——这句话一旦被
 * 顺手删掉，模型就会当成只读工具随手调。工具面 V3 批 4 起改成「用户点了名的操作直接做」，唯一要先
 * 提醒的是取消关注用户自己导入的源（manage_feeds 的 confirm）。
 *
 * 工具说明有中英两版（TOOLS / TOOLS_EN）：中文版的断言照旧，英文版守住「与中文版只差说明文字」
 * ——工具集、参数结构、枚举值、必填项一处都不能漂移；英文说明里除了原样保留的中文数据值不许夹中文。
 *
 * 说明分两层（工具面 V3 批 2b）：源定义是 summary（参数层）+ rules（规则层），发给宿主时由
 * `toolDefs(lang, { layout })` 拼成 description。内容断言都对默认 'mcp' 拼法（= 线上 Claude 看到的）做。
 * 批 2a 的逐字快照随工具面 V3 批 4 整体重写作废，改成中英结构一致 + 关键句检查。
 */

import { describe, it, expect } from 'vitest';

import {
  TOOLS, TOOLS_EN, toolDefs, toolDefSources, agentToolDefs, AGENT_TOOLS, AGENT_TOOLS_EN, AGENT_TOOL_NAMES, baseToolCall, toolRulesPrompt, MCP_TOOLS, LOCAL_MCP_TOOLS, PENDING_TOOLS,
  pendingToolError, type McpJsonSchema, type McpToolDefOut,
} from '@reading/core/tools';
// @ts-expect-error mcpb-bridge 是纯 JS 包，没有类型声明（批 6 会随薄桥一起删）
import { TOOLS as BRIDGE_TOOLS, TOOLS_EN as BRIDGE_TOOLS_EN, toolsFor } from '../mcpb-bridge/bridge.js';
import { listTools } from '../packages/mcp/src/listTools';

/** 会真实写入用户数据的三件（edit_page 还管写速递，只写 digests/，同样是写） */
const WRITE_TOOLS = ['manage_feeds', 'manage_topics', 'manage_files', 'edit_page'];
/** 读两件：action 必传、都有精简 / 详细两档 */
const READ_TOOLS = ['check_feeds', 'browse_topics'];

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

  it('对外六件工具，按 app 的 tab 排：订阅两件、主题三件（地图并进 browse_topics、速递并进 edit_page），最后是看现场的 get_app_context', () => {
    expect(MCP_TOOLS).toEqual([
      'check_feeds', 'manage_feeds',
      'browse_topics', 'manage_topics', 'manage_files', 'edit_page', 'transcribe_media',
      'get_app_context',
    ]);
  });

  it('可本地执行（先探 app、没开在无头侧跑）：读两件与 get_app_context；写工具整件只能转发（edit_page 的速递档在 dispatch 里按入参放行）', () => {
    expect(LOCAL_MCP_TOOLS).toEqual(['check_feeds', 'browse_topics', 'get_app_context']);
    for (const name of ['manage_feeds', 'manage_topics', 'manage_files', 'edit_page']) {
      expect(LOCAL_MCP_TOOLS as readonly string[]).not.toContain(name);
    }
  });

  it('已下架的工具不在清单里（实现仍留在代码里等后面批次复用）', () => {
    for (const gone of ['browse_library', 'import_article', 'search_library', 'read_source_context', 'write_feed_digest', 'get_relation_map']) {
      expect(MCP_TOOLS).not.toContain(gone);
    }
  });

  it('每件的 description 不止一句话（A7 精简后转写一件也有百来字）', () => {
    for (const item of ZH) expect(item.description.length).toBeGreaterThan(100);
  });

  it('A7 精简：订阅两件、转写的说明 + 参数说明比精简前（main 上约 3700 / 5200 / 1000 字）减一半以上', () => {
    const chars = (def: McpToolDefOut) => allDescriptions(def).reduce((sum, text) => sum + text.length, 0);
    expect(chars(tool('check_feeds'))).toBeLessThan(1832);
    expect(chars(tool('manage_feeds'))).toBeLessThan(2601);
    expect(chars(tool('transcribe_media'))).toBeLessThan(521);
  });

  it('内置助手与外部 Claude 共用的几件不点名对方没有的工具', () => {
    for (const lang of ['zh', 'en'] as const) {
      for (const def of agentToolDefs(lang)) {
        const text = allDescriptions(def).join('\n');
        expect(text, `${lang} ${def.name}`).not.toMatch(/browse_topics|edit_page|manage_files|manage_topics|get_app_context|\bls\b|\bbash\b/);
      }
    }
  });

  it('写入工具点明会写数据，否则模型会当成只读工具随手调', () => {
    for (const name of WRITE_TOOLS) expect(tool(name).description).toMatch(/写入/);
  });

  it('点了名的操作直接做；取消关注用户自己导入的源要先提醒、确认后带 confirm 再调', () => {
    // manage_feeds 的「直接做」随 A7 挪进内置助手的系统提示词；它的确认规则写在 confirm 参数上
    for (const name of ['manage_topics', 'manage_files']) expect(tool(name).description).toMatch(/直接做/);
    expect(tool('manage_feeds').inputSchema.properties.confirm.description).toMatch(/第一次调用不会删/);
    expect(tool('manage_feeds').inputSchema.properties.confirm.type).toBe('boolean');
  });

  it('精简 / 详细两档在两件读工具上都摆出来，取值只有这两个', () => {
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
    expect(tool('browse_topics').description).toMatch(/传 `status` 则只列这一个状态的主题/);
  });

  it('五件都把 action 做成必填枚举，不靠参数组合隐式判断', () => {
    for (const [name, actions] of [
      ['check_feeds', ['list', 'read', 'mark']],
      ['browse_topics', ['list', 'search', 'read', 'map']],
      ['manage_feeds', ['list', 'follow', 'unfollow', 'update', 'category']],
      ['manage_topics', ['create', 'rename', 'set_status', 'delete']],
      ['manage_files', ['import', 'mkdir', 'move', 'rename', 'delete', 'add_alias', 'remove_alias']],
      ['edit_page', ['create', 'edit']],
    ] as const) {
      expect(tool(name).inputSchema.required).toEqual(['action']);
      expect(tool(name).inputSchema.properties.action.enum).toEqual([...actions]);
    }
  });

  it('manage_files 写明目标主题不存在时不自作主张新建——防手误建出一堆近似主题', () => {
    expect(tool('manage_files').description).toMatch(/不会自动新建/);
    expect(tool('manage_files').inputSchema.properties.new_topic).toBeDefined();
  });

  it('manage_topics 只剩主题本身：move / items / from_topic / with_pages / new_topic 都删了', () => {
    const props = tool('manage_topics').inputSchema.properties;
    for (const gone of ['items', 'new_topic', 'from_topic', 'with_pages']) expect(props[gone], gone).toBeUndefined();
  });

  it('替身和链接分开：manage_files 不改页面正文、edit_page 不改主题文件夹；edit_page 有 folder、没有 delete / titles', () => {
    expect(tool('manage_files').description).toMatch(/本工具不改页面正文。页面里的链接用 `edit_page`/);
    expect(tool('edit_page').description).toMatch(/本工具不改主题文件夹。替身用 `manage_files`/);
    expect(EN.find(item => item.name === 'manage_files')!.description).toMatch(/This tool does not change page bodies\. Links inside pages belong to `edit_page`/);
    expect(EN.find(item => item.name === 'edit_page')!.description).toMatch(/This tool does not change Topic folders\. Aliases belong to `manage_files`/);
    const props = tool('edit_page').inputSchema.properties;
    expect(props.folder.type).toBe('string');
    expect(props.titles).toBeUndefined();
    expect(tool('manage_files').inputSchema.properties.with_contents.type).toBe('boolean');
  });

  it('browse_topics 的 map 以一篇为中心：参数 title + hops，只读不改', () => {
    const props = tool('browse_topics').inputSchema.properties;
    expect(props.title).toBeDefined();
    expect(props.hops).toBeDefined();
    expect(props.center).toBeUndefined();
    expect(tool('browse_topics').description).toMatch(/map/);
  });

  it('订阅两件重分：mark 在 check_feeds（参数照搬原 manage_feeds 的 mark），manage_feeds 只管整理订阅', () => {
    const check = tool('check_feeds').inputSchema.properties;
    expect(check.status.enum).toEqual(['unseen', 'seen', 'saved', 'all', 'deleted']);
    for (const key of ['items', 'all', 'confirm', 'feeds', 'categories', 'period']) expect(check[key], key).toBeDefined();
    const manage = tool('manage_feeds').inputSchema.properties;
    for (const gone of ['status', 'items', 'period']) expect(manage[gone], gone).toBeUndefined();
    expect(tool('check_feeds').annotations?.readOnlyHint).toBe(false);
  });

  it('内置助手的深读工具单列一份：订阅两件、转写与对外同一对象，另加 import_file / check_maps；对外清单里没有这两件', () => {
    for (const lang of ['zh', 'en'] as const) {
      const defs = agentToolDefs(lang);
      expect(defs.map(def => def.name)).toEqual(['check_feeds', 'manage_feeds', 'transcribe_media', 'import_file', 'check_maps']);
      const outside = toolDefs(lang);
      for (const name of ['check_feeds', 'manage_feeds', 'transcribe_media']) {
        expect(defs.find(def => def.name === name)).toEqual(outside.find(def => def.name === name));
      }
    }
    expect(AGENT_TOOL_NAMES).toEqual(['check_feeds', 'manage_feeds', 'transcribe_media', 'import_file', 'check_maps']);
    expect(MCP_TOOLS).not.toContain('import_file');
    expect(MCP_TOOLS).not.toContain('check_maps');
    // 中英两版结构一致
    for (const name of ['import_file', 'check_maps']) {
      const zh = AGENT_TOOLS.find(def => def.name === name)!;
      const en = AGENT_TOOLS_EN.find(def => def.name === name)!;
      expect(Object.keys(en.inputSchema.properties)).toEqual(Object.keys(zh.inputSchema.properties));
      expect(en.inputSchema.required).toEqual(zh.inputSchema.required);
    }
    expect(agentToolDefs('zh').find(def => def.name === 'import_file')!.inputSchema.required).toEqual(['items', 'to']);
    expect(agentToolDefs('zh').find(def => def.name === 'check_maps')!.inputSchema.required).toEqual(['title']);
  });

  it('import_file / check_maps 执行时换成 manage_files import / browse_topics map（同一份实现）', () => {
    expect(baseToolCall('import_file', { items: ['https://a'], to: 'X' }))
      .toEqual({ tool: 'manage_files', args: { items: ['https://a'], to: 'X', action: 'import' } });
    expect(baseToolCall('check_maps', { title: 'T', hops: 2 }))
      .toEqual({ tool: 'browse_topics', args: { title: 'T', hops: 2, action: 'map' } });
    expect(baseToolCall('check_feeds', { action: 'list' })).toEqual({ tool: 'check_feeds', args: { action: 'list' } });
  });

  it('六件全部接线：待实现表已空（函数留着，下一轮再先放后做）', () => {
    expect(PENDING_TOOLS).toEqual({});
    for (const name of MCP_TOOLS) expect(PENDING_TOOLS[name]).toBeUndefined();
    expect(pendingToolError('将来某件').message).toMatch(/还在开发中/);
  });

  it('check_feeds：分类、只读不标已看、读速递的 digest 都摆出来；速递素材不再是单独的 action', () => {
    const props = tool('check_feeds').inputSchema.properties;
    expect(props.categories).toBeDefined();
    expect(props.mark_seen.type).toBe('boolean');
    expect(props.digest.type).toBe('string');
    expect(tool('check_feeds').description).not.toMatch(/digest_material/);
  });

  it('写作规范在 skill 里：工具说明不再有 module_guide，edit_page 只点名两个 skill', () => {
    for (const lang of ['zh', 'en'] as const) {
      expect(JSON.stringify(toolDefs(lang)), lang).not.toMatch(/module_guide|digest_material|set_meta/);
    }
    expect(tool('edit_page').description).toMatch(/「速递写作规范」skill/);
    expect(tool('edit_page').description).toMatch(/「交互模块写作规范」skill/);
  });

  it('edit_page：kind 是「页面 / 速递」（可选），edit 用 position / rewrite / module 区分用法，页面参数叫 title', () => {
    const props = tool('edit_page').inputSchema.properties;
    expect(props.kind.enum).toEqual(['页面', '速递']);
    expect(tool('edit_page').inputSchema.required).toEqual(['action']);
    expect(props.date.type).toBe('string');
    expect(props.position.enum).toEqual(['end']);
    expect(props.rewrite.type).toBe('boolean');
    expect(props.module_title).toBeDefined();
    expect(props.title).toBeDefined();
    expect(props.page).toBeUndefined();
  });

  it('kind 词汇统一：browse_topics 四个固定值，「主题总结」、概念 / 实体与老动作名不再出现在任何说明里', () => {
    const KINDS = ['主题', '资料', '页面', '摘录'];
    expect(tool('browse_topics').inputSchema.properties.kind.enum).toEqual(KINDS);
    for (const lang of ['zh', 'en'] as const) {
      const text = JSON.stringify(toolDefs(lang));
      expect(text, lang).not.toMatch(/主题总结|read_page|read_book|action=topic|action=overview|get_relation_map/);
      expect(text, lang).not.toMatch(/概念页|实体页|concept page|entity page/i);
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
    expect(flags('manage_topics')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    expect(flags('manage_files')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(flags('edit_page')).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    expect(flags('get_app_context')).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(flags('transcribe_media')).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    expect(tool('check_feeds').annotations?.title).toBe('看订阅');
    expect(tool('get_app_context').annotations?.title).toBe('看 app 现场');
  });

  it('transcribe_media：path 与 book_id 至少给一个（都不必填）、cleanup / force 可选；说明写明自付费先报费用、调了不用等、没 Key 别重试；不进本地档', () => {
    const def = tool('transcribe_media');
    expect(def.inputSchema.required).toBeUndefined();
    expect(def.inputSchema.properties.path.type).toBe('string');
    expect(def.inputSchema.properties.book_id.type).toBe('string');
    expect(def.inputSchema.properties.cleanup.type).toBe('boolean');
    expect(def.inputSchema.properties.force.type).toBe('boolean');
    expect(def.description).toMatch(/用户自付费/);
    expect(def.description).toMatch(/调用前先把这份音视频的时长/);
    expect(def.description).toMatch(/立刻返回、不等结果/);
    // 「没 Key 别重试」在报错里（transcribeMedia.test 守着）
    expect(LOCAL_MCP_TOOLS as readonly string[]).not.toContain('transcribe_media');
  });

  it('get_app_context 无参、无 action：说明写明何时调（指代不清先调）、app 没开要问、提一句采集时间', () => {
    const def = tool('get_app_context');
    expect(def.inputSchema).toEqual({ type: 'object', properties: {} });
    expect(def.description).toMatch(/没有参数/);
    expect(def.description).toMatch(/「这篇」/);
    expect(def.description).toMatch(/先调它/);
    expect(def.description).toMatch(/不每轮都调/);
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
  '主题介绍', '阶段完成', '待研究', '研究中', '待整理', '未归类', '未分类',
  '主题', '原文', '总结', '概念', '实体', '摘录', '速递',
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
        // 双引号里的是照原值传的数据（调用示例里的标题、源名、分类名），不算夹中文
        const unquoted = text.replace(/"[^"\n]*"/g, '""');
        const rest = KEPT_CJK_VALUES.reduce((acc, value) => acc.split(value).join(''), unquoted);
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
    expect(en('edit_page').inputSchema.properties.kind.description).toMatch(/"页面"\S* \(page\)/);
    expect(en('browse_topics').description).toMatch(/"摘录"\S* \([Ee]xcerpts?\)/);
  });

  it('英文版也守住硬规则：写工具点明写数据、不自动新建主题、自己导入的源先提醒', () => {
    for (const name of WRITE_TOOLS) expect(en(name).description).toMatch(/really writes/);
    expect(en('manage_files').description).toMatch(/not created automatically/);
    expect(en('manage_feeds').inputSchema.properties.confirm.description).toMatch(/first call deletes nothing/);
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

  it('英文版速递入口：edit_page 的 kind 写明 "速递" (briefing)，写前按 daily-briefing skill', () => {
    const text = en('edit_page').description;
    expect(en('edit_page').inputSchema.properties.kind.description).toMatch(/"速递"\S* \(briefing\)/);
    expect(text).toMatch(/"daily-briefing" skill/);
    expect(en('check_feeds').inputSchema.properties.digest).toBeDefined();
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
});
