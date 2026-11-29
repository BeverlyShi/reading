/**
 * transcribeProgress.ts — BEV-216 转写进度的「视图态」派生（纯函数，只依赖 i18n 取阶段文案）。
 * 独立成模块：让单测无需 import bookStore（会牵入 pdfjs 等重依赖）。
 */
import type { TranscribeProgress } from '@/services/transcriptionService';
import i18n from '@/i18n';
import { NOTE_NO_DIARIZATION_OVER_2H } from '@reading/core/transcribe';

export interface TranscribeView {
  phase: string;
  /** 0–100；-1 = 沿用上一个百分比（asr_sentence 只更新句数、不动进度） */
  percent: number;
  label: string;
  /** 附加提示（如超过两小时没有区分说话人），整个转写过程里保留 */
  note?: string;
}

/** 把主进程的 transcribe-progress 事件映射成卡片可显示的进度。 */
export function deriveProgress(p: TranscribeProgress): TranscribeView {
  const n = (v: unknown, d = 0) => (typeof v === 'number' ? v : d);
  switch (p.phase) {
    case 'extract':
      return { phase: p.phase, percent: 5, label: i18n.t('import:transcribe.phase.extract') };
    // BEV-258 本地链路：抽出的音频上传百炼临时存储（换 oss:// 链接喂带 diarization 的录音文件识别）
    case 'upload':
      return { phase: p.phase, percent: 8, label: i18n.t('import:transcribe.phase.upload') };
    // BEV-250 播客远端链路：下载远端音频；YouTube 下纯音频时带下载百分比（进度条停在抽音频之前，只在文案里报）
    case 'download':
      return typeof p.percent === 'number'
        ? { phase: p.phase, percent: 4, label: i18n.t('import:transcribe.phase.downloadPercent', { percent: p.percent }) }
        : { phase: p.phase, percent: 8, label: i18n.t('import:transcribe.phase.download') };
    // YouTube：先找视频自带的字幕
    case 'subtitles':
      return { phase: p.phase, percent: 3, label: i18n.t('import:transcribe.phase.subtitles') };
    case 'chunked':
      return { phase: p.phase, percent: 10, label: i18n.t('import:transcribe.phase.chunked', { count: n(p.segments) }) };
    case 'asr': {
      // 本地链路带 done/total（逐段）；播客远端链路无（异步任务整文件一把过）→ 显示「提交转写」
      if (p.total == null) {
        const view: TranscribeView = { phase: p.phase, percent: 15, label: i18n.t('import:transcribe.phase.submit') };
        if (p.note === NOTE_NO_DIARIZATION_OVER_2H) view.note = i18n.t('import:transcribe.noDiarizationOver2h');
        return view;
      }
      const done = n(p.done);
      const total = n(p.total, 1);
      const percent = total > 0 ? Math.min(99, Math.round((done / total) * 100)) : 10;
      return { phase: p.phase, percent, label: i18n.t('import:transcribe.phase.asr', { done, total }) };
    }
    // BEV-250 播客远端链路：轮询云端异步任务（不确定进度，固定显示推进）
    case 'asr_polling':
      return { phase: p.phase, percent: 55, label: i18n.t('import:transcribe.phase.polling') };
    case 'asr_sentence':
      return { phase: p.phase, percent: -1, label: i18n.t('import:transcribe.phase.sentences', { count: n(p.sentences) }) };
    case 'cache_hit':
      return { phase: p.phase, percent: 95, label: i18n.t('import:transcribe.phase.cacheHit') };
    case 'writing':
      return { phase: p.phase, percent: 98, label: i18n.t('import:transcribe.phase.writing') };
    case 'done':
      return { phase: p.phase, percent: 100, label: i18n.t('import:transcribe.phase.done') };
    default:
      return { phase: p.phase, percent: 0, label: i18n.t('import:transcribe.phase.processing') };
  }
}
