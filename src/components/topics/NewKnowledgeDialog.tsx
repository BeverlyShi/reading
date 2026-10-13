/**
 * NewKnowledgeDialog — 在某份资料下新建概念 / 实体的起名弹窗（照原型 create.js 的 `P.modals.newK`）。
 *
 * 名字就是页面身份、全库唯一：边打字边查重（checkKnowledgeName），同类同名直接「挂过来」或「打开」，
 * 被别的类型占用就拦住；下方列出库里已有的命中页与相近的同类页。受控组件，只报意图，落盘、刷新、开标签归调用方。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Lightbulb, User } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  checkKnowledgeName, KNOWLEDGE_LABEL, similarKnowledge, type KnowledgeKind,
} from '@/services/topics/createKnowledge';
import { buildKnowledgeUsage } from '@/services/topics/knowledgeUsage';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { BTN_SM_QUIET } from '@/components/materials/MaterialActions';
import { BTN, DIALOG, FOOT, GHOST, SUB, TITLE } from './TopicDialogs';
import { truncateTitle } from './topicVisuals';
import { Trans, useTranslation } from 'react-i18next';

export interface NewKnowledgeTarget {
  kind: KnowledgeKind;
  bookId: string;
  bookTitle: string;
}

const KIND_ICON = { concept: Lightbulb, entity: User } as const;
const EXAMPLE_KEY = { concept: 'newKnowledge.exampleConcept', entity: 'newKnowledge.exampleEntity' } as const;

export function NewKnowledgeDialog({ target, index, extraTitles, busy = false, onCancel, onCreate, onAttach, onOpen }: {
  /** 在哪份资料下建哪一类；null = 不开 */
  target: NewKnowledgeTarget | null;
  index: WikiIndex;
  /** 文件树里有、索引里没有的文件名（去扩展名），查重时一并算上 */
  extraTitles?: Iterable<string>;
  /** 调用方落盘中：主按钮与「挂过来」都禁用 */
  busy?: boolean;
  onCancel: () => void;
  /** 可新建：名字已 trim */
  onCreate: (name: string) => void;
  /** 库里已有、还没挂在这份资料下：主按钮或相近列表的「挂过来」 */
  onAttach: (rel: string) => void;
  /** 已经挂在这份资料下：主按钮「打开」 */
  onOpen: (rel: string) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={open => { if (!open) onCancel(); }}>
      {target && (
        <NewKnowledgeBody
          key={`${target.kind}:${target.bookId}`}
          target={target}
          index={index}
          extraTitles={extraTitles}
          busy={busy}
          onCancel={onCancel}
          onCreate={onCreate}
          onAttach={onAttach}
          onOpen={onOpen}
        />
      )}
    </Dialog>
  );
}

function NewKnowledgeBody({ target, index, extraTitles, busy, onCancel, onCreate, onAttach, onOpen }: {
  target: NewKnowledgeTarget;
  index: WikiIndex;
  extraTitles?: Iterable<string>;
  busy: boolean;
  onCancel: () => void;
  onCreate: (name: string) => void;
  onAttach: (rel: string) => void;
  onOpen: (rel: string) => void;
}) {
  const { t } = useTranslation('topics');
  const { kind, bookId, bookTitle } = target;
  const label = KNOWLEDGE_LABEL[kind];
  const Icon = KIND_ICON[kind];
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const usage = useMemo(() => buildKnowledgeUsage(index), [index]);
  const topicCount = useMemo(() => buildBookTopicIndex(index).get(bookId)?.length ?? 0, [index, bookId]);
  const check = useMemo(
    () => checkKnowledgeName({ index, kind, name, bookId, extraTitles }),
    [index, kind, name, bookId, extraTitles],
  );
  const similar = useMemo(() => similarKnowledge({ index, kind, name, bookId }), [index, kind, name, bookId]);

  const primary = (() => {
    const { state, hit } = check;
    if (state === 'new') return { label: t('newKnowledge.create'), run: () => onCreate(check.name) };
    if (state === 'exists' && hit) return { label: t('newKnowledge.attachHere'), run: () => onAttach(hit.rel) };
    if (state === 'attached' && hit) return { label: t('open'), run: () => onOpen(hit.rel) };
    return null;
  })();
  const submit = () => { if (primary && !busy) primary.run(); };

  const inUse = (page: WikiPage) => ((usage.get(page.rel)?.length ?? 0) > 0 ? t('newKnowledge.inUse') : null);
  const row = (page: WikiPage, tail: ReactNode) => (
    <div key={page.rel} role="group" aria-label={page.title} className="flex min-h-9 items-center gap-2.5 rounded-md px-2 py-1.5 text-xs">
      <Icon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" title={page.title}>{page.title}</span>
      {inUse(page) && <span className="shrink-0 text-[11px] text-muted-foreground">{inUse(page)}</span>}
      {tail}
    </div>
  );
  const caption = (text: string) => <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">{text}</div>;
  const hasList = !!check.hit || similar.length > 0;

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex max-h-[80vh] w-[460px] max-w-[calc(100%-2rem)] flex-col')}>
      <DialogTitle className={TITLE}>{t('newKnowledge.title', { label })}</DialogTitle>
      <DialogDescription className={SUB}>
        {t('newKnowledge.attachTo', { title: truncateTitle(bookTitle, 30) })}
        {topicCount > 1 && <Trans t={t} i18nKey="newKnowledge.inTopics" count={topicCount} values={{ label: label.toLowerCase() }} components={{ b: <b /> }} />}
        {topicCount === 0 && t('newKnowledge.noTopic')}
      </DialogDescription>
      <div className="px-5 pb-3">
        <label className="flex h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
          <Icon aria-hidden="true" className="size-3" />
          <input
            ref={inputRef}
            value={name}
            placeholder={t('newKnowledge.placeholder', { label, example: t(EXAMPLE_KEY[kind]) })}
            aria-label={t('newKnowledge.nameLabel', { label })}
            onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
            }}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <p
          role="status"
          className={cn(
            'mt-2 min-h-5 text-[11px] leading-[1.6]',
            check.state === 'empty' ? 'text-muted-foreground'
              : check.state === 'invalid' || check.state === 'taken' ? 'text-destructive'
                : 'text-foreground/75',
          )}
        >
          {check.message}
        </p>
      </div>
      {hasList && (
        <div className="max-h-[220px] min-h-0 overflow-auto px-3 pb-2">
          {check.hit && <>{caption(t('newKnowledge.existing'))}{row(check.hit, null)}</>}
          {similar.length > 0 && (
            <>
              {caption(t('newKnowledge.similar', { label }))}
              {similar.map(({ page, attached }) => row(page, attached ? (
                <span className="shrink-0 text-[11px] text-muted-foreground">{t('newKnowledge.attachedHere')}</span>
              ) : (
                <Button variant="ghost" className={BTN_SM_QUIET} disabled={busy} onClick={() => onAttach(page.rel)}>{t('newKnowledge.attach')}</Button>
              )))}
            </>
          )}
        </div>
      )}
      <div className={FOOT}>
        <Button variant="ghost" className={GHOST} onClick={onCancel}>{t('cancel')}</Button>
        <Button className={BTN} disabled={!primary || busy} onClick={submit}>{primary?.label ?? t('newKnowledge.create')}</Button>
      </div>
    </DialogContent>
  );
}
