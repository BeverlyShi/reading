/**
 * wikiIndex — 全库内存索引（问题导向知识库 · 批 2a）。
 *
 * 实现在 @reading/core/wikiIndex（2026-12 搬进 core，知识库服务进程建索引用同一份）。界面这一侧只绑定界面的解析口径：
 * 原生主题文档的正文用编辑器那套 docToMarkdown（逐字节保真）、信封按界面口径校验（含资料夹）、模块在摘要里的名字跟界面语言。
 * 任务 9b 起界面不再建全库索引、不再读盘（索引由服务推来，见 stores/wikiIndexStore）；这里剩下的是草稿重算一页
 * （updateWikiIndexPage）、链接签名这类单页工具，以及给测试造数据的 buildWikiIndex。
 * 调用方的 import 一律不变。
 */

import {
  buildWikiIndex as coreBuildWikiIndex,
  isSourceSnapshotText as coreIsSourceSnapshotText,
  labelModules as coreLabelModules,
  linkSignature as coreLinkSignature,
  moveWikiIndexPage as coreMoveWikiIndexPage,
  updateWikiIndexPage as coreUpdateWikiIndexPage,
  withLegacySourcePages as coreWithLegacySourcePages,
  type IndexParser,
  type LegacyAwareWikiIndex,
  type ModuleLabels,
  type PageLayoutContext,
  type WikiIndex,
  type WikiIndexPorts,
} from '@reading/core/wikiIndex/build';
import { parseNativeTopic } from './nativeTopic';
import { docToMarkdown } from './markdownRoundtrip';
import i18n from '@/i18n';

export * from '@reading/core/wikiIndex/build';

const uiLabels: ModuleLabels = {
  photo: '',
  module: () => '',
};
// 按调用时的界面语言取（语言可以中途切换），所以用 getter
Object.defineProperty(uiLabels, 'photo', { get: () => i18n.t('editor:photoModule.title') });
uiLabels.module = title => (title
  ? i18n.t('editor:module.placeholderWithTitle', { title })
  : i18n.t('editor:module.placeholder'));

const uiParser: IndexParser = {
  native: text => {
    const native = parseNativeTopic(text);
    return native ? { head: native.head, body: docToMarkdown(native.doc) } : null;
  },
  envelope: parseNativeTopic,
  labels: uiLabels,
};

export function labelModules(body: string): string {
  return coreLabelModules(body, uiLabels);
}

export function isSourceSnapshotText(text: string): boolean {
  return coreIsSourceSnapshotText(text, uiParser);
}

export function linkSignature(rel: string, text: string, ctx?: PageLayoutContext): string {
  return coreLinkSignature(rel, text, ctx, uiParser);
}

export function withLegacySourcePages(index: WikiIndex, legacy: Array<{ rel: string; text: string }>): LegacyAwareWikiIndex {
  return coreWithLegacySourcePages(index, legacy, uiParser);
}

/**
 * 仅测试 / 对拍用：从内存盘按界面口径建一份索引（组件与派生函数的测试拿它造数据）。
 * 产品运行时界面不再自己建索引（任务 9b）——索引由知识库服务建、按批次推来，见 stores/wikiIndexStore。
 * src 里非测试代码不许调它（src/stores/__tests__/wikiIndexMirror.test.ts 守着）。
 */
export function buildWikiIndex(
  ports: WikiIndexPorts,
  opts: { bookLocations?: ReadonlyMap<string, string> } = {},
): Promise<WikiIndex> {
  return coreBuildWikiIndex(ports, { ...opts, parser: uiParser });
}

export function updateWikiIndexPage(prev: WikiIndex, rel: string, text: string, mtimeMs: number | null): WikiIndex {
  return coreUpdateWikiIndexPage(prev, rel, text, mtimeMs, uiParser);
}

export function moveWikiIndexPage(prev: WikiIndex, from: string, to: string, text: string, mtimeMs: number | null): WikiIndex {
  return coreMoveWikiIndexPage(prev, from, to, text, mtimeMs, uiParser);
}
