/**
 * AgentWidget.tsx — 内置助手：右下角悬浮球（beUI Voice Orb，样式不改）+ 点开的悬浮面板。
 *
 * 面板关着时球旁边出进度（正在做什么）或「需要你确认 / 等你回答」。面板里：标题栏（历史对话、新对话、关闭）、
 * 消息区、输入框（Enter 发送、生成中可以补充一句、停止）、模型下拉。只在 Electron 版里挂（见 App.tsx）。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronLeft, Clock, PencilLine, Search, SquarePen, Trash2, X } from 'lucide-react';
import { AGENT_MODEL_IDS, type PageChange } from '@reading/core/agent';
import { confirmDialog } from '@/lib/nativeDialog';
import { AGENT_MODEL_LABELS } from '@/services/agentService';
import { useAgentStore, type AgentBlock } from '@/stores/agentStore';
import { AgentMessages } from './AgentMessages';
import './agent.css';

/** 开页之后把改动的那段滚到视口中间并闪一下（anchor 是那段的原文，可能带 Markdown 记号） */
function flashAnchor(anchor: string) {
  const needle = anchor
    .split('\n').map(l => l.trim()).find(Boolean)
    ?.replace(/^(#{1,6}\s+|[-*+>]\s+|\d+\.\s+)/, '')
    .replace(/[*_`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  if (!needle) return;
  let tries = 0;
  const tick = () => {
    const candidates = [...document.querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, td, blockquote')]
      .filter(el => !el.closest('.ag-root') && (el.textContent ?? '').replace(/\s+/g, ' ').includes(needle));
    const el = candidates.sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
    if (!el) {
      if (++tries < 15) setTimeout(tick, 300);
      return;
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('cite-flash');
    void el.offsetWidth;
    el.classList.add('cite-flash');
    setTimeout(() => el.classList.remove('cite-flash'), 1200);
  };
  setTimeout(tick, 400);
}

function liveLabel(blocks: AgentBlock[], t: ReturnType<typeof useTranslation<'agent'>>['t']): string {
  const running = [...blocks].reverse().find(b => b.kind === 'tool' && b.status === 'running');
  if (running?.kind === 'tool') {
    const known = ['check_feeds', 'browse_topics', 'manage_topics', 'manage_feeds', 'edit_page', 'get_app_context', 'read', 'ls', 'grep', 'find', 'bash'] as const;
    const label = (known as readonly string[]).includes(running.tool) ? t(`tool.${running.tool as (typeof known)[number]}`) : t('tool.other');
    return t('toolRunning', { label });
  }
  return t('busy');
}

function ModelMenu() {
  const { t } = useTranslation('agent');
  const model = useAgentStore(s => s.model);
  const chooseModel = useAgentStore(s => s.chooseModel);
  const busy = useAgentStore(s => s.busy);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return (
    <div className="ag-dd" ref={ref}>
      <button type="button" className="ag-dd-trig" aria-haspopup="menu" aria-expanded={open} aria-label={t('model')} disabled={busy} onClick={() => setOpen(o => !o)}>
        <span>{AGENT_MODEL_LABELS[model]}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div className="ag-dd-c" role="menu" aria-label={t('model')}>
          <div className="ag-dd-l" role="presentation">DeepSeek</div>
          {AGENT_MODEL_IDS.map(id => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === model}
              className="ag-dd-i"
              onClick={() => { setOpen(false); void chooseModel(id); }}
            >
              <span>{AGENT_MODEL_LABELS[id]}</span>
              <span className="ag-dd-ind">{id === model && <Check size={14} aria-hidden />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Composer() {
  const { t } = useTranslation('agent');
  const busy = useAgentStore(s => s.busy);
  const send = useAgentStore(s => s.send);
  const stop = useAgentStore(s => s.stop);
  const [draft, setDraft] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);
  useEffect(() => { ref.current?.focus(); }, []);

  const submit = () => {
    if (!draft.trim()) return;
    void send(draft);
    setDraft('');
  };
  const canSend = draft.trim().length > 0;

  return (
    <div style={{ flex: 'none', padding: '0 12px 12px' }}>
      <form onSubmit={e => { e.preventDefault(); submit(); }}>
        <div className="ag-ig" role="group">
          <textarea
            ref={ref}
            rows={1}
            value={draft}
            aria-label={t('placeholder')}
            placeholder={busy ? t('placeholderBusy') : t('placeholder')}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="ag-ig-addon">
            <ModelMenu />
            {busy && !canSend ? (
              <button type="button" className="ag-igb ag-igb-default" aria-label={t('stop')} onClick={() => void stop()}>
                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" fill="currentColor" /></svg>
              </button>
            ) : (
              <button type="submit" className="ag-igb ag-igb-default" aria-label={t('send')} disabled={!canSend}>
                <ArrowUp size={14} aria-hidden />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

function HistoryView() {
  const { t } = useTranslation('agent');
  const sessions = useAgentStore(s => s.sessions);
  const current = useAgentStore(s => s.sessionPath);
  const openSession = useAgentStore(s => s.openSession);
  const renameSession = useAgentStore(s => s.renameSession);
  const deleteSession = useAgentStore(s => s.deleteSession);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');

  const query = q.trim().toLowerCase();
  const list = sessions.filter(s => !query || s.title.toLowerCase().includes(query));
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const groups = [
    { label: t('histToday'), items: list.filter(s => s.modified >= startOfToday) },
    { label: t('histEarlier'), items: list.filter(s => s.modified < startOfToday) },
  ].filter(g => g.items.length > 0);

  const commitRename = async (path: string) => {
    const next = name.trim();
    setEditing(null);
    if (next) await renameSession(path, next).catch(() => {});
  };

  return (
    <div className="ag-hist ag-in" role="region" aria-label={t('history')}>
      <div className="ag-hist-s">
        <div className="ag-hig">
          <span className="ag-hig-ico"><Search size={14} aria-hidden /></span>
          <input type="search" aria-label={t('histSearch')} placeholder={t('histSearch')} value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </div>
      {groups.length === 0 ? (
        <div className="ag-empty">{sessions.length === 0 ? t('histEmpty') : t('histNoMatch')}</div>
      ) : (
        <div className="ag-hist-l">
          {groups.map(g => (
            <div key={g.label} className="ag-hist-g" role="group" aria-label={g.label}>
              <div className="ag-hist-gl">{g.label}</div>
              {g.items.map(s => (
                <div key={s.path} className="ag-hrow" data-current={s.path === current ? '1' : '0'}>
                  {editing === s.path ? (
                    <input
                      autoFocus
                      value={name}
                      aria-label={t('histRename')}
                      onChange={e => setName(e.target.value)}
                      onBlur={() => void commitRename(s.path)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitRename(s.path);
                        if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); }
                      }}
                    />
                  ) : (
                    <>
                      <button type="button" className="ag-hrow-hit" aria-label={s.title} onClick={() => void openSession(s.path)} />
                      <span className="ag-hrow-t">{s.title}</span>
                    </>
                  )}
                  <span className="ag-hrow-a">
                    {s.path === current && editing !== s.path && <span className="ag-badge">{t('histCurrent')}</span>}
                    {editing !== s.path && (
                      <>
                        <button type="button" className="ag-hrow-btn" aria-label={t('histRename')} title={t('histRename')} onClick={() => { setName(s.title); setEditing(s.path); }}>
                          <PencilLine size={12} aria-hidden />
                        </button>
                        <button
                          type="button"
                          className="ag-hrow-btn"
                          aria-label={t('histDelete')}
                          title={t('histDelete')}
                          onClick={async () => { if (await confirmDialog(t('histDeleteConfirm'))) await deleteSession(s.path).catch(() => {}); }}
                        >
                          <Trash2 size={12} aria-hidden />
                        </button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ChatView({ onOpenPage }: { onOpenPage: (change: PageChange) => void }) {
  const { t } = useTranslation('agent');
  const blocks = useAgentStore(s => s.blocks);
  const send = useAgentStore(s => s.send);
  const vpRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  // 只在用户停在最底部时跟着往下长；翻上去了就出「回到最新」
  useLayoutEffect(() => {
    const vp = vpRef.current;
    if (vp && stick.current) vp.scrollTop = vp.scrollHeight;
  }, [blocks]);
  useEffect(() => {
    // 自己发了一句：不管翻到哪都回到底部
    if (blocks[blocks.length - 1]?.kind === 'user') {
      stick.current = true;
      const vp = vpRef.current;
      if (vp) vp.scrollTop = vp.scrollHeight;
    }
  }, [blocks]);

  const onScroll = () => {
    const vp = vpRef.current;
    if (!vp) return;
    const bottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight < 24;
    stick.current = bottom;
    setAtBottom(bottom);
  };

  const suggestions = [t('suggest1'), t('suggest2'), t('suggest3')];

  return (
    <>
      <div className="ag-ms">
        <div className="ag-vp" ref={vpRef} onScroll={onScroll} role="region" aria-label={t('title')}>
          <div className="ag-ct" role="log">
            {blocks.length === 0 ? (
              <div className="ag-in" style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <span className="ag-orb" style={{ width: 40, height: 40 }} />
                <div style={{ fontSize: 14, fontWeight: 600, lineHeight: '20px' }}>{t('emptyTitle')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8 }}>
                  {suggestions.map(s => (
                    <button key={s} type="button" className="ag-sugg" onClick={() => void send(s)}>{s}</button>
                  ))}
                </div>
              </div>
            ) : (
              <AgentMessages onOpenPage={onOpenPage} />
            )}
          </div>
        </div>
        {!atBottom && (
          <button
            type="button"
            className="ag-tolatest"
            aria-label={t('toLatest')}
            onClick={() => { const vp = vpRef.current; if (vp) vp.scrollTo({ top: vp.scrollHeight, behavior: 'smooth' }); }}
          >
            <ArrowDown size={14} aria-hidden />
          </button>
        )}
      </div>
      <Composer />
    </>
  );
}

export function AgentWidget({ onOpenPage }: { onOpenPage: (rel: string) => void | Promise<void> }) {
  const { t } = useTranslation('agent');
  const panelOpen = useAgentStore(s => s.panelOpen);
  const setPanelOpen = useAgentStore(s => s.setPanelOpen);
  const view = useAgentStore(s => s.view);
  const setView = useAgentStore(s => s.setView);
  const newChat = useAgentStore(s => s.newChat);
  const busy = useAgentStore(s => s.busy);
  const blocks = useAgentStore(s => s.blocks);
  const title = useAgentStore(s => s.title);
  const init = useAgentStore(s => s.init);

  useEffect(() => { void init(); }, [init]);

  const waitConfirm = blocks.some(b => b.kind === 'confirm' && b.answer === undefined);
  const waitQuestion = blocks.some(b => b.kind === 'question' && !b.done);
  const waiting = waitConfirm || waitQuestion;
  const orbClass = waiting ? 'wait' : busy ? 'busy' : '';

  const openPage = (change: PageChange) => {
    void Promise.resolve(onOpenPage(change.path)).then(() => {
      if (change.anchor) flashAnchor(change.anchor);
    });
  };

  return (
    <div className="ag-root">
      {panelOpen && (
        <section
          className="ag-panel"
          role="dialog"
          aria-label={t('title')}
          onKeyDown={e => {
            if (e.key !== 'Escape') return;
            if (view === 'history') setView('chat');
            else setPanelOpen(false);
          }}
        >
          <header className="ag-head">
            {view === 'chat' ? (
              <>
                <span className={`ag-orb ${orbClass}`} style={{ width: 20, height: 20, marginRight: 6 }} />
                <h2>{title ?? t('title')}</h2>
                <button type="button" className="ag-ghost ag-iconbtn" aria-label={t('history')} title={t('history')} onClick={() => setView('history')}>
                  <Clock size={14} aria-hidden />
                </button>
                <button type="button" className="ag-ghost ag-iconbtn" aria-label={t('newChat')} title={t('newChat')} onClick={() => void newChat()}>
                  <SquarePen size={14} aria-hidden />
                </button>
              </>
            ) : (
              <>
                <button type="button" className="ag-ghost ag-iconbtn" aria-label={t('backToChat')} title={t('backToChat')} onClick={() => setView('chat')} style={{ marginLeft: -8 }}>
                  <ChevronLeft size={14} aria-hidden />
                </button>
                <h2>{t('history')}</h2>
              </>
            )}
            <button type="button" className="ag-ghost ag-iconbtn" aria-label={t('close')} title={t('close')} onClick={() => setPanelOpen(false)}>
              <X size={14} aria-hidden />
            </button>
          </header>
          {view === 'chat' ? <ChatView onOpenPage={openPage} /> : <HistoryView />}
        </section>
      )}

      <div className="ag-orbwrap">
        {!panelOpen && !waiting && !busy && <span className="ag-orbtip">{t('orbTip')}</span>}
        {!panelOpen && waiting && (
          <button type="button" className="ag-pill-wait ag-in" onClick={() => setPanelOpen(true)}>
            {waitConfirm ? t('waitConfirm') : t('waitQuestion')}
          </button>
        )}
        {!panelOpen && !waiting && busy && (
          <button type="button" className="ag-pill-busy ag-in" onClick={() => setPanelOpen(true)}>
            <span className="ag-shim">{liveLabel(blocks, t)}</span>
          </button>
        )}
        <button
          type="button"
          className="ag-orbbtn"
          aria-label={panelOpen ? t('orbClose') : t('orbOpen')}
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen(!panelOpen)}
        >
          <span className={`ag-orb ${orbClass}`} style={{ position: 'absolute', inset: 0, width: 52, height: 52 }} />
          {panelOpen && (
            <span className="ag-in" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#fff', borderRadius: 999, background: 'rgba(23,23,23,.18)' }}>
              <ChevronDown size={18} aria-hidden />
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
