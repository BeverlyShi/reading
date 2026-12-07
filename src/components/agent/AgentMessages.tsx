/**
 * AgentMessages.tsx — 助手面板的消息区：按轮渲染消息块（用户气泡、思考、回复、活动行、确认条、问卷、
 * 分隔线、报错、填 key 卡），每轮末尾放这一轮建了/改了的页面卡片。
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, BookOpen, Brain, Check, ChevronLeft, ChevronRight, CircleHelp, FileCode, FileText, Paperclip, RotateCcw, SquareTerminal, TextQuote, TriangleAlert, Wrench, X } from '@/components/ui/icons';
import type { AgentAttachment, AgentAttachmentKind, AskAnswer, AskQuestion, PageChange } from '@reading/core/agent';
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment';
import { slashSkillById, skillText } from '@/services/agent/slashSkills';
import { openAttachment } from '@/services/agentAttachments';
import { openUrl } from '@/platform';
import { AgentMarkdown } from './AgentMarkdown';
import { saveApiKey } from '@/services/translationService';
import { useAgentStore, type AgentBlock } from '@/stores/agentStore';

type T = ReturnType<typeof useTranslation<'agent'>>['t'];

/** 有显示名的工具；browse_topics / edit_page 等老工具已从助手里去掉，留着名字给历史会话回放用 */
const KNOWN_TOOLS = [
  'check_feeds', 'manage_feeds', 'transcribe_media', 'import_file', 'check_maps', 'fetch_url', 'web_search',
  'read', 'ls', 'grep', 'find', 'bash', 'write', 'edit', 'ask_user', 'submit_result',
  'browse_topics', 'manage_topics', 'manage_files', 'edit_page', 'get_app_context', 'save_component',
] as const;

export function toolLabel(t: T, tool: string): string {
  return (KNOWN_TOOLS as readonly string[]).includes(tool)
    ? t(`tool.${tool as (typeof KNOWN_TOOLS)[number]}`)
    : t('tool.other');
}

/** 活动行后面跟的一小段：读哪个文件、搜什么、写哪一页 */
function toolDetail(args: Record<string, unknown>): string {
  for (const key of ['title', 'path', 'pattern', 'query', 'command', 'url', 'topic']) {
    const v = args[key];
    if (typeof v !== 'string' || !v.trim()) continue;
    // 读附件：只显示文件名（转好的文字去掉 .txt，显示成原文件名）
    const m = /[\\/]agent[\\/]attachments[\\/][^\\/]+[\\/](.+)$/.exec(v.trim());
    if (m) return m[1].replace(/\.(pdf|epub)\.txt$/i, '.$1');
    return v.trim().split('\n')[0].slice(0, 60);
  }
  return '';
}

function Collapsible({ label, status, icon, children }: { label: ReactNode; status?: string; icon: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ag-in" style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <button type="button" className="ag-trig" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="ag-tl" data-status={status}>
          <span className="ag-ti">{icon}</span>
          <span className="ag-tt">{label}</span>
        </span>
        <span className="ag-ti ag-chev"><ChevronRight size={14} aria-hidden /></span>
      </button>
      {open && <div className="ag-inner">{children}</div>}
    </div>
  );
}

function ToolLine({ block, t }: { block: Extract<AgentBlock, { kind: 'tool' }>; t: T }) {
  const label = toolLabel(t, block.tool);
  const detail = toolDetail(block.args);
  const text = block.status === 'running'
    ? t('toolRunning', { label })
    : block.status === 'error' ? t('toolFailed', { label }) : label;
  const full = detail ? `${text} · ${detail}` : text;
  const icon = block.tool === 'bash' ? <SquareTerminal size={14} aria-hidden /> : block.status === 'error' ? <TriangleAlert size={14} aria-hidden /> : <Wrench size={14} aria-hidden />;
  if (block.status === 'error' && block.error) {
    return <Collapsible label={full} status="error" icon={icon}>{block.error}</Collapsible>;
  }
  const line = (
    <span className="ag-tl ag-in" data-status={block.status === 'ok' ? 'done' : block.status}>
      <span className="ag-ti">{icon}</span>
      <span className="ag-tt">{full}</span>
    </span>
  );
  // 命令跑着时下面多一行小字：最新一行输出（下载进度等），让人知道没卡住
  if (block.status !== 'running' || !block.progress) return line;
  return (
    <span className="ag-tlp">
      {line}
      <span className="ag-tp" title={block.progress}>{block.progress}</span>
    </span>
  );
}

