//! canvas_media.rs — 写作卡片内嵌媒体块的落盘端（写作卡片内嵌媒体块 · 批 1）
//!
//! 只做「把用户选中的本地文件拷进 app 数据目录」这一件事：登记表读写、去重决策、
//! 垃圾回收全在前端（src/services/canvas/cardMedia.ts），这边不碰数据库。
//!
//! 走 Rust 而不是前端 plugin-fs 的原因：500MB 的视频不能整个读进 JS 内存再写出去，
//! 而「算内容哈希 + 限长 + 拷贝」在这里是一次流式遍历就能一起做完的事。
//!
//! 落盘位置 `<app_data_dir>/canvas_media/blocks/<media_id>.<ext>`，media_id 由前端生成
//! （crypto.randomUUID）。哈希命中前端传来的 known_hashes（该卡已有的文件）就直接返回，
//! 一个字节都不拷——同一张卡里插两次同一个文件只存一份。

use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Manager};

/// 媒体根目录名（asset 协议 scope 也按这个目录收窄，见 tauri.conf.json）。
/// 独立媒体卡片走同一个根，本模块只管 `blocks/` 子目录，两边互不干扰。
const ROOT_DIR: &str = "canvas_media";
const BLOCKS_DIR: &str = "blocks";

/// 单文件上限 500MB（用户已拍板）。超了直接拒收，不拷一半再回滚。
const MAX_MEDIA_BYTES: u64 = 500 * 1024 * 1024;

/// 流式哈希/拷贝的缓冲区：8MB。大视频按这个块走一遍就够，内存占用恒定。
const BUF_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportInput {
    src_path: String,
    media_id: String,
    known_hashes: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutput {
    hash: String,
    size: u64,
    ext: String,
    /// 该卡里已有同内容的文件 → 没落盘，前端复用旧行的 mediaId
    duplicate: bool,
}

// ── 纯逻辑（可单测）────────────────────────────────────────────────────────

/// 白名单扩展名（不带点，小写）。三类各自成组，前端 kindOfExt 与此保持同一份口径。
fn normalize_ext(raw: &str) -> Option<String> {
    let ext = raw.trim_start_matches('.').to_ascii_lowercase();
    const ALLOWED: &[&str] = &[
        // 图片
        "jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg",
        // 音频
        "mp3", "m4a", "wav", "ogg", "flac", "aac",
        // 视频
        "mp4", "mov", "webm", "m4v",
    ];
    if ALLOWED.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

/// media_id 只允许 `[0-9a-f-]`（UUID 的字符集）：文件名直接由它拼出来，
/// 放行任何分隔符或点号都等于把落盘路径交给调用方。
fn is_safe_media_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| (c.is_ascii_digit() || ('a'..='f').contains(&c)) || c == '-')
}

/// 从源路径取扩展名并过白名单。
fn ext_of_path(src: &Path) -> Option<String> {
    normalize_ext(src.extension().and_then(|e| e.to_str()).unwrap_or(""))
}

/// 流式算 sha1（hex）。8MB 一块，读多大的文件内存都不涨。
fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("打开文件失败: {e}"))?;
    let mut hasher = Sha1::new();
    let mut buf = vec![0u8; BUF_BYTES];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<String>())
}

