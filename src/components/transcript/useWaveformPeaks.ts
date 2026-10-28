/**
 * 音频波形峰值：Web Audio 解码后按桶取峰值（0–1）。
 *
 * 只给时长 ≤ 30 分钟的文件算——解码几小时的 mp3 太吃内存；更长的、或解码失败的返回 null，播放器退回普通进度条。
 * 解码用 3000Hz 的 OfflineAudioContext（Web Audio 允许的最低采样率），30 分钟双声道约 40MB；按 url 记在内存里，重进这页不再解码。
 */
import { useEffect, useState } from 'react';

export const WAVEFORM_MAX_MS = 30 * 60 * 1000;
const BARS = 160;
const DECODE_RATE = 3000;

const cache = new Map<string, number[] | null>();

function peaksOf(buffer: AudioBuffer, bars: number): number[] {
  const ch = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch.length / bars));
  const out: number[] = [];
  let max = 0;
  for (let b = 0; b < bars; b++) {
    let peak = 0;
    const end = Math.min(ch.length, (b + 1) * step);
    for (let i = b * step; i < end; i++) {
      const v = Math.abs(ch[i]);
      if (v > peak) peak = v;
    }
    out.push(peak);
    if (peak > max) max = peak;
  }
  return max > 0 ? out.map(v => v / max) : out;
}

async function decodePeaks(url: string, durationMs: number): Promise<number[] | null> {
  const OAC = typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : null;
  if (!OAC) return null;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const data = await resp.arrayBuffer();
  const length = Math.max(1, Math.ceil((durationMs / 1000) * DECODE_RATE));
  const ctx = new OAC(1, length, DECODE_RATE);
  const buffer = await ctx.decodeAudioData(data);
  return peaksOf(buffer, BARS);
}

/** url 为空、时长未知或超过 30 分钟返回 null；解码中也是 null */
export function useWaveformPeaks(url: string, durationMs: number | null): number[] | null {
  const eligible = !!url && durationMs != null && durationMs > 0 && durationMs <= WAVEFORM_MAX_MS;
  const [peaks, setPeaks] = useState<number[] | null>(() => (eligible ? cache.get(url) ?? null : null));

  useEffect(() => {
    if (!eligible) { setPeaks(null); return; }
    if (cache.has(url)) { setPeaks(cache.get(url) ?? null); return; }
    let cancelled = false;
    void decodePeaks(url, durationMs!)
      .catch(() => null)
      .then(p => {
        cache.set(url, p);
        if (!cancelled) setPeaks(p);
      });
    return () => { cancelled = true; };
  }, [url, eligible, durationMs]);

  return peaks;
}
