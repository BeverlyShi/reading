/**
 * background.js — 插件的调度中枢（插件导入批次 2，MV3 service worker）
 *
 * 一次点击的完整链路：
 *   注入 Readability + content.js 抽正文 → 探测 app 端口 → 带 token POST /import → 角标反馈
 *
 * 端口探测：app 默认监听 127.0.0.1:17872，被占用会顺延到 17876（与 Rust 侧
 * PORT_CANDIDATES 同一张表）。命中的端口缓存进 storage，下次直接用；ping 不通再全表重探。
 *
 * 失败必须能自解释——三种失败分别给不同角标提示：连不上（app 没开）、401（token 不对）、
 * 抽取失败（这个页面 Readability 认不出正文）。
 */

/** 端口候选表，顺序与 packages/desktop/src/localServer.ts 的 PORT_CANDIDATES 一致 */
const PORT_CANDIDATES = [17872, 17873, 17874, 17875, 17876];

/** storage.local 的键：token 由用户从 app 复制粘贴，port 是上次探测命中的端口 */
const KEY_TOKEN = 'token';
const KEY_PORT = 'port';

/** ping 超时。回环地址上端口没开会立刻 ECONNREFUSED，这个超时只兜住「端口被别的进程占着不回」 */
const PING_TIMEOUT_MS = 1000;

/** 角标停留时长 */
const BADGE_MS = 3000;

/** 带错误码的失败，码决定角标提示文案 */
class ImportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ── 入口 ───────────────────────────────────────────────────────────────────

chrome.action.onClicked.addListener(tab => {
  void run(tab);
});

async function run(tab) {
  if (!tab || typeof tab.id !== 'number') return;
  await clearBadge(tab.id);

  const token = await getToken();
  if (!token) {
    // 还没配 token，直接把设置页顶到用户面前，比干瞪着一个红叉强
    await showBadge(tab.id, '!', '#B45309', '还没填 token，已打开设置页');
    chrome.runtime.openOptionsPage();
    return;
  }

  try {
    const payload = await extract(tab.id);
    await sendToApp(payload, token);
    await showBadge(tab.id, '✓', '#15803D', `已保存到 Reading：${payload.title || payload.url}`);
  } catch (err) {
    const code = err instanceof ImportError ? err.code : 'UNKNOWN';
    await showBadge(tab.id, '✗', '#B91C1C', failureHint(code, err.message));
    console.warn('[reading] 保存失败:', code, err.message);
  }
}

/** 失败码 → 给用户看的一句话（挂在按钮 tooltip 上） */
function failureHint(code, message) {
  switch (code) {
    case 'NO_APP':
      return `连不上 Reading（已试 127.0.0.1:${PORT_CANDIDATES[0]}-${PORT_CANDIDATES[PORT_CANDIDATES.length - 1]}）——app 开着吗？`;
    case 'BAD_TOKEN':
      return 'token 不对：右键插件图标 → 选项，重新从 app 复制粘贴';
    case 'EXTRACT_FAILED':
      return '这个页面没抽出正文（不是文章页 / 正文被脚本渲染），换个页面试试';
    case 'NO_INJECT':
      return '这个页面不允许插件运行（chrome:// 、应用商店、PDF 等），换个页面试试';
    case 'TOO_LARGE':
      return '正文超过 10MB，Reading 拒收了';
    case 'BAD_PAYLOAD':
      return 'Reading 认为内容不合法（缺 url 或正文）';
    default:
      return `保存失败：${message}`;
  }
}

// ── 正文抽取 ───────────────────────────────────────────────────────────────

/** 注入 Readability + content.js，拿回 content.js 的返回值 */
async function extract(tabId) {
  let result;
  try {
    // 分两次注入：多文件一次注入时结果数组的语义不明确，拆开才能稳稳拿到 content.js 的返回值
    await chrome.scripting.executeScript({ target: { tabId }, files: ['vendor/Readability.js'] });
    const frames = await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    result = frames && frames[0] ? frames[0].result : null;
  } catch (err) {
    throw new ImportError('NO_INJECT', String(err));
  }
  if (!result || !result.ok) {
    throw new ImportError('EXTRACT_FAILED', (result && result.message) || '正文抽取返回空');
  }
  return result.payload;
}

// ── 与 app 通信 ────────────────────────────────────────────────────────────

async function getToken() {
  const stored = await chrome.storage.local.get(KEY_TOKEN);
  return typeof stored[KEY_TOKEN] === 'string' ? stored[KEY_TOKEN].trim() : '';
}

/** 端口是不是 Reading 在听：/ping 无需 token，返回体里认 app 标记 */
async function ping(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/ping`, { signal: controller.signal });
    if (!res.ok) return false;
    const body = await res.json();
    return body && body.app === 'reading';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 先信缓存端口，不通再按候选表全表重探；一个都没有就是 app 没开 */
async function resolvePort() {
  const stored = await chrome.storage.local.get(KEY_PORT);
  const cached = stored[KEY_PORT];
  if (typeof cached === 'number' && (await ping(cached))) return cached;

  for (const port of PORT_CANDIDATES) {
    if (port === cached) continue;
    if (await ping(port)) {
      await chrome.storage.local.set({ [KEY_PORT]: port });
      return port;
    }
  }
  await chrome.storage.local.remove(KEY_PORT);
  throw new ImportError('NO_APP', '候选端口全部无响应');
}

async function sendToApp(payload, token) {
  const port = await resolvePort();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': token },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    // 探测时还在，POST 时断了（app 刚退出）——归到「连不上」
    await chrome.storage.local.remove(KEY_PORT);
    throw new ImportError('NO_APP', String(err));
  }
  if (res.status === 401) throw new ImportError('BAD_TOKEN', 'token 校验未通过');
  if (res.status === 413) throw new ImportError('TOO_LARGE', '正文超过上限');
  if (res.status === 400) throw new ImportError('BAD_PAYLOAD', 'app 拒绝了这份内容');
  if (!res.ok) throw new ImportError('HTTP_ERROR', `HTTP ${res.status}`);
}

// ── 设置页的「测试连接」────────────────────────────────────────────────────

// 探测和 token 校验的逻辑只在这里有一份，设置页通过消息借用，避免两处实现漂移。
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== 'test-connection') return false;
  void testConnection(message.token).then(sendResponse);
  return true; // 异步回包
});

/** 返回 { ok, code, port? }：code 取 OK / NO_APP / BAD_TOKEN / HTTP_ERROR */
async function testConnection(token) {
  let port;
  try {
    port = await resolvePort();
  } catch {
    return { ok: false, code: 'NO_APP' };
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/auth-check`, {
      headers: { 'X-Import-Token': (token || '').trim() },
    });
    if (res.ok) return { ok: true, code: 'OK', port };
    if (res.status === 401) return { ok: false, code: 'BAD_TOKEN', port };
    return { ok: false, code: 'HTTP_ERROR', port, status: res.status };
  } catch {
    return { ok: false, code: 'NO_APP' };
  }
}

// ── 角标 ───────────────────────────────────────────────────────────────────

async function showBadge(tabId, text, color, title) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setTitle({ tabId, title });
  } catch {
    return; // 标签页可能已经关了，反馈没处落就算了
  }
  setTimeout(() => void clearBadge(tabId), BADGE_MS);
}

async function clearBadge(tabId) {
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
    await chrome.action.setTitle({ tabId, title: '保存到 Reading' });
  } catch {
    // 标签页已关闭，忽略
  }
}
