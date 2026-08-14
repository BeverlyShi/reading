import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { renameSession } from '@/services/agentV2/persistence/sessionStore';
import { setActiveSessionId } from '@/services/agentV2/session/activeSession';
import { useAgentSessionUiStore } from '@/stores/agentSessionUiStore';
import { groupSessions, relativeTime } from './sessionUiHelpers';

/** 重命名标题上限（同交互 demo 的 maxlength） */
const TITLE_MAX_LENGTH = 42;

interface SessionSwitcherProps {
  /** 当前选中的会话 id（= convKey） */
  activeId: string;
  /** 新建临时会话（不写库，首条消息才落历史）；由 useChatPanel 提供，与标题栏「＋」共用 */
  onNewSession: () => void;
  /** 删除某个会话（按 id）；删非当前会话不许动当前视图，落点逻辑都在 useChatPanel 里 */
  onDeleteSession: (id: string) => void | Promise<void>;
}

/**
 * SessionSwitcher — 面板标题即会话切换入口（多 Session UI）。
 *
 * 结构：标题触发按钮（当前会话名 + chevron，临时会话带「未保存」徽标）
 *   + 历史 popover（搜索 / 今天·过去 7 天·更早分组 / 行状态点 / 行菜单）
 *   + 重命名与删除确认两个 Dialog。
 *
 * popover 刻意用面板内的绝对定位而不是 Radix/base-ui 的浮层：面板本身是个 fixed 浮窗，
 * 门户到 body 的浮层会被 GlobalAgentDock 的「点面板外部即关闭」判成外部点击。
 * 列表数据只从 store 的缓存读，每次打开刷新一遍；增删改后也刷新。
 */
