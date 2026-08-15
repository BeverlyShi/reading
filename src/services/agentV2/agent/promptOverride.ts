/**
 * agent/promptOverride.ts — 【dev-only】Lab 面板「设为生效」的 prompt 覆盖（纯模块，不依赖 React）
 *
 * 打通评测与生产之间最后一段：Lab 面板里调好的预设存进 localStorage，真实 app 的下一次
 * agent 运行就用它（生产装配 appEntryV2Assembly 读一次，转成驱动器的 systemPromptTemplate /
 * systemPromptOutlineSection）。存取风格照 `AgentLabPage/systemPrompt.ts`：解析失败、字段
 * 缺失一律当作「没有生效预设」——一份坏 JSON 不该让用户问不了问题。
 *
 * dev 门控：预览 app（`pnpm sw` 起的那个）跑的是 `pnpm tauri dev` → vite dev server，
 * `import.meta.env.DEV` 恒为 true，所以门控不影响本地实验；打包产物里读不到生效预设，
 * 用户手里的 app 不会因为某台机器上残留的 localStorage 而跑一份实验 prompt。
 * 画布上的横幅是第二道安全网（人眼可见 + 一键恢复默认）。
 *
 * 另存「最近一次真实运行的 prompt」：Lab 沙盒跑的那份面板自己就有，真实链路发出去的那份
 * 此前没有任何落点——调 prompt 时最要紧的证据恰恰是它（生效预设有没有真的接上、纪律段
 * 在不在场）。所以只有真实运行才记，Lab 沙盒运行不记，免得盖掉真实现场。
 */

const ACTIVE_KEY = 'agentLab.activePromptOverride';
const LAST_RUN_KEY = 'agentLab.lastRealRunPrompt';

/** 当前「设为生效」的预设。缺 outlineSection = 提炼纪律段用生产默认 */
export interface ActivePromptOverride {
  presetName: string;
  template: string;
  outlineSection?: string;
  /** 设为生效那一刻的生产基线哈希（面板判 stale 用同一把尺子） */
  baseTemplateHash: string;
  activatedAt: number;
}

/** 最近一次真实运行（非 Lab 沙盒）实际发给模型的 system prompt */
export interface LastRealRunPrompt {
  text: string;
  at: number;
  /** 当时生效的预设名；没有生效预设（跑的是生产模板）时为 null */
  presetName: string | null;
}

/** 测试 / SSR 环境没有 localStorage：整个模块退化成 no-op，不抛 */
function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function readJson(key: string): unknown {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * 当前生效的预设；没有 / 数据坏了 / 非 dev 构建一律 null。
 * 字段校验从严：template 不是字符串就当没有——半份覆盖比没有覆盖更难排查。
 */
export function getActivePromptOverride(): ActivePromptOverride | null {
  if (!import.meta.env.DEV) return null;
  const parsed = readJson(ACTIVE_KEY);
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Partial<ActivePromptOverride>;
  if (typeof record.presetName !== 'string' || typeof record.template !== 'string') return null;
  return {
    presetName: record.presetName,
    template: record.template,
    ...(typeof record.outlineSection === 'string' ? { outlineSection: record.outlineSection } : {}),
    baseTemplateHash: typeof record.baseTemplateHash === 'string' ? record.baseTemplateHash : '',
    activatedAt: typeof record.activatedAt === 'number' ? record.activatedAt : 0,
  };
}

/** 设为生效。activatedAt 由本函数打戳（面板不该操心时间口径） */
export function setActivePromptOverride(
  input: Omit<ActivePromptOverride, 'activatedAt'> & { activatedAt?: number },
): void {
  const store = storage();
  if (!store) return;
  const entry: ActivePromptOverride = {
    presetName: input.presetName,
    template: input.template,
    ...(input.outlineSection !== undefined ? { outlineSection: input.outlineSection } : {}),
    baseTemplateHash: input.baseTemplateHash,
    activatedAt: input.activatedAt ?? Date.now(),
  };
  store.setItem(ACTIVE_KEY, JSON.stringify(entry));
}

/** 取消生效：下一次运行回到生产模板 */
export function clearActivePromptOverride(): void {
  storage()?.removeItem(ACTIVE_KEY);
}

/**
 * 生效预设转成驱动器参数。生产装配只认这一个函数，不自己拆字段——
 * 「有没有生效预设」的判断只在这里做一次，接线层不该有第二套。
 */
export function activePromptRunOptions(): {
  systemPromptTemplate?: string;
  systemPromptOutlineSection?: string;
} {
  const active = getActivePromptOverride();
  if (!active) return {};
  return {
    systemPromptTemplate: active.template,
    ...(active.outlineSection ? { systemPromptOutlineSection: active.outlineSection } : {}),
  };
}

/** 记一次真实运行发出去的 system prompt（只留最近一次；写失败静默，它只是观测数据） */
export function recordLastRealRunPrompt(entry: LastRealRunPrompt): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(LAST_RUN_KEY, JSON.stringify(entry));
  } catch {
    // 配额满 / 隐私模式：观测数据丢了就丢了，不能连累这次运行
  }
}

/** 最近一次真实运行的 prompt；没跑过 / 数据坏了即 null */
export function getLastRealRunPrompt(): LastRealRunPrompt | null {
  const parsed = readJson(LAST_RUN_KEY);
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Partial<LastRealRunPrompt>;
  if (typeof record.text !== 'string') return null;
  return {
    text: record.text,
    at: typeof record.at === 'number' ? record.at : 0,
    presetName: typeof record.presetName === 'string' ? record.presetName : null,
  };
}