function PageCard({ change, t, onOpen }: { change: PageChange; t: T; onOpen: (change: PageChange) => void }) {
  const action = change.action === 'create' ? t('pageCreate') : t('pageEdit');
  return (
    <button type="button" className="ag-pgc ag-in" onClick={() => onOpen(change)}>
      <span className="ag-pgc-ico"><FileText size={14} aria-hidden /></span>
      <span className="ag-pgc-c">
        <span className="ag-pgc-t">{change.title || change.path}</span>
        <span className="ag-pgc-d">{change.kind ? `${action} · ${change.kind}` : action}</span>
      </span>
      <span className="ag-pgc-a"><ArrowRight size={14} aria-hidden /></span>
    </button>
  );
}

/** 这一轮改了文件（W3 检查点）：末尾一行「撤销这一轮的改动」；撤完可以恢复；之后又被改过的列出来，可以点名再撤 */
function CheckpointBar({ block, t }: { block: Extract<AgentBlock, { kind: 'checkpoint' }>; t: T }) {
  const undo = useAgentStore(s => s.undoCheckpoint);
  const conflicts = block.conflicts ?? [];
  const label = block.state === 'working' ? t('cpUndoing') : block.state === 'undone' ? t('cpUndone') : t('cpChanged', { count: block.files.length });
  return (
    <div className="ag-tl ag-in" role="group" aria-label={label}>
      <span className="ag-ti"><RotateCcw size={14} aria-hidden /></span>
      <span className="ag-tt">{label}</span>
      {block.state === 'ready' && (
        <button type="button" className="ag-btn ag-btn-outline" onClick={() => void undo(block.id)}>{t('cpUndo')}</button>
      )}
      {block.state === 'undone' && block.undoId && (
        <button type="button" className="ag-btn ag-btn-outline" onClick={() => void undo(block.id)}>{t('cpRedo')}</button>
      )}
      {block.failed && <span className="ag-tt">{t('cpFailed')}</span>}
      {conflicts.length > 0 && block.state !== 'working' && (
        <>
          <span className="ag-tt">{t('cpConflicts', { count: conflicts.length, files: conflicts.slice(0, 3).join('、') })}</span>
          <button type="button" className="ag-btn ag-btn-outline" onClick={() => void undo(block.id, conflicts)}>{t('cpForce')}</button>
        </>
      )}
    </div>
  );
}

function ConfirmBar({ block, t }: { block: Extract<AgentBlock, { kind: 'confirm' }>; t: T }) {
  const answerConfirm = useAgentStore(s => s.answerConfirm);
  if (block.answer !== undefined) {
    return (
      <Collapsible
        label={block.note
          ? (block.answer ? t('confirmNoteAllowed') : t('confirmNoteDenied'))
          : block.answer === 'session' ? t('confirmAllowedAll') : block.answer ? t('confirmAllowed') : t('confirmDenied')}
        status={block.answer ? undefined : 'error'}
        icon={<SquareTerminal size={14} aria-hidden />}
      >
        {block.note ?? block.command}
      </Collapsible>
    );
  }
  return (
    <div className="ag-item ag-in" role="group" aria-label={block.note ? t('confirmNoteTitle') : t('confirmTitle')}>
      <div className="ag-item-head">
        <SquareTerminal size={14} aria-hidden />
        <span className="ag-item-title">{block.note ? t('confirmNoteTitle') : t('confirmTitle')}</span>
      </div>
      <pre className="ag-item-desc">{block.note ?? block.command}</pre>
      <div className="ag-item-actions">
        {block.allowAll && (
          <button type="button" className="ag-btn ag-btn-outline" onClick={() => answerConfirm(block.id, 'session')}>{t('confirmAllowAll')}</button>
        )}
        <button type="button" className="ag-btn ag-btn-outline ag-item-deny" onClick={() => answerConfirm(block.id, false)}>{t('confirmDeny')}</button>
        <button type="button" className="ag-btn ag-btn-default" onClick={() => answerConfirm(block.id, true)}>{t('confirmAllow')}</button>
      </div>
    </div>
  );
}

