/**
 * AgentWidget.tsx — 内置助手：右下角悬浮球（beUI Voice Orb，样式不改）+ 点开的悬浮面板。
 *
 * 面板关着时球旁边出进度（正在做什么）或「需要你确认 / 等你回答」。面板里：标题栏（历史对话、新对话、关闭）、
 * 消息区、输入框（Enter 发送、生成中可以补充一句、停止）、模型下拉。只在 Electron 版里挂（见 App.tsx）。
 */

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { MOTION, usePresence } from '@/lib/motion';
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, Clock, Paperclip, Pencil, Pin, Plus, Search, Square, SquarePen, TextQuote, Trash2, TriangleAlert, Upload, X } from '@/components/ui/icons';
import { AGENT_MODEL_IDS, AGENT_QUOTE_MAX, attachmentKind, modelCanRead, type AgentAttachmentKind, type AgentModelId, type PageChange } from '@reading/core/agent';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Attachment, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment';
import { InputGroupButton } from '@/components/ui/input-group';
import { confirmDialog } from '@/lib/nativeDialog';
import { pickAttachmentPaths, sourceFromFile } from '@/services/agentAttachments';
import { AGENT_MODEL_LABELS } from '@/services/agentService';
import { AGENT_KEEP_OPEN_SELECTOR } from '@/services/aiCompanion';
import { unreadableReason, useAgentStore, type AgentBlock } from '@/stores/agentStore';
import { matchSlashSkills, skillText, skillTokenAt, type SlashSkill } from '@/services/agent/slashSkills';
import { AgentMessages, SkillWord, fileIcon, toolLabel } from './AgentMessages';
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

/** 面板收起时球旁那句「正在…」：看最近一轮最后在做什么 */
function liveLabel(blocks: AgentBlock[], t: ReturnType<typeof useTranslation<'agent'>>['t']): string {
  let start = blocks.length;
  while (start > 0 && blocks[start - 1].kind !== 'user') start--;
  const turn = blocks.slice(start);
  const running = [...turn].reverse().find(b => b.kind === 'tool' && b.status === 'running');
  if (running?.kind === 'tool') {
    return t('toolRunning', { label: toolLabel(t, running.tool) });
  }
  if (turn.some(b => b.kind === 'compaction' && b.status === 'running')) return t('compacting');
  const last = turn[turn.length - 1];
  if (last?.kind === 'retry') return t('retry', { attempt: last.attempt, max: last.max });
  if (last?.kind === 'text' && last.text.trim()) return t('writing');
  return t('thinking');
}

/** 每句至少停这么久再换：工具一秒换好几步时文字不乱跳 */
const LABEL_MIN_MS = 800;

function useSteady(value: string): string {
  const [shown, setShown] = useState(value);
  const since = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const timer = setTimeout(() => {
      since.current = Date.now();
      setShown(value);
    }, Math.max(0, LABEL_MIN_MS - (Date.now() - since.current)));
    return () => clearTimeout(timer);
  }, [value, shown]);
  return shown;
}

