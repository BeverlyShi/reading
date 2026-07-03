import type { CSSProperties, Dispatch, RefObject, SetStateAction } from 'react';
import type { Book, ReaderSettings, ReaderTheme } from '@/types/book';
import type { BubbleState, SelectionParams } from '@/types/translation';
import type { CanvasScope } from '@/services/canvasService';
import type { Citation } from '@/services/aiChatService';
import type { ReaderHandle } from '@/types/reader';
import type { ParseSource } from '@/services/parsers/base';
import type { EpubLocation } from '@/hooks/useEpub';
import type { GlassBundle, ResizeOverlayStyle } from './glass';

/**
 * ReaderPage 容器 hook（useReaderPage）的返回视图模型：视图层所需的一切。
 * 按关注点分组（identity / settings / toc / panel / epub / chrome / glass / bubble / non-epub），
 * 视图组件只接收一个 `vm` prop 并各取所需——最小化 prop 布线，与「纯搬家」目标一致。
 */
export interface ReaderViewModel {
  // ── identity / mode ─────────────────────────────────────────────────────
  book: Book;                       // 仅当 bookMissing=false 时有效（index.tsx 已守卫）
  bookMissing: boolean;             // 书不存在：index 渲染「书籍不存在」兜底，不进任何视图
  bookId: string;
  embedded?: boolean;
  onClose: () => void;
  onCloseSidebar?: () => void;
  chatCanvasScope?: CanvasScope;
  source: ParseSource | null;       // epub 打不开时 index 走「无法打开此书」兜底

  // ── settings（原始值 + 更新器；非 epub 分支直接用）───────────────────────
  readerSettings: ReaderSettings;
  updateSettings: (patch: Partial<ReaderSettings>) => void;

  // ── epub 实时渲染值 + 设置处理（epub 分支设置面板用）─────────────────────
  fontFamily: string;
  fontSize: number;
  theme: ReaderTheme;
  handleFontFamily: (v: string) => void;
  handleFontSize: (n: number) => void;
  handleTheme: (t: ReaderTheme) => void;

  // ── 设置抽屉 + API Key 草稿 ───────────────────────────────────────────────
  settingsOpen: boolean;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  apiKeyDraft: string;
  setApiKeyDraft: Dispatch<SetStateAction<string>>;
  proxyTokenDraft: string;
  setProxyTokenDraft: Dispatch<SetStateAction<string>>;
  handleSaveApiKey: () => void;
  handleSaveProxyToken: () => Promise<void>;

  // ── TOC ───────────────────────────────────────────────────────────────────
  tocOpen: boolean;
  setTocOpen: Dispatch<SetStateAction<boolean>>;
  activeHref: string | null;
  displayToAnchor: (href: string) => Promise<void>;

  // ── 章节 / 进度 ────────────────────────────────────────────────────────────
  chapterLabel: string;

  // ── 左栏对话面板 ──────────────────────────────────────────────────────────
  leftPanelOpen: boolean;
  setLeftPanelOpen: Dispatch<SetStateAction<boolean>>;
  leftWidth: number;
  setLeftWidth: (w: number) => void;
  persistPanelWidths: () => void;
  resetLeftWidth: () => void;
  resizing: boolean;
  setResizing: (v: boolean) => void;
  inspiredText: string | null;
  handleInspire: (text?: string) => void;
  handleCitationJump: (citation: Citation) => Promise<void>;

  // ── epub 视图状态 ─────────────────────────────────────────────────────────
  containerRef: RefObject<HTMLDivElement | null>;
  ready: boolean;
  error: string | null;
  location: EpubLocation | null;
  goNext: () => void;
  goPrev: () => void;
  themeBg: string;
  themeFg: string;
  coverPhase: 'show' | 'fade' | 'done';
  isResizing: boolean;
  immersive: boolean;

  // ── 外壳交互（chrome）─────────────────────────────────────────────────────
  navVisible: boolean;
  showNav: () => void;
  scheduleHide: () => void;
  leftBtnVisible: boolean;
  rightBtnVisible: boolean;
  showLeftBtn: () => void;
  hideLeftBtn: () => void;
  showRightBtn: () => void;
  hideRightBtn: () => void;

  // ── glass 样式 ────────────────────────────────────────────────────────────
  glass: GlassBundle['glass'];
  glassIconStyle: CSSProperties;
  glassBarStyle: CSSProperties;
  resizeOverlay: ResizeOverlayStyle;

  // ── 尺寸测量用 ref ────────────────────────────────────────────────────────
  readerAreaRef: RefObject<HTMLDivElement | null>;
  contentAreaRef: RefObject<HTMLDivElement | null>;

  // ── 选区气泡 ──────────────────────────────────────────────────────────────
  bubble: BubbleState;
  handleSelected: (params: SelectionParams) => void;
  handleActionBarTranslate: () => Promise<void>;
  handleActionBarSave: () => Promise<void>;
  handleSaveTranslation: () => Promise<void>;
  handleRetryTranslation: () => Promise<void>;
  closeBubble: () => void;

  // ── 非 epub（PDF / 文章 / 纯文本）─────────────────────────────────────────
  nonEpubReaderRef: RefObject<ReaderHandle | null>;
  nonEpubProgress: number;
  nonEpubCurPage: number;
  handleNonEpubProgress: (position: string, pct: number) => void;
}

/** 视图组件统一接收的单 prop。 */
export interface ReaderViewProps {
  vm: ReaderViewModel;
}
