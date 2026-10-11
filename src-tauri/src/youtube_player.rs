//! Serve a fixed player document from HTTP so WKWebView supplies a Referer to YouTube.
//! No imported HTML, credentials or app IPC is exposed to this document.
//!
//! 另外提供「能不能嵌」的探测：上传者禁止外站播放的视频，oembed 会回 401，
//! 前端据此换成提示卡而不是让用户看 YouTube 的黑屏。

use tiny_http::{Header, Request, Response};

/// oembed 探测超时：只是一次小请求，慢过 5s 当未知放行。
const EMBED_CHECK_TIMEOUT_SECS: u64 = 5;

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn player_html(id: &str) -> Option<String> {
    if !valid_video_id(id) {
        return None;
    }
    let frame_title = if crate::ui_lang::is_en() { "YouTube video" } else { "YouTube 视频" };
    Some(format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin"><meta name="viewport" content="width=device-width,initial-scale=1"><title>YouTube</title><style>html,body,iframe{{margin:0;width:100%;height:100%;border:0;overflow:hidden;background:#000}}</style></head><body><iframe title="{frame_title}" src="https://www.youtube.com/embed/{id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></body></html>"#
    ))
}

pub fn respond(request: Request, id: &str) {
    let Some(html) = player_html(id) else {
        let _ = request.respond(Response::from_string("Invalid video id").with_status_code(400));
        return;
    };
    let mut response = Response::from_string(html);
    for (name, value) in [
        ("Content-Type", "text/html; charset=utf-8"),
        ("Referrer-Policy", "strict-origin-when-cross-origin"),
        ("X-Content-Type-Options", "nosniff"),
        ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-src https://www.youtube.com"),
    ] {
        response.add_header(Header::from_bytes(name, value).expect("static header"));
    }
    let _ = request.respond(response);
}

/// oembed 的状态码口径：401 是上传者禁止外站播放，200 是允许，其余（404、5xx、限流…）
/// 一律算未知，不拦。
fn embeddable_from_status(status: u16) -> Option<bool> {
    match status {
        401 => Some(false),
        200 => Some(true),
        _ => None,
    }
}

/// 探测这条视频能不能嵌在外站播放；未知（其他状态码、网络失败）返回 Err，前端按「不拦」处理。
#[tauri::command]
pub async fn check_youtube_embeddable(video_id: String) -> Result<bool, String> {
    if !valid_video_id(&video_id) {
        return Err(tr!("不合法的视频 id: {video_id}", "Invalid video ID: {video_id}"));
    }
    let url = format!(
        "https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={video_id}&format=json"
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(EMBED_CHECK_TIMEOUT_SECS))
        .build()
        .map_err(|e| tr!("建请求失败: {e}", "Failed to build request: {e}"))?;
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| tr!("探测嵌入权限失败: {e}", "Failed to check embed permission: {e}"))?;
    let status = response.status().as_u16();
    embeddable_from_status(status).ok_or_else(|| tr!("探测嵌入权限返回 {status}", "Embed permission check returned {status}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_only_401_and_200_to_a_verdict() {
        assert_eq!(embeddable_from_status(401), Some(false));
        assert_eq!(embeddable_from_status(200), Some(true));
        for status in [204, 301, 400, 403, 404, 429, 500, 503] {
            assert_eq!(embeddable_from_status(status), None);
        }
    }

    #[test]
    fn embeds_only_valid_ids_in_a_fixed_document() {
        let html = player_html("M7lc1UVf-VE").unwrap();
        assert!(html.contains("https://www.youtube.com/embed/M7lc1UVf-VE"));
        assert!(html.contains("strict-origin-when-cross-origin"));
        for id in ["", "short", "M7lc1UVf-VE/", "\"><script>", "éééééa"] {
            assert!(player_html(id).is_none());
        }
    }
}
