/**
 * 转写用的本机媒体处理：缓存目录、文件指纹、路径校验、抽音频（macOS afconvert）、读时长、MP3 半截检测。
 * 从 desktop/src/transcribe.ts 搬来（任务 15），服务进程与主进程（YouTube 下音频）共用。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { APP_IDENTIFIER } from '../../../paths.js';
import {
  detectMp3Truncation,
  fingerprintSource,
  id3v2TagSize,
  parseAfinfoDuration,
  type MediaTruncation,
} from '../../../transcribe/index.js';
import { tr } from '../../../uiLang.js';

export const MEDIA_EXTS = ['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'];

export function sha1Short(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

/** 本地媒体文件的指纹：路径 + 大小 + 修改时间（秒）+ 模型；读不了文件就只按路径 */
export function mediaFingerprint(mediaPath: string): string {
  try {
    const st = statSync(mediaPath);
    return sha1Short(fingerprintSource(`${mediaPath}|${st.size}|${Math.floor(st.mtimeMs / 1000)}`));
  } catch {
    return sha1Short(fingerprintSource(mediaPath));
  }
}

/** 和 Tauri 的 app_cache_dir 同一个位置，老缓存接着用。测试可用 READING_CACHE_DIR 改 */
export function cacheRoot(): string {
  if (process.env.READING_CACHE_DIR) return process.env.READING_CACHE_DIR;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', APP_IDENTIFIER);
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), APP_IDENTIFIER);
  }
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), APP_IDENTIFIER);
}

export async function workDir(fp: string): Promise<string> {
  const dir = path.join(cacheRoot(), 'transcribe', fp);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** 校验媒体路径：解开软链、必须是普通文件、扩展名在白名单 */
export async function validateMediaPath(p: string): Promise<string> {
  let real: string;
  try {
    real = await fs.realpath(p);
  } catch (e) {
    throw new Error(tr(`无法规范化路径 '${p}': ${(e as Error).message}`, `Failed to resolve path '${p}': ${(e as Error).message}`));
  }
  const st = await fs.stat(real);
  if (!st.isFile()) throw new Error(tr(`路径不是常规文件: ${real}`, `Path is not a regular file: ${real}`));
  const ext = path.extname(real).slice(1).toLowerCase();
  if (!MEDIA_EXTS.includes(ext)) throw new Error(tr(`不支持的媒体格式: .${ext}`, `Unsupported media format: .${ext}`));
  return real;
}

function runAfconvert(fmtArgs: string[], input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/afconvert', [...fmtArgs, input, output], (err, _stdout, stderr) => {
      if (err) {
        reject(
          new Error(
            tr(
              `afconvert 抽音频失败（该文件可能无音轨）: ${String(stderr).trim() || err.message}`,
              `afconvert failed to extract audio (the file may have no audio track): ${String(stderr).trim() || err.message}`,
            ),
          ),
        );
      } else resolve();
    });
  });
}

/** 抽出来的音频：m4a 体积小、优先上传；wav 16k 单声道兜底 */
export interface ExtractedAudio {
  m4a: string;
  wav: string;
}

/** 抽音频的实现（测试替换成直接拷文件，CI 上没有 afconvert） */
export type AudioExtractor = (mediaPath: string, dir: string) => Promise<ExtractedAudio>;

/** 抽音频：返回 (m4a 可播放音频, wav 16k 单声道)。命中缓存跳过 */
export const extractAudio: AudioExtractor = async (mediaPath, dir) => {
  if (process.platform !== 'darwin') {
    throw new Error(tr('本地视频/音频转写目前只支持 macOS', 'Local video/audio transcription is only supported on macOS for now'));
  }
  const wav = path.join(dir, 'audio_16k_mono.wav');
  const m4a = path.join(dir, 'audio.m4a');
  if (!existsSync(wav)) await runAfconvert(['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1'], mediaPath, wav);
  if (!existsSync(m4a)) {
    // 单声道 aac：体积比 wav 小一个数量级；失败不致命，回退上传 wav
    await runAfconvert(['-f', 'm4af', '-d', 'aac', '-c', '1'], mediaPath, m4a).catch(() => {});
  }
  return { m4a, wav };
};

/** 读音频时长（毫秒）：macOS 用 afinfo，读不到返回 null */
export function probeDurationMs(file: string): Promise<number | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise(resolve => {
    execFile('/usr/bin/afinfo', [file], (err, stdout) => {
      resolve(err ? null : parseAfinfoDuration(String(stdout)));
    });
  });
}

/** 只读 MP3 开头判断是不是半截文件（只看文件头，几 MB 的封面标签也不用读进来）；读不了或不是 MP3 返回 null */
export async function probeMp3Truncation(file: string): Promise<MediaTruncation | null> {
  if (path.extname(file).toLowerCase() !== '.mp3') return null;
  try {
    const handle = await fs.open(file, 'r');
    try {
      const { size } = await handle.stat();
      const head = Buffer.alloc(10);
      await handle.read(head, 0, 10, 0);
      const audioStart = id3v2TagSize(head);
      const audio = Buffer.alloc(8192);
      const { bytesRead } = await handle.read(audio, 0, audio.length, audioStart);
      return detectMp3Truncation(audio.subarray(0, bytesRead), size - audioStart);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** fetch 的报错只说「fetch failed」，真正的原因（ECONNRESET、超时、证书）在 cause 里 */
export function errorDetail(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause = (e as Error & { cause?: unknown }).cause;
  if (!cause) return e.message;
  const code = (cause as { code?: string }).code;
  const message = cause instanceof Error ? cause.message : String(cause);
  return `${e.message}（${[code, message].filter(Boolean).join(' ')}）`;
}
