/**
 * FeedItemReaderPage — 收件箱条目的阅读页（技术方案 §5.2）。
 *
 * 正文用资料库同一个 ArticleReader 渲染，但**这一条不在库里**：喂进去的是个临时 Book
 * （id 形如 `feed:<itemId>`），正文由 props 直接给，进度只回调到内存不落库，也不挂
 * SelectionActionBar——只看不划就不留任何痕迹，资料库的门槛靠这一条守住。
 *
 * feed 只给摘要的条目暂时显示摘要 + 原文链接；全文抓取与「收进资料库」是批 2 的事。
 */
import { useEffect, useMemo } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { ArticleReader } from '@/components/ArticleReader';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useInboxStore } from '@/stores/inboxStore';
import { isTauri } from '@/services/env';
import { READER_SETTINGS_DEFAULTS, type Book } from '@/types/book';

/** 临时 Book：只为喂 ArticleReader，绝不落库（`feed:` 前缀是它的身份证）。 */
function toTempBook(itemId: string, title: string, link: string | null): Book {
  return {
    id: `feed:${itemId}`,
    filePath: '',
    title,
    author: '',
    language: 'zh',
    format: 'article',
    sourceUrl: link ?? undefined,
    createdAt: Date.now(),
  };
}

export function FeedItemReaderPage({ itemId, onOpenInbox }: {
  itemId: string;
  /** 回列表；带 feedId 时顺便把左栏切到那个源（面包屑中间那一段）。 */
  onOpenInbox: (feedId?: string) => void;
}) {
  const item = useInboxStore(s => s.items.find(i => i.id === itemId));
  const feed = useInboxStore(s => s.feeds.find(f => f.id === item?.feedId));
  const markSeen = useInboxStore(s => s.markSeen);
  const ignore = useInboxStore(s => s.ignore);

  // 打开即已看：不留痕的动作里只有这一个写库（红点靠它消）。
  useEffect(() => { void markSeen(itemId); }, [itemId, markSeen]);

  const book = useMemo(
    () => (item ? toTempBook(item.id, item.title, item.link) : null),
    [item],
  );

  if (!item || !book) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-muted-foreground">
        <p role="status">这条内容已不在收件箱里。</p>
        <Button variant="outline" onClick={() => onOpenInbox()}>返回收件箱</Button>
      </div>
    );
  }

  const openOriginal = () => { if (item.link && isTauri()) openUrl(item.link).catch(() => {}); };

  return (
    <div className="flex h-full min-h-0 flex-col p-4 lg:p-6">
      <div className="mx-auto flex min-h-0 w-full max-w-[820px] flex-1 flex-col">
        <div className="mb-3 flex min-h-10 shrink-0 items-center gap-3 py-1">
          <Breadcrumb
            className="flex-1"
            items={[
              { label: '收件箱', onClick: () => onOpenInbox() },
              { label: feed?.title ?? '未知来源', onClick: () => onOpenInbox(item.feedId) },
              { label: item.title },
            ]}
          />
          {/* TODO 批2：接 saveToLibrary（走 importBook，回写 status='saved' + savedBookId） */}
          <Button size="sm" onClick={() => toast('「收进资料库」在下一批接入')}>收进资料库</Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { void ignore(item.id).then(() => onOpenInbox()); }}
          >
            忽略
          </Button>
        </div>
        <Card className="min-h-0 flex-1 gap-0 overflow-hidden rounded-lg py-0 shadow-none ring-border/40">
          {item.contentHtml ? (
            <ArticleReader
              key={item.id}
              book={book}
              html={item.contentHtml}
              settings={READER_SETTINGS_DEFAULTS}
              // 进度只在内存：这条还没进库，没有 reading_progress 可写（§5.2）
              onProgress={() => {}}
            />
          ) : (
            <div className="mx-auto max-w-[720px] px-8 py-10">
              <h1 className="text-xl font-semibold leading-relaxed">{item.title}</h1>
              <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
                {item.summary ?? '这个源只给了标题，正文要到原文去看。'}
              </p>
              {item.link && (
                <Button variant="link" className="mt-4 px-0" onClick={openOriginal}>
                  <ExternalLink />在浏览器打开原文
                </Button>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
