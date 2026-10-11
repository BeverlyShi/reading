//! extension_server.rs — 浏览器插件导入的本地接收通道（插件导入批次 1）
//!
//! 只绑 127.0.0.1 起一个极小的 HTTP 监听，接住 Chrome 插件 POST 过来的网页正文，
//! 校验 token 后原样 emit 给前端，由前端复用既有文章导入链路入库（消毒/归类/索引
//! 全在前端那一侧，Rust 这边不碰数据库）。
//!
//! 安全边界三条：① 只绑回环地址，外网不可达；② 固定 32 字节随机 token（首启生成，
//! 落 app data 目录），防本机其他进程投喂；③ body 上限 10MB。
//!
//! 端口：默认 17872，被占用则依次向后试到 17876（插件端按同一候选表探测）；
//! 全部占用就打日志放弃——通道起不来不该让 app 起不来。

use std::io::Read;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

/// 端口候选表（插件端探测顺序与此一致）
pub const PORT_CANDIDATES: [u16; 5] = [17872, 17873, 17874, 17875, 17876];

/// 单次导入的 body 上限：10MB。带图长文的 HTML 也远够用，超了直接 413。
/// MCP 工具调用（mcp_endpoint）沿用同一上限，不另立一套。
pub(crate) const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;

/// token 持久化文件名（落 app data 目录）
const TOKEN_FILE: &str = "extension_token.txt";

/// 起来之后的通道信息，供设置页展示（get_extension_import_token）。
/// 通道没起来时为空，命令据此报错。
static ENDPOINT: OnceLock<ExtensionEndpoint> = OnceLock::new();

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionEndpoint {
    pub token: String,
    pub port: u16,
}

/// 插件送来的一篇网页正文。字段口径与前端 extensionImportService 一致（camelCase）。
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportPayload {
    pub url: String,
    #[serde(default)]
    pub title: String,
    pub html: String,
    #[serde(default)]
    pub site_name: Option<String>,
    #[serde(default)]
    pub captured_at: Option<i64>,
}

// ── 纯逻辑（可单测）────────────────────────────────────────────────────────

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// token 形状校验：64 位小写 hex。落盘文件被手改坏时按「没有 token」处理，重新生成。
fn is_valid_token(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

fn generate_token() -> Result<String, String> {
    let mut buf = [0u8; 32];
    getrandom::getrandom(&mut buf).map_err(|e| format!("failed to get random bytes: {e}"))?;
    Ok(to_hex(&buf))
}

/// YouTube 的视频页可以没有描述，因此只对普通导入强制要求 html。
fn is_youtube_url(url: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(url) else { return false; };
    if parsed.scheme() != "http" && parsed.scheme() != "https" { return false; }
    let host = parsed.host_str().unwrap_or("");
    let host = host.strip_prefix("www.").unwrap_or(host);
    let id = if host == "youtu.be" {
        parsed
            .path_segments()
            .and_then(|mut segments| segments.next())
            .unwrap_or("")
            .to_string()
    } else if host == "youtube.com" && parsed.path() == "/watch" {
        parsed.query_pairs()
            .find_map(|(key, value)| (key == "v").then(|| value.into_owned()))
            .unwrap_or_default()
    } else if host == "youtube.com" && parsed.path().starts_with("/shorts/") {
        parsed
            .path_segments()
            .and_then(|mut segments| {
                segments.next();
                segments.next()
            })
            .unwrap_or("")
            .to_string()
    } else {
        String::new()
    };
    crate::youtube_player::valid_video_id(&id)
}

/// 解析并校验 body：普通导入的 url / html 缺失或为空一律拒；YouTube 无描述时允许空 html。
fn parse_payload(body: &str) -> Result<ImportPayload, String> {
    let payload: ImportPayload =
        serde_json::from_str(body).map_err(|e| format!("invalid JSON: {e}"))?;
    if payload.url.trim().is_empty() {
        return Err("missing url".into());
    }
    if payload.html.trim().is_empty() && !is_youtube_url(&payload.url) {
        return Err("missing html".into());
    }
    Ok(payload)
}

/// 依次试候选端口，返回第一个绑上的 (server, port)；全被占用返回 None。
pub fn bind_server(candidates: &[u16]) -> Option<(Server, u16)> {
    for &port in candidates {
        match Server::http(("127.0.0.1", port)) {
            Ok(server) => return Some((server, port)),
            Err(e) => eprintln!("[extension] failed to bind port {port} ({e}), trying next"),
        }
    }
    None
}

// ── 响应构造 ───────────────────────────────────────────────────────────────

/// Chrome 插件的 fetch 走 CORS，预检与正式请求都要带这几个头。
/// 最后一条是 Chrome 的 Private Network Access：公网页面向 127.0.0.1 发请求时，
/// 预检不带这个头会被浏览器直接掐掉（插件 service worker 走 host_permissions 不受此限，
/// 但页面上下文的请求要靠它）。
fn response_headers() -> Vec<Header> {
    [
        ("Content-Type", "application/json; charset=utf-8"),
        ("Access-Control-Allow-Origin", "*"),
        ("Access-Control-Allow-Headers", "Content-Type, X-Import-Token"),
        ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ("Access-Control-Allow-Private-Network", "true"),
    ]
    .iter()
    .filter_map(|(k, v)| Header::from_bytes(k.as_bytes(), v.as_bytes()).ok())
    .collect()
}

fn json_response(status: u16, body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let data = body.as_bytes().to_vec();
    let len = data.len();
    Response::new(
        StatusCode(status),
        response_headers(),
        std::io::Cursor::new(data),
        Some(len),
        None,
    )
}

pub(crate) fn respond(request: Request, status: u16, body: &str) {
    if let Err(e) = request.respond(json_response(status, body)) {
        eprintln!("[extension] failed to write response: {e}");
    }
}

// ── 服务 ───────────────────────────────────────────────────────────────────

/// 启动本地接收通道（setup 里调一次）。任何一步失败都只打日志，不影响 app 启动。
pub fn start(app: &AppHandle) {
    let token = match load_or_create_token(app) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("[extension] token setup failed, extension import channel not started: {e}");
            return;
        }
    };
    let (server, port) = match bind_server(&PORT_CANDIDATES) {
        Some(x) => x,
        None => {
            eprintln!("[extension] all candidate ports {PORT_CANDIDATES:?} unavailable, extension import channel not started");
            return;
        }
    };
    let _ = ENDPOINT.set(ExtensionEndpoint {
        token: token.clone(),
        port,
    });
    println!("[extension] extension import channel listening on 127.0.0.1:{port}");

    let app = app.clone();
    std::thread::spawn(move || serve(server, app, token));
}

