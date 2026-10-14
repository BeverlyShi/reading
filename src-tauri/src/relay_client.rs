//! relay_client.rs — 连 MCP 云端中转（MCP 云端中转 批 1）
//!
//! Claude 云端 → 中转（mcp.readingwiki.com，Cloudflare Worker + Durable Object）→ 本模块的 WebSocket →
//! 复用 mcp_endpoint 的「登记 pending → emit `mcp-tool-call` → 等前端回执」→ 结果回中转。
//! 方案见 docs/需求-MCP云端中转-调研与方案-20261014.md，设备协议见 relay/README.md。
//!
//! - 设备身份：app data 目录下 `relay_device.json`（device_id = UUID v4，device_secret = 32 字节 hex），
//!   首次启动生成，0600；读坏了重生成。中转首次见到时绑定 secret 的哈希，之后必须一致。
//! - 连接：`wss://…/device?device_id=…` + `Authorization: Bearer <secret>`；连上发 hello（版本 + 语言），
//!   收 hello_ack 才算连上。每 30 秒发 `ping`，10 秒内没 `pong` 断开重连；断线指数退避 1s→30s。
//! - 中转地址：环境变量 `READING_RELAY_URL`（默认 https://mcp.readingwiki.com），WebSocket 地址由它推出。
//!
//! 日志只打连接状态变化、方法名与耗时；secret、配对码、工具结果都不进日志。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::mcp_endpoint::{call_timeout, dispatch_to_frontend, timeout_message, DispatchError, ToolReply};

const DEFAULT_RELAY_URL: &str = "https://mcp.readingwiki.com";
const RELAY_URL_ENV: &str = "READING_RELAY_URL";

/// 设备身份文件名（落 app data 目录，与 extension_token.txt 同级）
const IDENTITY_FILE: &str = "relay_device.json";

const PING_INTERVAL: Duration = Duration::from_secs(30);
const PONG_TIMEOUT: Duration = Duration::from_secs(10);
/// 握手（TCP + TLS + Upgrade）的上限，卡住的连接别一直挂着
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const BACKOFF_MIN: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(30);

/// tools/list 只是读一份静态清单，20 秒还没回说明前端没在跑
const LIST_TIMEOUT: Duration = Duration::from_secs(20);
// tools/call 的上限与本地端口同一套分档（mcp_endpoint::call_timeout，短 120 / 长 225 秒）：
// Claude 上限 240s，中转等 230 秒，这边至少早 5 秒，超时才能以工具结果的形式回去。

/// 中转用 4001 关掉被同一设备新连接替换的旧连接
const CLOSE_REPLACED: u16 = 4001;

// ── 全局状态 ───────────────────────────────────────────────────────────────

static IDENTITY: OnceLock<DeviceIdentity> = OnceLock::new();
static APP_VERSION: OnceLock<String> = OnceLock::new();
/// hello 里报的语言：false = zh。启动时读 settings 表，之后前端每次切语言调 relay_set_lang 改它
static LANG_EN: AtomicBool = AtomicBool::new(false);
static STATUS: Mutex<RelayStatus> = Mutex::new(RelayStatus { state: RelayState::Disconnected, since: 0 });
/// 当前这条连接的发送口（给 relay_set_lang 重发 hello、给 shutdown 发 close）；没连上时为 None
static ACTIVE: Mutex<Option<UnboundedSender<Outbound>>> = Mutex::new(None);
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

/// 发给写端的一条消息。Close 带一个回执通道：进程退出时等它真的写出去再放行
enum Outbound {
    Frame(String),
    Close(std::sync::mpsc::Sender<()>),
}

