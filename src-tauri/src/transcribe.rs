//! transcribe.rs — 视频/音频转写管线（App 内无 Python）。
//!
//! 形态：阿里云 Paraformer **录音文件识别异步 API `paraformer-v2`**（提交 task → 轮询 → 取结果），
//! **支持说话人分离（diarization）**——每句带 speaker_id（BEV-258）。
//! 运行载体：Rust 原生（reqwest 跟随 302 + 鉴权头）。
//!
//! 两条链路共用同一异步内核 `run_async_transcription`，差异仅在「如何拿到云端可访问的 audio_url」：
//!   - 本地视频/音频（BEV-209/258）：afconvert 抽 16k 单声道音频 → 上传百炼临时存储得 `oss://` 链接。
//!   - 播客（BEV-250）：解析直链 → 下载到本地（供点句跳播）→ 喂重定向后的最终直链。
//! 抽音频实测用系统自带 `/usr/bin/afconvert` 即可直接读 mp4 视频音轨，无需 AVFoundation/ffmpeg。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_sql::{DbInstances, DbPool};

const SAMPLE_RATE: u32 = 16_000; // afconvert 抽音频采样率（单声道，diarization 要求）
// 鉴权失败（401/403）内部标记：重试无意义，让上层快速失败并原样透出清晰提示
const AUTH_FAIL_TAG: &str = "[AUTH]";

// ── 对外/对内数据结构 ─────────────────────────────────────────────────────────
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeInput {
    pub book_id: String,
    pub media_path: String,
    pub key: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub idx: i64,
    pub begin_ms: i64,
    pub end_ms: i64,
    pub text: String,
    /// 说话人编号（diarization）。两条链路均经录音文件识别异步 API 产出（BEV-258）。
    #[serde(default)]
    pub speaker_id: Option<i64>,
}

#[derive(Serialize, Deserialize)]
struct TranscriptCache {
    version: u32,
    model: String,
    segments: Vec<Segment>,
}

/// 同一文件「在飞」转写去重：避免同一视频被当成两本书同时导入 → 双跑双计费（⑥）。
/// 内部 Arc<Mutex<…>> 让命令里克隆出 'static 句柄，配 RAII guard 在任意退出路径释放。
pub struct TranscribeInFlight(pub Arc<Mutex<HashSet<String>>>);
impl Default for TranscribeInFlight {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(HashSet::new())))
    }
}

// ── 工具：文件指纹 + 工作目录 ─────────────────────────────────────────────────
fn fingerprint(media_path: &str) -> String {
    let mut sig = media_path.to_string();
    if let Ok(meta) = std::fs::metadata(media_path) {
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        sig = format!("{}|{}|{}", media_path, meta.len(), mtime);
    }
    let mut h = Sha1::new();
    h.update(sig.as_bytes());
    let out = h.finalize();
    out.iter().map(|b| format!("{:02x}", b)).collect::<String>()[..16].to_string()
}

/// 校验媒体路径：规范化 + 验证文件存在 + 验证扩展名白名单。
/// 返回规范化后的绝对路径（用于后续 fingerprint/asset scope）。
fn validate_media_path(path: &str) -> Result<PathBuf, String> {
    // 规范化路径（消除 ../ 与符号链接）
    let canonical = std::fs::canonicalize(path)
        .map_err(|e| tr!("无法规范化路径 '{}': {}", "Failed to resolve path '{}': {}", path, e))?;

    // 验证是常规文件
    let metadata = std::fs::metadata(&canonical)
        .map_err(|e| tr!("无法读取文件元信息: {}", "Failed to read file metadata: {}", e))?;
    if !metadata.is_file() {
        return Err(tr!("路径不是常规文件: {:?}", "Path is not a regular file: {:?}", canonical));
    }

    // 验证扩展名在白名单内
    let allowed_exts = ["mp3", "m4a", "wav", "aac", "flac", "ogg", "opus",
                        "mp4", "mov", "m4v", "webm", "mkv", "avi"];
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let is_allowed = allowed_exts.iter().any(|&allowed| allowed == ext);
    if !is_allowed {
        return Err(tr!("不支持的媒体格式: .{}", "Unsupported media format: .{}", ext));
    }

    Ok(canonical)
}

