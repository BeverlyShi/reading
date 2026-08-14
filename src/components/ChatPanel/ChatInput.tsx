import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { BookOpen, CornerDownRight, Send, X, Sparkles, Paperclip, Upload } from 'lucide-react';
import { cn } from '@/lib/utils';
import { pickBookFiles } from '@/services/fileService';
import { getExtension } from '@/services/fileService';
import type { EnvironmentChip } from './chatUtils';
import { AttachmentChip } from './components/AttachmentChip';
import {
  acceptAttachments,
  attachmentOf,
  readFileSize,
  subscribeFileDrop,
  type ChatAttachment,
} from './attachments';

interface ChatInputProps {
  contextText: string | null;
  onRemoveContext: () => void;
  onSend: (text: string, attachments: ChatAttachment[]) => void;
  placeholder?: string;
  /** S5 BEV-132：从画布节点「深入追问」带入的锚点（label 用于 chip 展示）；非空时输入框聚焦 */
  anchor?: { label: string } | null;
  /** 取消锚点（点 chip 上的 ✕） */
  onRemoveAnchor?: () => void;
  /** BEV-134：修正态——此时输入框文字用于「重出草图」而非提问（驱动聚焦；占位提示另由 correctionReady 控制） */
  correctionMode?: boolean;
  /** BEV-144：草图（预览）是否已生成完毕——仅生成完成后才把占位提示切到「修正这张草图」；生成中保持普通提问占位 */
  correctionReady?: boolean;
  /** 一次性引导提示：仅在首张草图刚出来时显示，之后靠占位提示，不再常驻 */
  correctionHint?: boolean;
  /** 禁用输入（如草图重出 / 落库进行中——单轮护栏） */
  disabled?: boolean;
  /** 挂载即聚焦（新建临时会话：焦点直接落输入框，用户可以马上打字） */
  focusOnMount?: boolean;
  /** 初始文字（多 Session 草稿回填）：只在挂载时取一次，切会话靠外层换 key 重挂 */
  initialValue?: string;
  /** 文字变化（含发送后清空）：外层据此把草稿按会话记在内存里 */
  onValueChange?: (text: string) => void;
  /** 当前环境（主题名 + 在读书名）；只读展示，缺省则整行不渲染 */
  env?: EnvironmentChip | null;
}

