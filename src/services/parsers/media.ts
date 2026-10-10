import type { BookParser, ParseSource, QuickParseResult, DeepParseResult } from './base';
import { MEDIA_EXTENSIONS } from '../fileService';

/**
 * MediaParser — 视频/音频「转写」内容的导入解析器（BEV-209 / 子1 BEV-214）。
 *
 * 本阶段只把媒体文件登记成一等内容（format='transcript'），**不做任何转写**：
 *  - quickParse：标题 = 文件名（去扩展名），记录 mediaPath（原文件路径，仅引用、不复制）。
 *    刻意不设 rawText / seedText —— importBook 据此不会触发轻量 AI 分类（transcript 的「解析中→AI 归类」
 *    生命周期另由 BEV-216 实现）。
 *  - deepParse：no-op（totalChars=0，不抛错）—— 抽音频 + ASR 转写留给 BEV-215。
 *
 * 受支持的媒体扩展名单一来源在 fileService.MEDIA_EXTENSIONS（导入对话框与本解析器共用，避免漂移）。
 */

function fileNameNoExt(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? path;
  return name.replace(/\.[^.]+$/, '');
}

export class MediaParser implements BookParser {
  readonly supportedExtensions = MEDIA_EXTENSIONS;

  async quickParse(source: ParseSource): Promise<QuickParseResult> {
    return {
      title: fileNameNoExt(source.path) || '未命名媒体', // i18n-exception: 落库的书名兜底值，不随界面语言变
      author: '',
      language: '',
      coverData: null,
      toc: [],
      format: 'transcript',
      mediaPath: source.path,
      // 不设 rawText/seedText —— 不触发 AI 分类，转写完成后（BEV-215/216）再处理
    };
  }

  async deepParse(_source: ParseSource): Promise<DeepParseResult> {
    // 转写（抽音频 + ASR）属 BEV-215；本阶段不产生任何文本
    return { totalChars: 0 };
  }
}
