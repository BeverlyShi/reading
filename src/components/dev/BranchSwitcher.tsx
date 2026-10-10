import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';

interface BranchInfo {
  name: string;
  sha: string;
  subject: string;
  committedAt: number;
}

interface PreviewGitState {
  isPreview: boolean;
  headSha: string;
  currentBranch: string | null;
  dirty: boolean;
  branches: BranchInfo[];
}

interface SwitchResult {
  rustChanged: boolean;
  newSha: string;
}

const BADGE_CLASS =
  'fixed bottom-1.5 right-2 z-[9999] select-none rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white/90';

/**
 * Dev-only 分支切换器（BEV：预览 app 内切换分支）。
 * 常驻预览 app（`_preview` worktree）里角标可点，展开列出本地分支并切换（HMR/自动重编译接管刷新）。
 * 非预览环境（如主仓库跑 dev）或 preview_git_state 调用失败时退化为纯展示，行为等同原静态角标。
 */
export function BranchSwitcher() {
  const { t } = useTranslation('app');
  const [state, setState] = useState<PreviewGitState | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const fetchState = () => {
    invoke<PreviewGitState>('preview_git_state')
      .then(s => {
        setState(s);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  };

  useEffect(() => {
    fetchState();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const clickable = !failed && !!state?.isPreview;

  const label =
    state?.currentBranch ??
    (state?.headSha ? state.headSha.slice(0, 7) : undefined) ??
    import.meta.env.VITE_GIT_BRANCH ??
    'dev';

  const handleToggle = () => {
    if (!clickable) return;
    const next = !open;
    setOpen(next);
    if (next) fetchState();
  };

  const handleSwitch = async (branch: string) => {
    if (switching) return;
    setSwitching(true);
    try {
      const result = await invoke<SwitchResult>('preview_switch', { branch });
      setOpen(false);
      toast(
        result.rustChanged
          ? t('branchSwitcher.switchedRust', { branch })
          : t('branchSwitcher.switchedHmr', { branch })
      );
      fetchState();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitching(false);
    }
  };

  const sortedBranches = state
    ? [...state.branches].sort((a, b) => {
        if (a.name === 'main') return -1;
        if (b.name === 'main') return 1;
        return b.committedAt - a.committedAt;
      })
    : [];

  return (
    <div ref={rootRef}>
      {open && clickable && (
        <div className="fixed bottom-6 right-2 z-[9999] max-h-64 w-56 overflow-y-auto rounded bg-black/85 p-1 font-mono text-[10px] text-white/90 shadow-lg">
          {sortedBranches.map(b => {
            const isCurrent = b.name === state?.currentBranch;
            return (
              <button
                key={b.name}
                type="button"
                disabled={isCurrent || switching}
                onClick={() => handleSwitch(b.name)}
                title={b.subject}
                className={
                  'block w-full truncate rounded px-1.5 py-1 text-left ' +
                  (isCurrent
                    ? 'cursor-default bg-white/20 text-white'
                    : 'cursor-pointer text-white/80 hover:bg-white/10')
                }
              >
                {b.name}
                <span className="ml-1 text-white/50">{b.subject}</span>
              </button>
            );
          })}
        </div>
      )}
      <div
        onClick={handleToggle}
        title={clickable ? t('branchSwitcher.clickToSwitch') : t('branchSwitcher.devBranch')}
        className={BADGE_CLASS + (clickable ? ' cursor-pointer' : ' pointer-events-none')}
      >
        {label}
      </div>
    </div>
  );
}