// ── 设备身份 ───────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DeviceIdentity {
    pub device_id: String,
    pub device_secret: String,
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 16 个随机字节 → UUID v4 字符串（打上版本位与变体位）
fn uuid_v4_from(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = to_hex(&bytes);
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

fn is_valid_uuid(id: &str) -> bool {
    let parts: Vec<&str> = id.split('-').collect();
    parts.len() == 5
        && parts.iter().map(|p| p.len()).eq([8, 4, 4, 4, 12])
        && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn is_valid_identity(identity: &DeviceIdentity) -> bool {
    is_valid_uuid(&identity.device_id)
        && identity.device_secret.len() == 64
        && identity.device_secret.bytes().all(|b| b.is_ascii_hexdigit())
}

/// 随机源同 extension_server 的 token：getrandom（OS 熵源）
fn generate_identity() -> Result<DeviceIdentity, String> {
    let mut id = [0u8; 16];
    let mut secret = [0u8; 32];
    getrandom::getrandom(&mut id).map_err(|e| format!("failed to get random bytes: {e}"))?;
    getrandom::getrandom(&mut secret).map_err(|e| format!("failed to get random bytes: {e}"))?;
    Ok(DeviceIdentity { device_id: uuid_v4_from(id), device_secret: to_hex(&secret) })
}

fn write_identity(file: &Path, identity: &DeviceIdentity) -> Result<(), String> {
    let body = serde_json::to_string_pretty(identity).map_err(|e| e.to_string())?;
    std::fs::write(file, body + "\n").map_err(|e| format!("failed to write {IDENTITY_FILE}: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("failed to chmod {IDENTITY_FILE}: {e}"))?;
    }
    Ok(())
}

/// 读身份文件；没有就生成，读坏了（不是 JSON / 形状不对）打日志后重生成。
/// 重生成等于换了一台新设备：Claude 那边要重新配对。
fn load_or_create_identity_at(file: &Path) -> Result<DeviceIdentity, String> {
    match std::fs::read_to_string(file) {
        Ok(text) => match serde_json::from_str::<DeviceIdentity>(&text) {
            Ok(identity) if is_valid_identity(&identity) => return Ok(identity),
            _ => eprintln!("[relay] {IDENTITY_FILE} is malformed, generating a new device identity"),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => eprintln!("[relay] failed to read {IDENTITY_FILE} ({e}), generating a new device identity"),
    }
    let identity = generate_identity()?;
    write_identity(file, &identity)?;
    println!("[relay] new device identity created ({})", short_id(&identity.device_id));
    Ok(identity)
}

fn short_id(device_id: &str) -> &str {
    device_id.get(..8).unwrap_or(device_id)
}

// ── 地址 ───────────────────────────────────────────────────────────────────

/// 中转的 HTTP 基址：环境变量优先，去掉末尾斜杠
fn relay_base_url_from(env: Option<String>) -> String {
    env.map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_RELAY_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn relay_base_url() -> String {
    relay_base_url_from(std::env::var(RELAY_URL_ENV).ok())
}

/// https → wss、http → ws，再接 /device?device_id=
fn device_ws_url(base: &str, device_id: &str) -> String {
    let ws_base = if let Some(rest) = base.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        base.to_string()
    };
    format!("{ws_base}/device?device_id={device_id}")
}

fn pair_code_url(base: &str, device_id: &str) -> String {
    format!("{base}/pair/code?device_id={device_id}")
}

// ── 帧 ─────────────────────────────────────────────────────────────────────

/// app → 中转
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OutFrame {
    Hello { app_version: String, lang: String },
    Result { id: Value, result: Value },
    Error { id: Value, error: RpcError },
}

#[derive(Serialize, Debug, PartialEq)]
struct RpcError {
    code: i64,
    message: String,
}

/// 中转 → app。认不出的 type 落到 Other，忽略即可（中转以后加帧不至于把老 app 弄断）
#[derive(Deserialize, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
enum InFrame {
    HelloAck,
    Call {
        id: Value,
        method: String,
        #[serde(default)]
        params: Value,
    },
    #[serde(other)]
    Other,
}

fn lang_code() -> &'static str {
    if LANG_EN.load(Ordering::Relaxed) {
        "en"
    } else {
        "zh"
    }
}

fn hello_frame(app_version: &str, lang: &str) -> String {
    serde_json::to_string(&OutFrame::Hello { app_version: app_version.to_string(), lang: lang.to_string() })
        .unwrap_or_default()
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> OutFrame {
    OutFrame::Error { id, error: RpcError { code, message: message.into() } }
}

/// MCP 的工具结果：一段文字，失败时带 isError（是工具结果不是传输错误，Claude 会把这句话转给用户）
fn text_result(text: String, is_error: bool) -> Value {
    if is_error {
        json!({ "content": [{ "type": "text", "text": text }], "isError": true })
    } else {
        json!({ "content": [{ "type": "text", "text": text }] })
    }
}

/// 一次中转调用解析出来的样子：要交给前端的（方法、工具名、参数、时限），或直接回的错误帧
enum Planned {
    Dispatch { method: &'static str, tool: String, args: Value, timeout: Duration },
    Reply(OutFrame),
}

fn plan_call(id: &Value, method: &str, params: &Value) -> Planned {
    match method {
        "tools/list" => Planned::Dispatch { method: "tools/list", tool: String::new(), args: json!({}), timeout: LIST_TIMEOUT },
        "tools/call" => {
            let tool = params.get("name").and_then(Value::as_str).unwrap_or_default().trim().to_string();
            if tool.is_empty() {
                return Planned::Reply(rpc_error(id.clone(), -32602, "Missing tool name"));
            }
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(v) if v.is_object() => v.clone(),
                Some(_) => return Planned::Reply(rpc_error(id.clone(), -32602, "arguments must be an object")),
            };
            let timeout = call_timeout(&tool);
            Planned::Dispatch { method: "tools/call", tool, args, timeout }
        }
        _ => Planned::Reply(rpc_error(id.clone(), -32601, "Method not found")),
    }
}

/// 前端回执 → 回中转的帧。
/// - tools/list：成功原样回（`{tools:[…]}`），任何失败都是 JSON-RPC 错误（中转会改回它缓存的那份）；
/// - tools/call：成功把结果 JSON 串成一段文字（同 .mcpb 薄桥与 packages/mcp 的口径），工具报错与超时
///   回 isError 的文字，只有事件发不出去这种基础设施故障才回 JSON-RPC 错误。
fn outcome_frame(id: Value, method: &str, tool: &str, outcome: Result<ToolReply, DispatchError>, en: bool) -> OutFrame {
    match (method, outcome) {
        (_, Err(DispatchError::Emit(e))) => rpc_error(id, -32603, format!("Failed to reach the app window: {e}")),
        ("tools/list", Ok(reply)) if reply.ok => {
            OutFrame::Result { id, result: reply.result.unwrap_or_else(|| json!({ "tools": [] })) }
        }
        ("tools/list", Ok(reply)) => {
            rpc_error(id, -32603, reply.error.unwrap_or_else(|| "tools/list failed".to_string()))
        }
        ("tools/list", Err(DispatchError::Timeout)) => {
            rpc_error(id, -32603, format!("tools/list timed out after {}s", LIST_TIMEOUT.as_secs()))
        }
        (_, Ok(reply)) if reply.ok => {
            let text = reply.result.unwrap_or(Value::Null).to_string();
            OutFrame::Result { id, result: text_result(text, false) }
        }
        (_, Ok(reply)) => {
            let fallback = if en { "Tool execution failed" } else { "工具执行失败" }; // i18n-exception: 返回给 MCP 客户端的结果
            OutFrame::Result { id, result: text_result(reply.error.unwrap_or_else(|| fallback.to_string()), true) }
        }
        (_, Err(DispatchError::Timeout)) => {
            OutFrame::Result { id, result: text_result(timeout_message(tool, call_timeout(tool), en), true) }
        }
    }
}

// ── 退避 ───────────────────────────────────────────────────────────────────

/// 指数退避：1s → 2s → 4s … → 30s 封顶；连上（收到 hello_ack）后 reset 归零
struct Backoff {
    next: Duration,
}

impl Backoff {
    fn new() -> Self {
        Self { next: BACKOFF_MIN }
    }

    fn next_delay(&mut self) -> Duration {
        let delay = self.next;
        self.next = (self.next * 2).min(BACKOFF_MAX);
        delay
    }

    fn reset(&mut self) {
        self.next = BACKOFF_MIN;
    }
}

// ── 状态 ───────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum RelayState {
    Connecting,
    Connected,
    Disconnected,
}

#[derive(Serialize, Clone, Copy, Debug)]
pub struct RelayStatus {
    pub state: RelayState,
    /// 进入这个状态的时刻（Unix 毫秒）
    pub since: i64,
}

fn set_state(app: &AppHandle, state: RelayState) {
    let status = {
        let mut current = STATUS.lock().unwrap();
        if current.state == state {
            return;
        }
        *current = RelayStatus { state, since: crate::chrono_millis() };
        *current
    };
    println!("[relay] {}", match state {
        RelayState::Connecting => "connecting",
        RelayState::Connected => "connected",
        RelayState::Disconnected => "disconnected",
    });
    if let Err(e) = app.emit("relay-status", status) {
        eprintln!("[relay] failed to emit status: {e}");
    }
}

// ── 生命周期 ───────────────────────────────────────────────────────────────

/// setup 里调一次：准备身份后起后台任务。任何一步失败都只打日志，不拦 app 启动。
pub fn start(app: &AppHandle) {
    let file = match app.path().app_data_dir() {
        Ok(dir) => {
            if let Err(e) = std::fs::create_dir_all(&dir) {
                eprintln!("[relay] failed to create data directory, relay not started: {e}");
                return;
            }
            dir.join(IDENTITY_FILE)
        }
        Err(e) => {
            eprintln!("[relay] failed to get data directory, relay not started: {e}");
            return;
        }
    };
    let identity = match load_or_create_identity_at(&file) {
        Ok(identity) => identity,
        Err(e) => {
            eprintln!("[relay] device identity setup failed, relay not started: {e}");
            return;
        }
    };
    let _ = IDENTITY.set(identity.clone());
    let _ = APP_VERSION.set(app.package_info().version.to_string());
    {
        let mut status = STATUS.lock().unwrap();
        status.since = crate::chrono_millis();
    }

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(lang) = read_saved_lang(&app).await {
            LANG_EN.store(lang == "en", Ordering::Relaxed);
        }
        run_forever(app, identity).await;
    });
}

/// 启动时读一次持久化的界面语言（settings 表 ui_language）。只读打开、拿不到就按中文——前端起来后
/// 会调 relay_set_lang 再校正一次。
async fn read_saved_lang(app: &AppHandle) -> Option<String> {
    use sqlx::ConnectOptions;
    let file = app.path().app_config_dir().ok()?.join(crate::DB_KEY.trim_start_matches("sqlite:"));
    if !file.exists() {
        return None;
    }
    let read = async {
        let mut conn = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&file)
            .read_only(true)
            .connect()
            .await
            .ok()?;
        sqlx::query_scalar::<_, String>("SELECT value FROM settings WHERE key = 'ui_language'")
            .fetch_optional(&mut conn)
            .await
            .ok()
            .flatten()
    };
    tokio::time::timeout(Duration::from_secs(3), read).await.ok().flatten()
}

