//! mcp_endpoint.rs — MCP 工具调用端点（MCP 接入批次 1）
//!
//! 外部那只 .mcpb 薄桥（Claude 桌面版的 MCP stdio 服务器）把工具调用翻译成一次
//! `POST /mcp/call`，本模块负责把它变成一次前端执行并把结果原样带回去：
//!   收请求 → 登记 (id → 回执通道) → emit `mcp-tool-call` → 阻塞等前端回执 → 写回 HTTP。
//!
//! 云端中转（relay_client）转来的调用走同一套「登记 → emit → 等回执」：dispatch_to_frontend 两边共用。
//!
//! 鉴权、体积上限、响应头全部复用 extension_server 那一套（同一个 token、同一组 CORS 头），
//! 这里只加「等回执」这一件新事。
//!
//! 并发：extension_server::serve() 是单线程逐请求的 accept 循环，在循环里一等就是 120 秒
//! 会把插件导入一起卡死，所以每次 /mcp/call 都整件事（含读 body）挪进独立线程。

use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tiny_http::Request;

use crate::extension_server::{provided_token, respond, MAX_BODY_BYTES};

// 超时两档，整条链路都得落在 Claude 对一次工具调用的上限（Claude 上限 240s）之内：
// 执行方（这里）120 / 225 秒；等待方各多 5 秒——.mcpb 薄桥与 packages/mcp 125 / 230 秒，
// 云端中转（relay/src/mcp.ts）230 秒。超时只是「这一次不等了」，前端那边照样把活干完。

/// 短档：其余工具等前端回执的上限。最慢的是跨书语义检索（向量 + 精排），几十秒是常态。
const CALL_TIMEOUT: Duration = Duration::from_secs(120);

/// 长档：manage_topics（move 接了导入：抓取 + 解析）。导入链路自己每条只等 8 秒、超出转后台，
/// 正常远用不满；条目很多时才可能撞上，那时导入在 app 里继续跑完，见 timeout_message。
const IMPORT_TIMEOUT: Duration = Duration::from_secs(225);

/// 前端执行完一件工具后回传的结局（ok=false 时 error 是给模型看的一句话）
pub struct ToolReply {
    pub ok: bool,
    pub result: Option<Value>,
    pub error: Option<String>,
}

/// 在等回执的请求：id → 回执通道。超时的那条由等待方自己摘掉，回执迟到时静默丢弃。
static PENDING: OnceLock<Mutex<HashMap<u64, Sender<ToolReply>>>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn pending() -> &'static Mutex<HashMap<u64, Sender<ToolReply>>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

// ── 纯逻辑（可单测）────────────────────────────────────────────────────────

/// 登记一次等待，返回 (请求 id, 回执通道)
fn register_pending() -> (u64, Receiver<ToolReply>) {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel();
    pending().lock().unwrap().insert(id, tx);
    (id, rx)
}

/// 摘掉一条等待（超时清理 / emit 失败回滚）
fn take_pending(id: u64) -> Option<Sender<ToolReply>> {
    pending().lock().unwrap().remove(&id)
}

/// 把回执送回等待方。找不到 id（已超时清理）返回 false，由调用方打日志后忽略。
fn resolve_pending(id: u64, reply: ToolReply) -> bool {
    match take_pending(id) {
        Some(tx) => tx.send(reply).is_ok(),
        None => false,
    }
}

/// 这件工具最多等多久。按工具名分档而不是全局拉长：导入真的要跑几分钟，而一次卡住的
/// 只读调用不该跟着占住一条线程十分钟——超时的意义正是「这一次别再等了」。
/// 走长档的只有 manage_topics：它的 move 动作接了原 import_article 的抓取解析职责。
pub(crate) fn call_timeout(tool: &str) -> Duration {
    match tool {
        "manage_topics" => IMPORT_TIMEOUT,
        _ => CALL_TIMEOUT,
    }
}

