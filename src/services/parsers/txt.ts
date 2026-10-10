import type { BookParser, ParseSource, QuickParseResult, DeepParseResult } from './base';

/**
 * TxtParser — 纯文本导入解析器（对话内导入 · 决策 1/12）。
 *
 * 刻意**不新增 format 值**：读出纯文本后按 `format='article'` 落库，复用文章那条既有链路——
 * content_raw 存正文、quickParse 后立即触发轻量 AI 分类、ArticleReader 的 plainTextToHtml
 * 兜底把纯文本排成段落。新开一个 format 要动 DB schema、阅读器分流、卡片图标三处，
 * 换来的只是一个标签。
 *
 * 编码：一律按 UTF-8 解码（TextDecoder 非严格模式，坏字节落 U+FFFD 而不是抛错）——
 * 遇到 GBK 之类的旧编码会显示乱码，但导入不会失败，用户看得见问题也留得住文件。
 */

function fileNameNoExt(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? path;
  return name.replace(/\.[^.]+$/, '');
}

async function readText(source: ParseSource): Promise<string> {
  if (source.type === 'file') return source.file.text();
  // readFile 而不是 readTextFile：前者已在 capabilities 里放行（epub/pdf 走同一条），
  // 解码交给 TextDecoder，不为一个新命令再开一份权限
  const { readFile } = await import('@tauri-apps/plugin-fs');
  const bytes = await readFile(source.path);
  return new TextDecoder('utf-8').decode(bytes);
}

export class TxtParser implements BookParser {
  readonly supportedExtensions = ['txt'] as const;

  async quickParse(source: ParseSource): Promise<QuickParseResult> {
    const text = await readText(source);
    return {
      title: fileNameNoExt(source.path) || '未命名文本', // i18n-exception: 落库的书名兜底值，不随界面语言变
      author: '',
      language: '',
      coverData: null,
      toc: [],
      format: 'article',
      // 纯文本不以 '<' 开头，importBook 的 stripHtml 分支据此原样喂给轻量 AI
      rawText: text,
    };
  }

  async deepParse(source: ParseSource): Promise<DeepParseResult> {
    // 正文已在 quickParse 拿全（content_raw 也已落库），这里只补字数统计
    const text = await readText(source).catch(() => '');
    return { totalChars: text.length };
  }
}