async fn run_forever(app: AppHandle, identity: DeviceIdentity) {
    let base = relay_base_url();
    let url = device_ws_url(&base, &identity.device_id);
    println!("[relay] relay client started ({base}, device {})", short_id(&identity.device_id));
    let mut backoff = Backoff::new();
    while !SHUTTING_DOWN.load(Ordering::Relaxed) {
        set_state(&app, RelayState::Connecting);
        let outcome = connect_once(&app, &url, &identity.device_secret, &mut backoff).await;
        *ACTIVE.lock().unwrap() = None;
        set_state(&app, RelayState::Disconnected);
        if SHUTTING_DOWN.load(Ordering::Relaxed) {
            break;
        }
        let delay = backoff.next_delay();
        match outcome {
            Disconnect::Replaced => {
                eprintln!("[relay] warn: connection replaced by another connection of this device (4001), retry in {}s", delay.as_secs())
            }
            Disconnect::Other(reason) => eprintln!("[relay] disconnected: {reason}, retry in {}s", delay.as_secs()),
        }
        tokio::time::sleep(delay).await;
    }
}

enum Disconnect {
    Replaced,
    Other(String),
}

/// 一条连接从建立到断开。返回断开原因，重连与退避交给 run_forever。
async fn connect_once(app: &AppHandle, url: &str, secret: &str, backoff: &mut Backoff) -> Disconnect {
    let mut request = match url.into_client_request() {
        Ok(r) => r,
        Err(e) => return Disconnect::Other(format!("bad relay url: {e}")),
    };
    match HeaderValue::from_str(&format!("Bearer {secret}")) {
        Ok(v) => {
            request.headers_mut().insert("Authorization", v);
        }
        Err(e) => return Disconnect::Other(format!("bad secret header: {e}")),
    }

    let ws = match tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(request)).await {
        Ok(Ok((ws, _))) => ws,
        Ok(Err(e)) => return Disconnect::Other(format!("connect failed: {e}")),
        Err(_) => return Disconnect::Other("connect timed out".into()),
    };
    let (mut sink, mut stream) = ws.split();

    let (tx, mut rx) = unbounded_channel::<Outbound>();
    let version = APP_VERSION.get().cloned().unwrap_or_default();
    let _ = tx.send(Outbound::Frame(hello_frame(&version, lang_code())));
    *ACTIVE.lock().unwrap() = Some(tx.clone());

    let mut ping_timer = tokio::time::interval_at(tokio::time::Instant::now() + PING_INTERVAL, PING_INTERVAL);
    let mut pong_deadline: Option<tokio::time::Instant> = None;

    loop {
        let deadline = pong_deadline;
        let pong_wait = async move {
            match deadline {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            out = rx.recv() => match out {
                Some(Outbound::Frame(text)) => {
                    if let Err(e) = sink.send(Message::Text(text.into())).await {
                        return Disconnect::Other(format!("send failed: {e}"));
                    }
                }
                Some(Outbound::Close(done)) => {
                    let _ = sink.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "app exit".into() }))).await;
                    let _ = sink.flush().await;
                    let _ = done.send(());
                    return Disconnect::Other("app exit".into());
                }
                None => return Disconnect::Other("outbox closed".into()),
            },
            _ = ping_timer.tick() => {
                if let Err(e) = sink.send(Message::Text("ping".into())).await {
                    return Disconnect::Other(format!("ping failed: {e}"));
                }
                if pong_deadline.is_none() {
                    pong_deadline = Some(tokio::time::Instant::now() + PONG_TIMEOUT);
                }
            }
            _ = pong_wait => {
                return Disconnect::Other(format!("no pong within {}s", PONG_TIMEOUT.as_secs()));
            }
            incoming = stream.next() => match incoming {
                None => return Disconnect::Other("connection closed".into()),
                Some(Err(e)) => return Disconnect::Other(format!("read failed: {e}")),
                Some(Ok(Message::Text(text))) => {
                    let text = text.as_str();
                    if text == "pong" {
                        pong_deadline = None;
                        continue;
                    }
                    match serde_json::from_str::<InFrame>(text) {
                        Ok(InFrame::HelloAck) => {
                            backoff.reset();
                            set_state(app, RelayState::Connected);
                        }
                        Ok(InFrame::Call { id, method, params }) => {
                            spawn_call(app.clone(), tx.clone(), id, method, params);
                        }
                        Ok(InFrame::Other) => {}
                        Err(e) => eprintln!("[relay] ignored unparseable frame: {e}"),
                    }
                }
                Some(Ok(Message::Close(frame))) => {
                    return match frame {
                        Some(f) if u16::from(f.code) == CLOSE_REPLACED => Disconnect::Replaced,
                        Some(f) => Disconnect::Other(format!("closed by relay ({})", u16::from(f.code))),
                        None => Disconnect::Other("closed by relay".into()),
                    };
                }
                // 协议层 Ping 由 tungstenite 自动回 Pong；二进制帧协议里没有
                Some(Ok(_)) => {}
            },
        }
    }
}

