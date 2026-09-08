//! Serve a fixed player document from HTTP so WKWebView supplies a Referer to YouTube.
//! No imported HTML, credentials or app IPC is exposed to this document.

use tiny_http::{Header, Request, Response};

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn player_html(id: &str) -> Option<String> {
    if !valid_video_id(id) {
        return None;
    }
    Some(format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="strict-origin-when-cross-origin"><meta name="viewport" content="width=device-width,initial-scale=1"><title>YouTube</title><style>html,body,iframe{{margin:0;width:100%;height:100%;border:0;overflow:hidden;background:#000}}</style></head><body><iframe title="YouTube 视频" src="https://www.youtube.com/embed/{id}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></body></html>"#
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

#[cfg(test)]
mod tests {
    use super::*;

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
