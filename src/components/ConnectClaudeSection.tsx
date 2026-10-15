import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { isTauri } from '@/services/env';

/** Claude 里添加自定义连接器时填的地址（中转的 MCP 端点） */
export const RELAY_MCP_URL = 'https://mcp.readingwiki.com/mcp';

type RelayState = 'connected' | 'connecting' | 'disconnected';

interface RelayStatus {
  state: RelayState;
  since: number;
}

interface PairingCode {
  code: string;
  /** Unix 毫秒 */
  expires_at: number;
}

const DOT_CLASS: Record<RelayState, string> = {
  connected: 'bg-success',
  connecting: 'bg-warning',
  disconnected: 'bg-muted-foreground/40',
};

async function copyText(text: string, done: string, failed: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error(failed);
  }
}

/**
 * 「连接 Claude」：云端中转的连接状态 + 配对码 + 三行指引（MCP 云端中转 批 1）。
 * 状态由 Rust relay_client 维护：初读 relay_status，之后听 `relay-status` 事件。
 * 配对码打开即申请一次（10 分钟有效，再申请作废旧码），过期后显示「已过期」可重新生成。
 */
export function ConnectClaudeSection() {
  const { t } = useTranslation(['settings', 'common']);
  const [state, setState] = useState<RelayState>('disconnected');
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [expired, setExpired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    invoke<RelayStatus>('relay_status')
      .then(status => { if (!cancelled) setState(status.state); })
      .catch(err => console.warn('[relay] failed to read status:', err));
    listen<RelayStatus>('relay-status', event => setState(event.payload.state))
      .then(fn => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(err => console.warn('[relay] failed to listen for status:', err));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const requestCode = useCallback(async () => {
    if (!isTauri()) return;
    setLoading(true);
    setError('');
    try {
      const next = await invoke<PairingCode>('relay_request_pairing_code');
      setPairing(next);
      setExpired(next.expires_at <= Date.now());
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void requestCode(); }, [requestCode]);

  useEffect(() => {
    if (!pairing || expired) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, pairing.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing, expired]);

  const regenerate = (
    <button
      type="button"
      onClick={() => void requestCode()}
      disabled={loading}
      className="text-foreground hover:underline underline-offset-2 disabled:opacity-50"
    >
      {t('connectClaude.regenerate')}
    </button>
  );

  return (
    <div>
      <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('connectClaude.heading')}</p>

      <div className="flex items-center gap-1.5 mb-2" data-testid="relay-status">
        <span className={`size-1.5 rounded-full shrink-0 ${DOT_CLASS[state]}`} />
        <span className="text-[11px] text-muted-foreground">{t(`connectClaude.status.${state}`)}</span>
      </div>

      {pairing ? (
        <>
          <div className="flex gap-1.5 items-center">
            <div className="flex-1 h-7 px-2 rounded-md bg-muted/30 flex items-center min-w-0">
              <span
                aria-label={t('connectClaude.codeLabel')}
                className={`text-base font-mono tracking-widest tabular-nums ${expired ? 'line-through text-muted-foreground' : ''}`}
              >
                {pairing.code}
              </span>
            </div>
            <button
              type="button"
              disabled={expired}
              onClick={() => void copyText(pairing.code, t('connectClaude.codeCopied'), t('connectClaude.copyFailed'))}
              className="h-7 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground disabled:opacity-50"
            >
              {t('common:copy')}
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1.5">
            {expired ? t('connectClaude.expired') : t('connectClaude.validFor')} · {regenerate}
          </p>
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          {error ? (
            <>
              {t('connectClaude.codeFailed', { error })} ·{' '}
              <button
                type="button"
                onClick={() => void requestCode()}
                disabled={loading}
                className="text-foreground hover:underline underline-offset-2 disabled:opacity-50"
              >
                {t('connectClaude.retry')}
              </button>
            </>
          ) : t('connectClaude.codeLoading')}
        </p>
      )}

      <div className="mt-3 space-y-1 text-[11px] text-muted-foreground leading-relaxed">
        <p>{t('connectClaude.step1')}</p>
        <p className="flex items-center gap-1.5 flex-wrap">
          <span>{t('connectClaude.step2')}</span>
          <code className="font-mono text-foreground">{RELAY_MCP_URL}</code>
          <button
            type="button"
            onClick={() => void copyText(RELAY_MCP_URL, t('connectClaude.urlCopied'), t('connectClaude.copyFailed'))}
            className="text-foreground hover:underline underline-offset-2"
          >
            {t('common:copy')}
          </button>
        </p>
        <p>{t('connectClaude.step3')}</p>
      </div>
    </div>
  );
}