/// 导入的本体，根目录与体积上限由调用方注入（生产给 app_data_dir + 500MB，测试给 temp dir + 小值）。
fn import_into(root: &Path, input: &ImportInput, max_bytes: u64) -> Result<ImportOutput, String> {
    if !is_safe_media_id(&input.media_id) {
        return Err("媒体 id 非法".to_string());
    }

    let src = PathBuf::from(&input.src_path);
    let meta = std::fs::metadata(&src).map_err(|e| format!("无法读取文件元信息: {e}"))?;
    if !meta.is_file() {
        return Err("路径不是常规文件".to_string());
    }
    let ext = ext_of_path(&src).ok_or_else(|| "不支持的文件类型".to_string())?;
    let size = meta.len();
    if size > max_bytes {
        return Err("文件超过 500 MB 上限".to_string());
    }

    let hash = hash_file(&src)?;
    if input.known_hashes.iter().any(|h| h == &hash) {
        return Ok(ImportOutput { hash, size, ext, duplicate: true });
    }

    let dir = root.join(ROOT_DIR).join(BLOCKS_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建媒体目录失败: {e}"))?;
    let dest = dir.join(format!("{}.{}", input.media_id, ext));
    if let Err(e) = std::fs::copy(&src, &dest) {
        // 拷到一半失败（磁盘满等）会留下半截文件，登记表里又不会有它 → 现在就清掉
        let _ = std::fs::remove_file(&dest);
        return Err(format!("写入媒体文件失败: {e}"));
    }
    Ok(ImportOutput { hash, size, ext, duplicate: false })
}

/// 删文件的本体，根目录同上由调用方注入。文件不存在视为成功（GC 可重入）。
fn remove_into(root: &Path, media_id: &str, ext: &str) -> Result<(), String> {
    if !is_safe_media_id(media_id) {
        return Err("媒体 id 非法".to_string());
    }
    let ext = normalize_ext(ext).ok_or_else(|| "不支持的文件类型".to_string())?;
    let path = root.join(ROOT_DIR).join(BLOCKS_DIR).join(format!("{media_id}.{ext}"));
    match std::fs::remove_file(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除媒体文件失败: {e}")),
    }
}

fn data_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("取数据目录失败: {e}"))
}

// ── 命令 ───────────────────────────────────────────────────────────────────

/// 把一个本地文件导入卡片媒体目录。返回内容哈希与实际扩展名，前端据此写登记表。
#[tauri::command]
pub async fn import_card_media(app: AppHandle, input: ImportInput) -> Result<ImportOutput, String> {
    let root = data_root(&app)?;
    import_into(&root, &input, MAX_MEDIA_BYTES)
}

