/**
 * prompts/transcript.ts — 转写清洗的 prompt：补标点 + 分自然段。
 * 正文在 @reading/core/transcribe（服务里的转写与界面的 YouTube 字幕清洗共用），这里只留再导出。
 */
export { buildCleanupPrompt } from '@reading/core/transcribe';
