/**
 * AgentMessages.tsx — 助手面板的消息区：按轮渲染消息块（用户气泡、思考、回复、活动行、确认条、问卷、
 * 分隔线、报错、填 key 卡），每轮末尾放这一轮建了/改了的页面卡片。
 */

import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowRight, BookOpen, Brain, Check, ChevronRight, FileCode, FileText, SquareTerminal, TextQuote, TriangleAlert, Wrench } from '@/components/ui/icons';
import type { AgentAttachment, AgentAttachmentKind, AskAnswer, AskQuestion, PageChange } from '@reading/core/agent';
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment';
import { slashSkillById, skillText } from '@/services/agent/slashSkills';
import { openAttachment } from '@/services/agentAttachments';
import { openUrl } from '@/platform';
import { saveApiKey } from '@/services/translationService';
import { useAgentStore, type AgentBlock } from '@/stores/agentStore';

type T = ReturnType<typeof useTranslation<'agent'>>['t'];

/** 有显示名的工具；browse_topics / edit_page 等老工具已从助手里去掉，留着名字给历史会话回放用 */
const KNOWN_TOOLS = [
  'check_feeds', 'manage_feeds', 'transcribe_media', 'import_file', 'check_maps', 'fetch_url', 'web_search',
  'read', 'ls', 'grep', 'find', 'bash', 'write', 'edit', 'ask_user',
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

function Markdown({ text }: { text: string }) {
  return (
    <div className="ag-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={e => {
                e.preventDefault();
                if (href && /^https?:/i.test(href)) void openUrl(href);
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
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

/** 问卷：单选点了就到下一题（最后一题直接提交），多选、自己写用「下一题 / 提交」 */
function Questionnaire({ block, t }: { block: Extract<AgentBlock, { kind: 'question' }>; t: T }) {
  const answerQuestion = useAgentStore(s => s.answerQuestion);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<AskAnswer[]>(() => block.questions.map(() => null));
  const [custom, setCustom] = useState('');
  const q: AskQuestion = block.questions[step];
  const total = block.questions.length;
  const isLast = step === total - 1;

  const commit = (next: AskAnswer[]) => {
    setAnswers(next);
    setCustom('');
    if (isLast) answerQuestion(block.id, next);
    else setStep(step + 1);
  };
  const setAt = (value: AskAnswer): AskAnswer[] => answers.map((a, i) => (i === step ? value : a));
  const current = answers[step];
  const picked = (opt: string) => (Array.isArray(current) ? current.includes(opt) : current === opt);

  const pick = (opt: string) => {
    if (q.multiple) {
      const list = Array.isArray(current) ? current : [];
      const next = list.includes(opt) ? list.filter(o => o !== opt) : [...list, opt];
      setAnswers(setAt(next.length ? next : null));
    } else {
      commit(setAt(opt));
    }
  };
  const next = () => {
    const text = custom.trim();
    commit(setAt(text ? (q.multiple ? [...(Array.isArray(current) ? current : []), text] : text) : current));
  };

  return (
    <div className="ag-qc-wrap">
      <div className="ag-qc" role="group">
        {total > 1 && <div className="ag-qn-prog">{t('qProgress', { n: step + 1, total })}</div>}
        <div className="ag-qn-title">{q.question}</div>
        {q.options && q.options.length > 0 && (
          <div className="ag-qn-choices">
            {q.options.map(opt => (
              <button
                key={opt}
                type="button"
                className="ag-qn-choice"
                data-type={q.multiple ? 'checkbox' : 'radio'}
                data-checked={picked(opt) ? '1' : '0'}
                role={q.multiple ? 'menuitemcheckbox' : 'menuitemradio'}
                aria-checked={picked(opt)}
                onClick={() => pick(opt)}
              >
                <span className="ag-qn-ind">{picked(opt) && (q.multiple ? <Check size={10} aria-hidden /> : <span style={{ width: 6, height: 6, borderRadius: 999, background: 'var(--sidebar)' }} />)}</span>
                <span style={{ minWidth: 0, flex: 1 }}>{opt}</span>
              </button>
            ))}
          </div>
        )}
        <input
          className="ag-qn-field"
          value={custom}
          placeholder={t('qOtherPlaceholder')}
          onChange={e => setCustom(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && custom.trim()) {
              e.preventDefault();
              next();
            }
          }}
        />
        <div className="ag-qn-actions">
          {step > 0 && <button type="button" className="ag-btn ag-btn-outline" onClick={() => setStep(step - 1)}>{t('qPrev')}</button>}
          <button type="button" className="ag-btn ag-btn-outline" onClick={() => answerQuestion(block.id, null)}>{t('qDismiss')}</button>
          <span style={{ flex: 1 }} />
          <button type="button" className="ag-btn ag-btn-outline" onClick={() => commit(setAt(null))}>{t('qSkip')}</button>
          {(q.multiple || custom.trim()) && (
            <button type="button" className="ag-btn ag-btn-default" onClick={next}>{isLast ? t('qSubmit') : t('qNext')}</button>
          )}
        </div>
      </div>
    </div>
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

function AssistantBlock({ block, live, t }: { block: AgentBlock; live: boolean; t: T }) {
  switch (block.kind) {
    case 'thinking':
      // 想完了的并进本轮开头那一行「思考过程」，这里只出正在想的那一行
      return live ? <span className="ag-tl ag-in"><span className="ag-ti"><Brain size={14} aria-hidden /></span><span className="ag-shim">{t('thinking')}</span></span> : null;
    case 'text':
      return <Markdown text={block.text} />;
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
    default:
      return null;
  }
}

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

/** 技能词：蓝字，斜杠浅一档（输入框里和发出去的消息里同一个样子） */
export function SkillWord({ command }: { command: string }) {
  return <span className="ag-tok"><span className="ag-tok-sl">/</span>{command}</span>;
}

function UserMessage({ block }: { block: Extract<AgentBlock, { kind: 'user' }> }) {
  const { t } = useTranslation('agent');
  const setPreview = useAgentStore(s => s.setPreview);
  const images = block.images ?? [];
  const files: AgentAttachment[] = block.files ?? [];
  const skill = slashSkillById(block.skill);
  return (
    <div className="ag-msg end ag-msg-in">
      {block.quote && <SentQuote text={block.quote.text} />}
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
}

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

export function AgentMessages({ onOpenPage }: { onOpenPage: (change: PageChange) => void }) {
  const { t } = useTranslation('agent');
  const blocks = useAgentStore(s => s.blocks);
  const busy = useAgentStore(s => s.busy);
  const turns = toTurns(blocks);
  const lastBlock = blocks[blocks.length - 1];
  const pendingQuestion = blocks.find((b): b is Extract<AgentBlock, { kind: 'question' }> => b.kind === 'question' && !b.done);
  const waitingFirstToken = busy && (lastBlock?.kind === 'user' || lastBlock?.kind === 'tool' && lastBlock.status !== 'running');

  return (
    <>
      {turns.map((turn, ti) => {
        const isLastTurn = ti === turns.length - 1;
        // 页面卡片收到这一轮末尾，同一页只留最后一张
        const pages = new Map<string, PageChange>();
        for (const b of turn.blocks) if (b.kind === 'page') pages.set(b.change.path, b.change);
        const thoughts = turn.blocks
          .filter(b => b.kind === 'thinking' && !(busy && isLastTurn && b === lastBlock))
          .map(b => (b.kind === 'thinking' ? b.text.trim() : ''))
          .filter(Boolean)
          .join('\n\n');
        return (
          <div key={ti} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {turn.user && <UserMessage block={turn.user} />}
            {(turn.blocks.length > 0 || (isLastTurn && waitingFirstToken)) && (
              <div className="ag-msg">
                {thoughts && (
                  <Collapsible label={t('thought')} icon={<Brain size={14} aria-hidden />}>{thoughts}</Collapsible>
                )}
                {turn.blocks.map((b, bi) => b.kind === 'page' ? null : (
                  <AssistantBlock key={bi} block={b} live={busy && isLastTurn && b === lastBlock} t={t} />
                ))}
                {isLastTurn && waitingFirstToken && <span className="ag-shim ag-in">{t('thinking')}</span>}
                {pages.size > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {[...pages.values()].map(c => <PageCard key={c.path} change={c} t={t} onOpen={onOpenPage} />)}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {pendingQuestion && <Questionnaire key={pendingQuestion.id} block={pendingQuestion} t={t} />}
    </>
  );
}