fn work_dir(app: &AppHandle, fp: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|e| tr!("取缓存目录失败: {e}", "Failed to get cache directory: {e}"))?
        .join("transcribe")
        .join(fp);
    std::fs::create_dir_all(&base).map_err(|e| tr!("建工作目录失败: {e}", "Failed to create work directory: {e}"))?;
    Ok(base)
}

// ── 抽音频：afconvert 直接吃 mp4/mov/m4a/mp3/wav ──────────────────────────────
/// 返回 (m4a 可播放音频, wav 16k单声道, 时长秒)。命中缓存则跳过 afconvert。
fn extract_audio(media_path: &str, dir: &Path) -> Result<(PathBuf, PathBuf, f64), String> {
    if !Path::new(media_path).exists() {
        return Err(tr!("找不到媒体文件: {media_path}", "Media file not found: {media_path}"));
    }
    let wav = dir.join("audio_16k_mono.wav");
    let m4a = dir.join("audio.m4a");

    if !wav.exists() {
        run_afconvert(&["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"], media_path, &wav)?;
    }
    if !m4a.exists() {
        // 单声道 aac（BEV-258 上传源）：体积比 wav 小一个数量级，且 diarization 要求单声道。
        // 失败不致命：transcribe_media 会回退上传 wav（恒存在的转写命脉）。
        let _ = run_afconvert(&["-f", "m4af", "-d", "aac", "-c", "1"], media_path, &m4a);
    }

    let samples = read_wav_pcm(&wav)?;
    let dur = samples.len() as f64 / SAMPLE_RATE as f64;
    Ok((m4a, wav, dur))
}

fn run_afconvert(fmt_args: &[&str], input: &str, output: &Path) -> Result<(), String> {
    let mut args: Vec<&str> = fmt_args.to_vec();
    let out_str = output.to_string_lossy();
    args.push(input);
    args.push(&out_str);
    let res = Command::new("/usr/bin/afconvert")
        .args(&args)
        .output()
        .map_err(|e| tr!("调用 afconvert 失败: {e}", "Failed to run afconvert: {e}"))?;
    if !res.status.success() {
        let err = String::from_utf8_lossy(&res.stderr);
        return Err(tr!("afconvert 抽音频失败（该文件可能无音轨）: {}", "afconvert failed to extract audio (the file may have no audio track): {}", err.trim()));
    }
    Ok(())
}

fn read_wav_pcm(wav: &Path) -> Result<Vec<i16>, String> {
    let mut reader = hound::WavReader::open(wav).map_err(|e| tr!("读 wav 失败: {e}", "Failed to read WAV: {e}"))?;
    reader
        .samples::<i16>()
        .collect::<Result<Vec<i16>, _>>()
        .map_err(|e| tr!("解码 wav PCM 失败: {e}", "Failed to decode WAV PCM: {e}"))
}