/// 一次中转调用挪进独立任务：等前端回执是阻塞的（最长 225 秒，见 mcp_endpoint::call_timeout），不能卡住读循环与心跳
fn spawn_call(app: AppHandle, tx: UnboundedSender<Outbound>, id: Value, method: String, params: Value) {
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let (frame, label) = match plan_call(&id, &method, &params) {
            Planned::Reply(frame) => (frame, method.clone()),
            Planned::Dispatch { method, tool, args, timeout } => {
                let label = if tool.is_empty() { method.to_string() } else { format!("{method} {tool}") };
                let dispatch_app = app.clone();
                let dispatch_tool = tool.clone();
                let outcome = tauri::async_runtime::spawn_blocking(move || {
                    dispatch_to_frontend(&dispatch_app, method, &dispatch_tool, args, timeout)
                })
                .await
                .unwrap_or_else(|e| Err(DispatchError::Emit(format!("dispatch task failed: {e}"))));
                (outcome_frame(id, method, &tool, outcome, LANG_EN.load(Ordering::Relaxed)), label)
            }
        };
        let status = match &frame {
            OutFrame::Error { error, .. } => format!("rpc error {}", error.code),
            OutFrame::Result { result, .. } if result.get("isError") == Some(&Value::Bool(true)) => "tool error".into(),
            _ => "ok".into(),
        };
        println!("[relay] {label}: {status} in {}ms", started.elapsed().as_millis());
        let text = match serde_json::to_string(&frame) {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[relay] failed to serialize reply: {e}");
                return;
            }
        };
        if tx.send(Outbound::Frame(text)).is_err() {
            eprintln!("[relay] {label}: connection dropped before the reply could be sent");
        }
    });
}