fn serve(server: Server, app: AppHandle, token: String) {
    for request in server.incoming_requests() {
        // 路径去掉 query 再匹配，避免插件带上 ?t=xxx 时路由落空
        let path = request.url().split('?').next().unwrap_or("").to_string();
        match (request.method().clone(), path.as_str()) {
            (Method::Options, _) => respond(request, 204, ""),
            (Method::Get, "/ping") => respond(request, 200, r#"{"ok":true,"app":"reading"}"#),
            (Method::Get, "/auth-check") => handle_auth_check(request, &token),
            (Method::Get, path) if path.starts_with("/youtube/") => {
                crate::youtube_player::respond(request, &path[9..]);
            }
            (Method::Post, "/import") => handle_import(request, &app, &token),
            // MCP 工具调用要阻塞等前端回执（最长 120 秒），不能在这条单线程循环里等——
            // handle_call 立刻把请求交给独立线程，本循环继续接下一条（插件导入不受影响）
            (Method::Post, "/mcp/call") => crate::mcp_endpoint::handle_call(request, &app, &token),
            // 薄桥列工具前问一句界面语言（选中英文版工具说明），只读、立刻应答
            (Method::Get, "/mcp/lang") => crate::mcp_endpoint::handle_lang(request, &token),
            _ => respond(request, 404, r#"{"ok":false,"error":"NOT_FOUND"}"#),
        }
    }
}

/// 取请求头里的 token（缺省当空串，等价于「错的 token」）
pub(crate) fn provided_token(request: &Request) -> String {
    request
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Import-Token"))
        .map(|h| h.value.as_str().to_string())
        .unwrap_or_default()
}

/// 插件设置页的「测试连接」用：只回 token 对不对，不落任何数据。
fn handle_auth_check(request: Request, token: &str) {
    if provided_token(&request) == token {
        respond(request, 200, r#"{"ok":true}"#);
    } else {
        respond(request, 401, r#"{"ok":false,"error":"BAD_TOKEN"}"#);
    }
}

fn handle_import(mut request: Request, app: &AppHandle, token: &str) {
    if provided_token(&request) != token {
        respond(request, 401, r#"{"ok":false,"error":"BAD_TOKEN"}"#);
        return;
    }

    if request.body_length().unwrap_or(0) > MAX_BODY_BYTES {
        respond(request, 413, r#"{"ok":false,"error":"TOO_LARGE"}"#);
        return;
    }

    let mut body = String::new();
    // 多读 1 字节：Content-Length 缺失（分块传输）时靠这里兜住超限
    if let Err(e) = request
        .as_reader()
        .take(MAX_BODY_BYTES as u64 + 1)
        .read_to_string(&mut body)
    {
        respond(request, 400, r#"{"ok":false,"error":"BAD_BODY"}"#);
        eprintln!("[extension] failed to read body: {e}");
        return;
    }
    if body.len() > MAX_BODY_BYTES {
        respond(request, 413, r#"{"ok":false,"error":"TOO_LARGE"}"#);
        return;
    }

    match parse_payload(&body) {
        Ok(payload) => {
            if let Err(e) = app.emit("extension-import", payload) {
                eprintln!("[extension] failed to emit event: {e}");
                respond(request, 500, r#"{"ok":false,"error":"EMIT_FAILED"}"#);
                return;
            }
            respond(request, 200, r#"{"ok":true}"#);
        }
        Err(e) => {
            eprintln!("[extension] invalid payload: {e}");
            respond(request, 400, r#"{"ok":false,"error":"BAD_PAYLOAD"}"#);
        }
    }
}

// ── token 持久化 ───────────────────────────────────────────────────────────

fn load_or_create_token(app: &AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to get data directory: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("failed to create data directory: {e}"))?;
    let file = dir.join(TOKEN_FILE);

    if let Ok(existing) = std::fs::read_to_string(&file) {
        let existing = existing.trim().to_string();
        if is_valid_token(&existing) {
            return Ok(existing);
        }
    }

    let token = generate_token()?;
    std::fs::write(&file, &token).map_err(|e| format!("failed to write token file: {e}"))?;
    Ok(token)
}

/// 设置页取「token + 实际监听端口」（JSON 字符串）。通道没起来时报错，由前端提示。
#[tauri::command]
pub fn get_extension_import_token() -> Result<String, String> {
    let endpoint = ENDPOINT
        .get()
        .ok_or_else(|| tr!("插件导入通道未启动", "Extension import channel isn't running"))?;
    serde_json::to_string(endpoint).map_err(|e| e.to_string())
}

/// Return only the public player URL; the import token never enters an iframe URL.
#[tauri::command]
pub fn get_youtube_player_url(video_id: String) -> Result<String, String> {
    if !crate::youtube_player::valid_video_id(&video_id) {
        return Err(tr!("无效的 YouTube 视频 ID", "Invalid YouTube video ID"));
    }
    let endpoint = ENDPOINT.get().ok_or_else(|| tr!("本地播放服务未启动", "Local playback service isn't running"))?;
    Ok(format!("http://127.0.0.1:{}/youtube/{video_id}", endpoint.port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn generated_token_is_64_char_lowercase_hex() {
        let token = generate_token().expect("生成 token");
        assert_eq!(token.len(), 64);
        assert!(is_valid_token(&token));
        // 两次生成不应相同（随机源真的在工作）
        assert_ne!(token, generate_token().unwrap());
    }

    #[test]
    fn malformed_token_is_rejected() {
        assert!(!is_valid_token(""));
        assert!(!is_valid_token("abc"));
        assert!(!is_valid_token(&"z".repeat(64)));
        assert!(is_valid_token(&"a".repeat(64)));
    }

    #[test]
    fn to_hex_pads_each_byte() {
        assert_eq!(to_hex(&[0x00, 0x0f, 0xff]), "000fff");
    }

    #[test]
    fn payload_without_url_or_html_is_rejected() {
        assert!(parse_payload(r#"{"url":"https://a.com","html":"<p>x</p>"}"#).is_ok());
        assert!(parse_payload(r#"{"url":"","html":"<p>x</p>"}"#).is_err());
        assert!(parse_payload(r#"{"url":"https://a.com","html":"  "}"#).is_err());
        assert!(parse_payload(r#"{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","html":"  "}"#).is_ok());
        assert!(parse_payload(r#"{"url":"https://youtu.be/dQw4w9WgXcQ","html":""}"#).is_ok());
        assert!(parse_payload(r#"{"url":"https://youtube.com/shorts/dQw4w9WgXcQ","html":""}"#).is_ok());
        assert!(parse_payload(r#"{"html":"<p>x</p>"}"#).is_err());
        assert!(parse_payload("not json").is_err());
    }

    #[test]
    fn youtube_url_validation_rejects_lookalikes_and_bad_ids() {
        assert!(is_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
        assert!(is_youtube_url("https://youtu.be/dQw4w9WgXcQ?t=1"));
        assert!(is_youtube_url("https://youtube.com/shorts/dQw4w9WgXcQ"));
        assert!(is_youtube_url("HTTPS://www.youtube.com/watch?si=x&v=dQw4w9WgXcQ"));
        assert!(!is_youtube_url("https://youtube.example/watch?v=dQw4w9WgXcQ"));
        assert!(!is_youtube_url("https://www.youtube.com/watch?v=too-short"));
        assert!(!is_youtube_url("https://www.youtube.com/watch"));
        assert!(!is_youtube_url("ftp://www.youtube.com/watch?v=dQw4w9WgXcQ"));
    }

    #[test]
    fn payload_optional_fields_use_camel_case() {
        let p = parse_payload(
            r#"{"url":"https://a.com","title":"标题","html":"<p>x</p>","siteName":"少数派","capturedAt":123}"#,
        )
        .unwrap();
        assert_eq!(p.site_name.as_deref(), Some("少数派"));
        assert_eq!(p.captured_at, Some(123));
    }

    #[test]
    fn bind_server_falls_through_to_next_candidate() {
        // 先占住一个临时端口，再把它排在候选表首位
        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy_port = occupied.local_addr().unwrap().port();
        let free_port = {
            let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            l.local_addr().unwrap().port()
        };

        let (server, port) = bind_server(&[busy_port, free_port]).expect("应绑上第二个候选");
        assert_eq!(port, free_port);
        drop(server);

        // 唯一候选被占用 → 放弃（不 panic，由调用方打日志）
        assert!(bind_server(&[busy_port]).is_none());
    }
}