// ── 落库：一笔事务幂等写 transcript_segments（移植 write_chapter_phase1 纪律）──
async fn write_segments(
    db_instances: &State<'_, DbInstances>,
    book_id: &str,
    segments: &[Segment],
) -> Result<(), String> {
    let instances = db_instances.0.read().await;
    let db = instances
        .get(crate::DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {}", crate::DB_KEY))?;
    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM transcript_segments WHERE book_id = ?")
        .bind(book_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for seg in segments {
        sqlx::query(
            "INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, speaker_id) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(book_id)
        .bind(seg.idx)
        .bind(seg.begin_ms)
        .bind(seg.end_ms)
        .bind(&seg.text)
        .bind(seg.speaker_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── ④ 清洗回写：一笔事务批量写 clean_text/paragraph（前端分批清洗后调用）──────────
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupUpdate {
    pub idx: i64,
    pub clean_text: String,
    pub paragraph: i64,
}

/// 把前端分批清洗得到的 clean_text/paragraph 一次事务回写——取代逐句 UPDATE（无事务）。
#[tauri::command]
pub async fn write_transcript_cleanup(
    db_instances: State<'_, DbInstances>,
    book_id: String,
    updates: Vec<CleanupUpdate>,
) -> Result<(), String> {
    if updates.is_empty() {
        return Ok(());
    }
    let instances = db_instances.0.read().await;
    let db = instances
        .get(crate::DB_KEY)
        .ok_or_else(|| format!("Database not loaded: {}", crate::DB_KEY))?;
    let DbPool::Sqlite(pool) = db;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for u in &updates {
        sqlx::query(
            "UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?",
        )
        .bind(&u.clean_text)
        .bind(u.paragraph)
        .bind(&book_id)
        .bind(u.idx)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── ⑤ 动态授权单个媒体文件给 asset 协议（取代 tauri.conf 的全盘 "**" scope）──────────
/// 转写阅读器播放前调用：仅放行用户当前要播的这一个文件，WebView 不再能读任意本地文件。
#[tauri::command]
pub fn allow_media_file(app: AppHandle, path: String) -> Result<(), String> {
    let validated_path = validate_media_path(&path)?;
    app.asset_protocol_scope()
        .allow_file(&validated_path)
        .map_err(|e| tr!("授权媒体文件失败: {e}", "Failed to grant access to media file: {e}"))
}

// ── 命令：串起整条管线 ────────────────────────────────────────────────────────
#[tauri::command]
pub async fn transcribe_media(
    app: AppHandle,
    db_instances: State<'_, DbInstances>,
    inflight: State<'_, TranscribeInFlight>,
    input: TranscribeInput,
) -> Result<Vec<Segment>, String> {
    let TranscribeInput { book_id, media_path, key } = input;
    if key.trim().is_empty() {
        return Err(tr!("未配置阿里云百炼 API Key，请在设置中填写", "Alibaba Cloud Bailian API key isn't set. Add it in Settings."));
    }

    // 路径校验：规范化 + 验证白名单
    let validated_path = validate_media_path(&media_path)?;
    let validated_str = validated_path.to_string_lossy().to_string();
    let fp = fingerprint(&validated_str);

    // ⑥ 同一文件「在飞」去重：已在转写则直接拦下；否则占位 + RAII guard 兜底释放（任意退出路径）
    let inflight_set = inflight.0.clone();
    {
        let mut set = inflight_set.lock().map_err(|_| tr!("转写在飞锁异常", "Transcription lock is poisoned"))?;
        if !set.insert(fp.clone()) {
            return Err(tr!("该文件正在转写中，请等当前任务完成后再试", "This file is already being transcribed. Try again when the current task finishes."));
        }
    }
    struct InFlightGuard {
        set: Arc<Mutex<HashSet<String>>>,
        fp: String,
    }
    impl Drop for InFlightGuard {
        fn drop(&mut self) {
            if let Ok(mut s) = self.set.lock() {
                s.remove(&self.fp);
            }
        }
    }
    let _inflight_guard = InFlightGuard { set: inflight_set, fp: fp.clone() };

    let dir = work_dir(&app, &fp)?;
    let cache_file = dir.join("transcript.json");

    // ① 抽音频（命中缓存跳过）→ 上传源：单声道 m4a（小），回退 wav（恒存在）
    let _ = app.emit("transcribe-progress", json!({ "phase": "extract", "bookId": book_id }));
    let media_path_c = validated_str.clone();
    let dir_c = dir.clone();
    let (m4a, wav, _dur) =
        tokio::task::spawn_blocking(move || extract_audio(&media_path_c, &dir_c))
            .await
            .map_err(|e| tr!("抽音频任务异常: {e}", "Audio extraction task failed: {e}"))??;

    // 音频文件清理 guard：转写成功则 forget()，失败则自动清理 wav/m4a（保留 transcript.json 缓存）
    struct AudioCleanupGuard {
        m4a: PathBuf,
        wav: PathBuf,
    }
    impl Drop for AudioCleanupGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.m4a);
            let _ = std::fs::remove_file(&self.wav);
        }
    }
    let cleanup_guard = AudioCleanupGuard {
        m4a: m4a.clone(),
        wav: wav.clone(),
    };

    let client = reqwest::Client::builder()
        .user_agent("wenji/0.1")
        .build()
        .map_err(|e| tr!("构造 HTTP 客户端失败: {e}", "Failed to build HTTP client: {e}"))?;

    // ② 未命中转写缓存才上传音频换 oss:// 链接（命中则空 url，内核内部秒返回，免上传/免 ASR）
    let audio_url = if load_cache(&cache_file).is_some() {
        String::new()
    } else {
        let upload_src = if m4a.exists() { m4a } else { wav };
        let _ = app.emit("transcribe-progress", json!({ "phase": "upload", "bookId": book_id }));
        upload_to_dashscope(&client, &key, &upload_src, REMOTE_MODEL).await?
    };

    // ③ 共享异步内核：缓存 / 提交(oss:// 带 diarization) / 轮询 / 取结果(带 speaker_id) / 落库
    let result = run_async_transcription(&app, &db_instances, &client, &key, &book_id, &audio_url, &cache_file).await?;

    // 转写成功：防止 guard 清理音频文件
    std::mem::forget(cleanup_guard);

    Ok(result)
}

fn load_cache(path: &Path) -> Option<Vec<Segment>> {
    let data = std::fs::read_to_string(path).ok()?;
    let cache: TranscriptCache = serde_json::from_str(&data).ok()?;
    if cache.segments.is_empty() {
        return None;
    }
    Some(cache.segments)
}

fn save_cache(path: &Path, segments: &[Segment]) {
    let cache = TranscriptCache {
        version: 1,
        model: REMOTE_MODEL.to_string(),
        segments: segments.to_vec(),
    };
    if let Ok(s) = serde_json::to_string(&cache) {
        let _ = std::fs::write(path, s);
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 录音文件识别异步 API（paraformer-v2，带说话人分离）：提交 task → 轮询 → 取结果 JSON。
// 整文件一把过，逐句带 speaker_id。本地文件（上传得 oss:// 链接）与播客（远端直链）共用此段。
// 播客侧额外：下载音频到本地（reqwest 跟随 302，供点句跳播 / 离线），并喂重定向后的最终直链。
// ════════════════════════════════════════════════════════════════════════════

const ASR_SUBMIT_URL: &str =
    "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
const ASR_TASK_URL: &str = "https://dashscope.aliyuncs.com/api/v1/tasks/";
const REMOTE_MODEL: &str = "paraformer-v2";
// 本地文件临时上传（BEV-258）：换取 oss:// 链接喂录音文件识别异步 API（48h 有效）。
const UPLOAD_POLICY_URL: &str = "https://dashscope.aliyuncs.com/api/v1/uploads";
const POLL_INTERVAL_SEC: u64 = 3;
const POLL_MAX_TRIES: u32 = 400; // 3s × 400 ≈ 20 分钟兜底（diarization 建议 ≤2h 音频）

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTranscribeInput {
    pub book_id: String,
    pub audio_url: String,
    pub key: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTranscribeOutput {
    pub segments: Vec<Segment>,
    /// 下载到本地的音频路径——前端据此 patch book.media_path，供点句跳播 / 离线播放。
    pub media_path: String,
}

/// 下载音频到工作目录（命中已下载文件则跳过）。返回 (本地路径, 重定向后的最终 URL)。
async fn download_audio(
    client: &reqwest::Client,
    url: &str,
    dir: &Path,
) -> Result<(PathBuf, String), String> {
    let ext = url
        .split('?')
        .next()
        .and_then(|u| u.rsplit('.').next())
        .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("audio")
        .to_string();
    let out = dir.join(format!("audio.{ext}"));
    // 已下载（非空）→ 跳过下载；最终 URL 退回原始 URL（DashScope 取数侧会跟随重定向）
    if out.exists() && std::fs::metadata(&out).map(|m| m.len() > 0).unwrap_or(false) {
        return Ok((out, url.to_string()));
    }
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| tr!("下载音频失败: {e}", "Failed to download audio: {e}"))?;
    if !resp.status().is_success() {
        return Err(tr!("下载音频失败：HTTP {}", "Failed to download audio: HTTP {}", resp.status().as_u16()));
    }
    let final_url = resp.url().to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| tr!("读取音频流失败: {e}", "Failed to read audio stream: {e}"))?;
    std::fs::write(&out, &bytes).map_err(|e| tr!("写入音频失败: {e}", "Failed to write audio: {e}"))?;
    Ok((out, final_url))
}

/// 上传本地音频到百炼临时存储，返回 `oss://...` 链接（48h 有效，须与同一 model+key 调用）。
/// 流程（BEV-258）：① getPolicy 取上传凭证 → ② multipart 表单 POST 到 OSS（file 必须最后）
/// → ③ 拼 `oss://{key}`。供 transcribe_media 把本地文件喂给录音文件识别异步 API（带 diarization）。
async fn upload_to_dashscope(
    client: &reqwest::Client,
    key: &str,
    file_path: &Path,
    model: &str,
) -> Result<String, String> {
    let filename = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| tr!("上传文件名非法", "Invalid upload file name"))?
        .to_string();

    // ① 取上传凭证
    let policy_resp = client
        .get(UPLOAD_POLICY_URL)
        .query(&[("action", "getPolicy"), ("model", model)])
        .header("Authorization", format!("Bearer {key}"))
        .send()
        .await
        .map_err(|e| tr!("取上传凭证失败: {e}", "Failed to get upload credentials: {e}"))?;
    let status = policy_resp.status().as_u16();
    let v: serde_json::Value = policy_resp
        .json()
        .await
        .map_err(|e| tr!("上传凭证返回非法 JSON: {e}", "Upload credentials returned invalid JSON: {e}"))?;
    if status == 401 || status == 403 {
        return Err(tr!(
            "{AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP {status}）。请在「API 设置」核对填的是百炼/DashScope 的 Key 且已开通服务。",
            "{AUTH_FAIL_TAG} Bailian API key is invalid or unauthorized (HTTP {status}). In API settings, check that it's a Bailian/DashScope key with the service enabled."
        ));
    }
    let d = &v["data"];
    let get = |k: &str| -> Result<String, String> {
        d[k].as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| tr!("上传凭证缺少字段 {k}：{}", "Upload credentials missing field {k}: {}", v["message"].as_str().unwrap_or("")))
    };
    let policy = get("policy")?;
    let signature = get("signature")?;
    let upload_dir = get("upload_dir")?;
    let upload_host = get("upload_host")?;
    let oss_access_key_id = get("oss_access_key_id")?;
    let x_oss_object_acl = get("x_oss_object_acl")?;
    let x_oss_forbid_overwrite = get("x_oss_forbid_overwrite")?;

    // ② multipart 上传到 OSS（字段顺序除 file 必须最后外不限）
    let object_key = format!("{upload_dir}/{filename}");
    let bytes = std::fs::read(file_path).map_err(|e| tr!("读上传文件失败: {e}", "Failed to read upload file: {e}"))?;
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(filename)
        .mime_str("application/octet-stream")
        .map_err(|e| tr!("构造上传分片失败: {e}", "Failed to build upload part: {e}"))?;
    let form = reqwest::multipart::Form::new()
        .text("OSSAccessKeyId", oss_access_key_id)
        .text("policy", policy)
        .text("Signature", signature)
        .text("x-oss-object-acl", x_oss_object_acl)
        .text("x-oss-forbid-overwrite", x_oss_forbid_overwrite)
        .text("key", object_key.clone())
        .text("success_action_status", "200")
        .part("file", part);
    let up = client
        .post(&upload_host)
        .multipart(form)
        .send()
        .await
        .map_err(|e| tr!("上传音频到临时存储失败: {e}", "Failed to upload audio to temporary storage: {e}"))?;
    if !up.status().is_success() {
        let code = up.status().as_u16();
        let body = up.text().await.unwrap_or_default();
        return Err(tr!("上传音频失败：HTTP {code} {}", "Failed to upload audio: HTTP {code} {}", body.trim()));
    }

    // ③ 拼 oss:// 链接
    Ok(format!("oss://{object_key}"))
}

/// 提交录音文件识别异步任务（diarization 开），返回 task_id。
/// audio_url 为 `oss://` 临时上传链接时，补头 `X-DashScope-OssResourceResolve: enable`
/// 让服务端解析百炼内部 OSS 协议（本地文件链路 BEV-258 经此上传后走这条）。
async fn submit_task(client: &reqwest::Client, key: &str, audio_url: &str) -> Result<String, String> {
    let body = json!({
        "model": REMOTE_MODEL,
        "input": { "file_urls": [audio_url] },
        "parameters": {
            // 单声道选取（diarization 仅支持单声道）+ 开说话人分离 + 句级时间戳对齐
            "channel_id": [0],
            "diarization_enabled": true,
            "timestamp_alignment_enabled": true,
            "language_hints": ["zh", "en"]
        }
    });
    let mut req = client
        .post(ASR_SUBMIT_URL)
        .header("Authorization", format!("Bearer {key}"))
        .header("X-DashScope-Async", "enable");
    if audio_url.starts_with("oss://") {
        req = req.header("X-DashScope-OssResourceResolve", "enable");
    }
    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| tr!("提交转写任务失败: {e}", "Failed to submit transcription task: {e}"))?;
    let status = resp.status().as_u16();
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| tr!("提交转写任务返回非法 JSON: {e}", "Transcription task submission returned invalid JSON: {e}"))?;
    if status == 401 || status == 403 {
        return Err(tr!(
            "{AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP {status}）。请在「API 设置」核对填的是百炼/DashScope 的 Key 且已开通服务。",
            "{AUTH_FAIL_TAG} Bailian API key is invalid or unauthorized (HTTP {status}). In API settings, check that it's a Bailian/DashScope key with the service enabled."
        ));
    }
    v["output"]["task_id"]
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| tr!("提交转写任务失败：{}", "Failed to submit transcription task: {}", v["message"].as_str().unwrap_or(if crate::ui_lang::is_en() { "no task_id" } else { "无 task_id" })))
}

/// 轮询任务直到 SUCCEEDED / FAILED（或超时）。返回成功时的完整响应 JSON。
async fn poll_task(
    client: &reqwest::Client,
    key: &str,
    task_id: &str,
    app: &AppHandle,
    book_id: &str,
) -> Result<serde_json::Value, String> {
    for _ in 0..POLL_MAX_TRIES {
        let resp = client
            .get(format!("{ASR_TASK_URL}{task_id}"))
            .header("Authorization", format!("Bearer {key}"))
            .send()
            .await
            .map_err(|e| tr!("查询转写任务失败: {e}", "Failed to query transcription task: {e}"))?;
        let v: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| tr!("查询转写任务返回非法 JSON: {e}", "Transcription task query returned invalid JSON: {e}"))?;
        match v["output"]["task_status"].as_str() {
            Some("SUCCEEDED") => return Ok(v),
            Some("FAILED") => {
                return Err(tr!(
                    "转写任务失败: {}",
                    "Transcription task failed: {}",
                    v["output"]["message"].as_str().unwrap_or("FAILED")
                ))
            }
            _ => {
                let _ = app.emit(
                    "transcribe-progress",
                    json!({ "phase": "asr_polling", "bookId": book_id }),
                );
                tokio::time::sleep(Duration::from_secs(POLL_INTERVAL_SEC)).await;
            }
        }
    }
    Err(tr!("转写超时：任务长时间未完成，请稍后重试", "Transcription timed out: the task took too long. Try again later."))
}

