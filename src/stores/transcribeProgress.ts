/**
 * transcribeProgress.ts — BEV-216 转写进度的「视图态」派生（纯函数，零运行时依赖）。
 * 独立成模块：让单测无需 import bookStore（会牵入 pdfjs 等重依赖）。
 */
import type { TranscribeProgress } from '@/services/transcriptionService';

export interface TranscribeView {
  phase: string;
  /** 0–100；-1 = 沿用上一个百分比（asr_sentence 只更新句数、不动进度） */
  percent: number;
  label: string;
}

/** 把 Rust 的 transcribe-progress 事件映射成卡片可显示的进度。 */
export function deriveProgress(p: TranscribeProgress): TranscribeView {
  const n = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
  switch (p.phase) {
    case 'extract':
      return { phase: p.phase, percent: 5, label: '抽取音频中…' };
    // BEV-258 本地链路：抽出的音频上传百炼临时存储（换 oss:// 链接喂带 diarization 的录音文件识别）
    case 'upload':
      return { phase: p.phase, percent: 8, label: '上传音频中…' };
    // BEV-250 播客远端链路：下载远端音频
    case 'download':
      return { phase: p.phase, percent: 8, label: '下载音频中…' };
    case 'chunked':
      return { phase: p.phase, percent: 10, label: `准备转写 ${n(p.segments)} 段` };
    case 'asr': {
      // 本地链路带 done/total（逐段）；播客远端链路无（异步任务整文件一把过）→ 显示「提交转写」
      if (p.total == null) return { phase: p.phase, percent: 15, label: '提交转写任务…' };
      const done = n(p.done);
      const total = n(p.total, 1);
      const percent = total > 0 ? Math.min(99, Math.round((done / total) * 100)) : 10;
      return { phase: p.phase, percent, label: `转写中 ${done}/${total} 段` };
    }
    // BEV-250 播客远端链路：轮询云端异步任务（不确定进度，固定显示推进）
    case 'asr_polling':
      return { phase: p.phase, percent: 55, label: '云端识别中…' };
    case 'asr_sentence':
      return { phase: p.phase, percent: -1, label: `转写中…已 ${n(p.sentences)} 句` };
    case 'cache_hit':
      return { phase: p.phase, percent: 95, label: '命中缓存…' };
    case 'writing':
      return { phase: p.phase, percent: 98, label: '写入中…' };
    case 'done':
      return { phase: p.phase, percent: 100, label: '转写完成' };
    default:
      return { phase: p.phase, percent: 0, label: '处理中…' };
  }
}