export function ChatInput({
  contextText,
  onRemoveContext,
  onSend,
  placeholder = '向本书提问...',
  anchor = null,
  onRemoveAnchor,
  correctionMode = false,
  correctionReady = false,
  correctionHint = false,
  disabled = false,
  focusOnMount = false,
  initialValue = '',
  onValueChange,
  env,
}: ChatInputProps) {
  const [value, setValue] = useState(initialValue);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 附件（决策 3）：回形针选文件 / 拖文件进面板都落到这里，发送时随消息带走并清空
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [dropActive, setDropActive] = useState(false);
  // 拖放订阅是全局的（webview 级），但只有当前挂载的这枚输入框该收——用 ref 读最新列表，
  // 避免把 attachments 塞进 effect 依赖导致每加一枚 chip 就重订阅一次
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const addPaths = useCallback(async (paths: string[]) => {
    const { accepted, rejected } = acceptAttachments(attachmentsRef.current, paths);
    if (rejected.length > 0) {
      const exts = [...new Set(rejected.map(p => '.' + getExtension(p)))].join('、');
      toast.error(`暂不支持该格式（${exts}），目前支持 epub/pdf/txt 与 mp4/mov/m4a/mp3/wav`);
    }
    if (accepted.length === 0) return;
    // 先上屏再补体积：stat 是一次 IPC，chip 不该等它
    setAttachments(prev => [...prev, ...accepted.map(p => attachmentOf(p))]);
    for (const path of accepted) {
      const size = await readFileSize(path);
      if (size === undefined) continue;
      setAttachments(prev => prev.map(a => (a.path === path && a.size === undefined ? { ...a, size } : a)));
    }
  }, []);

  // 能不能收下这次投放：只判「这个输入框此刻是不是真的露在用户面前」，不碰指针坐标
  // （坐标不可靠，见 subscribeFileDrop 的注释）。
  // 挂在带 data-agent-panel 标记的面板里 → 以面板的 aria-hidden 为准（浮窗关着时不收，
  // 否则文件会被悄悄塞进一个看不见的输入框）；没有这个标记（将来 ChatInput 被挂到别处）
  // → 退回「自己可见即可收」，不因为缺一个标记就整条链路失灵。
  const rootRef = useRef<HTMLDivElement>(null);
  const isDroppable = useCallback(() => {
    const root = rootRef.current;
    if (!root) return false;
    const panel = root.closest('[data-agent-panel]');
    if (panel) return panel.getAttribute('aria-hidden') !== 'true';
    return root.offsetParent !== null;
  }, []);

  useEffect(() => {
    if (disabled) return;
    return subscribeFileDrop({
      isDroppable,
      onOver: () => setDropActive(true),
      onLeave: () => setDropActive(false),
      onDrop: paths => {
        setDropActive(false);
        void addPaths(paths);
        textareaRef.current?.focus();
      },
    });
  }, [addPaths, disabled, isDroppable]);

  const handlePick = useCallback(async () => {
    if (disabled) return;
    const picked = await pickBookFiles();
    // 浏览器兜底给的是 {type:'file'}（path 只有文件名），桌面端才是真实绝对路径；
    // 只有后者能交给导入工具，前者一律忽略（决策 10：本功能桌面端 only）
    await addPaths(picked.filter(s => s.type === 'path').map(s => s.path));
    textareaRef.current?.focus();
  }, [addPaths, disabled]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  useEffect(() => {
    if (contextText) {
      textareaRef.current?.focus();
    }
  }, [contextText]);

  // 锚点 / 修正态设入时聚焦输入框，引导用户直接打字（新建的临时会话同理）
  useEffect(() => {
    if (anchor || correctionMode || focusOnMount) textareaRef.current?.focus();
  }, [anchor, correctionMode, focusOnMount]);

  // BEV-134：一次性引导提示——首次出现后 3 秒自动隐去（之后只靠占位提示）
  const [hintVisible, setHintVisible] = useState(false);
  useEffect(() => {
    if (!correctionHint) { setHintVisible(false); return; }
    setHintVisible(true);
    const t = setTimeout(() => setHintVisible(false), 3000);
    return () => clearTimeout(t);
  }, [correctionHint]);

  const autoResize = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  // 草稿回填是绕过 onChange 直接进 state 的，高度得补一次，否则多行草稿只露出一行
  useEffect(() => {
    if (initialValue && textareaRef.current) autoResize(textareaRef.current);
  }, [initialValue, autoResize]);

  const handleSend = useCallback(() => {
    if (disabled) return;
    const trimmed = value.trim();
    // 只带附件不打字也能发（「导入这个」这句话交给 agent 去问），与原型一致
    if (!trimmed && attachments.length === 0) return;
    onSend(trimmed, attachments);
    setValue('');
    setAttachments([]);
    onValueChange?.('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [value, attachments, onSend, disabled, onValueChange]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !disabled;
  const truncate = (t: string, max = 60) =>
    t.length > max ? t.slice(0, max) + '...' : t;

  // BEV-144：占位提示只在草图生成完毕、且输入可交互时才切到「修正这张草图」——
  // 点「提炼到画布」到草图出来之前（生成中，disabled）保持普通提问占位，不提前冒出修正提示。
  const effectivePlaceholder = correctionReady && !disabled
    ? '说一句修正这张草图，例如「神经炎症和海马体是并列的，别串成链」'
    : placeholder;

  return (
    <div ref={rootRef} className="relative px-4 py-3">
      {/* 拖放遮罩（决策 3）：盖住整块输入区，文案与原型一致 */}
      {dropActive && (
        <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2
                        rounded-xl border-2 border-dashed border-brand bg-brand/[0.08] backdrop-blur-[1px]">
          <Upload className="h-6 w-6 text-brand" />
          <span className="text-sm font-semibold text-brand">松开以添加到对话</span>
          <span className="text-[11px] text-muted-foreground">支持 PDF / EPUB / TXT / 音视频</span>
        </div>
      )}
      {/* BEV-134：一次性引导提示——首张草图出来时出现，3 秒后自动隐去，之后靠占位提示 */}
      {hintVisible && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-2 transition-opacity duration-300">
          <Sparkles size={14} className="shrink-0 text-primary" />
          <span className="flex-1 truncate text-xs text-foreground/80">
            说一句就能重出整张图
          </span>
        </div>
      )}
      {/* S5 BEV-132：追问锚点 chip——表示「这次提问将从画布节点 X 发起」 */}
      {anchor && (
        <div className="flex items-center gap-2 rounded-lg border border-anchor/30 bg-anchor/10 px-3 py-2 mb-2">
          <CornerDownRight size={14} className="shrink-0 text-anchor" />
          <span className="flex-1 truncate text-xs text-anchor">
            追问节点：{truncate(anchor.label)}
          </span>
          <button
            onClick={onRemoveAnchor}
            className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-anchor hover:bg-anchor/20 transition-colors"
            aria-label="取消追问锚点"
          >
            <X size={12} />
          </button>
        </div>
      )}
      {contextText && (
        // BEV-142 方案 A：蓝色左竖线 + 引文一行，去掉外框/引号/琥珀色，安静不抢戏
        <div className="flex items-center gap-2 pr-2 py-1.5 mb-2">
          <span className="w-[3px] self-stretch shrink-0 rounded-full bg-brand" />
          <span className="flex-1 min-w-0 truncate text-xs leading-snug text-foreground/70">
            {truncate(contextText)}
          </span>
          <button
            onClick={onRemoveContext}
            className="shrink-0 w-[18px] h-[18px] flex items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground transition-colors"
            aria-label="移除上下文"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* 环境行：这次提问以什么为背景，发送前一眼可见（只读，不给下拉——范围仍由 Agent 判断）。
          主题情境下主题与在读的书合成一行「主题 · 在读《书名》」，长书名截断、全名进 title。 */}
      {env && (env.topic || env.readingBook) && (
        <div className="mb-2 flex">
          <span className="inline-flex h-[22px] max-w-full items-center gap-1 rounded-full border border-border/60 px-2 text-[11px] text-muted-foreground">
            <BookOpen className="h-3 w-3 shrink-0" />
            {env.topic && (
              <span className="min-w-0 truncate" title={env.topic}>{env.topic}</span>
            )}
            {env.topic && env.readingBook && <span aria-hidden className="shrink-0">·</span>}
            {env.readingBook && (
              <span className="min-w-0 truncate" title={env.readingBook}>在读《{env.readingBook}》</span>
            )}
          </span>
        </div>
      )}

      {/* 待发送附件：发送前一眼看清这次带了什么，× 可逐枚撤掉 */}
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {attachments.map(a => (
            <AttachmentChip key={a.id} attachment={a} onRemove={removeAttachment} />
          ))}
        </div>
      )}

      {/* 统一 composer：textarea 与发送按钮共用一个圆角容器，按钮浮于右下角内部。
          flex items-center + 容器 min-h：单行时 textarea 被垂直居中，
          多行时容器随内容长高，文本仍从顶部自然流动。 */}
      <div
        className={cn(
          // BEV-142 方案 A：闲时浅灰填充无边框；聚焦时白底 + 1px 品牌钴蓝描边 + 淡柔光 ring（token 化，深色自适应）
          'relative flex items-center min-h-[48px] rounded-2xl border border-transparent bg-muted/50',
          'transition-[background-color,border-color,box-shadow] duration-200',
          'focus-within:bg-background focus-within:border-brand',
          'focus-within:ring-[3px] focus-within:ring-brand/10',
        )}
      >
        {/* 回形针（决策 17）：直接弹系统选文件对话框，不弹书架那个导入弹窗 */}
        <button
          type="button"
          onClick={() => void handlePick()}
          disabled={disabled}
          title="添加附件（PDF / EPUB / TXT / 音视频）"
          aria-label="添加附件"
          className={cn(
            'absolute left-2 top-1/2 h-7 w-7 -translate-y-1/2 rounded-full',
            'flex items-center justify-center text-muted-foreground transition-colors',
            'hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-40',
          )}
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <textarea
          ref={textareaRef}
          value={value}
          onChange={e => {
            setValue(e.target.value);
            onValueChange?.(e.target.value);
            autoResize(e.target);
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          rows={1}
          placeholder={effectivePlaceholder}
          style={{ scrollbarWidth: 'none' }}
          className={cn(
            'flex-1 resize-none bg-transparent outline-none',
            // 左侧给回形针让出位置（原型 padding-left 42px）
            'py-2 pl-10 pr-12',
            'text-sm leading-relaxed text-foreground',
            'max-h-[140px]',
            'placeholder:text-muted-foreground/50',
          )}
        />
        <button
          onClick={handleSend}
          disabled={!canSend}
          className={cn(
            'absolute top-1/2 -translate-y-1/2 right-2 w-8 h-8 flex items-center justify-center rounded-full',
            'transition-all duration-150',
            canSend
              ? 'bg-brand text-white shadow-sm hover:bg-brand/90 active:scale-90'
              : 'bg-muted-foreground/10 text-muted-foreground/40 cursor-default',
          )}
          aria-label="发送"
        >
          <Send size={15} className="-ml-px" />
        </button>
      </div>
    </div>
  );
}
