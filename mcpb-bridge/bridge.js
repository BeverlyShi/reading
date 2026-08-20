/**
 * bridge.js — 薄桥的转发逻辑（MCP 接入批次 1）
 *
 * 这一层只做三件事：找到 app 监听的端口、把工具调用 POST 到 /mcp/call、把应答原样带回。
 * 工具怎么执行、结果长什么样全在 app 那一侧（src/services/mcpBridgeService.ts），
 * 这里**不解析也不加工任何工具结果**——薄桥一旦开始理解数据，两边的口径迟早漂移。
 *
 * 端口：app 默认监听 127.0.0.1:17872，被占用会顺延到 17876（与 Rust 侧 PORT_CANDIDATES、
 * Chrome 插件 background.js 同一张表）。命中的端口缓存起来，连不上时重探一次再重试——
 * app 重启后换端口是常态，用户不该为此重装扩展。
 *
 * 鉴权：与浏览器插件导入完全同一个 token，同一个请求头 X-Import-Token。
 */

/** 端口候选表，顺序与 src-tauri/src/extension_server.rs 的 PORT_CANDIDATES 一致 */
export const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];

/** 探活超时：回环地址上的一次 GET，1.5 秒还不回就当这个端口没人 */
const PING_TIMEOUT_MS = 1500;
/**
 * 调用超时按工具分档，每档都比 Rust 侧（src-tauri/src/mcp_endpoint.rs 的 call_timeout：
 * 120 / 300 / 600 秒）多留 20 秒——超时要以 app 的 ok:false 形式回来，而不是薄桥先掐断：
 * 前者能告诉用户「哪件工具超时了」，后者只剩一个断掉的连接。
 */
const CALL_TIMEOUT_MS = 130_000;
const IMPORT_TIMEOUT_MS = 320_000;
const WRITE_ARTICLE_TIMEOUT_MS = 620_000;

/** 某件工具该等多久。名字对不上的工具走默认档，交由 app 去报「未知工具」 */
export function callTimeoutMs(tool) {
  if (tool === 'import_article') return IMPORT_TIMEOUT_MS;
  if (tool === 'write_article') return WRITE_ARTICLE_TIMEOUT_MS;
  return CALL_TIMEOUT_MS;
}

const NOT_RUNNING = `连不上 Reading（已试 127.0.0.1:${PORT_CANDIDATES[0]}-${PORT_CANDIDATES[PORT_CANDIDATES.length - 1]}）`
  + '——请确认 Reading app 正在运行；app 刚启动时通道也要几秒才起来。';

/** 能给用户/模型看的失败：app 没开、token 不对、工具自己报错。区别于底层网络异常（那种要重探端口） */
export class BridgeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BridgeError';
  }
}

/**
 * app 侧七件工具的清单：前四件只读，后三件**会真实写入用户的数据**。
 * name / 入参形状必须与 mcpBridgeService.ts 的 MCP_TOOLS 及各执行函数一致。
 */