function ModelMenu() {
  const { t } = useTranslation('agent');
  const model = useAgentStore(s => s.model);
  const chooseModel = useAgentStore(s => s.chooseModel);
  const busy = useAgentStore(s => s.busy);
  // 照 shadcn model-selector-demo（dropdown-menu + input-group），只改成向上弹、右边对齐按钮
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<InputGroupButton size="sm" variant="outline" className="ml-auto" aria-label={`${t('model')}: ${AGENT_MODEL_LABELS[model]}`} disabled={busy} />}
      >
        {AGENT_MODEL_LABELS[model]}
        <ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-48">
        <DropdownMenuRadioGroup value={model} onValueChange={id => void chooseModel(id as AgentModelId)}>
          <DropdownMenuGroup>
            <DropdownMenuLabel>DeepSeek</DropdownMenuLabel>
            {AGENT_MODEL_IDS.map(id => (
              <DropdownMenuRadioItem key={id} value={id} closeOnClick>
                {AGENT_MODEL_LABELS[id]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/** 「+」：向上弹，只有一项「上传文件或照片」，系统选择框里只列当前模型能读的格式 */
function PlusMenu() {
  const { t } = useTranslation('agent');
  const model = useAgentStore(s => s.model);
  const addAttachments = useAgentStore(s => s.addAttachments);
  const pick = async () => {
    const paths = await pickAttachmentPaths(model, t('attach.filterName')).catch(() => []);
    if (paths.length) addAttachments(paths.map(path => ({ name: baseName(path), path })));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<InputGroupButton size="icon-sm" variant="outline" className="ag-plus rounded-full" aria-label={t('attach.add')} />}>
        <Plus className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-auto">
        <DropdownMenuItem onClick={() => void pick()}>
          <Paperclip className="size-3" />
          {t('attach.upload')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 输入框上面一排：图片 56px 方块（原型样式），文件用 shadcn Attachment；超出往右滚 */
function DraftRow() {
  const { t } = useTranslation('agent');
  const drafts = useAgentStore(s => s.drafts);
  const model = useAgentStore(s => s.model);
  const removeDraft = useAgentStore(s => s.removeDraft);
  const setPreview = useAgentStore(s => s.setPreview);
  const rowRef = useRef<HTMLDivElement>(null);
  const count = drafts.length;
  const prev = useRef(count);
  useEffect(() => {
    // 新加的在最右边：滚过去
    if (count > prev.current) rowRef.current?.scrollTo({ left: rowRef.current.scrollWidth, behavior: 'smooth' });
    prev.current = count;
  }, [count]);
  if (count === 0) return null;
  return (
    <div className="ag-atts" ref={rowRef} role="list" aria-label={t('attach.list')}>
      {drafts.map(d => {
        const bad = !modelCanRead(model, d.kind);
        const state = bad ? 'error' : d.status;
        const remove = (
          <button type="button" className="ag-att-x" aria-label={t('attach.remove', { name: d.name })} onClick={() => removeDraft(d.key)}>
            <X size={10} aria-hidden />
          </button>
        );
        if (d.kind === 'image') {
          return (
            <div key={d.key} className="ag-att" role="listitem" data-state={state} title={bad ? unreadableReason(d.kind, AGENT_MODEL_LABELS[model]) : d.name}>
              <div className="ag-att-m">
                {d.preview && <img src={d.preview} alt={d.name} />}
                {state === 'uploading' && <span className="ag-att-spin" aria-label={t('attach.uploading')} />}
                {bad && <TriangleAlert size={14} className="ag-att-err" aria-hidden />}
              </div>
              <button
                type="button"
                className="ag-att-trig"
                aria-label={t('attach.view', { name: d.name })}
                disabled={bad || !d.preview}
                onClick={() => d.preview && setPreview({ src: d.preview, name: d.name })}
              />
              {remove}
            </div>
          );
        }
        const desc = d.status === 'uploading' ? t('attach.uploading') : d.status === 'processing' ? t('attach.converting') : `${t(`attach.kind.${d.kind}`)} · ${fmtSize(d.att?.size ?? 0)}`;
        return (
          <Attachment key={d.key} role="listitem" state={state} className="ag-attf" title={d.name}>
            <AttachmentMedia>{d.status === 'done' ? fileIcon(d.kind) : <span className="ag-att-spin" aria-hidden />}</AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{d.name}</AttachmentTitle>
              <AttachmentDescription>{desc}</AttachmentDescription>
            </AttachmentContent>
            {remove}
          </Attachment>
        );
      })}
    </div>
  );
}

/** 「AI 伴读」带过来的那段：输入框顶上一行，撑满整行，只有原文和 ×（出处不显示，照样发给助手） */
function QuoteChip() {
  const { t } = useTranslation('agent');
  const quote = useAgentStore(s => s.quote);
  const clearQuote = useAgentStore(s => s.clearQuote);
  if (!quote) return null;
  return (
    <div className="ag-quote-row">
      <div className="ag-quote" role="group" aria-label={t('quote.label')} title={quote.text.slice(0, 300)}>
        <TextQuote size={12} className="ag-quote-ico" aria-hidden />
        <span className="ag-quote-t">{quote.text.replace(/\s+/g, ' ')}</span>
        {quote.truncated && <span className="ag-quote-cut">{t('quote.truncated', { n: AGENT_QUOTE_MAX })}</span>}
        <button type="button" className="ag-quote-x" aria-label={t('quote.remove')} onClick={clearQuote}>
          <X size={12} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** 输入框上方的提示卡：没加进来的文件；换到 V4 Pro 后标红的图片 */
function AttachNotice() {
  const { t } = useTranslation('agent');
  const rejects = useAgentStore(s => s.rejects);
  const drafts = useAgentStore(s => s.drafts);
  const model = useAgentStore(s => s.model);
  const clearRejects = useAgentStore(s => s.clearRejects);
  const chooseModel = useAgentStore(s => s.chooseModel);
  const red = drafts.some(d => !modelCanRead(model, d.kind));
  if (rejects.length === 0 && !red) return null;
  const imageBlocked = red || rejects.some(r => r.kind === 'image' && !modelCanRead(model, 'image'));
  return (
    <div className="ag-notice" role="status">
      <ul>
        {red && <li>{t('attach.redImages', { model: AGENT_MODEL_LABELS[model] })}</li>}
        {rejects.map((r, i) => <li key={i}>{t('attach.rejected', { name: r.name, reason: r.reason })}</li>)}
        {imageBlocked && model !== 'deepseek-flash' && (
          <li><button type="button" className="ag-notice-act" onClick={() => { clearRejects(); void chooseModel('deepseek-flash'); }}>{t('attach.toFlash')}</button></li>
        )}
      </ul>
      {!red && (
        <button type="button" className="ag-ghost ag-notice-x" aria-label={t('attach.dismiss')} onClick={clearRejects}>
          <X size={12} aria-hidden />
        </button>
      )}
    </div>
  );
}

// 斜杠菜单的动效照 beui prompt-input：从输入框上沿升起，进得慢一点、退得快一点
const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SLASH_IN = { duration: 0.18, ease: EASE_OUT };
const SLASH_OUT = { duration: 0.12, ease: EASE_OUT };

/** 输入框开头正在打的 /xxx（光标前、没有空白）：返回 / 后面的字，不是就 null */
function slashQueryAt(value: string, caret: number): string | null {
  const m = /^\/([^\s/]*)$/.exec(value.slice(0, caret));
  return m ? m[1].toLowerCase() : null;
}

/** 输入框底下那层着色副本：完整的技能词上蓝色，后面还没写字时接一句灰色提示；其他一律普通文字 */
function FieldPaint({ value, paintRef }: { value: string; paintRef: RefObject<HTMLDivElement | null> }) {
  const token = skillTokenAt(value);
  let body: ReactNode = value;
  if (token) {
    const rest = value.slice(token.length);
    const text = skillText(token.skill);
    body = (
      <>
        <SkillWord command={value.slice(1, token.length)} />
        {rest}
        {!rest.trim() && <span className="ag-field-hint">{rest ? '' : ' '}{text.hint}</span>}
      </>
    );
  }
  // 末尾补一个零宽字符：textarea 以换行结尾时多出的那一行，副本也要有
  return <div ref={paintRef} className="ag-field-paint" aria-hidden>{body}{'\u200b'}</div>;
}

function Composer() {
  const { t } = useTranslation('agent');
  const busy = useAgentStore(s => s.busy);
  const send = useAgentStore(s => s.send);
  const stop = useAgentStore(s => s.stop);
  const drafts = useAgentStore(s => s.drafts);
  const model = useAgentStore(s => s.model);
  const addAttachments = useAgentStore(s => s.addAttachments);
  const quote = useAgentStore(s => s.quote);
  const focusSeq = useAgentStore(s => s.focusSeq);
  const draft = useAgentStore(s => s.draft);
  const setDraft = useAgentStore(s => s.setDraft);
  const ref = useRef<HTMLTextAreaElement>(null);
  const paintRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [caret, setCaret] = useState(draft.length);
  // Esc 收起菜单后，直到开头不再是 / 都不再弹
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  /** 下一次渲染完把光标放到这里（选中技能、整个删掉技能词之后） */
  const nextCaret = useRef<number | null>(null);

  const query = slashQueryAt(draft, caret);
  const items = query !== null && !dismissed && !skillTokenAt(draft) ? matchSlashSkills(query) : [];
  const menuOpen = items.length > 0;
  const activeIndex = Math.min(active, Math.max(0, items.length - 1));

  useEffect(() => { if (query === null) setDismissed(false); }, [query]);
  useEffect(() => { setActive(0); }, [query]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // 灰色提示折成两行时输入框跟着长，提示不被截掉
    const paintHeight = paintRef.current?.scrollHeight ?? 0;
    el.style.height = `${Math.min(Math.max(el.scrollHeight, paintHeight), 160)}px`;
    if (nextCaret.current !== null) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
      setCaret(nextCaret.current);
      nextCaret.current = null;
    }
    if (paintRef.current) paintRef.current.scrollTop = el.scrollTop;
  }, [draft]);
  useEffect(() => { ref.current?.focus(); }, []);
  // 面板开着时点了 AI 伴读：光标回到输入框
  useEffect(() => { if (focusSeq) ref.current?.focus(); }, [focusSeq]);

  const attachmentsReady = drafts.every(d => d.status === 'done' && modelCanRead(model, d.kind));
  const hasContent = draft.trim().length > 0 || drafts.length > 0 || !!quote;
  const canSend = hasContent && attachmentsReady && !menuOpen;
  const submit = () => {
    if (!canSend) return;
    void send(draft);
    setDraft('');
  };

  const syncCaret = () => {
    const el = ref.current;
    if (el) setCaret(el.selectionStart);
  };

  /** 选中菜单里的技能：开头的 /xxx 换成 /技能词 + 空格，光标放在后面 */
  const pick = (skill: SlashSkill) => {
    const rest = draft.slice(caret).replace(/^\s+/, '');
    const token = `/${skillText(skill).command} `;
    nextCaret.current = token.length;
    setDraft(token + rest);
    ref.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (menuOpen) {
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(items[activeIndex]);
        return;
      }
      if (e.key === 'Escape') {
        // 只收菜单，不关面板
        e.preventDefault();
        e.stopPropagation();
        setDismissed(true);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActive((activeIndex + step + items.length) % items.length);
        return;
      }
    }
    // 光标紧跟在技能词（或它后面的空格）后面按删除：整个技能词一次删掉
    const el = e.currentTarget;
    const token = skillTokenAt(draft);
    if (
      e.key === 'Backspace' && token && el.selectionStart === el.selectionEnd
      && (el.selectionStart === token.length || (el.selectionStart === token.length + 1 && draft[token.length] === ' '))
    ) {
      e.preventDefault();
      nextCaret.current = 0;
      setDraft(draft.slice(el.selectionStart).replace(/^\s+/, ''));
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div style={{ flex: 'none', padding: '0 12px 12px' }}>
      <AttachNotice />
      <form style={{ position: 'relative' }} onSubmit={e => { e.preventDefault(); submit(); }}>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              key="slash"
              className="ag-slash"
              role="listbox"
              id="ag-slash-list"
              aria-label={t('skills.menu')}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0, pointerEvents: 'none', transition: SLASH_OUT } : { opacity: 0, y: 4, pointerEvents: 'none', transition: SLASH_OUT }}
              transition={reduce ? { duration: 0 } : SLASH_IN}
            >
              {items.map((skill, i) => {
                const text = skillText(skill);
                const Icon = skill.icon;
                return (
                  <button
                    key={skill.id}
                    type="button"
                    role="option"
                    id={`ag-slash-${skill.id}`}
                    aria-selected={i === activeIndex}
                    tabIndex={-1}
                    className="ag-slash-row"
                    onPointerMove={() => { if (i !== activeIndex) setActive(i); }}
                    onPointerDown={e => e.preventDefault()}
                    onClick={() => pick(skill)}
                  >
                    {i === activeIndex && (
                      <motion.span layoutId="ag-slash-hl" className="ag-slash-hl" transition={reduce ? { duration: 0 } : SLASH_IN} />
                    )}
                    <Icon size={14} className="ag-slash-ico" aria-hidden />
                    <span className="ag-slash-t">{text.title}</span>
                    <span className="ag-slash-d">{text.desc}</span>
                    <span className="ag-slash-c">/{text.command}</span>
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>
        <div className="ag-ig" role="group">
          <QuoteChip />
          <DraftRow />
          <div className="ag-field">
            <FieldPaint value={draft} paintRef={paintRef} />
            <textarea
              ref={ref}
              rows={1}
              value={draft}
              aria-label={t('placeholder')}
              aria-autocomplete="list"
              aria-controls={menuOpen ? 'ag-slash-list' : undefined}
              aria-activedescendant={menuOpen ? `ag-slash-${items[activeIndex].id}` : undefined}
              placeholder={busy ? t('placeholderBusy') : quote ? t('quote.placeholder') : t('placeholderIdle')}
              onChange={e => {
                setDraft(e.target.value);
                setCaret(e.target.selectionStart);
              }}
              onSelect={syncCaret}
              onScroll={e => { if (paintRef.current) paintRef.current.scrollTop = e.currentTarget.scrollTop; }}
              onPaste={e => {
                const files = [...e.clipboardData.files];
                if (files.length === 0) return;
                e.preventDefault();
                void Promise.all(files.map(sourceFromFile)).then(addAttachments);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          <div className="ag-ig-addon">
            <PlusMenu />
            <ModelMenu />
            {busy && !hasContent ? (
              <button type="button" className="ag-igb ag-igb-default" aria-label={t('stop')} onClick={() => void stop()}>
                <Square size={12} aria-hidden fill="currentColor" />
              </button>
            ) : (
              <button
                type="submit"
                className="ag-igb ag-igb-default"
                aria-label={t('send')}
                title={hasContent && !attachmentsReady ? t('attach.notReady') : undefined}
                disabled={!canSend}
              >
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
                          <Pencil size={12} aria-hidden />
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

/** 聊天视图：消息区和输入框分开订阅，流式时只有消息区跟着重渲，输入框不动 */
function ChatView({ onOpenPage }: { onOpenPage: (change: PageChange) => void }) {
  return (
    <>
      <MessageScroller onOpenPage={onOpenPage} />
      <Composer />
    </>
  );
}

function MessageScroller({ onOpenPage }: { onOpenPage: (change: PageChange) => void }) {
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
  );
}

export function AgentWidget({ onOpenPage }: { onOpenPage: (rel: string) => void | Promise<void> }) {
  const { t } = useTranslation('agent');
  const panelOpen = useAgentStore(s => s.panelOpen);
  const setPanelOpen = useAgentStore(s => s.setPanelOpen);
  const pinned = useAgentStore(s => s.pinned);
  const setPinned = useAgentStore(s => s.setPinned);
  // 收起时面板多挂 200ms 播退场（缩回悬浮球 + 淡出，agent.css 的 ag-panel-out）；中途再点开直接回到打开
  const panel = usePresence(panelOpen, MOTION.exitPanel);
  const rootRef = useRef<HTMLDivElement>(null);
  // 退场中途又点开：面板没重挂，输入框不会自己再抢焦点（退场时 inert 把焦点放掉了），这里补一下
  useEffect(() => {
    if (panelOpen) rootRef.current?.querySelector<HTMLTextAreaElement>('.ag-panel textarea')?.focus();
  }, [panelOpen]);
  const view = useAgentStore(s => s.view);
  const setView = useAgentStore(s => s.setView);
  const newChat = useAgentStore(s => s.newChat);
  const busy = useAgentStore(s => s.busy);
  const title = useAgentStore(s => s.title);
  const init = useAgentStore(s => s.init);
  const model = useAgentStore(s => s.model);
  const addAttachments = useAgentStore(s => s.addAttachments);
  const preview = useAgentStore(s => s.preview);
  const setPreview = useAgentStore(s => s.setPreview);
  // 拖文件进面板：null = 没在拖；拖动时就按类型（只知道 MIME）提示能不能加
  const [drag, setDrag] = useState<{ blocked: AgentAttachmentKind | null } | null>(null);
  const dragDepth = useRef(0);

  useEffect(() => { void init(); }, [init]);

  // 没固定时点面板外面就收起：只收面板，AI 照常跑、草稿还在；那一下照样落到被点的地方（不拦）。
  // 不算「外面」的：悬浮球与球旁状态（都在 .ag-root 里）、AI 伴读按钮、面板弹出的菜单 / 确认框；
  // 面板里的下拉正开着时这一下只关下拉。切到别的 app、系统对话框都不发 pointerdown，不会误收
  useEffect(() => {
    if (!panelOpen || pinned) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const root = rootRef.current;
      if (!root || root.contains(target)) return;
      if (target.closest(`${AGENT_KEEP_OPEN_SELECTOR}, [role="menu"], [role="listbox"], [role="alertdialog"]`)) return;
      if (root.querySelector('.ag-panel [aria-expanded="true"]')) return;
      setPanelOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [panelOpen, pinned, setPanelOpen]);

  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dragHandlers = {
    onDragEnter(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      // 拖动时只拿得到 MIME：认不出的当「可能能加」，全部都确定读不了才提示红字
      const kinds = [...e.dataTransfer.items].filter(i => i.kind === 'file').map(i => attachmentKind('', i.type));
      const blocked = kinds.length > 0 && kinds.every(k => k !== 'other' && !modelCanRead(model, k)) ? kinds[0] : null;
      setDrag({ blocked });
    },
    onDragOver(e: DragEvent) {
      if (hasFiles(e)) e.preventDefault();
    },
    onDragLeave() {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDrag(null);
    },
    onDrop(e: DragEvent) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDrag(null);
      const files = [...e.dataTransfer.files];
      if (files.length) void Promise.all(files.map(sourceFromFile)).then(addAttachments);
    },
  };

  // 只取算好的值，不订阅整串 blocks：流式时外壳（标题栏、输入框、球）不跟着每帧重渲
  const waitConfirm = useAgentStore(s => s.blocks.some(b => b.kind === 'confirm' && b.answer === undefined));
  const waitQuestion = useAgentStore(s => s.blocks.some(b => b.kind === 'question' && !b.done));
  const waiting = waitConfirm || waitQuestion;
  const orbClass = waiting ? 'wait' : busy ? 'busy' : '';
  const outcome = useAgentStore(s => s.outcome);
  const live = useSteady(useAgentStore(s => (s.busy ? liveLabel(s.blocks, t) : '')));
  // 收起时球旁只放一句，要你动手的盖过进行中、进行中盖过结果
  const pill: { tone: 'wait' | 'busy' | 'done' | 'error'; text: string } | null = panelOpen ? null
    : waiting ? { tone: 'wait', text: waitConfirm ? t('waitConfirm') : t('waitQuestion') }
    : busy ? { tone: 'busy', text: live || t('thinking') }
    : outcome?.kind === 'page' ? { tone: 'done', text: t(outcome.action === 'create' ? 'pill.created' : 'pill.edited', { title: outcome.title }) }
    : outcome ? { tone: outcome.kind === 'done' ? 'done' : 'error', text: t(`pill.${outcome.kind}`) }
    : null;

  const openPage = (change: PageChange) => {
    void Promise.resolve(onOpenPage(change.path)).then(() => {
      if (change.anchor) flashAnchor(change.anchor);
    });
  };

  return (
    // 面板浮在阅读器上时，阅读器挂在 window 上的滚轮拦截（useReaderReconcile）会把面板里的滚动也吞掉：放行
    <div ref={rootRef} className="ag-root" data-wheel-passthrough>
      {panel.mounted && (
        <section
          className="ag-panel"
          data-state={panel.state}
          // 退场中的面板只是一张画：不收焦点、不吃点击、读屏不读
          inert={panel.state === 'closed'}
          role="dialog"
          aria-label={t('title')}
          {...dragHandlers}
          onKeyDown={e => {
            // 下拉菜单渲染在面板外（portal），它的 Esc 只关菜单，不能顺着 React 冒泡把面板也关了
            if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node)) return;
            if (preview) setPreview(null);
            else if (view === 'history') setView('chat');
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
            <button
              type="button"
              className="ag-ghost ag-iconbtn"
              data-on={pinned ? '1' : undefined}
              aria-pressed={pinned}
              aria-label={t(pinned ? 'unpin' : 'pin')}
              title={t(pinned ? 'unpin' : 'pin')}
              onClick={() => setPinned(!pinned)}
            >
              <Pin size={14} aria-hidden fill={pinned ? 'currentColor' : 'none'} />
            </button>
            <button type="button" className="ag-ghost ag-iconbtn" aria-label={t('close')} title={t('close')} onClick={() => setPanelOpen(false)}>
              <X size={14} aria-hidden />
            </button>
          </header>
          {view === 'chat' ? <ChatView onOpenPage={openPage} /> : <HistoryView />}
          {drag && (
            <div className="ag-drop" data-blocked={drag.blocked ? '1' : '0'} aria-hidden>
              <Upload size={16} aria-hidden />
              <span className="ag-drop-big">{drag.blocked ? unreadableReason(drag.blocked, AGENT_MODEL_LABELS[model]) : t('attach.dropHere')}</span>
              <span className="ag-drop-small">{t(model === 'deepseek-flash' ? 'attach.canReadFlash' : 'attach.canReadPro')}</span>
            </div>
          )}
          {preview && (
            <div className="ag-lb" role="dialog" aria-label={preview.name} onClick={() => setPreview(null)}>
              <button type="button" className="ag-lb-x" aria-label={t('close')} onClick={() => setPreview(null)}>
                <X size={14} aria-hidden />
              </button>
              <img src={preview.src} alt={preview.name} />
              <span>{preview.name} · {t('attach.onlyThisChat')}</span>
            </div>
          )}
        </section>
      )}

      <div className="ag-orbwrap">
        {!panelOpen && !pill && <span className="ag-orbtip">{t('orbTip')}</span>}
        {pill && (
          <button key={pill.tone} type="button" className="ag-pill ag-in" data-tone={pill.tone} onClick={() => setPanelOpen(true)}>
            {pill.tone !== 'busy' && <span className="ag-pill-dot" aria-hidden />}
            <span className={pill.tone === 'busy' ? 'ag-pill-t ag-shim-inv' : 'ag-pill-t'}>{pill.text}</span>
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
            <span className="ag-in" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--background)', borderRadius: 999, background: 'color-mix(in srgb, var(--primary) 18%, transparent)' }}>
              <ChevronDown size={16} aria-hidden />
            </span>
          )}
        </button>
      </div>
    </div>
  );
}