/// 等前端回执超时后给 Claude 的那句话（作 isError 文本）。manage_topics 超时多半是导入条目多，
/// 前端不会因为这边不等了就停手，所以要说清「还在后台跑」，免得模型以为失败了再导一遍。
pub(crate) fn timeout_message(tool: &str, timeout: Duration, en: bool) -> String {
    let secs = timeout.as_secs();
    match (tool, en) {
        ("manage_topics", true) => {
            "Import is still running in the background; check the topic page later.".to_string()
        }
        ("manage_topics", false) => "导入仍在后台进行，稍后在主题页查看结果。".to_string(), // i18n-exception: 返回给 MCP 客户端的结果
        (_, true) => format!("Tool \"{tool}\" timed out waiting for Reading to reply (over {secs} seconds)."),
        (_, false) => format!("工具「{tool}」等待深读应答超时（超过 {secs} 秒）。"), // i18n-exception: 返回给 MCP 客户端的结果
    }
}

/// 解析请求体：tool 必须是非空字符串，args 缺省即空对象。报错是给 Claude 看的，跟界面语言走。
fn parse_call(body: &str) -> Result<(String, Value), String> {
    let parsed: Value =
        serde_json::from_str(body).map_err(|e| tr!("JSON 不合法: {e}", "Invalid JSON: {e}"))?;
    let tool = parsed
        .get("tool")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    if tool.is_empty() {
        return Err(tr!("缺少 tool", "Missing tool"));
    }
    let args = match parsed.get("args") {
        None | Some(Value::Null) => json!({}),
        Some(value) => value.clone(),
    };
    if !args.is_object() {
        return Err(tr!("args 必须是 JSON 对象", "args must be a JSON object"));
    }
    Ok((tool, args))
}

/// 回执 → HTTP body。ok 与 error 两条路的形状对外固定，薄桥只认这两种。
fn reply_body(reply: &ToolReply) -> String {
    let value = if reply.ok {
        json!({ "ok": true, "result": reply.result.clone().unwrap_or(Value::Null) })
    } else {
        json!({
            "ok": false,
            "error": reply.error.clone().unwrap_or_else(|| tr!("工具执行失败", "Tool execution failed")),
        })
    };
    value.to_string()
}

fn error_body(message: &str) -> String {
    json!({ "ok": false, "error": message }).to_string()
}

/// 当前界面语言的应答：.mcpb 薄桥列工具时据此选中文或英文版工具说明（"zh" / "en"）
fn lang_body() -> String {
    let lang = if crate::ui_lang::is_en() { "en" } else { "zh" };
    json!({ "ok": true, "ui_language": lang }).to_string()
}

// ── 请求处理 ───────────────────────────────────────────────────────────────

/// emit 给前端的一次调用。method 是 MCP 方法名：本地端口只有 "tools/call"，
/// 云端中转（relay_client）还会带 "tools/list"（此时 tool 为空串、args 为空对象）。
#[derive(Serialize, Clone)]
struct ToolCallEvent {
    id: u64,
    method: String,
    tool: String,
    args: Value,
}

/// 交给前端执行没拿到回执的两种情形
#[derive(Debug)]
pub(crate) enum DispatchError {
    /// 事件没发出去（窗口不在等）
    Emit(String),
    /// 前端在时限内没回执
    Timeout,
}

/// 登记 pending → emit `mcp-tool-call` → 阻塞等前端回执。本地端口（run_call）与云端中转
/// （relay_client）共用这一套；阻塞调用，异步侧要放进 spawn_blocking。
pub(crate) fn dispatch_to_frontend(
    app: &AppHandle,
    method: &str,
    tool: &str,
    args: Value,
    timeout: Duration,
) -> Result<ToolReply, DispatchError> {
    let (id, rx) = register_pending();
    if let Err(e) = app.emit(
        "mcp-tool-call",
        ToolCallEvent {
            id,
            method: method.to_string(),
            tool: tool.to_string(),
            args,
        },
    ) {
        take_pending(id);
        return Err(DispatchError::Emit(e.to_string()));
    }
    match rx.recv_timeout(timeout) {
        Ok(reply) => Ok(reply),
        Err(_) => {
            // 迟到的回执没有去处，先摘掉登记再返回——不摘就会一直占着 map
            take_pending(id);
            Err(DispatchError::Timeout)
        }
    }
}

