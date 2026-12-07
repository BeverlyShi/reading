/**
 * 契约版本（semver）。客户端连上服务时在握手里带上自己编译时的版本，服务按下面的规则判定：
 * - major 不同：拒绝连接（version_mismatch）。改名、删操作、改已有参数/结果的形状、改变更事件的形状都要升 major。
 * - minor：只加东西（新操作、新的可选参数、结果里新字段、新实体种类）。服务的 minor ≥ 客户端的 minor 才放行，
 *   这样老服务不会收到它不认识的新操作。
 * - patch：只改说明文字。
 *
 * 2026-12-07 起（架构 v2 任务 C3）冻结放宽：对外的 tools.* 与工具本身只加不改；其余内部操作可以和实现、调用方同一个 PR 改，
 * 改名删除也行，但要同时改完全部调用方、照上面的规则升版本，并在下面的版本记录与 docs/architecture/backend-api.md 第 11、12 节记一行。
 */
export const API_VERSION = '1.11.0';

/*
 * 版本记录
 * - 1.8.0：加 checkpoints.begin / end / undo（架构 v2 · W3：内置助手每轮检查点与撤销）。
 * - 1.11.0：架构 v2 任务 B5（界面删裸 SQL 通道）：settings.legacyGet / legacySet / legacyRemove（不进登记表的老行，键有白名单）；
 *   books.delete 落地（只管库里的行与派生索引，原文文件、图片等库外文件仍由界面清）。
 * - 1.10.0：架构 v2 任务 B5（工具不再回界面执行）：ui.appContext 加可选 full；加反向调用 ui.startTranscription、
 *   ui.transcribeState、ui.feedDirectory、ui.fetchFullContent。
 * - 1.9.0：架构 v2 任务 B4（界面剩下的零散读写归并进契约）：books.create / setContent / storedText / transcriptRows /
 *   findDuplicate / pendingText；books.patch 加 sourceUrl、totalChars、relPath、fileHash、filePath、format；books.savePages 加 failed；
 *   progress.addActiveSeconds；translations.list / save / delete；topics.legacyGroups；pages.reviewState；files.noteLocalChanges。
 * - 1.7.0：架构 v2 任务 B3：照片集的库读写 photos.*（list / albumVideos / albumSummary / createAlbum / addVideos / removeVideos）、
 *   阅读计时 progress.saveChapterRead。
 * - 1.6.0：加 files.reconcile（架构 v2 · W2：外部改动的对账从界面搬进服务，内置助手跑完 bash 也调它）。
 * - 1.5.0：订阅整体搬进服务（架构 v2 任务 B2）：feeds.add、feeds.refresh、feeds.setItemSaved、feeds.unseenCount；
 *   feeds.items 加可选 orderBy；feeds.update 的 patch 加可选 url；设置登记 rsshub_instance。
 * - 1.4.1：只改说明——models.usage 的总计改为全部历史（任务 B6 按天落库）。
 * - 1.4.0：加反向调用 ui.imagePreview、ui.renderPdfPage、ui.importInto（任务 14b，主题工具在服务里执行，看图、画 PDF 页、导入仍由界面做）。
 * - 1.3.0：wiki 索引给界面（任务 9b）：pages.refresh；pages.snapshot 结果加 root / sources；变更实体加 source、wikiFs。
 * - 1.2.0：transcribe.start 加可选参数 audioUrl、durationMs（任务 15，转写搬进服务）。
 * - 1.1.0：加流式操作（OpSpec.chunk、协议 chunk 消息、CallOptions.onChunk / HandlerContext.emit）与 models 领域
 *   （models.complete / stream / hasKey / agentModel / recordUsage / usage）。
 * - 1.0.0：首版（任务 1）。
 */

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

export function parseApiVersion(v: string): ParsedVersion | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

/** 服务（server）能否接待按 client 版本编译的客户端 */
export function isApiCompatible(server: string, client: string): boolean {
  const s = parseApiVersion(server);
  const c = parseApiVersion(client);
  if (!s || !c) return false;
  return s.major === c.major && s.minor >= c.minor;
}