function answerText(a: AskAnswer | undefined, t: T): string {
  if (a == null) return t('qSkipped');
  return Array.isArray(a) ? a.join('、') : a;
}

function QuestionTrace({ block, t }: { block: Extract<AgentBlock, { kind: 'question' }>; t: T }) {
  const lines = block.questions.map((q, i) => `${q.question}\n→ ${answerText(block.answers?.[i], t)}`).join('\n\n');
  return <Collapsible label={t('qAsked')} icon={<Check size={14} aria-hidden />}>{lines}</Collapsible>;
}

/** 动效参数照参考组件：切题 0.2s 滑入 / 0.12s 滑出，卡片变高 0.3s、变矮 0.24s */
const Q_EASE = [0.22, 1, 0.36, 1] as const;
const Q_SPRING = { type: 'spring', stiffness: 520, damping: 32, mass: 0.7 } as const;
/** 答完后卡片停在「已回答」多久再收起 */
const Q_LINGER_MS = 1100;
const Q_VARIANTS = {
  enter: (dir: number) => ({ opacity: 0, x: 10 * dir }),
  center: { opacity: 1, x: 0, transition: { duration: 0.2, ease: Q_EASE } },
  exit: (dir: number) => ({ opacity: 0, x: -8 * dir, transition: { duration: 0.12, ease: Q_EASE } }),
};

