/**
 * options.js — 设置页（插件导入批次 2）
 *
 * 只做两件事：把 token 存进 chrome.storage.local；把「测试连接」的活转给 background
 * （端口探测和 token 校验的实现只在 background 有一份，这里不重复一遍）。
 */

const KEY_TOKEN = 'token';

const $token = document.getElementById('token');
const $save = document.getElementById('save');
const $test = document.getElementById('test');
const $status = document.getElementById('status');

function setStatus(text, kind) {
  $status.textContent = text;
  $status.className = kind || '';
}

/** token 形状与 Rust 侧 is_valid_token 一致：64 位十六进制 */
function looksLikeToken(token) {
  return /^[0-9a-fA-F]{64}$/.test(token);
}

async function init() {
  const stored = await chrome.storage.local.get(KEY_TOKEN);
  $token.value = typeof stored[KEY_TOKEN] === 'string' ? stored[KEY_TOKEN] : '';
}

$save.addEventListener('click', async () => {
  const token = $token.value.trim();
  if (!looksLikeToken(token)) {
    setStatus('token 形状不对：应该是 64 位十六进制字符', 'err');
    return;
  }
  await chrome.storage.local.set({ [KEY_TOKEN]: token });
  $token.value = token;
  setStatus('已保存。建议接着点一下「测试连接」确认。', 'ok');
});

$test.addEventListener('click', async () => {
  const token = $token.value.trim();
  $test.disabled = true;
  setStatus('正在探测本机的 Reading…');
  try {
    const result = await chrome.runtime.sendMessage({ type: 'test-connection', token });
    if (result && result.ok) {
      setStatus(`连上了：127.0.0.1:${result.port}，token 有效。`, 'ok');
    } else if (result && result.code === 'NO_APP') {
      setStatus('连不上 Reading——app 开着吗？（已试 17872–17876）', 'err');
    } else if (result && result.code === 'BAD_TOKEN') {
      setStatus('app 在，但 token 不对，重新从 app 复制一次。', 'err');
    } else {
      setStatus(`测试失败：${(result && result.code) || '未知错误'}`, 'err');
    }
  } catch (err) {
    setStatus(`测试失败：${String(err)}`, 'err');
  } finally {
    $test.disabled = false;
  }
});

void init();