/// 进程退出时调：不再重连，给当前连接发一个正常 close（最多等 1 秒写出去）
pub fn shutdown() {
    SHUTTING_DOWN.store(true, Ordering::Relaxed);
    let active = ACTIVE.lock().unwrap().take();
    if let Some(tx) = active {
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        if tx.send(Outbound::Close(done_tx)).is_ok() {
            let _ = done_rx.recv_timeout(Duration::from_secs(1));
        }
    }
}

// ── 命令 ───────────────────────────────────────────────────────────────────

/// 设置页初读连接状态（之后听 `relay-status` 事件）
#[tauri::command]
pub fn relay_status() -> RelayStatus {
    *STATUS.lock().unwrap()
}

/// 前端切语言时调：下次 hello 用新值；已连接就立刻再发一次 hello
#[tauri::command]
pub fn relay_set_lang(lang: String) {
    let en = lang == "en";
    let changed = LANG_EN.swap(en, Ordering::Relaxed) != en;
    if !changed {
        return;
    }
    if let Some(tx) = ACTIVE.lock().unwrap().as_ref() {
        let version = APP_VERSION.get().cloned().unwrap_or_default();
        let _ = tx.send(Outbound::Frame(hello_frame(&version, lang_code())));
    }
}

#[derive(Serialize, Deserialize, Debug)]
pub struct PairingCode {
    pub code: String,
    /// Unix 毫秒
    pub expires_at: i64,
}

