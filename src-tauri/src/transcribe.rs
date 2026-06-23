//! transcribe.rs — BEV-209/子2（BEV-215）视频/音频转写管线（App 内无 Python）。
//!
//! 形态：阿里云 Paraformer **实时识别 `paraformer-realtime-v2`**（本地切片 + 流式喂帧、**不上传文件**）。
//! 运行载体：Rust 原生——实时 ASR 是 WebSocket、鉴权靠 Authorization 头（WebView 的 WS 设不了头）。
//!
//! 数据流：媒体 → afconvert 抽 16k 单声道 wav（喂 ASR）+ m4a（可播放）→ 停顿处切片
//!        → 逐段流式 WS → 收句末事件{begin,end,text}→全局平移 → 缓存 + 写 transcript_segments。
//! 抽音频实测用系统自带 `/usr/bin/afconvert` 即可直接读 mp4 视频音轨，无需 AVFoundation/ffmpeg。
//!
//! 移植自已验证 demo `prototype/BEV-209-demo/pipeline.py`（切片/流式/超时重试参数一一对应）。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_sql::{DbInstances, DbPool};
use tokio::sync::oneshot;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{header::AUTHORIZATION, HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};

// ── 切片参数（移植 demo）──────────────────────────────────────────────────────
const SAMPLE_RATE: u32 = 16_000;
const ASR_CHUNK_TARGET_SEC: f64 = 300.0; // 每段目标 ~5min
const ASR_CHUNK_MAX_SEC: f64 = 360.0; // 单段硬上限
const ASR_SILENCE_SEARCH_SEC: f64 = 30.0; // 目标点 ± 此范围找最安静处落刀
const ASR_ENERGY_WIN_MS: f64 = 30.0; // 音量包络窗口
// ── 流式喂帧参数（移植 demo）──
const FEED_FRAME_MS: usize = 100; // 每帧音频时长
const FEED_PACE: f64 = 2.5; // 喂帧速度（× 实时）
const CALL_RETRIES: u32 = 2; // 单段最多尝试次数
const GAP_BETWEEN_CHUNKS_MS: u64 = 1500; // 段间停顿，避开实时接口频率保护

const WS_URL: &str = "wss://dashscope.aliyuncs.com/api-ws/v1/inference/";
const MODEL: &str = "paraformer-realtime-v2";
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
    /// 说话人编号（BEV-250 播客 diarization）。本地文件实时链路（BEV-209）无此信息 → None → 落 NULL。
    #[serde(default)]
    pub speaker_id: Option<i64>,
}

#[derive(Serialize, Deserialize)]
struct TranscriptCache {
    version: u32,
    model: String,
    segments: Vec<Segment>,
}

struct RawSent {
    begin: i64,
    end: i64,
    text: String,
}

// ── 分段缓存（断点续传）：每段 ASR 成功即落盘，重试命中则跳过、不重复计费 ──────────
#[derive(Serialize, Deserialize, Clone)]
struct CachedSent {
    begin_ms: i64, // 已平移为全局毫秒
    end_ms: i64,
    text: String,
}

#[derive(Serialize, Deserialize)]
struct ChunkCache {
    // 该段在 wav 中的样本区间——复用前校验一致，防 wav 变化导致的陈旧错配
    start_sample: usize,
    end_sample: usize,
    sents: Vec<CachedSent>,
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

fn work_dir(app: &AppHandle, fp: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("取缓存目录失败: {e}"))?
        .join("transcribe")
        .join(fp);
    std::fs::create_dir_all(&base).map_err(|e| format!("建工作目录失败: {e}"))?;
    Ok(base)
}