/// 拉取并解析转写结果 JSON（transcription_url 指向的文件）→ 逐句 Segment（含 speaker_id）。
async fn fetch_transcription(client: &reqwest::Client, url: &str) -> Result<Vec<Segment>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| tr!("下载转写结果失败: {e}", "Failed to download transcription result: {e}"))?;
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| tr!("转写结果非法 JSON: {e}", "Transcription result is invalid JSON: {e}"))?;
    let mut out: Vec<Segment> = Vec::new();
    if let Some(transcripts) = v["transcripts"].as_array() {
        for t in transcripts {
            if let Some(sents) = t["sentences"].as_array() {
                for s in sents {
                    let text = s["text"].as_str().unwrap_or("").trim().to_string();
                    if text.is_empty() {
                        continue;
                    }
                    out.push(Segment {
                        idx: out.len() as i64,
                        begin_ms: s["begin_time"].as_i64().unwrap_or(0),
                        end_ms: s["end_time"].as_i64().unwrap_or(0),
                        text,
                        speaker_id: s["speaker_id"].as_i64(),
                    });
                }
            }
        }
    }
    Ok(out)
}

/// 共享异步转写内核（BEV-258）：拿到一个云端可访问的 audio_url 后，
/// 「缓存命中 → 提交 → 轮询 → 取结果(解析 speaker_id) → 缓存 → 落库 → emit done」全在此。
/// 播客（远端直链）与本地文件（上传得 oss:// 链接）共用，diarization 在 submit_task 内统一开启。
/// 调用方负责音频获取（下载 / 抽取+上传）与 media_path 回写等链路差异。
async fn run_async_transcription(
    app: &AppHandle,
    db_instances: &State<'_, DbInstances>,
    client: &reqwest::Client,
    key: &str,
    book_id: &str,
    audio_url: &str,
    cache_file: &Path,
) -> Result<Vec<Segment>, String> {
    // ② 命中转写缓存：秒返回（不调 ASR、无新计费），仍按当前 book_id 落库
    if let Some(cached) = load_cache(cache_file) {
        let _ = app.emit("transcribe-progress", json!({ "phase": "cache_hit", "bookId": book_id, "sentences": cached.len() }));
        write_segments(db_instances, book_id, &cached).await?;
        let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": cached.len(), "cached": true }));
        return Ok(cached);
    }

    // ③ 提交异步任务 → 轮询 → 取结果（diarization 在 submit_task 内统一开启）
    let _ = app.emit("transcribe-progress", json!({ "phase": "asr", "bookId": book_id }));
    let task_id = submit_task(client, key, audio_url).await?;
    let result = poll_task(client, key, &task_id, app, book_id).await?;

    let trans_url = result["output"]["results"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|r| r["transcription_url"].as_str())
        .ok_or_else(|| tr!("转写结果缺少 transcription_url（该单集可能无法识别）", "Transcription result is missing transcription_url (this episode may not be recognizable)"))?;
    let segments = fetch_transcription(client, trans_url).await?;
    if segments.is_empty() {
        return Err(tr!("转写返回 0 句，请确认音频里有语音内容", "Transcription returned no sentences. Check that the audio contains speech."));
    }

    // ④ 缓存 + 写库（失败前不写库 → 不残留半成品）
    save_cache(cache_file, &segments);
    let _ = app.emit("transcribe-progress", json!({ "phase": "writing", "bookId": book_id, "sentences": segments.len() }));
    write_segments(db_instances, book_id, &segments).await?;
    let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": segments.len(), "cached": false }));
    Ok(segments)
}

