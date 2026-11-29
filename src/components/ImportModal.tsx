import { useState, useRef, useCallback, useEffect, useMemo, type DragEvent } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { Check, ChevronLeft, ChevronRight, FileText, Globe, Link2, LoaderCircle, Plus, Upload } from '@/components/ui/icons';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBookStore } from '@/stores/bookStore';
import { usePhotoStore } from '@/stores/photoStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { youTubeVideoIdOf } from '@/services/youtube';
import { pickBookFiles, pickImportPaths, importSubDir, isSupportedImportPath, getExtension } from '@/services/fileService';
import { importErrorText } from '@/services/importErrorMessages';
import * as svc from '@/services/bookService';
import { addAlbumVideos, createAlbum, scanImportPaths } from '@/services/photoService';
import type { ScanCategoryKind, ScanImportResult, ScanSkipReason } from '@/services/photoService';
import type { ParseSource } from '@/services/parsers/base';
import { refreshWikiViews } from '@/services/sources/bookFolders';
import { removeBookRefs, settleDuplicates, type DuplicateOutcome } from '@/services/sources/bookRefs';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { INBOX_DIR } from '@/services/wiki/wikiLayout';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { useWikiStore } from '@/stores/wikiStore';
import { isTauri } from '@/services/env';
import { pathForFile } from '@/platform';
import type { Book } from '@/types/book';

interface ImportModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 导入完成后只回传本次真正落库的 book IDs；重复与失败不会混入 */
  onImported?: (bookIds: string[]) => void | Promise<void>;
  /** 打开时直接停在「网址」页并填好这个地址（订阅面板里网址没找到订阅源，改当文章导入） */
  initialUrl?: string;
  /** 当前主题的 rel：「照片放进」只列这个主题里的照片集；不传列全部 */
  topicRel?: string;
  /** 主题即文件夹布局：导入的东西落进哪个文件夹（相对 wiki 根）；不传 = 待整理。老布局不起作用 */
  destDir?: string;
}

type Tab = 'file' | 'url';
/** pick 选文件 → scanning 清点 → review 清点面板 → importing 导入中 */
type Step = 'pick' | 'scanning' | 'review' | 'importing';

const KIND_LABEL_KEYS = ['doc', 'book', 'media', 'photo'] as const;
/** 主题即文件夹：任何格式都能放进来，多一个「其他文件」 */
const KIND_LABEL_KEYS_ANY = [...KIND_LABEL_KEYS, 'file'] as const;
/** 除照片外逐个走 importBook 的几类（视频音频不自动转写） */
const FILE_KINDS: ScanCategoryKind[] = ['video', 'audio', 'doc', 'book'];
const NEW_ALBUM = 'new';

const TABS = [
  { id: 'file', labelKey: 'modal.tabs.file', icon: FileText },
  { id: 'url', labelKey: 'modal.tabs.url', icon: Link2 },
] as const satisfies readonly { id: Tab; labelKey: string; icon: typeof FileText }[];

/** 提示里列几个文件名：最多两个，多了后面的文案带「等」 */
function nameList(titles: readonly string[], sep: string): string {
  return titles.slice(0, 2).join(sep);
}

