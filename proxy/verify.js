'use strict';

/**
 * 本地联调验收脚本（BEV-52）
 * 模拟 app 完整调用链：Keychain 读 token → 发请求到代理 → 验证返回
 * 用法：node proxy/verify.js
 */

const { execSync } = require('child_process');

const PROXY_URL = 'http://localhost:3001';

function getKeychainToken() {
  try {
    return execSync(
      'security find-generic-password -s "reading-sby" -a "siliconflow-proxy" -w',
      { stdio: ['pipe', 'pipe', 'pipe'] }
    ).toString().trim();
  } catch {
    return null;
  }
}

async function run() {
  console.log('── BEV-52 联调验收 ──\n');

  // 1. 读 Keychain token
  const token = getKeychainToken();
  if (!token) {
    console.error('✗  Keychain: siliconflow-proxy 未找到');
    process.exit(1);
  }
  console.log('✓  Keychain: token 读取成功');

  // 2. 正确 token → 代理转发成功
  try {
    const res = await fetch(`${PROXY_URL}/v1/embeddings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'BAAI/bge-m3', input: ['联调测试'], encoding_format: 'float' }),
    });
    const data = await res.json();
    if (res.ok && Array.isArray(data?.data?.[0]?.embedding)) {
      console.log(`✓  Embedding: 代理转发成功，向量维度 ${data.data[0].embedding.length}`);
    } else {
      console.error('✗  Embedding: 返回异常', JSON.stringify(data).slice(0, 200));
      process.exit(1);
    }
  } catch (err) {
    console.error('✗  Embedding: 请求失败（代理未启动？）', err.message);
    process.exit(1);
  }

  // 3. 错误 token → 代理拒绝（401）
  try {
    const res = await fetch(`${PROXY_URL}/v1/embeddings`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'BAAI/bge-m3', input: ['test'], encoding_format: 'float' }),
    });
    if (res.status === 401) {
      console.log('✓  鉴权: 错误 token 被拒绝（401）');
    } else {
      console.error(`✗  鉴权: 期望 401，实际 ${res.status}`);
      process.exit(1);
    }
  } catch (err) {
    console.error('✗  鉴权: 请求失败', err.message);
    process.exit(1);
  }

  console.log('\n── 全部通过 ──');
}

run();
