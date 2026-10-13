//! article_images.rs — 文章图片本地化的下载端（插件导入批次 3）
//!
//! 只做「把一张外链图片抓到本地」这一件事：HTML 解析、src 改写、写库全在前端
//! （src/services/articleImageService.ts），这边不碰数据库。
//!
//! 走 Rust 而不是前端 fetch 的唯一原因：防盗链图床（微信 mmbiz 等）要按 Referer
//! 放行，而浏览器不允许 JS 自定义 Referer 头。
//!
//! 落盘位置 `<app_data_dir>/article_images/<dest_dir>/<文件名>`，dest_dir 一般是
//! book_id。文件名由前端按 URL 算 hash 传入，已存在则直接返回旧路径（幂等，补跑
//! 不会重下）。

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// 图片下载超时：图床偶有慢响应，给到 15s，超时按失败降级（保留外链）。
const DOWNLOAD_TIMEOUT_SECS: u64 = 15;

/// 单张图片上限 20MB，超了当异常内容拒收，避免把库目录撑爆。
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

/// 图床普遍按 UA 做基本风控，用常见桌面 UA 而不是 reqwest 默认值。
const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 \
                          (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/// 本地化图片的根目录名（asset 协议 scope 也按这个目录收窄，见 tauri.conf.json）
const ROOT_DIR: &str = "article_images";

// ── 纯逻辑（可单测）────────────────────────────────────────────────────────

/// 只允许 http(s)：data:/blob:/file: 之类不该走下载，直接拒。
fn is_http_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// 路径分段消毒：只留字母数字与 `-_.`，其余一律换成 `_`，顺带掐掉 `..` 穿越。
/// 前端传的是 book_id 与 hash 文件名，正常情况下本就是安全字符，这里是防御性收口。
fn sanitize_component(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches('.').to_string();
    if cleaned.is_empty() {
        "unnamed".to_string()
    } else {
        cleaned
    }
}

/// 白名单扩展名（不带点）。图床返回的类型五花八门，只认这几种常见图片格式。
fn normalize_ext(ext: &str) -> Option<&'static str> {
    match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("jpg"),
        "png" => Some("png"),
        "gif" => Some("gif"),
        "webp" => Some("webp"),
        "avif" => Some("avif"),
        "bmp" => Some("bmp"),
        "svg" => Some("svg"),
        _ => None,
    }
}

/// 从响应 Content-Type 猜扩展名（`image/jpeg; charset=x` → `jpg`）。
fn ext_from_content_type(content_type: &str) -> Option<&'static str> {
    let main = content_type.split(';').next()?.trim().to_ascii_lowercase();
    let sub = main.strip_prefix("image/")?;
    normalize_ext(if sub == "svg+xml" { "svg" } else { sub })
}

/// 定扩展名：前端文件名自带的优先（URL 路径里能看出格式时），否则看 Content-Type，
/// 都认不出就 `img`——浏览器对 `<img>` 会嗅探真实内容，兜底不影响显示。
fn pick_extension(file_name: &str, content_type: &str) -> String {
    file_name
        .rsplit_once('.')
        .and_then(|(_, ext)| normalize_ext(ext))
        .or_else(|| ext_from_content_type(content_type))
        .unwrap_or("img")
        .to_string()
}

/// 文件名去掉扩展名的部分（前端传的 hash）
fn file_stem(file_name: &str) -> &str {
    match file_name.rsplit_once('.') {
        Some((stem, ext)) if normalize_ext(ext).is_some() && !stem.is_empty() => stem,
        _ => file_name,
    }
}

/// 幂等判据：目录里已有同 stem 的文件（扩展名可能是下载时才定的）就复用，不重下。
fn find_existing(dir: &Path, stem: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let matched = path
            .file_stem()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s == stem);
        let non_empty = std::fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false);
        if matched && non_empty {
            return Some(path);
        }
    }
    None
}

// ── 命令 ───────────────────────────────────────────────────────────────────