// ── 抽音频：afconvert 直接吃 mp4/mov/m4a/mp3/wav ──────────────────────────────
/// 返回 (m4a 可播放音频, wav 16k单声道, 时长秒)。命中缓存则跳过 afconvert。
fn extract_audio(media_path: &str, dir: &Path) -> Result<(PathBuf, PathBuf, f64), String> {
    if !Path::new(media_path).exists() {
        return Err(format!("找不到媒体文件: {media_path}"));
    }
    let wav = dir.join("audio_16k_mono.wav");
    let m4a = dir.join("audio.m4a");

    if !wav.exists() {
        run_afconvert(&["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"], media_path, &wav)?;
    }
    if !m4a.exists() {
        // 可播放音频失败不致命：阅读器可退回原文件播放；wav 才是转写命脉
        let _ = run_afconvert(&["-f", "m4af", "-d", "aac"], media_path, &m4a);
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
        .map_err(|e| format!("调用 afconvert 失败: {e}"))?;
    if !res.status.success() {
        let err = String::from_utf8_lossy(&res.stderr);
        return Err(format!("afconvert 抽音频失败（该文件可能无音轨）: {}", err.trim()));
    }
    Ok(())
}

fn read_wav_pcm(wav: &Path) -> Result<Vec<i16>, String> {
    let mut reader = hound::WavReader::open(wav).map_err(|e| format!("读 wav 失败: {e}"))?;
    reader
        .samples::<i16>()
        .collect::<Result<Vec<i16>, _>>()
        .map_err(|e| format!("解码 wav PCM 失败: {e}"))
}

// ── 在「停顿处」把长音频切片（纯本地，移植 demo _build_envelope/_find_segments）──
fn build_envelope(samples: &[i16], win: usize) -> Vec<i32> {
    let n = samples.len();
    let stride = (win / 120).max(1);
    let mut env = Vec::with_capacity(n / win + 1);
    let mut w0 = 0;
    while w0 < n {
        let w1 = (w0 + win).min(n);
        let mut peak: i32 = 0;
        let mut i = w0;
        while i < w1 {
            let v = (samples[i] as i32).abs();
            if v > peak {
                peak = v;
            }
            i += stride;
        }
        env.push(peak);
        w0 += win;
    }
    env
}

/// 返回按停顿切片的帧区间 [(start, end), ...]；在每个目标切点附近选「音量最小」窗口落刀。
fn find_segments(samples: &[i16], sr: u32) -> Vec<(usize, usize)> {
    let total = samples.len();
    let maxf = (sr as f64 * ASR_CHUNK_MAX_SEC) as usize;
    if total <= maxf {
        return vec![(0, total)];
    }
    let win = ((sr as f64 * ASR_ENERGY_WIN_MS / 1000.0) as usize).max(1);
    let env = build_envelope(samples, win);
    if env.is_empty() {
        return vec![(0, total)];
    }
    let target = (sr as f64 * ASR_CHUNK_TARGET_SEC) as usize;
    let search = (sr as f64 * ASR_SILENCE_SEARCH_SEC) as usize;
    let last = env.len() - 1;

    let mut cuts = vec![0usize];
    let mut pos = 0usize;
    while total - pos > maxf {
        let lo = (pos + target).saturating_sub(search).max(pos + win);
        let hi = pos + maxf.min(target + search);
        let wlo = (lo / win).min(last);
        let whi = (hi / win).min(last);
        let mut best_i = wlo;
        let mut best_v = env[wlo];
        let mut wi = wlo;
        while wi <= whi {
            if env[wi] < best_v {
                best_v = env[wi];
                best_i = wi;
            }
            wi += 1;
        }
        let mut cut = best_i * win;
        if cut <= pos {
            cut = pos + target; // 兜底：硬切，保证前进
        }
        cuts.push(cut);
        pos = cut;
    }
    cuts.push(total);
    (0..cuts.len() - 1).map(|i| (cuts[i], cuts[i + 1])).collect()
}

// ── 流式 ASR：单段（移植 demo _stream_once）──────────────────────────────────
fn gen_task_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut h = Sha1::new();
    h.update(nanos.to_le_bytes());
    h.update(std::process::id().to_le_bytes());
    let out = h.finalize();
    out.iter().map(|b| format!("{:02x}", b)).collect::<String>()[..32].to_string()
}

