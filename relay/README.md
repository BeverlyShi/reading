# relay — 深读 MCP 云端中转

Claude（自定义连接器，OAuth + 配对码）→ `https://mcp.readingwiki.com/mcp` → Durable Object → 用户电脑上深读 app 的 WebSocket。
中转只做转发：`tools/list` / `tools/call` 原样转给 app，结果原样回给 Claude。方案见
`docs/需求-MCP云端中转-调研与方案-20261014.md`。

独立 npm 包（不在 pnpm workspace 里），在本目录下用 npm 操作。需要 Node ≥ 22。

```
src/index.ts        Worker 入口：OAuthProvider（/authorize /token /register /mcp）+ /device /pair/code /healthz
src/authorize.ts    配对码授权页（GET 出页面，POST 认领配对码 → completeAuthorization）
src/deviceRelay.ts  DeviceRelay DO：一台设备一个，持有设备 WebSocket（Hibernation），转发 MCP 调用
src/mcp.ts          手写的无状态 Streamable HTTP（只 POST、只 application/json）
src/pairing.ts      Pairing DO：配对码签发 / 认领 / 按 IP 限速（单例）
scripts/            fake-device.mjs（假设备）、get-token.mjs（命令行走 OAuth 拿 token）
```

## 本地开发

```sh
npm install
npm run dev          # wrangler dev，http://localhost:8787（OAuth 的 resource 也切到 localhost）
npm test             # vitest + @cloudflare/vitest-plugin，跑在 workerd 里
npx tsc --noEmit
```

## 部署

```sh
npm run deploy       # wrangler deploy，自定义域 mcp.readingwiki.com
```

- 需要本机 `npx wrangler login`。
- 对外地址在 `wrangler.jsonc` 的 `vars.PUBLIC_URL`，OAuth 的 issuer / resource 跟着它走；换域名只改这里。
- KV 命名空间 `OAUTH_KV` 已建好（id 在 `wrangler.jsonc`）。
- 看线上日志：`npx wrangler tail`（日志只有方法名、deviceId 前 8 位、耗时、状态，不含请求体 / 工具结果 / 配对码 / secret）。

## 设备协议（给 app 接入用）

- 身份：设备自己生成 `device_id`（UUID v4）+ `device_secret`（32 字节 hex），不用注册；中转首次见到时绑定 secret 的哈希，之后必须一致，否则 401。
- 鉴权：`?device_id=<id>` + 请求头 `Authorization: Bearer <secret>`。
- `POST /pair/code` → `{"code":"123456","expires_at":<Unix 毫秒>}`；10 分钟有效，再申请作废旧码，用一次即废。
- `GET /device`（WebSocket）：连上发 `{"type":"hello","app_version":"x","lang":"zh"|"en"}`，回 `{"type":"hello_ack"}`。
  - 中转 → 设备：`{"type":"call","id":"…","method":"tools/list"|"tools/call","params":{…}}`
  - 设备 → 中转：`{"type":"result","id":"…","result":{…}}` 或 `{"type":"error","id":"…","error":{"code":-32xxx,"message":"…"}}`
  - 心跳：设备发文本 `ping`，平台直接回 `pong`（不唤醒 DO）。
  - 同一设备新连接进来，旧连接被 close `4001 replaced`。

## 假设备

```sh
node scripts/fake-device.mjs                                   # 连线上 wss://mcp.readingwiki.com/device
node scripts/fake-device.mjs --url ws://localhost:8787/device  # 连本地
node scripts/fake-device.mjs --lang en                         # hello 里报英文（离线提示跟着变）
node scripts/fake-device.mjs pair [--url …]                    # 申请配对码并打印
```

首次运行生成身份存到 `relay/.fake-device.json`（已 gitignore），之后复用；也可以 `--device-id X --secret Y` 指定。
提供两件假工具：`echo`（把 arguments 原样回成文本）、`slow`（等 `seconds` 秒再回）。断线指数退避重连（1s→30s），每 30 秒发 `ping`。

## 验证（Inspector / curl）

假设备先连上（另开一个终端跑 `node scripts/fake-device.mjs`），然后：

```sh
BASE=https://mcp.readingwiki.com            # 本地用 http://localhost:8787
TOKEN=$(node scripts/get-token.mjs --base $BASE)   # DCR → 配对码页 → 换 token（配对码由假设备现申请）
# 拿真 app 那台设备配对（macOS 的 app 数据目录；文件里是 device_id / device_secret）：
#   node scripts/get-token.mjs --identity-file "$HOME/Library/Application Support/com.tauri-app.reading-sby/relay_device.json"

# Inspector CLI
npx @modelcontextprotocol/inspector --cli $BASE/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
npx @modelcontextprotocol/inspector --cli $BASE/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/call --tool-name echo --tool-arg text=hi

# 或者 curl
curl -s $BASE/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"text":"hi"}}}'
```

停掉假设备再调 `tools/call`，应得到 `isError: true` 的「深读没有运行……」文本；`tools/list` 回最近一次缓存。

其他检查：

```sh
curl -s $BASE/healthz
curl -s $BASE/.well-known/oauth-authorization-server
curl -s $BASE/.well-known/oauth-protected-resource/mcp
```

在 Claude 里：Customize → Connectors → 添加自定义连接器，URL 填 `$BASE/mcp`，弹出页面输入 `node scripts/fake-device.mjs pair` 打印的配对码。