export function SessionSwitcher({ activeId, onNewSession, onDeleteSession }: SessionSwitcherProps) {
  const sessions = useAgentSessionUiStore(s => s.sessions);
  const tempSessionId = useAgentSessionUiStore(s => s.tempSessionId);
  const runningSessionId = useAgentSessionUiStore(s => s.runningSessionId);
  const unread = useAgentSessionUiStore(s => s.unread);
  const refreshSessions = useAgentSessionUiStore(s => s.refreshSessions);
  const clearUnread = useAgentSessionUiStore(s => s.clearUnread);
  const clearTempSession = useAgentSessionUiStore(s => s.clearTempSession);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const isTemp = tempSessionId === activeId;
  const activeTitle = isTemp ? '新对话' : (sessions.find(s => s.id === activeId)?.title ?? '未命名会话');

  // 列表首次可见前就要有数据：标题栏本身就在读它（不然一进来标题是「未命名会话」）
  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const openPopover = useCallback(() => {
    setQuery('');
    setMenuFor(null);
    setOpen(true);
    void refreshSessions();
    // 打开即可搜：等 popover 挂上再聚焦
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [refreshSessions]);

  // 外部点击关闭（含行菜单）。用 mousedown 与 GlobalAgentDock 同口径，避免拖拽类交互误判。
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && rootRef.current?.contains(target)) return;
      setOpen(false);
      setMenuFor(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  // Esc 先归 popover：GlobalAgentDock 在 document 上也挂了 Esc 关面板，一次 Esc 不该关两层。
  // 捕获阶段拦截 + 停止传播，与那边给 Dialog 的让位是同一条规矩（那边靠 data-slot 判断）。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (menuFor) { setMenuFor(null); return; }
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, menuFor]);

  const handleSwitch = useCallback((id: string) => {
    setOpen(false);
    setMenuFor(null);
    if (id === activeId) return;
    // 切走时把没发过消息的临时会话丢掉（它从来没写过库，无需清理）
    clearTempSession();
    setActiveSessionId(id);
    clearUnread(id);
  }, [activeId, clearTempSession, clearUnread]);

  const handleNew = useCallback(() => {
    setOpen(false);
    setMenuFor(null);
    onNewSession();
  }, [onNewSession]);

  const handleRenameConfirm = useCallback(async () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (!title) return;
    setRenaming(null);
    await renameSession(renaming.id, title);
    void refreshSessions();
  }, [renaming, refreshSessions]);

  const keyword = query.trim().toLowerCase();
  const filtered = keyword ? sessions.filter(s => s.title.toLowerCase().includes(keyword)) : sessions;
  const groups = groupSessions(filtered);

  return (
    <div ref={rootRef} className="flex min-w-0 items-center">
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openPopover())}
        aria-expanded={open}
        title={activeTitle}
        className={cn(
          'flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 -ml-1.5 transition-colors',
          'hover:bg-foreground/[0.06]',
          open && 'bg-foreground/[0.06]',
        )}
      >
        <span className="truncate text-sm font-semibold text-foreground/80">{activeTitle}</span>
        {isTemp && (
          <span className="shrink-0 rounded-full bg-[var(--canvas-accent)]/10 px-1.5 text-[10px] font-medium text-[var(--canvas-accent)]">
            未保存
          </span>
        )}
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        // 定位基准是 ChatPanel 根容器（relative）：面板 overflow-hidden，浮层必须留在面板内。
        // data-session-popover：popover 在 DOM 上是标题栏的子节点，标题栏兼作拖动把手，
        // 这个标记让它别把「点搜索框 / 点会话行」当成拖面板。
        <div
          data-session-popover
          onMouseDown={e => {
            // 点到 popover 里别的地方就收起行菜单（点菜单本身除外，否则 mousedown 先把它拆了）
            if (!(e.target as HTMLElement).closest?.('[data-row-menu]')) setMenuFor(null);
          }}
          // select-text：标题栏整体 select-none（拖动把手），搜索框里得能正常选字
          className="absolute inset-x-2 top-[46px] z-30 flex max-h-[70%] select-text flex-col overflow-hidden rounded-xl border border-border bg-background shadow-lg"
        >
          <div className="shrink-0 border-b border-border/60 p-2.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] font-semibold text-foreground/80">历史会话</span>
              <button
                type="button"
                onClick={handleNew}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--canvas-accent)]/10 px-2 py-1 text-[11px]
                           font-medium text-[var(--canvas-accent)] transition-colors hover:bg-[var(--canvas-accent)]/20"
              >
                <Plus className="h-3 w-3" /> 新对话
              </button>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
              <Input
                ref={searchRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜索会话标题"
                className="h-8 pl-7 text-xs"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {groups.length === 0 ? (
              <p className="px-2 py-8 text-center text-xs text-muted-foreground/70">
                {keyword ? '没有找到匹配的会话' : '还没有历史会话'}
              </p>
            ) : groups.map(group => (
              <div key={group.key}>
                <div className="px-2 pb-1 pt-2 text-[10px] font-semibold tracking-wide text-muted-foreground/60">
                  {group.label}
                </div>
                {group.sessions.map(session => {
                  const running = runningSessionId === session.id;
                  return (
                    <div
                      key={session.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSwitch(session.id)}
                      onKeyDown={e => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        handleSwitch(session.id);
                      }}
                      className={cn(
                        'group relative flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 transition-colors',
                        session.id === activeId ? 'bg-[var(--canvas-accent)]/10' : 'hover:bg-foreground/[0.04]',
                      )}
                    >
                      {/* 状态点：运行中转圈 / 有未读实心点 / 其余一颗安静的灰点 */}
                      {running ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--canvas-accent)]" />
                      ) : (
                        <span
                          aria-hidden
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            unread.has(session.id) ? 'bg-[var(--canvas-accent)]' : 'bg-muted-foreground/30',
                          )}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground/85">{session.title}</span>
                          {running && <span className="shrink-0 text-[10px] text-[var(--canvas-accent)]">运行中</span>}
                        </div>
                        <div className="mt-0.5 text-[10px] text-muted-foreground/60">
                          {relativeTime(session.lastActiveAt)}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="会话操作"
                        aria-expanded={menuFor === session.id}
                        onClick={e => {
                          e.stopPropagation();
                          setMenuFor(prev => (prev === session.id ? null : session.id));
                        }}
                        className={cn(
                          'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/70',
                          'transition-colors hover:bg-foreground/[0.08] hover:text-foreground',
                          menuFor === session.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                        )}
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>

                      {menuFor === session.id && (
                        <div
                          data-row-menu
                          onClick={e => e.stopPropagation()}
                          className="absolute right-2 top-8 z-10 w-28 overflow-hidden rounded-lg border border-border bg-popover p-1 shadow-md"
                        >
                          <button
                            type="button"
                            onClick={() => { setMenuFor(null); setRenaming({ id: session.id, title: session.title }); }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] text-foreground/80 transition-colors hover:bg-foreground/[0.06]"
                          >
                            <Pencil className="h-3 w-3" /> 重命名
                          </button>
                          <button
                            type="button"
                            onClick={() => { setMenuFor(null); setDeleting({ id: session.id, title: session.title }); }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] text-danger transition-colors hover:bg-danger/10"
                          >
                            <Trash2 className="h-3 w-3" /> 删除会话
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 重命名：标题只帮用户在历史里认出这段讨论，不影响检索范围与记忆 */}
      <Dialog open={renaming !== null} onOpenChange={o => { if (!o) setRenaming(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <DialogTitle className="text-base font-semibold tracking-[-0.005em]">重命名会话</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] leading-relaxed text-foreground/70">
            标题只帮助你在历史中识别这段讨论，不会改变会话的记忆与检索范围。
          </DialogDescription>
          <Input
            autoFocus
            value={renaming?.title ?? ''}
            maxLength={TITLE_MAX_LENGTH}
            onChange={e => setRenaming(prev => (prev ? { ...prev, title: e.target.value } : prev))}
            onKeyDown={e => { if (e.key === 'Enter') void handleRenameConfirm(); }}
            className="mt-3 h-9"
          />
          <div className="mt-4 flex justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setRenaming(null)}
              className="rounded-lg border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleRenameConfirm()}
              disabled={!renaming?.title.trim()}
              className="rounded-lg border border-brand bg-brand px-4 py-1.5 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              保存
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删除某个会话（行菜单入口）：与标题栏那颗删除按钮同一套口径，只是 id 不同 */}
      <Dialog open={deleting !== null} onOpenChange={o => { if (!o) setDeleting(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[340px] gap-0 p-[18px] rounded-xl">
          <div className="flex flex-col items-center text-center">
            <div className="mb-2 flex items-center justify-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger/10">
                <Trash2 className="h-4 w-4 text-danger" />
              </span>
              <DialogTitle className="text-base font-semibold tracking-[-0.005em]">删除这段会话？</DialogTitle>
            </div>
            <DialogDescription className="text-[13px] leading-relaxed text-foreground/70">
              「{deleting?.title}」的全部消息与 Agent 记住的内容都会删除，不可恢复。已提炼到画布的内容不受影响。
            </DialogDescription>
            <div className="mt-4 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setDeleting(null)}
                className="rounded-lg border border-border px-4 py-1.5 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.04]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = deleting?.id;
                  setDeleting(null);
                  setOpen(false);
                  if (id) void onDeleteSession(id);
                }}
                className="rounded-lg border border-danger/40 px-4 py-1.5 text-[13px] font-semibold text-danger transition-colors hover:bg-danger/10"
              >
                删除
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