/// 把一段 PCM（i16 小端字节）流式喂给实时接口，收齐句末事件。失败返回 Err。
async fn stream_once(pcm: &[u8], key: &str, app: &AppHandle, book_id: &str) -> Result<Vec<RawSent>, String> {
    let task_id = gen_task_id();

    let mut request = WS_URL
        .into_client_request()
        .map_err(|e| format!("构造 WS 请求失败: {e}"))?;
    {
        let headers = request.headers_mut();
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("bearer {key}"))
                .map_err(|e| format!("Key 含非法字符: {e}"))?,
        );
        headers.insert(
            HeaderName::from_static("x-dashscope-datainspection"),
            HeaderValue::from_static("enable"),
        );
    }

    let (ws, _resp) = connect_async(request).await.map_err(|e| {
        // 握手被服务端拒：401/403 = 鉴权问题（key 无效/无权限/未开通），重试无济于事
        if let WsError::Http(resp) = &e {
            let code = resp.status().as_u16();
            if code == 401 || code == 403 {
                return format!(
                    "{AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP {code}）。请在「API 设置」核对：① 填的是百炼/DashScope 的 API Key（不是 DeepSeek 的）；② 该阿里云账号已在百炼控制台开通服务；③ key 未被删除或重置。"
                );
            }
            return format!("连接 ASR 失败：服务端返回 HTTP {code}");
        }
        format!("连接 ASR 失败: {e}")
    })?;
    let (mut write, mut read) = ws.split();

    // 读侧独立任务：收 task-started 信号 + 持续收句末事件，直到 task-finished
    let (started_tx, started_rx) = oneshot::channel::<Result<(), String>>();
    let app2 = app.clone();
    let book_id2 = book_id.to_string();
    let reader = tokio::spawn(async move {
        let mut sents: Vec<RawSent> = Vec::new();
        let mut started_tx = Some(started_tx);
        while let Some(msg) = read.next().await {
            let msg = msg.map_err(|e| format!("ASR 读取失败: {e}"))?;
            if let Message::Text(t) = msg {
                let v: serde_json::Value =
                    serde_json::from_str(&t).map_err(|e| format!("ASR 返回非法 JSON: {e}"))?;
                match v["header"]["event"].as_str() {
                    Some("task-started") => {
                        if let Some(tx) = started_tx.take() {
                            let _ = tx.send(Ok(()));
                        }
                    }
                    Some("result-generated") => {
                        let s = &v["payload"]["output"]["sentence"];
                        if s.get("sentence_end").and_then(|b| b.as_bool()) == Some(true) {
                            sents.push(RawSent {
                                begin: s["begin_time"].as_i64().unwrap_or(0),
                                end: s["end_time"].as_i64().unwrap_or(0),
                                text: s["text"].as_str().unwrap_or("").trim().to_string(),
                            });
                            let _ = app2.emit(
                                "transcribe-progress",
                                json!({ "phase": "asr_sentence", "bookId": book_id2, "sentences": sents.len() }),
                            );
                        }
                    }
                    Some("task-finished") => break,
                    Some("task-failed") => {
                        let m = v["header"]["error_message"]
                            .as_str()
                            .unwrap_or("task-failed")
                            .to_string();
                        if let Some(tx) = started_tx.take() {
                            let _ = tx.send(Err(m.clone()));
                        }
                        return Err(m);
                    }
                    _ => {}
                }
            } else if let Message::Close(_) = msg {
                break;
            }
        }
        Ok::<Vec<RawSent>, String>(sents)
    });

    // 发 run-task
    let run_task = json!({
        "header": { "action": "run-task", "task_id": task_id, "streaming": "duplex" },
        "payload": {
            "task_group": "audio", "task": "asr", "function": "recognition", "model": MODEL,
            "parameters": { "format": "pcm", "sample_rate": SAMPLE_RATE },
            "input": {}
        }
    });
    write
        .send(Message::text(run_task.to_string()))
        .await
        .map_err(|e| format!("发送 run-task 失败: {e}"))?;

    // 等 task-started 再喂帧
    match started_rx.await {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return Err(e),
        Err(_) => return Err("ASR 未返回 task-started".to_string()),
    }

    // 按节奏流式喂帧
    let frame = SAMPLE_RATE as usize * FEED_FRAME_MS / 1000 * 2; // 16-bit 单声道每帧字节
    let sleep = Duration::from_millis((FEED_FRAME_MS as f64 / FEED_PACE) as u64);
    for chunk in pcm.chunks(frame) {
        write
            .send(Message::binary(chunk.to_vec()))
            .await
            .map_err(|e| format!("喂音频帧失败: {e}"))?;
        tokio::time::sleep(sleep).await;
    }

    // 发 finish-task，等读侧收尾
    let finish = json!({
        "header": { "action": "finish-task", "task_id": task_id, "streaming": "duplex" },
        "payload": { "input": {} }
    });
    write
        .send(Message::text(finish.to_string()))
        .await
        .map_err(|e| format!("发送 finish-task 失败: {e}"))?;

    reader.await.map_err(|e| format!("ASR 读任务异常: {e}"))?
}