/// 用设备身份向中转申请配对码（10 分钟有效，再申请作废旧码）
#[tauri::command]
pub async fn relay_request_pairing_code() -> Result<PairingCode, String> {
    let identity = IDENTITY
        .get()
        .ok_or_else(|| tr!("连接 Claude 的服务未启动", "The Claude connection service isn't running"))?;
    let url = pair_code_url(&relay_base_url(), &identity.device_id);
    let response = reqwest::Client::new()
        .post(&url)
        .bearer_auth(&identity.device_secret)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| {
            eprintln!("[relay] pairing code request failed: {e}");
            tr!("连不上中转服务，请检查网络后重试", "Can't reach the relay service. Check your network and try again.")
        })?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(tr!(
            "中转服务拒绝了本机身份（401）",
            "The relay service rejected this device's identity (401)"
        ));
    }
    if !status.is_success() {
        return Err(tr!("申请配对码失败（HTTP {}）", "Couldn't get a pairing code (HTTP {})", status.as_u16()));
    }
    response.json::<PairingCode>().await.map_err(|e| {
        eprintln!("[relay] bad pairing code response: {e}");
        tr!("中转服务返回的配对码看不懂", "The relay service returned an unreadable pairing code")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let mut buf = [0u8; 8];
        getrandom::getrandom(&mut buf).unwrap();
        let dir = std::env::temp_dir().join(format!("relay-test-{name}-{}", to_hex(&buf)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn generated_identity_has_uuid_v4_and_64_hex_secret() {
        let identity = generate_identity().unwrap();
        assert!(is_valid_identity(&identity));
        assert_eq!(&identity.device_id[14..15], "4", "版本位是 4");
        assert!(matches!(&identity.device_id[19..20], "8" | "9" | "a" | "b"), "变体位是 10xx");
        assert_ne!(identity, generate_identity().unwrap());
    }

    #[test]
    fn uuid_v4_sets_version_and_variant_bits() {
        assert_eq!(uuid_v4_from([0xff; 16]), "ffffffff-ffff-4fff-bfff-ffffffffffff");
        assert_eq!(uuid_v4_from([0; 16]), "00000000-0000-4000-8000-000000000000");
    }

    #[test]
    fn identity_is_created_once_then_reused() {
        let dir = temp_dir("reuse");
        let file = dir.join(IDENTITY_FILE);
        let first = load_or_create_identity_at(&file).unwrap();
        let second = load_or_create_identity_at(&file).unwrap();
        assert_eq!(first, second);

        // 字段名就是协议文档里的 device_id / device_secret
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(saved["device_id"], json!(first.device_id));
        assert_eq!(saved["device_secret"], json!(first.device_secret));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn malformed_identity_is_regenerated() {
        let dir = temp_dir("bad");
        let file = dir.join(IDENTITY_FILE);
        for bad in ["not json", r#"{"device_id":"x","device_secret":"y"}"#, r#"{"device_id":1}"#] {
            std::fs::write(&file, bad).unwrap();
            let identity = load_or_create_identity_at(&file).unwrap();
            assert!(is_valid_identity(&identity));
            assert_eq!(load_or_create_identity_at(&file).unwrap(), identity, "重生成后落盘");
        }
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn relay_urls_derive_from_base() {
        assert_eq!(relay_base_url_from(None), "https://mcp.readingwiki.com");
        assert_eq!(relay_base_url_from(Some("  ".into())), "https://mcp.readingwiki.com");
        assert_eq!(relay_base_url_from(Some("http://localhost:8787/".into())), "http://localhost:8787");
        assert_eq!(
            device_ws_url("https://mcp.readingwiki.com", "abc"),
            "wss://mcp.readingwiki.com/device?device_id=abc"
        );
        assert_eq!(device_ws_url("http://localhost:8787", "abc"), "ws://localhost:8787/device?device_id=abc");
        assert_eq!(
            pair_code_url("https://mcp.readingwiki.com", "abc"),
            "https://mcp.readingwiki.com/pair/code?device_id=abc"
        );
    }

    #[test]
    fn hello_frame_shape() {
        let hello: Value = serde_json::from_str(&hello_frame("0.9.1", "zh")).unwrap();
        assert_eq!(hello, json!({ "type": "hello", "app_version": "0.9.1", "lang": "zh" }));
    }

    #[test]
    fn incoming_frames_parse() {
        assert_eq!(serde_json::from_str::<InFrame>(r#"{"type":"hello_ack"}"#).unwrap(), InFrame::HelloAck);
        assert_eq!(
            serde_json::from_str::<InFrame>(
                r#"{"type":"call","id":"r1","method":"tools/call","params":{"name":"browse_topics","arguments":{}}}"#
            )
            .unwrap(),
            InFrame::Call {
                id: json!("r1"),
                method: "tools/call".into(),
                params: json!({ "name": "browse_topics", "arguments": {} }),
            }
        );
        // params 缺省 → null；未知 type → Other
        assert_eq!(
            serde_json::from_str::<InFrame>(r#"{"type":"call","id":7,"method":"tools/list"}"#).unwrap(),
            InFrame::Call { id: json!(7), method: "tools/list".into(), params: Value::Null }
        );
        assert_eq!(serde_json::from_str::<InFrame>(r#"{"type":"something_new"}"#).unwrap(), InFrame::Other);
        assert!(serde_json::from_str::<InFrame>("not json").is_err());
    }

    #[test]
    fn outgoing_result_and_error_frames() {
        let result = serde_json::to_value(OutFrame::Result { id: json!("r1"), result: json!({ "tools": [] }) }).unwrap();
        assert_eq!(result, json!({ "type": "result", "id": "r1", "result": { "tools": [] } }));
        let error = serde_json::to_value(rpc_error(json!("r2"), -32603, "boom")).unwrap();
        assert_eq!(error, json!({ "type": "error", "id": "r2", "error": { "code": -32603, "message": "boom" } }));
    }

    #[test]
    fn plan_call_routes_methods() {
        let id = json!("x");
        assert!(matches!(
            plan_call(&id, "tools/list", &Value::Null),
            Planned::Dispatch { method: "tools/list", timeout, .. } if timeout == LIST_TIMEOUT
        ));
        match plan_call(&id, "tools/call", &json!({ "name": "browse_topics" })) {
            Planned::Dispatch { method, tool, args, timeout } => {
                assert_eq!((method, tool.as_str(), args, timeout), ("tools/call", "browse_topics", json!({}), Duration::from_secs(120)));
            }
            Planned::Reply(_) => panic!("应交给前端"),
        }
        match plan_call(&id, "tools/call", &json!({ "name": "manage_topics" })) {
            Planned::Dispatch { timeout, .. } => assert_eq!(timeout, Duration::from_secs(225)),
            Planned::Reply(_) => panic!("应交给前端"),
        }
        assert!(matches!(
            plan_call(&id, "tools/call", &json!({})),
            Planned::Reply(OutFrame::Error { error: RpcError { code: -32602, .. }, .. })
        ));
        assert!(matches!(
            plan_call(&id, "tools/call", &json!({ "name": "x", "arguments": [1] })),
            Planned::Reply(OutFrame::Error { error: RpcError { code: -32602, .. }, .. })
        ));
        assert!(matches!(
            plan_call(&id, "resources/list", &Value::Null),
            Planned::Reply(OutFrame::Error { error: RpcError { code: -32601, .. }, .. })
        ));
    }

    #[test]
    fn outcome_frames_follow_mcp_shapes() {
        let ok = |result: Value| Ok(ToolReply { ok: true, result: Some(result), error: None });
        let failed = |msg: &str| Ok(ToolReply { ok: false, result: None, error: Some(msg.into()) });

        // tools/list 原样回
        assert_eq!(
            outcome_frame(json!(1), "tools/list", "", ok(json!({ "tools": [{ "name": "a" }] })), false),
            OutFrame::Result { id: json!(1), result: json!({ "tools": [{ "name": "a" }] }) }
        );
        assert!(matches!(
            outcome_frame(json!(1), "tools/list", "", Err(DispatchError::Timeout), false),
            OutFrame::Error { error: RpcError { code: -32603, .. }, .. }
        ));

        // tools/call 成功：结果 JSON 串成一段文字
        assert_eq!(
            outcome_frame(json!(2), "tools/call", "browse_topics", ok(json!({ "topics": [] })), false),
            OutFrame::Result {
                id: json!(2),
                result: json!({ "content": [{ "type": "text", "text": r#"{"topics":[]}"# }] })
            }
        );
        // 工具报错 / 超时：isError 的文字，Claude 能读到
        assert_eq!(
            outcome_frame(json!(3), "tools/call", "edit_page", failed("没有这一页"), false),
            OutFrame::Result {
                id: json!(3),
                result: json!({ "content": [{ "type": "text", "text": "没有这一页" }], "isError": true })
            }
        );
        match outcome_frame(json!(4), "tools/call", "manage_topics", Err(DispatchError::Timeout), true) {
            OutFrame::Result { result, .. } => {
                assert_eq!(result["isError"], json!(true));
                assert!(result["content"][0]["text"].as_str().unwrap().starts_with("Import is still running"));
            }
            other => panic!("应是工具结果：{other:?}"),
        }
        match outcome_frame(json!(4), "tools/call", "edit_page", Err(DispatchError::Timeout), true) {
            OutFrame::Result { result, .. } => {
                assert_eq!(result["isError"], json!(true));
                assert!(result["content"][0]["text"].as_str().unwrap().contains("120 seconds"));
            }
            other => panic!("应是工具结果：{other:?}"),
        }
        // 事件发不出去：JSON-RPC 错误
        assert!(matches!(
            outcome_frame(json!(5), "tools/call", "x", Err(DispatchError::Emit("no window".into())), false),
            OutFrame::Error { error: RpcError { code: -32603, .. }, .. }
        ));
    }

    #[test]
    fn backoff_doubles_to_cap_and_resets() {
        let mut backoff = Backoff::new();
        let secs: Vec<u64> = (0..8).map(|_| backoff.next_delay().as_secs()).collect();
        assert_eq!(secs, vec![1, 2, 4, 8, 16, 30, 30, 30]);
        backoff.reset();
        assert_eq!(backoff.next_delay(), Duration::from_secs(1));
    }

    #[test]
    fn state_serializes_lowercase() {
        let status = RelayStatus { state: RelayState::Connected, since: 5 };
        assert_eq!(serde_json::to_value(status).unwrap(), json!({ "state": "connected", "since": 5 }));
    }
}