export function ImportModal({ open, onOpenChange, onImported, initialUrl, topicRel, destDir }: ImportModalProps) {
  const { t } = useTranslation('import');
  const root = useWikiStore(s => s.root);
  /** 主题即文件夹布局：任何格式都收，一个文件一行；老布局照旧走照片集清点 */
  const anyFormat = isTauri() && isWikiLayoutV2(root);
  const { importBooks } = useBookStore();
  const books = useBookStore(s => s.books);
  const wikiIndex = useWikiIndexStore(s => s.index);
  const photoJobs = usePhotoStore(s => s.importing);
  const [tab, setTab] = useState<Tab>('file');
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const urlInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step>('pick');
  const [scan, setScan] = useState<ScanImportResult | null>(null);
  /** 清点面板里取消勾选的类 */
  const [off, setOff] = useState<Set<ScanCategoryKind>>(() => new Set());
  const [skipOpen, setSkipOpen] = useState(false);
  /** 「照片放进」：null = 按默认（同一文件夹以前导过就并入原照片集，否则新建） */
  const [dest, setDest] = useState<string | null>(null);
  /** 正在往里导照片的照片集（从 photoStore 取进度） */
  const [importAlbumId, setImportAlbumId] = useState<string | null>(null);
  /** 放进文件夹的进度：一批可能几千个文件 */
  const [fileProgress, setFileProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const busy = step === 'scanning' || step === 'importing';

  const reset = useCallback(() => {
    setStep('pick');
    setScan(null);
    setOff(new Set());
    setSkipOpen(false);
    setDest(null);
    setImportAlbumId(null);
    setFileProgress(null);
    setDragging(false);
    dragDepth.current = 0;
  }, []);

  const handleOpenChange = useCallback((next: boolean) => {
    if (!next && busy) return;
    if (!next) reset();
    onOpenChange(next);
  }, [busy, onOpenChange, reset]);

  /** 「照片放进」可选的已有照片集：当前主题里的；没有主题时列全部 */
  const albumOptions = useMemo(() => {
    if (step !== 'review') return [];
    const albums = books.filter(b => b.format === 'photos');
    if (!topicRel) return albums;
    const topicsOf = buildBookTopicIndex(wikiIndex);
    return albums.filter(b => topicsOf.get(b.id)?.includes(topicRel));
  }, [step, books, wikiIndex, topicRel]);

  const resolvedDest = dest
    ?? (scan?.existingAlbumId && albumOptions.some(a => a.id === scan.existingAlbumId) ? scan.existingAlbumId : NEW_ALBUM);

  // 带着网址打开：切到「网址」页、填好，光标进输入框，回车即导入
  useEffect(() => {
    if (!open || !initialUrl) return;
    setTab('url');
    setUrl(initialUrl);
    setTimeout(() => urlInputRef.current?.focus(), 0);
  }, [open, initialUrl]);

  // 扫描版 PDF 照常显示原页面，不打扰用户；助手读不了时才说
  const handleDeepParseError = useCallback(() => {}, []);

  const notifyImported = useCallback(async (bookIds: string[]) => {
    if (!bookIds.length || !onImported) return;
    try {
      await onImported(bookIds);
    } catch {
      // 原始资料已经成功落库；关联是后续动作，失败不能把导入误报成失败。
      toast.error(t('modal.linkTopicFailed'));
    }
  }, [onImported, t]);

  /** 原有的「只有文件」导入：过滤不支持的格式后整批走 importBooks */
  const importSources = useCallback(async (picked: ParseSource[]) => {
    if (!picked.length) return;
    // 冷门容器（mkv/webm 等）兜底：原生对话框已按扩展名过滤，但浏览器 accept 非强制/未来拖拽可能混入 → 拦下并提示
    const unsupported = picked.filter(s => !isSupportedImportPath(s.path));
    if (unsupported.length) {
      const exts = [...new Set(unsupported.map(s => '.' + getExtension(s.path)))].join(t('modal.listSeparator'));
      toast.error(t('modal.unsupportedFormat', { exts }));
    }
    const sources = picked.filter(s => isSupportedImportPath(s.path));
    if (!sources.length) return;
    setLoading(true);
    try {
      const results = await importBooks(sources, handleDeepParseError, undefined, { destDir });
      const importedIds = results.flatMap(result => result.book ? [result.book.id] : []);
      const added  = results.filter(r => r.book).length;
      const dupes  = results.filter(r => r.error === 'DUPLICATE').length;
      const failed = results.filter(r => r.error === 'PARSE_FAILED').length;
      if (added  > 0) toast.success(t('modal.importedFiles', { count: added }));
      if (dupes  > 0) toast.warning(t('modal.duplicateFiles', { count: dupes }));
      if (failed > 0) toast.error(t('modal.failedFiles', { count: failed }));
      await notifyImported(importedIds);
      if (added > 0) onOpenChange(false);
    } catch {
      toast.error(t('modal.importFailed'));
    } finally {
      setLoading(false);
    }
  }, [importBooks, handleDeepParseError, notifyImported, onOpenChange, t, destDir]);

  /** 按清点结果导入：照片进照片集，其余逐个落成原文（视频音频不自动转写），视频再登记进照片集 */
  const runPlan = useCallback(async (result: ScanImportResult, skipKinds: Set<ScanCategoryKind>, target: string) => {
    const filesOf = (kind: ScanCategoryKind) =>
      skipKinds.has(kind) ? [] : result.plan.categories.find(c => c.kind === kind)?.files ?? [];
    const bookStore = useBookStore.getState();
    setStep('importing');
    try {
      const photos = filesOf('photo');
      let album: Book | null = null;
      let createdAlbum = false;
      let photoCount = 0;
      let photoFailed = 0;
      if (photos.length > 0) {
        album = target !== NEW_ALBUM ? bookStore.books.find(b => b.id === target) ?? null : null;
        if (!album) {
          // 同一文件夹以前导过却选了新建：books.file_path 唯一，新照片集不能再占这个文件夹路径
          album = await createAlbum({
            title: result.suggestedName,
            sourceDir: result.existingAlbumId ? undefined : result.roots[0],
            destDir,
          });
          bookStore.addImportedBook(album);
          createdAlbum = true;
        }
        setImportAlbumId(album.id);
        const r = await usePhotoStore.getState().runImport({ albumId: album.id, files: photos, livePairs: result.plan.livePairs });
        photoCount = r.imported;
        photoFailed = r.failed.length;
      }

      const added: Book[] = [];
      const videos: Array<{ bookId: string; takenAt: number | null }> = [];
      let dupes = 0;
      let failed = 0;
      for (const kind of FILE_KINDS) {
        for (const path of filesOf(kind)) {
          try {
            const book = await svc.importBook(
              { type: 'path', path },
              (id, totalChars) => { useBookStore.getState().patchBook(id, { totalChars }); },
              handleDeepParseError,
              undefined,
              undefined,
              { destDir },
            );
            bookStore.addImportedBook(book);
            added.push(book);
            if (kind === 'video') videos.push({ bookId: book.id, takenAt: result.mtimes[path] ?? null });
          } catch (err) {
            if (String(err).includes('DUPLICATE')) dupes++;
            else failed++;
          }
        }
      }
      if (album && videos.length > 0) await addAlbumVideos(album.id, videos);

      if (album && photoCount > 0) {
        toast.success(
          t('modal.photosImported', { count: photoCount, album: album.title })
          + (added.length > 0 ? t('modal.photosImportedFiles', { count: added.length }) : ''),
        );
      } else if (added.length > 0) {
        toast.success(t('modal.importedFiles', { count: added.length }));
      }
      if (photoFailed > 0) toast.error(t('modal.photosFailed', { count: photoFailed }));
      if (dupes > 0) toast.warning(t('modal.duplicateFiles', { count: dupes }));
      if (failed > 0) toast.error(t('modal.failedFiles', { count: failed }));

      const ids = [...(album && (createdAlbum || photoCount > 0) ? [album.id] : []), ...added.map(b => b.id)];
      await notifyImported(ids);
      reset();
      onOpenChange(false);
    } catch (err) {
      console.error('[ImportModal] import plan failed:', err);
      toast.error(t('modal.importFailed'));
      reset();
    }
  }, [handleDeepParseError, notifyImported, onOpenChange, reset, t, destDir]);

  /**
   * 导入结果合成一条提示。重复的不打断用户：本主题已有的跳过，还在待整理的挪过来，别的主题里有的直接加引用，
   * 提示里给撤销（只撤销加上的引用）。
   */
  const announce = useCallback((imported: number, outcome: DuplicateOutcome) => {
    const sep = t('modal.listSeparator');
    const many = (items: readonly unknown[]) => items.length > 2;
    const parts: string[] = [];
    if (imported > 0) parts.push(t('modal.importedFiles', { count: imported }));
    if (outcome.refs.length > 0) {
      const name = nameList(outcome.refs.map(ref => ref.title), sep);
      const topics = new Set(outcome.refs.map(ref => ref.topic));
      const topic = outcome.refs[0].topic;
      parts.push(topics.size > 1
        ? t('modal.outcome.refMixed', { name })
        : t(many(outcome.refs) ? 'modal.outcome.refMany' : 'modal.outcome.refOne', { name, topic }));
    }
    if (outcome.moved.length > 0) {
      parts.push(t(many(outcome.moved) ? 'modal.outcome.movedMany' : 'modal.outcome.movedOne', { name: nameList(outcome.moved, sep) }));
    }
    if (outcome.same.length > 0) {
      parts.push(t(many(outcome.same) ? 'modal.outcome.sameMany' : 'modal.outcome.sameOne', { name: nameList(outcome.same, sep) }));
    }
    if (parts.length === 0) return;
    const wikiRoot = useWikiStore.getState().root;
    const rels = outcome.refs.map(ref => ref.rel);
    toast(parts.join(t('modal.outcome.sep')), rels.length > 0 && wikiRoot ? {
      action: {
        label: t('modal.outcome.undo'),
        onClick: () => { void removeBookRefs(wikiRoot, rels).then(refreshWikiViews); },
      },
    } : undefined);
  }, [t]);

  /** 放进主题文件夹：一个文件一行 books，文件夹保留原来的结构 */
  const runFilesPlan = useCallback(async (result: ScanImportResult, skipKinds: Set<ScanCategoryKind>) => {
    const files = result.plan.categories.filter(c => !skipKinds.has(c.kind)).flatMap(c => c.files);
    const wikiRoot = useWikiStore.getState().root;
    const base = destDir ?? INBOX_DIR;
    setStep('importing');
    setFileProgress({ done: 0, total: files.length });
    try {
      const added: Book[] = [];
      const duplicates: Array<{ bookId: string; destDir: string }> = [];
      let failed = 0;
      for (const [i, path] of files.entries()) {
        const sub = importSubDir(path, result.roots);
        const target = sub ? `${base}/${sub}` : base;
        try {
          added.push(await svc.importBook(
            { type: 'path', path },
            (id, totalChars) => { useBookStore.getState().patchBook(id, { totalChars }); },
            handleDeepParseError,
            undefined,
            undefined,
            { destDir: target, quiet: true },
          ));
        } catch (err) {
          const existing = (err as { existingBookId?: string }).existingBookId;
          if (existing) duplicates.push({ bookId: existing, destDir: target });
          else { failed++; console.warn('[ImportModal] import failed:', path, err); }
        }
        setFileProgress({ done: i + 1, total: files.length });
      }
      const bookStore = useBookStore.getState();
      for (const book of added) bookStore.addImportedBook(book);
      await refreshWikiViews();
      const known = useBookStore.getState().books;
      const hits = duplicates.flatMap(({ bookId, destDir: dir }) => {
        const book = known.find(item => item.id === bookId);
        return book ? [{ book, destDir: dir }] : [];
      });
      const outcome = wikiRoot && hits.length > 0
        ? await settleDuplicates(wikiRoot, hits)
        : { same: [], moved: [], refs: [] };
      announce(added.length, outcome);
      if (failed > 0) toast.error(t('modal.failedFiles', { count: failed }));
      await notifyImported(added.map(book => book.id));
      reset();
      onOpenChange(false);
    } catch (err) {
      console.error('[ImportModal] import files failed:', err);
      toast.error(t('modal.importFailed'));
      reset();
    }
  }, [announce, destDir, handleDeepParseError, notifyImported, onOpenChange, reset, t]);

  /** 选中 / 拖进来的路径：先清点；只有零散文件且没有照片的照旧走 importBooks */
  const handlePaths = useCallback(async (paths: string[]) => {
    if (!paths.length) return;
    const asSources = () => paths.map(path => ({ type: 'path', path }) satisfies ParseSource);
    setStep('scanning');
    let result: ScanImportResult | null;
    try {
      result = await scanImportPaths(paths, anyFormat ? 'files' : 'album');
    } catch (err) {
      console.error('[ImportModal] scan failed:', err);
      toast.error(t('modal.importFailed'));
      setStep('pick');
      return;
    }
    // 放进主题文件夹：散文件直接导，选了文件夹先看一眼清点
    if (result && anyFormat) {
      if (result.plan.categories.length === 0) {
        setStep('pick');
        return;
      }
      if (result.roots.length === 0) {
        await runFilesPlan(result, new Set());
        return;
      }
      setScan(result);
      setOff(new Set());
      setSkipOpen(false);
      setStep('review');
      return;
    }
    const kinds = new Set(result?.plan.categories.map(c => c.kind) ?? []);
    if (!result || (result.roots.length === 0 && !kinds.has('photo'))) {
      setStep('pick');
      await importSources(asSources());
      return;
    }
    // 只选了几张照片（可带视频）：不出面板，直接新建照片集导入
    if (result.roots.length === 0 && [...kinds].every(k => k === 'photo' || k === 'video')) {
      await runPlan(result, new Set(), NEW_ALBUM);
      return;
    }
    setScan(result);
    setOff(new Set());
    setSkipOpen(false);
    setDest(null);
    setStep('review');
  }, [anyFormat, importSources, runFilesPlan, runPlan, t]);

  const handleFileImport = useCallback(async () => {
    // 浏览器里拿不到本地路径，照旧走只选文件的老流程
    if (!isTauri()) {
      await importSources(await pickBookFiles());
      return;
    }
    await handlePaths(await pickImportPaths({ anyFormat }));
  }, [anyFormat, handlePaths, importSources]);

  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dragHandlers = {
    onDragEnter(e: DragEvent) {
      if (!hasFiles(e) || loading || busy) return;
      e.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver(e: DragEvent) {
      if (hasFiles(e)) e.preventDefault();
    },
    onDragLeave() {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      if (loading || busy) return;
      const paths = [...e.dataTransfer.files].map(f => pathForFile(f)).filter(Boolean);
      if (paths.length) void handlePaths(paths);
    },
  };

  const photoJob = importAlbumId ? Object.values(photoJobs).find(j => j.albumId === importAlbumId) : undefined;
  const photoCategory = scan?.plan.categories.find(c => c.kind === 'photo');
  const showDest = !anyFormat && !!photoCategory && !off.has('photo');
  const noneChecked = !scan || scan.plan.categories.every(c => off.has(c.kind));
  const toggleKind = (kind: ScanCategoryKind) => {
    setOff(prev => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };
  const skipWhy = (reason: ScanSkipReason, detail: string) =>
    t(`modal.scan.skip.${reason}.why`, { detail });
  const destLabel = (value: string) =>
    value === NEW_ALBUM
      ? t('modal.scan.destNew', { name: scan?.suggestedName ?? '' })
      : albumOptions.find(a => a.id === value)?.title ?? '';

  const handleUrlImport = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      toast.error(t('modal.invalidUrl'));
      return;
    }
    setLoading(true);
    try {
      const results = await importBooks(
        [{ type: 'path', path: trimmed }],
        handleDeepParseError,
        undefined,
        { destDir },
      );
      const result = results[0];
      if (result?.book) {
        // BEV-250：播客单集落 transcript，导入即后台转写；YouTube 视频也落 transcript，文字要用户自己点「提取文字」
        toast.success(youTubeVideoIdOf(result.book) ? t('modal.videoImported')
          : result.book.format === 'transcript' ? t('modal.podcastImported') : t('modal.articleImported'));
        setUrl('');
        await notifyImported([result.book.id]);
        onOpenChange(false);
      } else if (result?.error === 'DUPLICATE') {
        // 这个链接导入过：和文件一样，按它现在在哪决定跳过、挪过来还是加引用
        const existing = useBookStore.getState().books.find(book => book.id === result.existingBookId);
        const wikiRoot = useWikiStore.getState().root;
        if (anyFormat && existing && wikiRoot) {
          announce(0, await settleDuplicates(wikiRoot, [{ book: existing, destDir: destDir ?? INBOX_DIR }]));
          setUrl('');
          onOpenChange(false);
        } else {
          toast.warning(t('modal.duplicateUrl'));
        }
      } else {
        toast.error(importErrorText(result?.errorMessage, t('modal.parseUrlFailed')));
      }
    } catch (err) {
      toast.error(importErrorText(String(err), t('modal.networkFailed')));
    } finally {
      setLoading(false);
    }
  }, [url, importBooks, handleDeepParseError, notifyImported, onOpenChange, t, destDir, anyFormat, announce]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !loading) handleUrlImport();
  }, [handleUrlImport, loading]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="size-3.5 text-fg-2" />
            {t('modal.title')}
          </DialogTitle>
        </DialogHeader>

        {/* Tab switcher with underline indicator */}
        {step === 'pick' && <div className="relative flex border-b border-border">
          {TABS.map(({ id, labelKey, icon: Icon }) => (
            <button
              key={id}
              className={`relative flex-1 flex items-center justify-center gap-2 py-2.5 text-xs transition-colors duration-150 ${
                tab === id
                  ? 'text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => {
                setTab(id);
                if (id === 'url') setTimeout(() => urlInputRef.current?.focus(), 0);
              }}
              disabled={loading}
            >
              <Icon className="size-3.5" />
              {t(labelKey)}
            </button>
          ))}
          <span
            className="absolute bottom-0 h-[2px] bg-foreground rounded-full transition-all duration-300 ease-out"
            style={{
              left: tab === 'file' ? '0%' : '50%',
              width: '50%',
            }}
          />
        </div>}

        {/* File import panel */}
        {step === 'pick' && tab === 'file' && (
          <div className="flex flex-col gap-4 py-1">
            <button
              onClick={handleFileImport}
              disabled={loading}
              {...dragHandlers}
              className={`group flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed py-8 px-4 transition-colors duration-150 hover:border-foreground/25 hover:bg-hover disabled:opacity-50 disabled:cursor-not-allowed ${
                dragging ? 'border-foreground/40 bg-hover' : 'border-border'
              }`}
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-hover transition-colors duration-150 group-hover:bg-muted">
                <Upload className="size-4 text-muted-foreground" />
              </div>
              <div className="flex flex-col items-center gap-1">
                <p className="text-ui text-foreground">{t('modal.clickToChoose')}</p>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {(anyFormat ? KIND_LABEL_KEYS_ANY : KIND_LABEL_KEYS).map(kind => (
                    <span
                      key={kind}
                      className="inline-flex items-center rounded-md border border-border px-2 py-0.5 text-meta text-muted-foreground"
                    >
                      {t(`modal.kinds.${kind}`)}
                    </span>
                  ))}
                </div>
              </div>
            </button>
            {loading && (
              <div className="flex items-center justify-center gap-2 text-ui text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" />
                {t('modal.importing')}
              </div>
            )}
          </div>
        )}

        {(step === 'scanning' || step === 'importing') && (
          <div className="flex items-center justify-center gap-2 py-12 text-ui text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {step === 'scanning'
              ? t('modal.scan.scanning')
              : fileProgress
                ? t('modal.scan.importingFiles', { done: fileProgress.done, total: fileProgress.total })
                : photoJob
                  ? t('modal.scan.importingPhotos', { done: photoJob.done, total: photoJob.total })
                  : t('modal.importing')}
          </div>
        )}

        {/* 清点面板：每类一行勾选 + 自动跳过 + 照片放进哪个照片集 */}
        {step === 'review' && scan && (
          <div className="flex flex-col gap-3.5">
            <button
              type="button"
              onClick={reset}
              className="-ml-1.5 inline-flex h-6 w-fit items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronLeft className="size-3" />
              {t('modal.scan.back')}
            </button>
            <div role="list" className="flex flex-col gap-2.5">
              {scan.plan.categories.map(c => {
                const on = !off.has(c.kind);
                return (
                  <button
                    key={c.kind}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => toggleKind(c.kind)}
                    className={`flex w-full items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 text-left transition-colors hover:bg-hover ${
                      on ? '' : 'text-muted-foreground'
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`grid size-3.5 flex-none place-items-center rounded-xs border transition-colors ${
                        on ? 'border-foreground bg-foreground text-background' : 'border-input'
                      }`}
                    >
                      {on && <Check className="size-2.5" />}
                    </span>
                    <span className="min-w-0 flex-1 text-ui">{t(`modal.scan.kind.${c.kind}`)}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{c.count}</span>
                  </button>
                );
              })}
              {scan.plan.skips.length > 0 && (
                <div className="rounded-md bg-hover">
                  <button
                    type="button"
                    aria-expanded={skipOpen}
                    onClick={() => setSkipOpen(v => !v)}
                    className="flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-ui hover:bg-hover"
                  >
                    <ChevronRight
                      className={`size-3 text-muted-foreground transition-transform duration-150 ${skipOpen ? 'rotate-90' : ''}`}
                    />
                    <span className="flex-1">{t('modal.scan.skipped')}</span>
                  </button>
                  {skipOpen && (
                    <div className="flex flex-col gap-1.5 pb-3 pl-9 pr-3">
                      {scan.plan.skips.map(sk => (
                        <div key={sk.reason} className="flex gap-2 text-xs">
                          <span className="min-w-24 flex-none">{t(`modal.scan.skip.${sk.reason}.name`)}</span>
                          <span className="flex-1 text-muted-foreground">{skipWhy(sk.reason, sk.detail)}</span>
                          <span className="text-muted-foreground tabular-nums">{sk.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {showDest && (
              <div className="flex items-center gap-2.5 px-0.5">
                <span className="flex-none text-xs text-muted-foreground">{t('modal.scan.dest')}</span>
                <Select value={resolvedDest} onValueChange={v => { if (typeof v === 'string') setDest(v); }}>
                  <SelectTrigger className="h-7 min-w-0 flex-1" aria-label={t('modal.scan.dest')}>
                    <SelectValue className="truncate">{(v: string) => destLabel(v)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NEW_ALBUM}>{destLabel(NEW_ALBUM)}</SelectItem>
                    {albumOptions.map(a => (
                      <SelectItem key={a.id} value={a.id}>{a.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => handleOpenChange(false)}>{t('modal.scan.cancel')}</Button>
              <Button disabled={noneChecked} onClick={() => void (anyFormat ? runFilesPlan(scan, off) : runPlan(scan, off, resolvedDest))}>
                {t('modal.scan.import')}
              </Button>
            </div>
          </div>
        )}

        {/* URL import panel */}
        {step === 'pick' && tab === 'url' && (
          <div className="flex flex-col gap-3 py-1">
            <p className="text-ui text-muted-foreground">{t('modal.urlHint')}</p>
            <div className="relative">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
              <Input
                ref={urlInputRef}
                placeholder="https://example.com/article"
                value={url}
                onChange={e => setUrl(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={loading}
                className="pl-9"
              />
            </div>
            <Button
              onClick={handleUrlImport}
              disabled={loading || !url.trim()}
              className="w-full"
            >
              {loading
                ? <><LoaderCircle className="size-3.5 mr-2 animate-spin" />{t('modal.fetching')}</>
                : t('modal.importArticle')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