/// 单段识别 + 超时 + 重试（移植 demo _recognize_chunk）。
async fn recognize_chunk(pcm: &[u8], key: &str, app: &AppHandle, book_id: &str) -> Result<Vec<RawSent>, String> {
    let feed_sec = (pcm.len() / 2) as f64 / SAMPLE_RATE as f64 / FEED_PACE;
    let timeout = Duration::from_secs_f64(feed_sec + 90.0);
    let mut last_err = String::from("未知错误");
    for attempt in 1..=CALL_RETRIES {
        match tokio::time::timeout(timeout, stream_once(pcm, key, app, book_id)).await {
            Ok(Ok(sents)) => return Ok(sents),
            // 鉴权失败：跳过重试，直接把清晰提示原样返回（去掉内部标记）
            Ok(Err(e)) if e.starts_with(AUTH_FAIL_TAG) => {
                return Err(e.trim_start_matches(AUTH_FAIL_TAG).trim().to_string());
            }
            Ok(Err(e)) => last_err = format!("第 {attempt} 次异常：{e}"),
            Err(_) => last_err = format!("第 {attempt} 次超过 {}s 未完成（疑似卡死）", timeout.as_secs()),
        }
        if attempt < CALL_RETRIES {
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }
    Err(format!("该段连试 {CALL_RETRIES} 次均失败：{last_err}"))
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
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| format!("授权媒体文件失败: {e}"))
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
        return Err("未配置阿里云百炼 API Key，请在设置中填写".to_string());
    }

    let fp = fingerprint(&media_path);

    // ⑥ 同一文件「在飞」去重：已在转写则直接拦下；否则占位 + RAII guard 兜底释放（任意退出路径）
    let inflight_set = inflight.0.clone();
    {
        let mut set = inflight_set.lock().map_err(|_| "转写在飞锁异常".to_string())?;
        if !set.insert(fp.clone()) {
            return Err("该文件正在转写中，请等当前任务完成后再试".to_string());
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

    // ① 抽音频（命中缓存跳过）
    let _ = app.emit("transcribe-progress", json!({ "phase": "extract", "bookId": book_id }));
    let media_path_c = media_path.clone();
    let dir_c = dir.clone();
    let (_m4a, _wav, dur) =
        tokio::task::spawn_blocking(move || extract_audio(&media_path_c, &dir_c))
            .await
            .map_err(|e| format!("抽音频任务异常: {e}"))??;

    // ② 命中转写缓存：秒返回（不调 ASR、无新计费），但仍按当前 book_id 落库
    if let Some(cached) = load_cache(&cache_file) {
        let _ = app.emit("transcribe-progress", json!({ "phase": "cache_hit", "bookId": book_id, "sentences": cached.len() }));
        write_segments(&db_instances, &book_id, &cached).await?;
        let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": cached.len(), "cached": true }));
        return Ok(cached);
    }

    // ③ 切片
    let wav_path = dir.join("audio_16k_mono.wav");
    let samples = tokio::task::spawn_blocking(move || read_wav_pcm(&wav_path))
        .await
        .map_err(|e| format!("读 PCM 任务异常: {e}"))??;
    let segs = find_segments(&samples, SAMPLE_RATE);
    let total = segs.len();
    let _ = app.emit(
        "transcribe-progress",
        json!({ "phase": "chunked", "bookId": book_id, "segments": total, "durationSec": dur }),
    );

    // ④ 逐段流式识别 → 全局平移。每段成功即落分段缓存；重试命中则跳过 ASR、不重复计费（③）
    let chunks_dir = dir.join("chunks");
    let _ = std::fs::create_dir_all(&chunks_dir);
    let mut out: Vec<Segment> = Vec::new();
    for (i, (a, b)) in segs.iter().enumerate() {
        let _ = app.emit(
            "transcribe-progress",
            json!({ "phase": "asr", "bookId": book_id, "done": i, "total": total, "sentences": out.len() }),
        );
        let offset_ms = (*a as f64 / SAMPLE_RATE as f64 * 1000.0) as i64;
        let chunk_file = chunks_dir.join(format!("{i}.json"));

        // 命中分段缓存（样本区间一致）→ 复用、不调 ASR；否则识别后立刻落盘
        let (sents, billed) = if let Some(cached) = load_chunk_cache(&chunk_file, *a, *b) {
            (cached, false)
        } else {
            let pcm: Vec<u8> = samples[*a..*b].iter().flat_map(|s| s.to_le_bytes()).collect();
            let raw = recognize_chunk(&pcm, &key, &app, &book_id).await?;
            let mapped: Vec<CachedSent> = raw
                .into_iter()
                .map(|s| CachedSent { begin_ms: s.begin + offset_ms, end_ms: s.end + offset_ms, text: s.text })
                .collect();
            save_chunk_cache(&chunk_file, *a, *b, &mapped);
            (mapped, true)
        };

        for s in sents {
            if s.text.is_empty() {
                continue;
            }
            out.push(Segment { idx: out.len() as i64, begin_ms: s.begin_ms, end_ms: s.end_ms, text: s.text, speaker_id: None });
        }
        // 只有真调了 ASR 才需段间停顿（避开实时接口频率保护）；全缓存命中的重试无需空等
        if billed && i + 1 < total {
            tokio::time::sleep(Duration::from_millis(GAP_BETWEEN_CHUNKS_MS)).await;
        }
    }

    if out.is_empty() {
        return Err("转写返回 0 句，请确认音频里有语音内容".to_string());
    }

    // ⑤ 落盘缓存 + 写库（失败前一律不写库 → 不残留半成品）
    save_cache(&cache_file, &out);
    // 整段缓存已成型，分段缓存功成身退（即便此后写库失败，重试也会命中整段缓存秒回）
    let _ = std::fs::remove_dir_all(&chunks_dir);
    let _ = app.emit("transcribe-progress", json!({ "phase": "writing", "bookId": book_id, "sentences": out.len() }));
    write_segments(&db_instances, &book_id, &out).await?;

    let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": out.len(), "cached": false }));
    Ok(out)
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
        model: MODEL.to_string(),
        segments: segments.to_vec(),
    };
    if let Ok(s) = serde_json::to_string(&cache) {
        let _ = std::fs::write(path, s);
    }
}