/// 下载一张正文图片到本地，返回绝对路径（前端拿去 convertFileSrc 后改写 src）。
/// 任何失败都返回 Err，由前端按「保留原外链」降级，不影响其余图片。
#[tauri::command]
pub async fn download_article_image(
    app: AppHandle,
    url: String,
    referer: String,
    dest_dir: String,
    file_name: String,
) -> Result<String, String> {
    if !is_http_url(&url) {
        return Err(tr!("不支持的图片地址: {url}", "Unsupported image URL: {url}"));
    }

    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| tr!("取数据目录失败: {e}", "Failed to get data directory: {e}"))?
        .join(ROOT_DIR)
        .join(sanitize_component(&dest_dir));
    std::fs::create_dir_all(&dir).map_err(|e| tr!("建图片目录失败: {e}", "Failed to create image directory: {e}"))?;

    let safe_name = sanitize_component(&file_name);
    let stem = file_stem(&safe_name).to_string();
    if let Some(existing) = find_existing(&dir, &stem) {
        return Ok(existing.to_string_lossy().to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(DOWNLOAD_TIMEOUT_SECS))
        .build()
        .map_err(|e| tr!("构造 HTTP 客户端失败: {e}", "Failed to build HTTP client: {e}"))?;

    let mut request = client.get(&url);
    // 防盗链图床按 Referer 放行，referer 为空时不带该头（等价于直接访问）
    if !referer.trim().is_empty() {
        request = request.header("Referer", referer.trim());
    }
    let resp = request
        .send()
        .await
        .map_err(|e| tr!("下载图片失败: {e}", "Failed to download image: {e}"))?;
    if !resp.status().is_success() {
        return Err(tr!("下载图片失败：HTTP {}", "Failed to download image: HTTP {}", resp.status().as_u16()));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| tr!("读取图片流失败: {e}", "Failed to read image stream: {e}"))?;
    if bytes.is_empty() {
        return Err(tr!("图片内容为空", "Image is empty"));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(tr!("图片过大: {} 字节", "Image too large: {} bytes", bytes.len()));
    }

    let out = dir.join(format!("{stem}.{}", pick_extension(&safe_name, &content_type)));
    std::fs::write(&out, &bytes).map_err(|e| tr!("写入图片失败: {e}", "Failed to write image: {e}"))?;
    Ok(out.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_http_urls_are_accepted() {
        assert!(is_http_url("https://a.com/x.png"));
        assert!(is_http_url("http://a.com/x.png"));
        assert!(!is_http_url("data:image/png;base64,AAAA"));
        assert!(!is_http_url("asset://localhost/x.png"));
        assert!(!is_http_url("file:///tmp/x.png"));
        assert!(!is_http_url(""));
    }

    #[test]
    fn path_components_are_sanitized() {
        assert_eq!(sanitize_component("book-1_a.png"), "book-1_a.png");
        // 分隔符被抹掉 → 穿越不成立（剩下的点号只是普通字符）
        assert_eq!(sanitize_component("../../etc/passwd"), "_.._etc_passwd");
        assert_eq!(sanitize_component(".."), "unnamed");
        assert_eq!(sanitize_component(""), "unnamed");
    }

    #[test]
    fn extension_prefers_file_name_then_content_type() {
        assert_eq!(pick_extension("abc.png", "image/jpeg"), "png");
        assert_eq!(pick_extension("abc.JPEG", ""), "jpg");
        // 微信图床这类 URL 看不出格式，靠 Content-Type
        assert_eq!(pick_extension("abc", "image/webp; charset=utf-8"), "webp");
        assert_eq!(pick_extension("abc", "image/svg+xml"), "svg");
        // 都认不出 → 兜底 img
        assert_eq!(pick_extension("abc", "application/octet-stream"), "img");
    }

    #[test]
    fn file_stem_drops_only_known_extensions() {
        assert_eq!(file_stem("abc.png"), "abc");
        assert_eq!(file_stem("abc"), "abc");
        assert_eq!(file_stem("abc.unknown"), "abc.unknown");
    }

    #[test]
    fn existing_file_is_reused_regardless_of_extension() {
        let dir = std::env::temp_dir().join(format!("article_images_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let stem = "deadbeef";

        assert!(find_existing(&dir, stem).is_none());

        // 下载时才定下的扩展名与前端传的不同，也应命中
        let existing = dir.join(format!("{stem}.webp"));
        std::fs::write(&existing, b"fake-image").unwrap();
        assert_eq!(find_existing(&dir, stem), Some(existing));

        // 空文件当没下成，不复用
        let empty_stem = "cafe";
        std::fs::write(dir.join(format!("{empty_stem}.png")), b"").unwrap();
        assert!(find_existing(&dir, empty_stem).is_none());

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
