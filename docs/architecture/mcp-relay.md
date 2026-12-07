# MCP 云端中转

Claude 调深读工具的主路径：Claude 云端以「自定义连接器」（Streamable HTTP + OAuth）连
`https://mcp.readingwiki.com/mcp`，中转把调用转给用户电脑上正在运行的深读 app。中转只转发，工具的
执行与数据都在 app 内。调研与决策过程见 `docs/需求-MCP云端中转-调研与方案-20261014.md`；工具本身见
`services-ai.md`「MCP 对外工具」。

## 组件

```
Claude 云端（网页 / 桌面 / 手机 / Claude Code）
   │  HTTPS，OAuth Bearer
   ▼
Worker（relay/src/index.ts，mcp.readingwiki.com）
   ├─ /register /authorize /token   workers-oauth-provider；/authorize 是配对码页（authorize.ts）
   ├─ /mcp                          按 token props 里的 deviceId 路由 ─┐
   ├─ /device（WebSocket）           按 ?device_id 路由 ───────────────┤
   └─ /pair/code                    Pairing DO（单例，pairing.ts）     │
                                                                      ▼
                                  DeviceRelay DO（一台 app 一个，deviceRelay.ts + mcp.ts）
                                      │  Hibernation WebSocket
                                      ▼
深读 app：packages/desktop/src/relay.ts ─→ toolBridge.ts（主题与页面四件交给知识库服务执行，见 knowledge-service.md 第 12 节；其余交给界面）
          ─→ emit `mcp-tool-call` ─→ mcpBridgeService.handleMcpToolCall（执行）─→ mcp_tool_result 回执
```

app 侧与本地端口（.mcpb 薄桥走的 `127.0.0.1:17872–17876/mcp/call`）共用同一套「登记 → emit → 等回执」，
前端执行逻辑不分来路。`tools/list` 也由前端按当前语言从 `@reading/core` 的 defs 产出。

## 身份与配对

- **设备身份**：app 首启生成 `device_id`（UUID v4）+ `device_secret`（32 字节 hex），存 app data 目录
  `relay_device.json`。中转首次见到某 deviceId 时绑定 secret 的哈希，之后不一致即 401。无账号、无注册。
- **配对码**：app `POST /pair/code`（设备鉴权）拿 6 位码，10 分钟有效、一次性、再申请作废旧码；
  `/authorize` 认领成功后 `completeAuthorization({ props: { deviceId } })`，token 从此绑定这台设备。
  授权页按 IP 限速。
- **DCR 回调白名单**：`claude.ai` / `claude.com` 的 `/api/mcp/auth_callback` 与本机 loopback（Claude Code、Inspector）。

## 设备协议（WebSocket，JSON 文本帧）

- 连接：`wss://…/device?device_id=…` + `Authorization: Bearer <secret>`；连上发
  `{"type":"hello","app_version","lang"}`，回 `hello_ack`。
- 中转 → app：`{"type":"call","id","method":"tools/list"|"tools/call","params"}`；
  app → 中转：`{"type":"result","id","result"}` 或 `{"type":"error","id","error"}`。
- 心跳：app 每 30 秒发文本 `ping`，平台自动回 `pong`（不唤醒 DO）；10 秒没 pong 即重连。
- 重连：指数退避 1s → 30s 封顶。同一 deviceId 新连接进来，旧的被 close `4001 replaced`。
- app 离线：`tools/call` 回 isError「深读没有运行」；`tools/list` 回 DO 里缓存的最近一份。

## 超时分档（Claude 上限 240 秒）

执行方先超时、以工具结果（isError 文本）回去；等待方各多 5 秒兜底。

| 层 | 短档 | 长档（manage_topics） | 位置 |
| --- | --- | --- | --- |
| app 执行方（本地端口与中转共用） | 120s | 225s | `packages/desktop/src/toolBridge.ts` `CALL_TIMEOUT_MS` / `IMPORT_TIMEOUT_MS` |
| 中转 | 230s（不分档） | 230s | `relay/src/mcp.ts` `TOOLS_CALL_TIMEOUT_MS` |
| .mcpb 薄桥 | 125s | 230s | `mcpb-bridge/bridge.js` |
| reading-mcp（stdio） | 125s | 230s | `packages/mcp/src/appBridge.ts` |
| tools/list | 20s | — | `relay_client.rs` / `mcp.ts` |

超时只是「这一次不等了」：前端不会中止执行。`manage_topics` 的导入本身每条只等 8 秒、超出转后台
（`chatImportService.IMPORT_TOOL_TIMEOUT_MS`），只有一次收很多条时才可能撞 225 秒；撞上时回
「导入仍在后台进行，稍后在主题页查看结果」，导入在 app 里继续跑完。

## 部署

- `relay/` 是独立 npm 包（不在 pnpm workspace），Node ≥ 22。`npm test`（vitest + Cloudflare 插件，跑在
  workerd 里）；CI 的 `relay` job 跑测试与 tsc，**不部署**。
- 部署手动：`cd relay && npm run deploy`（wrangler，需本机 `wrangler login`）。
- `wrangler.jsonc`：自定义域 `mcp.readingwiki.com`；`vars.PUBLIC_URL` 决定 OAuth issuer / resource；
  KV 命名空间 `OAUTH_KV`（OAuth 库存 client / grant / token 哈希）；两个 DO：`DeviceRelay`、`Pairing`。
- 开发版默认不连中转（`WENJI_RELAY=1` 才连），`pnpm sw` 起的 `_preview` 预览默认带上它。
- app 侧可用环境变量 `READING_RELAY_URL` 指向本地 `wrangler dev`。联调工具（假设备、命令行拿 token）见
  `relay/README.md`。

## 日志与隐私

- 请求体、工具参数、工具结果**不落盘、不进日志**。日志（`wrangler tail`）只有事件名、方法名、
  deviceId 前 8 位、耗时、状态。配对码与 secret 不记。
- DO 存储里只有：secret 哈希、deviceId、语言、最近一份 tools/list（工具定义，不含用户内容）；
  Pairing DO 存未过期的配对码与限速计数。

## 已知边界

- **app 必须开着**：中转不存数据，app 关着只能回「深读没有运行」。要「app 没开也能用」就用本地
  stdio 的 `packages/mcp`（reading-mcp），或等数据上云（另案）。
- **一个连接器一台 app**：token 绑定 deviceId；换电脑要在 Claude 里重新连接、输新配对码。
- **授权有效期**：refresh token 每次使用顺延 90 天（`REFRESH_TOKEN_IDLE_TTL_SECONDS`），连续 90 天
  不用才需重新配对。
- `.mcpb` 薄桥（Claude 桌面版扩展）是过渡路径，保留一个版本后退役。