/** 图标替换：旧的缩小、模糊、淡出，新的弹出 */
function IconSwap({ id, children }: { id: string; children: ReactNode }) {
  const hidden = { opacity: 0, scale: 0.6, filter: 'blur(2px)' };
  return (
    <span className="ag-qn-ic" aria-hidden>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={id} initial={hidden} animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }} exit={hidden} transition={Q_SPRING}>
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** 文字替换：旧的往上滚走，新的从下面滚上来 */
function RollText({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  return (
    <span className={`ag-qn-roll ${className ?? ''}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={id}
          initial={{ opacity: 0, y: '70%', filter: 'blur(3px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.28, ease: Q_EASE } }}
          exit={{ opacity: 0, y: '-70%', filter: 'blur(3px)', transition: { duration: 0.2, ease: Q_EASE } }}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** 卡片高度跟着内容滑动，不瞬间跳 */
function useAnimatedHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | 'auto'>('auto');
  const grew = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const h = el.offsetHeight;
      setHeight(prev => {
        grew.current = prev === 'auto' || h >= prev;
        return h;
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, height, transition: { duration: grew.current ? 0.3 : 0.24, ease: Q_EASE } };
}

type QStatus = 'pending' | 'answered' | 'dismissed';

/**
 * 问卷：单选点了 0.24s 后到下一题，最后一题单选点了直接提交；多选、自己写用箭头 / 提交。
 * 提交后卡片原地收成「已回答」停一会儿（onSettled 后由外面卸掉），历史里再留一行可展开的记录。
 */
function Questionnaire({ block, t, onAnswered, onSettled }: {
  block: Extract<AgentBlock, { kind: 'question' }>;
  t: T;
  onAnswered: () => void;
  onSettled: () => void;
}) {
  const answerQuestion = useAgentStore(s => s.answerQuestion);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [answers, setAnswers] = useState<AskAnswer[]>(() => block.questions.map(() => null));
  const [custom, setCustom] = useState('');
  const [status, setStatus] = useState<QStatus>('pending');
  const timer = useRef(0);
  const frame = useAnimatedHeight();
  const q: AskQuestion = block.questions[step];
  const total = block.questions.length;
  const isLast = step === total - 1;
  const current = answers[step];
  const picked = (opt: string) => (Array.isArray(current) ? current.includes(opt) : current === opt);
  const pickedCount = Array.isArray(current) ? current.length : 0;
  const answered = custom.trim() !== '' || (q.multiple ? pickedCount > 0 : current != null);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (status === 'pending') return;
    const id = window.setTimeout(onSettled, Q_LINGER_MS);
    return () => window.clearTimeout(id);
  }, [status, onSettled]);

  const settle = (final: AskAnswer[] | null) => {
    window.clearTimeout(timer.current);
    if (final) setAnswers(final);
    setStatus(final ? 'answered' : 'dismissed');
    onAnswered();
    answerQuestion(block.id, final);
  };
  const goTo = (n: number) => {
    window.clearTimeout(timer.current);
    setDir(n < step ? -1 : 1);
    setStep(n);
    setCustom('');
  };
  const commit = (next: AskAnswer[]) => {
    setAnswers(next);
    if (isLast) settle(next);
    else goTo(step + 1);
  };
  const setAt = (value: AskAnswer): AskAnswer[] => answers.map((a, i) => (i === step ? value : a));

  const pick = (opt: string) => {
    if (status !== 'pending') return;
    if (q.multiple) {
      const list = Array.isArray(current) ? current : [];
      const next = list.includes(opt) ? list.filter(o => o !== opt) : [...list, opt];
      setAnswers(setAt(next.length ? next : null));
      return;
    }
    const next = setAt(opt);
    setAnswers(next);
    setCustom('');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commit(next), 240);
  };
  const next = () => {
    if (!answered) return;
    const text = custom.trim();
    commit(setAt(text ? (q.multiple ? [...(Array.isArray(current) ? current : []), text] : text) : current));
  };

  const pending = status === 'pending';
  return (
    <motion.div
      className="ag-qc-wrap"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.26, ease: Q_EASE } }}
      exit={{ opacity: 0, y: 8, transition: { duration: 0.18, ease: Q_EASE } }}
    >
      <motion.div className="ag-qc" role="group" data-state={status} initial={false} animate={{ height: frame.height }} transition={frame.transition}>
        <div ref={frame.ref} className="ag-qc-in">
          <div className="ag-qn-hd">
            <IconSwap id={status}>
              {status === 'pending' ? <CircleHelp size={16} /> : status === 'answered' ? <Check size={16} /> : <X size={16} />}
            </IconSwap>
            <RollText id={pending ? `q${step}` : status} className="ag-qn-title">
              {pending ? q.question : status === 'answered' ? t('qAnswered') : t('qClosed')}
            </RollText>
            {pending ? (
              total > 1 && <RollText id={`n${step}`} className="ag-qn-prog">{`${step + 1} / ${total}`}</RollText>
            ) : (
              <RollText id={`b${status}`} className="ag-qn-badge">{status === 'answered' ? t('qBadgeAnswered') : t('qBadgeClosed')}</RollText>
            )}
            {pending && (
              <button type="button" className="ag-qn-x" aria-label={t('qDismiss')} title={t('qDismiss')} onClick={() => settle(null)}>
                <X size={14} aria-hidden />
              </button>
            )}
          </div>
          <div className="ag-qn-body">
            <AnimatePresence mode="popLayout" initial={false}>
              {pending ? (
                <motion.div key="form" exit={{ opacity: 0, transition: { duration: 0.14, ease: Q_EASE } }}>
                  <AnimatePresence mode="wait" initial={false} custom={dir}>
                    <motion.div key={step} className="ag-qn-q" custom={dir} variants={Q_VARIANTS} initial="enter" animate="center" exit="exit">
                      {q.multiple && <div className="ag-qn-sub" style={{ marginTop: -8 }}>{t('qMultiple')}</div>}
                      {q.options && q.options.length > 0 && (
                        <div className="ag-qn-choices" role={q.multiple ? 'group' : 'radiogroup'}>
                          {q.options.map(opt => (
                            <button
                              key={opt}
                              type="button"
                              className="ag-qn-choice"
                              data-type={q.multiple ? 'checkbox' : 'radio'}
                              data-checked={picked(opt) ? '1' : '0'}
                              role={q.multiple ? 'checkbox' : 'radio'}
                              aria-checked={picked(opt)}
                              onClick={() => pick(opt)}
                            >
                              <span className="ag-qn-ind">
                                <AnimatePresence initial={false}>
                                  {picked(opt) && (
                                    <motion.span
                                      style={{ display: 'grid' }}
                                      initial={{ scale: 0.4, opacity: 0 }}
                                      animate={{ scale: 1, opacity: 1 }}
                                      exit={{ scale: 0.4, opacity: 0, transition: { duration: 0.1 } }}
                                      transition={Q_SPRING}
                                    >
                                      {q.multiple ? <Check size={10} aria-hidden /> : <span className="ag-qn-dot" />}
                                    </motion.span>
                                  )}
                                </AnimatePresence>
                              </span>
                              <span style={{ minWidth: 0, flex: 1 }}>{opt}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <input
                        className="ag-qn-field"
                        value={custom}
                        placeholder={q.multiple ? t('qOtherPlaceholderMulti') : t('qOtherPlaceholder')}
                        onChange={e => {
                          setCustom(e.target.value);
                          // 单选自己写了就不算选中的那项
                          if (!q.multiple && e.target.value.trim() && current != null) {
                            window.clearTimeout(timer.current);
                            setAnswers(setAt(null));
                          }
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing && answered) {
                            e.preventDefault();
                            next();
                          }
                        }}
                      />
                    </motion.div>
                  </AnimatePresence>
                  <div className="ag-qn-actions">
                    {total > 1 && (
                      <>
                        <button type="button" className="ag-qn-nav" aria-label={t('qPrev')} title={t('qPrev')} disabled={step === 0} onClick={() => goTo(step - 1)}>
                          <ChevronLeft size={16} aria-hidden />
                        </button>
                        <span className="ag-qn-dots" role="img" aria-label={t('qProgress', { n: step + 1, total })}>
                          {block.questions.map((_, i) => (
                            <motion.span key={i} initial={false} animate={{ scale: i > step ? 0.75 : 1, opacity: i > step ? 0.35 : 1 }} transition={Q_SPRING} />
                          ))}
                        </span>
                      </>
                    )}
                    <button type="button" className="ag-qn-skip" onClick={() => (isLast ? settle(setAt(null)) : goTo(step + 1))}>{t('qSkip')}</button>
                    {isLast ? (
                      <button type="button" className="ag-btn ag-btn-default ag-qn-go wide" disabled={!answered} onClick={next}>
                        {q.multiple && pickedCount > 0 ? t('qSubmitCount', { count: pickedCount }) : t('qSubmit')}
                        <ArrowRight size={14} aria-hidden />
                      </button>
                    ) : (
                      <button type="button" className="ag-btn ag-btn-default ag-qn-go" aria-label={t('qNext')} title={t('qNext')} disabled={!answered} onClick={next}>
                        <ChevronRight size={16} aria-hidden />
                      </button>
                    )}
                  </div>
                </motion.div>
              ) : (
                <motion.div key="result" className="ag-qn-res" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.2, delay: 0.06, ease: Q_EASE } }}>
                  {status === 'answered'
                    ? block.questions.map((qq, i) => (
                        <div key={i}>{qq.question} <b>{answerText(answers[i], t)}</b></div>
                      ))
                    : <div>{t('qClosedNote')}</div>}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function KeyCard({ invalid, t }: { invalid: boolean; t: T }) {
  const retryAfterKey = useAgentStore(s => s.retryAfterKey);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (!key.trim()) return;
    setSaving(true);
    setError('');
    try {
      await saveApiKey(key.trim());
      await retryAfterKey();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="ag-key ag-in">
      <div className="ag-key-t">{invalid ? t('keyInvalid') : t('keyTitle')}</div>
      <div className="ag-key-d">
        {t('keyDesc')}{' '}
        <a href="https://platform.deepseek.com/api_keys" onClick={e => { e.preventDefault(); void openUrl('https://platform.deepseek.com/api_keys'); }} style={{ color: 'var(--link)' }}>
          {t('keyApply')}
        </a>
      </div>
      <div className="ag-key-row">
        <input
          type="password"
          value={key}
          placeholder="sk-..."
          onChange={e => setKey(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void save(); }}
        />
        <button type="button" className="ag-btn ag-btn-default" disabled={saving || !key.trim()} onClick={() => void save()}>{t('keySave')}</button>
      </div>
      {error && <div className="ag-err">{error}</div>}
    </div>
  );
}

function ErrorLine({ block, t }: { block: Extract<AgentBlock, { kind: 'error' }>; t: T }) {
  const text = block.errorKind === 'quota' ? t('quota') : block.errorKind === 'network' ? t('network') : t('errorGeneric', { message: block.message });
  return <div className="ag-err ag-in">{text}</div>;
}

/** 块对象不变就不重渲：流式时只有正在写的那块是新对象 */
const AssistantBlock = memo(function AssistantBlock({ block, live, t }: { block: AgentBlock; live: boolean; t: T }) {
  switch (block.kind) {
    case 'thinking':
      // 想完了的并进本轮开头那一行「思考过程」，这里只出正在想的那一行
      return live ? <span className="ag-tl ag-in"><span className="ag-ti"><Brain size={14} aria-hidden /></span><span className="ag-shim">{t('thinking')}</span></span> : null;
    case 'text':
      return <AgentMarkdown text={block.text} />;
    case 'tool':
      return <ToolLine block={block} t={t} />;
    case 'confirm':
      return <ConfirmBar block={block} t={t} />;
    case 'question':
      return block.done ? <QuestionTrace block={block} t={t} /> : null;
    case 'compaction':
      return (
        <div className="ag-divider ag-in">
          {block.status === 'running' ? <span className="ag-shim">{t('compacting')}</span> : block.status === 'done' ? t('compacted') : t('compactFailed')}
        </div>
      );
    case 'retry':
      return <span className="ag-tl ag-in"><span className="ag-tt">{t('retry', { attempt: block.attempt, max: block.max })}</span></span>;
    case 'error':
      return <ErrorLine block={block} t={t} />;
    case 'needKey':
      return <KeyCard invalid={block.invalid} t={t} />;
    case 'stopped':
      return <span className="ag-tl"><span className="ag-tt">{t('stopped')}</span></span>;
    case 'checkpoint':
      return <CheckpointBar block={block} t={t} />;
    default:
      return null;
  }
});

/** 附件类型图标：默认 16（附件卡片），消息里的小附件传 size-3 */
export function fileIcon(kind: AgentAttachmentKind, size: 'size-3' | 'size-4' = 'size-4') {
  if (kind === 'epub') return <BookOpen className={size} aria-hidden />;
  if (kind === 'text') return <FileCode className={size} aria-hidden />;
  return <FileText className={size} aria-hidden />;
}

interface Turn {
  user?: Extract<AgentBlock, { kind: 'user' }>;
  blocks: AgentBlock[];
}

/** 发出去的一句：图片（一张按原比例、多张 96px 方块）、文件（shadcn Attachment xs，点了用系统程序打开）、文字气泡 */
/** 发出去的那条上面的引用：一行，点一下展开全文 */
function SentQuote({ text }: { text: string }) {
  const { t } = useTranslation('agent');
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className="ag-msg-quote" aria-expanded={open} title={open ? undefined : t('quote.expand')} onClick={() => setOpen(v => !v)}>
      <TextQuote size={12} className="ag-quote-ico" aria-hidden />
      <span className="ag-quote-t">{open ? text : text.replace(/\s+/g, ' ')}</span>
    </button>
  );
}

/** 发出去的那条上面的附带数据（模块打开对话时带的）：一行说明，数据本身不显示 */
function SentContext({ label }: { label: string }) {
  const { t } = useTranslation('agent');
  return (
    <div className="ag-msg-quote" title={t('context.hint')}>
      <Paperclip size={12} className="ag-quote-ico" aria-hidden />
      <span className="ag-quote-t">{t('context.attached', { label })}</span>
    </div>
  );
}

/** 技能词：蓝字，斜杠浅一档（输入框里和发出去的消息里同一个样子） */
export function SkillWord({ command }: { command: string }) {
  return <span className="ag-tok"><span className="ag-tok-sl">/</span>{command}</span>;
}

const UserMessage = memo(function UserMessage({ block }: { block: Extract<AgentBlock, { kind: 'user' }> }) {
  const { t } = useTranslation('agent');
  const setPreview = useAgentStore(s => s.setPreview);
  const images = block.images ?? [];
  const files: AgentAttachment[] = block.files ?? [];
  const skill = slashSkillById(block.skill);
  return (
    <div className="ag-msg end ag-msg-in">
      {block.quote && <SentQuote text={block.quote.text} />}
      {block.context && <SentContext label={block.context.label} />}
      {images.length > 0 && (
        <div className="ag-msg-imgs" data-one={images.length === 1 ? '1' : '0'}>
          {images.map((src, i) => {
            const name = t('attach.imageN', { n: i + 1 });
            return (
              <button key={i} type="button" className="ag-msg-img" aria-label={t('attach.view', { name })} onClick={() => setPreview({ src, name })}>
                <img src={src} alt={name} />
              </button>
            );
          })}
        </div>
      )}
      {files.length > 0 && (
        <div className="ag-msg-files">
          {files.map(f => (
            <Attachment key={f.id} size="xs" className="ag-msg-file" title={t('attach.openFile', { name: f.name })}>
              <AttachmentMedia>{fileIcon(f.kind, 'size-3')}</AttachmentMedia>
              <AttachmentContent><AttachmentTitle>{f.name}</AttachmentTitle></AttachmentContent>
              <AttachmentTrigger aria-label={t('attach.openFile', { name: f.name })} onClick={() => void openAttachment(f.path).catch(() => {})} />
            </Attachment>
          ))}
        </div>
      )}
      {skill ? (
        <div className="ag-bub">
          <SkillWord command={skillText(skill).command} />
          {block.text ? ` ${block.text}` : null}
        </div>
      ) : block.text && <div className="ag-bub">{block.text}</div>}
    </div>
  );
});

function toTurns(blocks: AgentBlock[]): Turn[] {
  const turns: Turn[] = [];
  for (const b of blocks) {
    if (b.kind === 'user') turns.push({ user: b, blocks: [] });
    else {
      if (turns.length === 0) turns.push({ blocks: [] });
      turns[turns.length - 1].blocks.push(b);
    }
  }
  return turns;
}

interface TurnProps {
  user?: Extract<AgentBlock, { kind: 'user' }>;
  blocks: AgentBlock[];
  /** 这一轮正在写的块（只有最后一轮、助手在跑时才有） */
  liveBlock: AgentBlock | null;
  /** 最后一轮、等第一个字 */
  waiting: boolean;
  /** 历史轮：不在视野里时跳过排版和绘制 */
  past: boolean;
  lingerId: string | null;
  t: T;
  onOpenPage: (change: PageChange) => void;
}

function sameTurn(a: TurnProps, b: TurnProps): boolean {
  return a.user === b.user && a.liveBlock === b.liveBlock && a.waiting === b.waiting && a.past === b.past
    && a.lingerId === b.lingerId && a.t === b.t && a.onOpenPage === b.onOpenPage
    && a.blocks.length === b.blocks.length && a.blocks.every((x, i) => x === b.blocks[i]);
}

/** 一轮：用户那句 + 助手这一轮的块 + 页面卡片。块都没变就整轮跳过（历史轮流式时不重渲） */
const TurnView = memo(function TurnView({ user, blocks, liveBlock, waiting, past, lingerId, t, onOpenPage }: TurnProps) {
  // 页面卡片收到这一轮末尾，同一页只留最后一张
  const pages = useMemo(() => {
    const map = new Map<string, PageChange>();
    for (const b of blocks) if (b.kind === 'page') map.set(b.change.path, b.change);
    return [...map.values()];
  }, [blocks]);
  const thoughts = useMemo(() => blocks
    .filter(b => b.kind === 'thinking' && b !== liveBlock)
    .map(b => (b.kind === 'thinking' ? b.text.trim() : ''))
    .filter(Boolean)
    .join('\n\n'), [blocks, liveBlock]);
  return (
    <div className={past ? 'ag-turn ag-turn-past' : 'ag-turn'}>
      {user && <UserMessage block={user} />}
      {(blocks.length > 0 || waiting) && (
        <div className="ag-msg">
          {thoughts && (
            <Collapsible label={t('thought')} icon={<Brain size={14} aria-hidden />}>{thoughts}</Collapsible>
          )}
          {blocks.map((b, bi) => b.kind === 'page' || (b.kind === 'question' && b.id === lingerId) ? null : (
            <AssistantBlock key={bi} block={b} live={b === liveBlock} t={t} />
          ))}
          {waiting && <span className="ag-shim ag-in">{t('thinking')}</span>}
          {pages.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {pages.map(c => <PageCard key={c.path} change={c} t={t} onOpen={onOpenPage} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}, sameTurn);

/** 打开一段对话先只挂最后这么多轮，往上翻快到顶时再补一批（长对话打开不卡） */
const TURN_WINDOW = 12;

/** 翻到顶附近就多挂一批更早的轮（新挂上去的在视野上方，AgentMessages 负责把视野保持在原处） */
function LoadEarlier({ onReach }: { onReach: (sentinel: HTMLElement) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const reach = useRef(onReach);
  useLayoutEffect(() => { reach.current = onReach; });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) reach.current(el);
    }, { root: el.closest('.ag-vp'), rootMargin: '800px 0px 0px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} aria-hidden style={{ height: 1, flexShrink: 0 }} />;
}

export function AgentMessages({ onOpenPage }: { onOpenPage: (change: PageChange) => void }) {
  const { t } = useTranslation('agent');
  const blocks = useAgentStore(s => s.blocks);
  const busy = useAgentStore(s => s.busy);
  const turns = useMemo(() => toTurns(blocks), [blocks]);
  // 从第几轮开始挂：换了对话（第一块变了）就重新从末尾数；对话里新来的轮接在后面，不影响这个起点
  const [win, setWin] = useState({ first: blocks[0], from: Math.max(0, turns.length - TURN_WINDOW) });
  if (win.first !== blocks[0]) setWin({ first: blocks[0], from: Math.max(0, turns.length - TURN_WINDOW) });
  const from = Math.min(win.from, Math.max(0, turns.length - 1));
  // 补挂前记下原来最上面那一轮的位置，挂完把滚动挪回去：贴着顶时浏览器不做滚动锚定，不挪会一路补到底
  const anchor = useRef<{ node: Element; top: number } | null>(null);
  const loadEarlier = useCallback((sentinel: HTMLElement) => {
    const node = sentinel.nextElementSibling;
    anchor.current = node ? { node, top: node.getBoundingClientRect().top } : null;
    setWin(w => ({ ...w, from: Math.max(0, w.from - TURN_WINDOW) }));
  }, []);
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    const vp = a?.node.closest('.ag-vp');
    if (!a || !vp || !a.node.isConnected) return;
    vp.scrollTop += a.node.getBoundingClientRect().top - a.top;
  }, [from]);
  const lastBlock = blocks[blocks.length - 1];
  // 外面每次渲染都给新函数：包一层稳定的，免得每帧把所有轮都判成变了
  const openRef = useRef(onOpenPage);
  useLayoutEffect(() => { openRef.current = onOpenPage; });
  const openPage = useCallback((change: PageChange) => openRef.current(change), []);
  // 答完的问卷在原处停一会儿显示「已回答」再收起，这段时间历史里先不出那一行记录
  const [lingerId, setLingerId] = useState<string | null>(null);
  const shownQuestion = blocks.find((b): b is Extract<AgentBlock, { kind: 'question' }> => b.kind === 'question' && (!b.done || b.id === lingerId));
  const clearLinger = useCallback(() => setLingerId(null), []);
  const waitingFirstToken = busy && (lastBlock?.kind === 'user' || lastBlock?.kind === 'tool' && lastBlock.status !== 'running');

  return (
    <>
      {from > 0 && <LoadEarlier key={from} onReach={loadEarlier} />}
      {turns.map((turn, ti) => {
        if (ti < from) return null;
        const isLastTurn = ti === turns.length - 1;
        return (
          <TurnView
            key={ti}
            user={turn.user}
            blocks={turn.blocks}
            liveBlock={busy && isLastTurn ? lastBlock ?? null : null}
            waiting={isLastTurn && waitingFirstToken}
            past={!isLastTurn}
            lingerId={lingerId}
            t={t}
            onOpenPage={openPage}
          />
        );
      })}
      <MotionConfig reducedMotion="user">
        <AnimatePresence>
          {shownQuestion && (
            <Questionnaire key={shownQuestion.id} block={shownQuestion} t={t} onAnswered={() => flushSync(() => setLingerId(shownQuestion.id))} onSettled={clearLinger} />
          )}
        </AnimatePresence>
      </MotionConfig>
    </>
  );
}