/// `GET /mcp/lang`：只读，回当前界面语言。与 /mcp/call 同一个 token；不碰前端、立刻应答，
/// 留在 accept 循环里处理即可。问不到（app 没开 / 旧版 app 404）时薄桥按中文。
pub fn handle_lang(request: Request, token: &str) {
    if provided_token(&request) != token {
        respond(request, 401, r#"{"ok":false,"error":"BAD_TOKEN"}"#);
        return;
    }
    respond(request, 200, &lang_body());
}

/// serve() 的路由入口：不在 accept 循环里做任何事，直接把请求交给一条独立线程。
pub fn handle_call(request: Request, app: &AppHandle, token: &str) {
    let app = app.clone();
    let token = token.to_string();
    std::thread::spawn(move || run_call(request, &app, &token));
}

fn run_call(mut request: Request, app: &AppHandle, token: &str) {
    if provided_token(&request) != token {
        respond(request, 401, r#"{"ok":false,"error":"BAD_TOKEN"}"#);
        return;
    }
    if request.body_length().unwrap_or(0) > MAX_BODY_BYTES {
        respond(request, 413, r#"{"ok":false,"error":"TOO_LARGE"}"#);
        return;
    }

    let mut body = String::new();
    // 多读 1 字节的理由同 handle_import：Content-Length 缺失时靠这里兜住超限
    if let Err(e) = request
        .as_reader()
        .take(MAX_BODY_BYTES as u64 + 1)
        .read_to_string(&mut body)
    {
        eprintln!("[mcp] failed to read body: {e}");
        respond(request, 400, r#"{"ok":false,"error":"BAD_BODY"}"#);
        return;
    }
    if body.len() > MAX_BODY_BYTES {
        respond(request, 413, r#"{"ok":false,"error":"TOO_LARGE"}"#);
        return;
    }

    let (tool, args) = match parse_call(&body) {
        Ok(x) => x,
        Err(e) => {
            eprintln!("[mcp] invalid request: {e}");
            respond(request, 400, &error_body(&e));
            return;
        }
    };

    let timeout = call_timeout(&tool);
    match dispatch_to_frontend(app, "tools/call", &tool, args, timeout) {
        Ok(reply) => respond(request, 200, &reply_body(&reply)),
        Err(DispatchError::Emit(e)) => {
            eprintln!("[mcp] failed to emit event: {e}");
            respond(request, 500, r#"{"ok":false,"error":"EMIT_FAILED"}"#);
        }
        Err(DispatchError::Timeout) => {
            eprintln!("[mcp] tool \"{tool}\" timed out waiting for frontend reply");
            respond(request, 200, &error_body(&timeout_message(&tool, timeout, crate::ui_lang::is_en())));
        }
    }
}

/// 前端执行完一件工具后回传结局。找不到 id（多半已超时清理）只打日志，不报错给前端——
/// 那时 HTTP 那一侧早已应答完毕，前端再做什么都改变不了结果。
#[tauri::command]
pub fn mcp_tool_result(id: u64, ok: bool, result: Option<Value>, error: Option<String>) {
    if !resolve_pending(id, ToolReply { ok, result, error }) {
        eprintln!("[mcp] reply has no receiver (request timed out or already answered): id={id}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_call_requires_tool_and_object_args() {
        let (tool, args) = parse_call(r#"{"tool":"list_books","args":{"query":"活着"}}"#).unwrap();
        assert_eq!(tool, "list_books");
        assert_eq!(args["query"], json!("活着"));

        // args 缺省 / null 都按空对象处理
        assert_eq!(parse_call(r#"{"tool":"list_books"}"#).unwrap().1, json!({}));
        assert_eq!(
            parse_call(r#"{"tool":"list_books","args":null}"#).unwrap().1,
            json!({}),
        );

        assert!(parse_call(r#"{"args":{}}"#).is_err());
        assert!(parse_call(r#"{"tool":"  "}"#).is_err());
        assert!(parse_call(r#"{"tool":"x","args":[1]}"#).is_err());
        assert!(parse_call("not json").is_err());
    }

    #[test]
    fn reply_body_has_two_fixed_shapes() {
        let ok = ToolReply { ok: true, result: Some(json!({ "books": [] })), error: None };
        assert_eq!(reply_body(&ok), r#"{"ok":true,"result":{"books":[]}}"#);

        let failed = ToolReply { ok: false, result: None, error: Some("没有这本书".into()) };
        assert_eq!(reply_body(&failed), r#"{"error":"没有这本书","ok":false}"#);

        // ok=true 但没给结果 → result 为 null，不塌成缺字段
        let empty = ToolReply { ok: true, result: None, error: None };
        assert_eq!(reply_body(&empty), r#"{"ok":true,"result":null}"#);
    }

    #[test]
    fn pending_round_trip_delivers_reply() {
        let (id, rx) = register_pending();
        assert!(resolve_pending(id, ToolReply { ok: true, result: Some(json!(1)), error: None }));
        let reply = rx.recv_timeout(Duration::from_secs(1)).expect("应收到回执");
        assert!(reply.ok);
        assert_eq!(reply.result, Some(json!(1)));
        // 同一个 id 只兑付一次：回执迟到（或重复回传）时找不到通道
        assert!(!resolve_pending(id, ToolReply { ok: true, result: None, error: None }));
    }

    #[test]
    fn timeout_cleanup_makes_late_reply_a_noop() {
        let (id, rx) = register_pending();
        // 模拟超时路径：等待方摘掉登记后，前端再回传也不会有人接
        assert!(take_pending(id).is_some());
        assert!(!resolve_pending(id, ToolReply { ok: true, result: None, error: None }));
        assert!(rx.recv_timeout(Duration::from_millis(10)).is_err());
    }

    #[test]
    fn timeout_is_per_tool() {
        // 只读工具维持 120 秒；带导入的 manage_topics 放宽到 300 秒，其余走默认档
        assert_eq!(call_timeout("browse_topics"), CALL_TIMEOUT);
        assert_eq!(call_timeout("edit_page"), CALL_TIMEOUT);
        assert_eq!(call_timeout("未知工具"), CALL_TIMEOUT);
        assert_eq!(call_timeout("manage_topics"), Duration::from_secs(225));
    }

    #[test]
    fn timeouts_stay_under_claude_limit() {
        // Claude 对一次工具调用的上限是 240 秒，中转还要在 230 秒内把超时说回去
        assert!(CALL_TIMEOUT.as_secs() < IMPORT_TIMEOUT.as_secs());
        assert!(IMPORT_TIMEOUT.as_secs() + 5 <= 230);
    }

    #[test]
    fn import_timeout_says_still_running() {
        assert_eq!(timeout_message("manage_topics", IMPORT_TIMEOUT, false), "导入仍在后台进行，稍后在主题页查看结果。");
        assert!(timeout_message("manage_topics", IMPORT_TIMEOUT, true).starts_with("Import is still running"));
        assert!(timeout_message("edit_page", CALL_TIMEOUT, true).contains("over 120 seconds"));
        assert!(timeout_message("edit_page", CALL_TIMEOUT, false).contains("超过 120 秒"));
    }

    #[test]
    fn errors_follow_ui_language() {
        use crate::ui_lang::tests::OVERRIDE;

        OVERRIDE.with(|o| o.set(Some(true)));
        assert_eq!(parse_call(r#"{"args":{}}"#).unwrap_err(), "Missing tool");
        assert_eq!(parse_call(r#"{"tool":"x","args":[1]}"#).unwrap_err(), "args must be a JSON object");
        assert!(parse_call("not json").unwrap_err().starts_with("Invalid JSON: "));
        let failed = ToolReply { ok: false, result: None, error: None };
        assert_eq!(reply_body(&failed), r#"{"error":"Tool execution failed","ok":false}"#);

        OVERRIDE.with(|o| o.set(Some(false)));
        assert_eq!(parse_call(r#"{"args":{}}"#).unwrap_err(), "缺少 tool");
        assert_eq!(parse_call(r#"{"tool":"x","args":[1]}"#).unwrap_err(), "args 必须是 JSON 对象");
        assert!(parse_call("not json").unwrap_err().starts_with("JSON 不合法: "));
        assert_eq!(reply_body(&failed), r#"{"error":"工具执行失败","ok":false}"#);

        OVERRIDE.with(|o| o.set(None));
    }

    #[test]
    fn lang_body_reports_ui_language() {
        use crate::ui_lang::tests::OVERRIDE;

        OVERRIDE.with(|o| o.set(Some(true)));
        assert_eq!(lang_body(), r#"{"ok":true,"ui_language":"en"}"#);
        OVERRIDE.with(|o| o.set(Some(false)));
        assert_eq!(lang_body(), r#"{"ok":true,"ui_language":"zh"}"#);
        OVERRIDE.with(|o| o.set(None));
    }

    #[test]
    fn unknown_id_is_ignored() {
        assert!(!resolve_pending(u64::MAX, ToolReply { ok: false, result: None, error: None }));
    }
}