#[tauri::command]
pub async fn transcribe_remote(
    app: AppHandle,
    db_instances: State<'_, DbInstances>,
    inflight: State<'_, TranscribeInFlight>,
    input: RemoteTranscribeInput,
) -> Result<RemoteTranscribeOutput, String> {
    let RemoteTranscribeInput { book_id, audio_url, key } = input;
    if key.trim().is_empty() {
        return Err(tr!("未配置阿里云百炼 API Key，请在设置中填写", "Alibaba Cloud Bailian API key isn't set. Add it in Settings."));
    }

    // 指纹基于音频 URL（远端无本地文件元数据可取）
    let fp = {
        let mut h = Sha1::new();
        h.update(audio_url.as_bytes());
        let o = h.finalize();
        o.iter().map(|b| format!("{:02x}", b)).collect::<String>()[..16].to_string()
    };

    // 「在飞」去重 + RAII guard 兜底释放（同 transcribe_media）
    let inflight_set = inflight.0.clone();
    {
        let mut set = inflight_set.lock().map_err(|_| tr!("转写在飞锁异常", "Transcription lock is poisoned"))?;
        if !set.insert(fp.clone()) {
            return Err(tr!("该播客正在转写中，请等当前任务完成后再试", "This podcast is already being transcribed. Try again when the current task finishes."));
        }
    }
    struct InFlightGuard {
        set: Arc<Mutex<HashSet<String>>>,
        fp: String,
    }
    impl Drop for InFlightGuard {
        fn drop(&mut self) {
            if let Ok(mut s) = self.set.lock() {
                s.remove(&self.fp);
            }
        }
    }
    let _inflight_guard = InFlightGuard { set: inflight_set, fp: fp.clone() };

    let dir = work_dir(&app, &fp)?;
    let cache_file = dir.join("transcript.json");

    let client = reqwest::Client::builder()
        .user_agent("wenji/0.1")
        .build()
        .map_err(|e| tr!("构造 HTTP 客户端失败: {e}", "Failed to build HTTP client: {e}"))?;

    // ① 下载音频（命中已下载文件跳过）→ 本地路径 + 重定向后的最终直链
    let _ = app.emit("transcribe-progress", json!({ "phase": "download", "bookId": book_id }));
    let (media_file, final_url) = download_audio(&client, &audio_url, &dir).await?;
    let media_path = media_file.to_string_lossy().to_string();

    // ②③④ 共享异步内核：缓存 / 提交(喂最终直链) / 轮询 / 取结果(带 speaker_id) / 落库
    let segments =
        run_async_transcription(&app, &db_instances, &client, &key, &book_id, &final_url, &cache_file)
            .await?;

    Ok(RemoteTranscribeOutput { segments, media_path })
}