export const TOOLS = [
  {
    name: 'list_books',
    description:
      '列出用户书库里的书（书、PDF、导入的网页文章都在里面）。不传 query 时按导入时间倒序列最近的几本；'
      + '传 query 就按标题 / 作者过滤。返回的 id 是后续 read_excerpts / search_library 的入参，'
      + 'topic_id 是这本书对应的画布主题（read_outline 用）。'
      + '用户提到「我书架上的」「我读过的那本」时先用这件工具确认书和 id，不要凭书名猜。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '书名 / 作者关键词，可选；不传即列最近导入的书' },
        limit: { type: 'number', description: '返回条数，默认 20，最多 50' },
      },
    },
  },
  {
    name: 'search_library',
    description:
      '在用户书库里做跨书语义检索，返回最相关的原文段落（含书名、章节、可否作为出处引用）。'
      + '这是回答「书里怎么说的」类问题的主力工具：先检索拿到原文，再基于原文回答，不要凭印象转述。'
      + '默认全库检索；只想搜某几本时传 book_ids（id 来自 list_books）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索问题或关键词，用完整的一句话效果最好' },
        book_ids: {
          type: 'array',
          description: '限定检索范围的书 id，可选；原样抄自 list_books，不传即全库检索',
          items: { type: 'string' },
        },
        limit: { type: 'number', description: '返回段落数，默认 10，最多 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_excerpts',
    description:
      '读某一本书的画布卡片：用户在这本书上整理出的观点，以及挂在每个观点下面的原文摘录。'
      + '这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——'
      + '想知道用户从这本书里提炼了什么、划了哪些段落时用它。book_id 原样抄自 list_books。',
    inputSchema: {
      type: 'object',
      properties: {
        book_id: { type: 'string', description: '书的 id，原样抄自 list_books' },
      },
      required: ['book_id'],
    },
  },
  {
    name: 'read_outline',
    description:
      '读某个研究主题画布的大纲。不传 node_ids 时返回骨架：章节、每个观点的完整陈述句、问题句、'
      + '层级与顺序、待整理区，以及每个节点的材料数与关系数（骨架不含材料正文，判断结构够用了）。'
      + '需要某几个观点底下的材料原文或关系时，再传 node_ids 展开详情，一次最多 8 个。'
      + 'topic_id 来自 list_books 返回的 topic_id 字段。',
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '主题 id，原样抄自 list_books 的 topic_id 字段' },
        node_ids: {
          type: 'array',
          description: '要展开详情的观点 / 问题 id，原样抄自骨架结果，一次最多 8 个；不传即读骨架',
          items: { type: 'string' },
        },
      },
      required: ['topic_id'],
    },
  },
  {
    name: 'import_article',
    description:
      '把一个网页链接导入用户的书库，**会真实写入数据**：app 抓取正文入库，再由 app 内的 AI 按正文'
      + '判定主题归类，索引在后台建立（刚导入的书要过一会儿才检索得到）。'
      + '同一个 URL 已经在书库里时返回已有的那本书（status 为 exists），不会重复导入。'
      + '导入哪一条链接要先跟用户确认，不要把对话里顺带提到的链接都导进去。整个过程可能要几分钟。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整网页地址，必须以 http:// 或 https:// 开头' },
        topic_hint: {
          type: 'string',
          description: '可选，且当前不生效：主题归类固定由 app 内的 AI 按正文判定，传了只会在结果里被告知未生效',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'distill_to_canvas',
    description:
      '把观点与对应的原文摘录落到某个主题画布上，**会真实写入数据**。卡片固定落在这个画布的'
      + '**待整理区**，由用户自己在 app 里拖进章节——你看不见用户的章节编排意图，别替他决定放哪。'
      + '每条观点的陈述必须来自用户确认过的内容或书里的原文，不要自己编写、也不要把你的推论'
      + '当成用户的观点。一次最多 20 条，多了分几次提交。'
      + 'topic_id 来自 list_books 的 topic_id 字段。',
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '主题 id，原样抄自 list_books 的 topic_id 字段' },
        items: {
          type: 'array',
          description: '要落的观点，一次最多 20 条',
          items: {
            type: 'object',
            properties: {
              statement: {
                type: 'string',
                description: '一句能独立成立的观点陈述（不是标题、不是问句），必填',
              },
              excerpt: {
                type: 'object',
                description: '这条观点的原文摘录，可选',
                properties: {
                  text: { type: 'string', description: '摘录正文，原样引用不要改写' },
                  source_book_id: {
                    type: 'string',
                    description: '摘录出自哪本书，原样抄自 list_books / search_library 的书 id，可选',
                  },
                },
                required: ['text'],
              },
            },
            required: ['statement'],
          },
        },
      },
      required: ['topic_id', 'items'],
    },
  },
  {
    name: 'write_article',
    description:
      '基于某个主题画布上已有的观点与材料生成一篇文章，产出物落成画布上的文章节点，'
      + '**会真实写入数据**；同一范围重复生成是覆盖更新，不会多出一篇。'
      + '耗时可能数分钟。调用前先与用户确认写作范围（整个主题还是某一章）和写作要求，'
      + '别自作主张地开写。不传 island_id 即整纲成文。'
      + '返回的只有开头一段预览与文章 id，全文在 app 里看。',
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '主题 id，原样抄自 list_books 的 topic_id 字段' },
        island_id: {
          type: 'string',
          description: '只写某一章时给它的 id，原样抄自 read_outline 骨架里 chapters 的 id；不传即按整个主题成文',
        },
        instructions: {
          type: 'string',
          description: '用户对这篇文章的写作要求，可选，比如篇幅、读者、语气、要突出哪条线',
        },
      },
      required: ['topic_id'],
    },
  },
];