/// 删掉一个已落盘的媒体文件（登记行删除后的收尾 / INSERT 失败的回滚）。
#[tauri::command]
pub async fn remove_card_media_file(
    app: AppHandle,
    media_id: String,
    ext: String,
) -> Result<(), String> {
    let root = data_root(&app)?;
    remove_into(&root, &media_id, &ext)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    /// 每个用例一个独立 temp 根目录（进程 id + 序号，避免并行用例互踩）
    fn temp_root() -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("canvas_media_test_{}_{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_src(root: &Path, name: &str, bytes: &[u8]) -> String {
        let path = root.join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().to_string()
    }

    fn input(src: &str, id: &str, known: &[&str]) -> ImportInput {
        ImportInput {
            src_path: src.to_string(),
            media_id: id.to_string(),
            known_hashes: known.iter().map(|s| s.to_string()).collect(),
        }
    }

    const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    #[test]
    fn only_whitelisted_extensions_are_accepted() {
        assert_eq!(normalize_ext("PNG"), Some("png".to_string()));
        assert_eq!(normalize_ext(".Mp4"), Some("mp4".to_string()));
        assert_eq!(normalize_ext("m4v"), Some("m4v".to_string()));
        assert_eq!(normalize_ext("mkv"), None);
        assert_eq!(normalize_ext("exe"), None);
        assert_eq!(normalize_ext(""), None);
    }

    #[test]
    fn media_id_rejects_path_traversal() {
        assert!(is_safe_media_id(ID));
        assert!(!is_safe_media_id("../../etc/passwd"));
        assert!(!is_safe_media_id("0f8f/ad5b"));
        assert!(!is_safe_media_id("0F8FAD5B")); // 大写不在 randomUUID 的字符集里
        assert!(!is_safe_media_id("abc.png"));
        assert!(!is_safe_media_id(""));
    }

    #[test]
    fn unsupported_type_is_rejected_without_writing() {
        let root = temp_root();
        let src = write_src(&root, "x.exe", b"whatever");
        let err = import_into(&root, &input(&src, ID, &[]), MAX_MEDIA_BYTES).unwrap_err();
        assert!(err.contains("不支持的文件类型"), "{err}");
        assert!(!root.join(ROOT_DIR).exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn illegal_media_id_is_rejected() {
        let root = temp_root();
        let src = write_src(&root, "x.png", b"pixels");
        let err = import_into(&root, &input(&src, "../evil", &[]), MAX_MEDIA_BYTES).unwrap_err();
        assert!(err.contains("媒体 id 非法"), "{err}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn oversized_file_is_rejected_without_writing() {
        let root = temp_root();
        let src = write_src(&root, "big.mp4", b"pretend this is huge");
        // 造真 500MB 文件太贵，把上限压到 4 字节验证同一条判据
        let err = import_into(&root, &input(&src, ID, &[]), 4).unwrap_err();
        assert!(err.contains("500 MB"), "{err}");
        assert!(!root.join(ROOT_DIR).exists());
        // 上限之内照常通过
        assert!(import_into(&root, &input(&src, ID, &[]), MAX_MEDIA_BYTES).is_ok());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn hash_is_stable_and_content_addressed() {
        let root = temp_root();
        let a = write_src(&root, "a.png", b"same bytes");
        let b = write_src(&root, "b.png", b"same bytes");
        let c = write_src(&root, "c.png", b"other bytes");
        // 空文件的 sha1 是已知常量，顺带钉死 hex 编码格式
        let empty = write_src(&root, "e.png", b"");
        assert_eq!(hash_file(Path::new(&empty)).unwrap(), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(hash_file(Path::new(&a)).unwrap(), hash_file(Path::new(&b)).unwrap());
        assert_ne!(hash_file(Path::new(&a)).unwrap(), hash_file(Path::new(&c)).unwrap());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn known_hash_short_circuits_the_copy() {
        let root = temp_root();
        let src = write_src(&root, "dup.jpg", b"already in this card");
        let hash = hash_file(Path::new(&src)).unwrap();

        let out = import_into(&root, &input(&src, ID, &[&hash]), MAX_MEDIA_BYTES).unwrap();
        assert!(out.duplicate);
        assert_eq!(out.hash, hash);
        assert_eq!(out.ext, "jpg");
        // 一个字节都不该落盘
        assert!(!root.join(ROOT_DIR).join(BLOCKS_DIR).join(format!("{ID}.jpg")).exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn normal_import_copies_into_blocks_dir() {
        let root = temp_root();
        let src = write_src(&root, "photo.JPEG", b"pixels");

        let out = import_into(&root, &input(&src, ID, &["deadbeef"]), MAX_MEDIA_BYTES).unwrap();
        assert!(!out.duplicate);
        assert_eq!(out.ext, "jpeg"); // 扩展名统一小写
        assert_eq!(out.size, 6);

        let dest = root.join(ROOT_DIR).join(BLOCKS_DIR).join(format!("{ID}.jpeg"));
        assert_eq!(std::fs::read(&dest).unwrap(), b"pixels");

        // 删文件：删掉后再删一次也算成功（GC 可重入）
        remove_into(&root, ID, "jpeg").unwrap();
        assert!(!dest.exists());
        remove_into(&root, ID, "jpeg").unwrap();
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn remove_validates_id_and_ext() {
        let root = temp_root();
        assert!(remove_into(&root, "../evil", "png").is_err());
        assert!(remove_into(&root, ID, "exe").is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn missing_source_file_is_rejected() {
        let root = temp_root();
        let missing = root.join("nope.png").to_string_lossy().to_string();
        assert!(import_into(&root, &input(&missing, ID, &[]), MAX_MEDIA_BYTES).is_err());
        // 目录本身不是常规文件
        let dir_path = root.to_string_lossy().to_string();
        assert!(import_into(&root, &input(&dir_path, ID, &[]), MAX_MEDIA_BYTES).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