/// 读分段缓存：仅当记录的样本区间与本次切片一致才复用，否则视为陈旧、返回 None 触发重跑。
fn load_chunk_cache(path: &Path, start: usize, end: usize) -> Option<Vec<CachedSent>> {
    let data = std::fs::read_to_string(path).ok()?;
    let c: ChunkCache = serde_json::from_str(&data).ok()?;
    if c.start_sample != start || c.end_sample != end {
        return None;
    }
    Some(c.sents)
}

fn save_chunk_cache(path: &Path, start: usize, end: usize, sents: &[CachedSent]) {
    let c = ChunkCache { start_sample: start, end_sample: end, sents: sents.to_vec() };
    if let Ok(s) = serde_json::to_string(&c) {
        let _ = std::fs::write(path, s);
    }
}

// ════════════════════════════════════════════════════════════════════════════
// 播客远端转写（BEV-250）：下载音频 + paraformer-v2 录音文件识别异步 API（带说话人分离）。
//
// 与本地实时链路（transcribe_media）的根本差异：
//   - 音频在远端 → 先下载到本地（reqwest 跟随 302，供点句跳播 / 离线）。
//   - ASR 用「录音文件识别」异步 HTTP（提交 task → 轮询 → 取结果 JSON），整文件一把过，
//     无需本地切片/流式；**支持 diarization**（realtime 系列不支持）→ 逐句带 speaker_id。
//   - 喂 ASR 用「下载时重定向后的最终直链」，规避 Fireside 302 在服务端取数侧的不确定性。
// ════════════════════════════════════════════════════════════════════════════

