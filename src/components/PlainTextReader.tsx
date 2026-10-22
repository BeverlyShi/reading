import { useEffect, useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getContentRawText } from '@/services/contentRawService';
import type { Book } from '@/types/book';
import { LoadingVeil } from '@/components/LoadingVeil';

interface PlainTextReaderProps {
  book: Book;
}

export function PlainTextReader({ book }: PlainTextReaderProps) {
  const { t } = useTranslation('reader');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setText('');

    getContentRawText(book.id)
      .then((rawText) => {
        if (!cancelled) setText(rawText);
      })
      .catch(() => {
        if (!cancelled) setText('');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [book.id]);

  const paragraphs = useMemo(
    () => text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean),
    [text],
  );

  return (
    <div className="h-full overflow-y-auto bg-background">
      <article className="mx-auto px-10 py-10">
        <div className="mb-8 flex items-start gap-3 border-b border-border/40 pb-5">
          <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <FileText className="size-3.5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-widest text-muted-foreground">
              {book.format === 'pdf' ? 'PDF' : 'Article'}
            </p>
            <h1 className="mt-1 truncate text-base font-semibold text-foreground">
              {book.title}
            </h1>
            {book.author && (
              <p className="mt-1 text-[13px] text-muted-foreground">{book.author}</p>
            )}
          </div>
        </div>

        {loading ? (
          <div className="relative min-h-[260px]">
            <LoadingVeil label={t('plainText.loading')} />
          </div>
        ) : paragraphs.length > 0 ? (
          <div
            // design-token-exception: 阅读器正文排版，不属界面字号
            className="space-y-4 text-[17px] leading-8 text-foreground/90"
          >

            {paragraphs.map((paragraph, index) => (
              <p key={index} className="whitespace-pre-wrap">
                {paragraph}
              </p>
            ))}
          </div>
        ) : (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 text-center">
            <p className="text-[13px] text-foreground">{t('plainText.empty')}</p>

            <p className="max-w-sm text-[11px] leading-5 text-muted-foreground">
              {t('plainText.emptyHint')}
            </p>
          </div>
        )}
      </article>
    </div>
  );
}