/**
 * 建一座桥。port 给定时跳过探测（用户在扩展配置里写死了端口），否则按候选表探活。
 * fetchImpl 只为单测留口，生产一律用全局 fetch。
 */
export function createBridge({ token, port, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const fixedPort = Number.isFinite(port) && port > 0 ? Math.floor(port) : null;
  let cachedPort = fixedPort;

  async function ping(candidate) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${candidate}/ping`, {
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** 按候选表找 app；配了固定端口就只认那一个。找不到返回 null */
  async function discover() {
    if (fixedPort !== null) {
      cachedPort = (await ping(fixedPort)) ? fixedPort : null;
      return cachedPort;
    }
    for (const candidate of PORT_CANDIDATES) {
      if (await ping(candidate)) {
        cachedPort = candidate;
        log(`[bridge] 已连上 Reading：127.0.0.1:${candidate}`);
        return candidate;
      }
    }
    cachedPort = null;
    return null;
  }

  /** 发一次调用。app 层面的失败（401 / ok:false / 超时）翻成 BridgeError，网络异常原样抛出 */
  async function post(candidate, tool, args) {
    const timeout = callTimeoutMs(tool);
    let res;
    try {
      res = await fetchImpl(`http://127.0.0.1:${candidate}/mcp/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Import-Token': token },
        body: JSON.stringify({ tool, args }),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) {
      // 超时不重探端口：重试等于再等一整轮，而 app 那边多半还在算
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        throw new BridgeError(`工具「${tool}」等待 Reading 应答超时（超过 ${timeout / 1000} 秒）。`);
      }
      throw e;
    }

    if (res.status === 401) {
      throw new BridgeError('token 不对。请在 Reading 的「设置 → API 设置」里重新复制插件 token，'
        + '粘进本扩展的配置里。');
    }
    let body;
    try {
      body = await res.json();
    } catch {
      throw new BridgeError(`Reading 返回了无法解析的应答（HTTP ${res.status}）。`);
    }
    if (body?.ok === true) return body.result ?? null;
    throw new BridgeError(String(body?.error ?? `Reading 返回 HTTP ${res.status}`));
  }

  return {
    discover,
    /** 当前缓存端口，只给日志/测试看 */
    get port() {
      return cachedPort;
    },
    /**
     * 转发一次工具调用。连接类故障重探端口后再试一次——app 重启换端口时用户无感。
     */
    async call(tool, args) {
      const candidate = cachedPort ?? (await discover());
      if (candidate === null) throw new BridgeError(NOT_RUNNING);
      try {
        return await post(candidate, tool, args);
      } catch (e) {
        if (e instanceof BridgeError) throw e;
        log(`[bridge] 端口 ${candidate} 连接失败（${e?.message ?? e}），重新探测`);
        cachedPort = null;
        const retry = await discover();
        if (retry === null) throw new BridgeError(NOT_RUNNING);
        return post(retry, tool, args);
      }
    },
  };
}