const ASR_SUBMIT_URL: &str =
    "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
const ASR_TASK_URL: &str = "https://dashscope.aliyuncs.com/api/v1/tasks/";
const REMOTE_MODEL: &str = "paraformer-v2";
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
        .map_err(|e| format!("下载音频失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载音频失败：HTTP {}", resp.status().as_u16()));
    }
    let final_url = resp.url().to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取音频流失败: {e}"))?;
    std::fs::write(&out, &bytes).map_err(|e| format!("写入音频失败: {e}"))?;
    Ok((out, final_url))
}

/// 提交录音文件识别异步任务（diarization 开），返回 task_id。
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
    let resp = client
        .post(ASR_SUBMIT_URL)
        .header("Authorization", format!("Bearer {key}"))
        .header("X-DashScope-Async", "enable")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("提交转写任务失败: {e}"))?;
    let status = resp.status().as_u16();
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("提交转写任务返回非法 JSON: {e}"))?;
    if status == 401 || status == 403 {
        return Err(format!(
            "{AUTH_FAIL_TAG} 百炼 API Key 无效或未授权（HTTP {status}）。请在「API 设置」核对填的是百炼/DashScope 的 Key 且已开通服务。"
        ));
    }
    v["output"]["task_id"]
        .as_str()
        .map(|s| s.to_string())
        .ok_or_else(|| format!("提交转写任务失败：{}", v["message"].as_str().unwrap_or("无 task_id")))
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
            .map_err(|e| format!("查询转写任务失败: {e}"))?;
        let v: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("查询转写任务返回非法 JSON: {e}"))?;
        match v["output"]["task_status"].as_str() {
            Some("SUCCEEDED") => return Ok(v),
            Some("FAILED") => {
                return Err(format!(
                    "转写任务失败: {}",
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
    Err("转写超时：任务长时间未完成，请稍后重试".to_string())
}

/// 拉取并解析转写结果 JSON（transcription_url 指向的文件）→ 逐句 Segment（含 speaker_id）。
async fn fetch_transcription(client: &reqwest::Client, url: &str) -> Result<Vec<Segment>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载转写结果失败: {e}"))?;
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("转写结果非法 JSON: {e}"))?;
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

#[tauri::command]
pub async fn transcribe_remote(
    app: AppHandle,
    db_instances: State<'_, DbInstances>,
    inflight: State<'_, TranscribeInFlight>,
    input: RemoteTranscribeInput,
) -> Result<RemoteTranscribeOutput, String> {
    let RemoteTranscribeInput { book_id, audio_url, key } = input;
    if key.trim().is_empty() {
        return Err("未配置阿里云百炼 API Key，请在设置中填写".to_string());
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
        let mut set = inflight_set.lock().map_err(|_| "转写在飞锁异常".to_string())?;
        if !set.insert(fp.clone()) {
            return Err("该播客正在转写中，请等当前任务完成后再试".to_string());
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
        .user_agent("reading-sby/0.1")
        .build()
        .map_err(|e| format!("构造 HTTP 客户端失败: {e}"))?;

    // ① 下载音频（命中已下载文件跳过）→ 本地路径 + 重定向后的最终直链
    let _ = app.emit("transcribe-progress", json!({ "phase": "download", "bookId": book_id }));
    let (media_file, final_url) = download_audio(&client, &audio_url, &dir).await?;
    let media_path = media_file.to_string_lossy().to_string();

    // ② 命中转写缓存：秒返回（不调 ASR、无新计费），仍按当前 book_id 落库
    if let Some(cached) = load_cache(&cache_file) {
        let _ = app.emit("transcribe-progress", json!({ "phase": "cache_hit", "bookId": book_id, "sentences": cached.len() }));
        write_segments(&db_instances, &book_id, &cached).await?;
        let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": cached.len(), "cached": true }));
        return Ok(RemoteTranscribeOutput { segments: cached, media_path });
    }

    // ③ 提交异步任务 → 轮询 → 取结果（喂最终直链）
    let _ = app.emit("transcribe-progress", json!({ "phase": "asr", "bookId": book_id }));
    let task_id = submit_task(&client, &key, &final_url).await?;
    let result = poll_task(&client, &key, &task_id, &app, &book_id).await?;

    let trans_url = result["output"]["results"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|r| r["transcription_url"].as_str())
        .ok_or("转写结果缺少 transcription_url（该单集可能无法识别）")?;
    let segments = fetch_transcription(&client, trans_url).await?;
    if segments.is_empty() {
        return Err("转写返回 0 句，请确认音频里有语音内容".to_string());
    }

    // ④ 缓存 + 写库（失败前不写库 → 不残留半成品）
    save_cache(&cache_file, &segments);
    let _ = app.emit("transcribe-progress", json!({ "phase": "writing", "bookId": book_id, "sentences": segments.len() }));
    write_segments(&db_instances, &book_id, &segments).await?;
    let _ = app.emit("transcribe-progress", json!({ "phase": "done", "bookId": book_id, "sentences": segments.len(), "cached": false }));

    Ok(RemoteTranscribeOutput { segments, media_path })
}

// ── 单元测试：切片逻辑（纯本地、可离线验证）─────────────────────────────────────
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_audio_is_single_segment() {
        // 10s 全响 → 短于硬上限，整段一刀不切
        let n = (SAMPLE_RATE as usize) * 10;
        let samples = vec![8000i16; n];
        let segs = find_segments(&samples, SAMPLE_RATE);
        assert_eq!(segs, vec![(0, n)]);
    }

    #[test]
    fn long_audio_splits_and_is_contiguous() {
        // 12min 全响 → 必然多段，且区间首尾相接覆盖全程
        let n = (SAMPLE_RATE as usize) * 12 * 60;
        let samples = vec![8000i16; n];
        let segs = find_segments(&samples, SAMPLE_RATE);
        assert!(segs.len() >= 2, "长音频应切成多段，实际 {}", segs.len());
        assert_eq!(segs.first().unwrap().0, 0);
        assert_eq!(segs.last().unwrap().1, n);
        for w in segs.windows(2) {
            assert_eq!(w[0].1, w[1].0, "段区间必须首尾相接、无缝无叠");
        }
    }

    #[test]
    fn cut_lands_in_quiet_window_near_target() {
        // 全程响，唯独在目标点(300s)处挖一段静音 → 切点应落在静音附近
        let n = (SAMPLE_RATE as usize) * 7 * 60; // 7min > 6min 硬上限，必切一刀
        let mut samples = vec![9000i16; n];
        let target = (SAMPLE_RATE as f64 * ASR_CHUNK_TARGET_SEC) as usize;
        let quiet_lo = target - SAMPLE_RATE as usize; // 目标点前后 1s 静音
        let quiet_hi = target + SAMPLE_RATE as usize;
        for s in samples.iter_mut().take(quiet_hi).skip(quiet_lo) {
            *s = 0;
        }
        let segs = find_segments(&samples, SAMPLE_RATE);
        let cut = segs[0].1;
        assert!(
            cut >= quiet_lo && cut <= quiet_hi,
            "切点 {cut} 应落在静音窗 [{quiet_lo}, {quiet_hi}] 内"
        );
    }
}
