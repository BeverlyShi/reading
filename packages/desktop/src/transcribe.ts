/**
 * transcribe.ts — 主进程里还留着的转写周边（识别本身 2026-12 搬进了知识库服务，见
 * @reading/core/service/node/transcribe/service.ts，界面经 transcribe.start 调）：
 *   - download_media：播客导入后后台只下载音频（未转写也能播放）；
 *   - write_transcript_cleanup：YouTube 字幕那条链路，界面清洗后一次事务回写（YouTube 取字幕要 yt-dlp，仍在主进程）；
 *   - allow_media_file：播放前放行 asset 协议（协议注册在主进程）；
 *   - remove_transcribe_cache：删转写原文时清缓存；
 *   - 给 youtube/media.ts 用的进度事件与落库小工具。
 * 缓存目录、指纹、路径校验与服务同一份（core 的 transcribe/media.ts）。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadMedia, writeSegments as writeSegmentsWith, type Segment } from '@reading/core/service/node/transcribe/dashscope';
import { cacheRoot, mediaFingerprint, probeMp3Truncation, sha1Short, validateMediaPath, workDir } from '@reading/core/service/node/transcribe/media';
import { registerCommand } from './commands';
import { dbExecute, executeBatch } from './db';
import { emit } from './ipc';
import { allowMediaFile } from './protocol';

export { sha1Short, workDir, validateMediaPath };
export type { Segment };

export function progress(phase: string, bookId: string, extra: Record<string, unknown> = {}): void {
  emit('transcribe-progress', { phase, bookId, ...extra });
}

export async function writeSegments(bookId: string, segments: Segment[]): Promise<void> {
  await writeSegmentsWith({ writeBatch: statements => executeBatch(statements) }, bookId, segments);
}

/** 导入播客后后台调：只下载、不转写（未转写也能播放） */
registerCommand('download_media', async a => {
  const { bookId, audioUrl } = a.input ?? {};
  const id = String(bookId ?? '');
  const { mediaPath } = await downloadMedia(
    {
      bookId: id,
      progress: (phase, extra) => progress(phase, id, extra),
      setMediaPath: p => dbExecute('UPDATE books SET media_path = ? WHERE id = ?', [p, id]),
    },
    String(audioUrl),
  );
  progress('done', bookId, { download: true });
  return { mediaPath };
});

/** 界面分批清洗后一次事务回写 clean_text / paragraph（YouTube 字幕链路） */
registerCommand('write_transcript_cleanup', async a => {
  const updates: Array<{ idx: number; cleanText: string; paragraph: number }> = a.updates ?? [];
  if (updates.length === 0) return;
  await executeBatch(
    updates.map(u => ({
      sql: 'UPDATE transcript_segments SET clean_text = ?, paragraph = ? WHERE book_id = ? AND idx = ?',
      params: [u.cleanText, u.paragraph, a.bookId, u.idx],
    })),
  );
});

/**
 * 删一本转写原文时清掉它在缓存里的东西：播客 / YouTube 下载的音频所在目录（media_path 落在缓存 transcribe/ 里才删），
 * 按指纹算出的转写缓存目录。用户自己的音视频文件不碰。
 */
registerCommand('remove_transcribe_cache', async a => {
  const mediaPath = String(a.mediaPath ?? '');
  if (!mediaPath) return;
  const root = path.resolve(cacheRoot(), 'transcribe');
  const inside = (p: string) => {
    const rel = path.relative(root, p);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
  };
  const dirs = new Set<string>();
  const parent = path.dirname(path.resolve(mediaPath));
  if (inside(parent)) dirs.add(parent);
  // 按指纹算的目录（抽出的音频与转写缓存）一并清：下载到缓存里的音频（YouTube 音频）也走本地转写，产物落在这里
  dirs.add(path.join(root, mediaFingerprint(mediaPath)));
  for (const dir of dirs) {
    if (inside(dir)) await fs.rm(dir, { recursive: true, force: true });
  }
});

/** 转写阅读器播放前调：只放行这一个文件给 asset 协议；顺带回文件修改时间（页头「录制于」用）与是不是半截 MP3 */
registerCommand('allow_media_file', async a => {
  const validated = await validateMediaPath(String(a.path));
  allowMediaFile(validated);
  allowMediaFile(String(a.path));
  const st = await fs.stat(validated).catch(() => null);
  return { mtimeMs: st ? Math.floor(st.mtimeMs) : null, truncation: await probeMp3Truncation(validated) };
});
