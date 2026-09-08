import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ExternalLink, FileText, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { buildNameIndex, resolveName } from '@/services/wiki/pageView';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { cn } from '@/lib/utils';
import { WikiMarkdown } from './WikiMarkdown';

/** 一书的全部来源，以及与来源直接相连的知识页；不沿知识页继续扩散。 */
export function collectBookKnowledge(index: WikiIndex, bookId: string) {
  const names = buildNameIndex(index);
  const sources = [...new Set(index.bookIdToSources.get(bookId) ?? [])]
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiPage => page?.type === 'source');
  const knowledge = new Map<string, WikiPage>();
  for (const source of sources) {
    const targets = [
      ...source.outLinks, ...Object.values(source.relations).flat(),
      ...(index.backlinks.get(source.rel) ?? []),
    ];
    for (const target of targets) {
      const page = index.byRel.get(target) ?? resolveName(names, target, source.type);
      if (page?.type === 'concept' || page?.type === 'entity') knowledge.set(page.rel, page);
    }
  }
  return [
    { label: '来源笔记', pages: sources },
    { label: '概念', pages: [...knowledge.values()].filter(page => page.type === 'concept') },
    { label: '实体', pages: [...knowledge.values()].filter(page => page.type === 'entity') },
  ];
}

export function ReaderKnowledgePanel({ bookId, onOpenPage }: {
  bookId: string;
  onOpenPage: (rel: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const { index, loading } = useWikiIndex();
  const error = useWikiIndexStore(s => s.error);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const immersive = useAppTopBarStore(s => s.immersive);
  const [expanded, setExpanded] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [previewRel, setPreviewRel] = useState<string | null>(null);
  const groups = useMemo(() => collectBookKnowledge(index, bookId), [index, bookId]);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const preview = previewRel ? index.byRel.get(previewRel) : undefined;

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setExpanded(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => { setPreviewRel(null); }, [bookId, root]);

  return (
    <aside
      aria-label="相关知识"
      className={cn(
        'flex h-full shrink-0 flex-col border-l border-border/50 bg-background',
        expanded ? 'w-80 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:max-w-[90%] max-lg:shadow-lg' : 'w-10',
        immersive && 'hidden',
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-1 px-1.5">
        {expanded && <h2 className="min-w-0 flex-1 px-2 text-[13px] font-medium">相关知识</h2>}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? '收起相关知识' : '展开相关知识'}
          title={expanded ? '收起相关知识' : '展开相关知识'}
          aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? <PanelRightClose /> : <PanelRightOpen />}
        </Button>
      </div>
      {expanded && (
        !root ? <p className="px-4 py-2 text-xs text-muted-foreground">尚未设置知识库目录。</p>
          : error ? <p role="alert" className="px-4 py-2 text-xs text-destructive">相关知识读取失败，请稍后重试。</p>
            : loading || indexedRoot !== root ? <p className="px-4 py-2 text-xs text-muted-foreground">正在加载相关知识…</p>
              : previewRel ? (
                <>
                  <div className="flex items-center justify-between border-b border-border/50 px-3 pb-2">
                    <Button variant="ghost" size="sm" onClick={() => setPreviewRel(null)}><ArrowLeft />返回列表</Button>
                    <Button variant="ghost" size="sm" disabled={!preview} onClick={() => onOpenPage(previewRel)}><ExternalLink />打开完整页</Button>
                  </div>
                  <ScrollArea key={`${root}:${previewRel}`} className="min-h-0 flex-1">
                    <div className="overflow-hidden px-4 py-3 [overflow-wrap:anywhere]">
                      {preview ? (
                        <>
                          <h3 className="mb-4 text-base font-semibold leading-relaxed">{preview.title}</h3>
                          <KnowledgePreview root={root} page={preview} names={names} onOpenPage={setPreviewRel} />
                        </>
                      ) : <p className="text-xs text-muted-foreground">这个页面已不存在。</p>}
                    </div>
                  </ScrollArea>
                </>
              ) : (
                <ScrollArea className="min-h-0 flex-1">
                  <div className="space-y-5 px-3 pb-5">
                    {index.readFailures.length > 0 && <p role="status" className="text-xs text-muted-foreground">部分知识页读取失败，列表可能不完整。</p>}
                    {groups.map(group => (
                      <section key={group.label} aria-label={group.label}>
                        <h3 className="mb-1 px-1 text-xs font-medium text-muted-foreground">{group.label} <span className="tabular-nums">{group.pages.length}</span></h3>
                        {group.pages.length === 0 ? <p className="px-1 py-2 text-xs leading-relaxed text-muted-foreground">{group.label === '来源笔记' ? '这份资料还没有整理成来源笔记。' : `暂无直接关联的${group.label}。`}</p> : group.pages.map(page => (
                          <Button key={page.rel} variant="ghost" className="h-auto min-h-8 w-full justify-start py-2 text-left text-xs font-normal" title={page.title} aria-label={`预览：${page.title}`} onClick={() => setPreviewRel(page.rel)}>
                            <FileText className="size-3.5 text-muted-foreground" />
                            <span className="truncate">{page.title}</span>
                          </Button>
                        ))}
                      </section>
                    ))}
                  </div>
                </ScrollArea>
              )
      )}
    </aside>
  );
}

function KnowledgePreview({ root, page, names, onOpenPage }: {
  root: string;
  page: WikiPage;
  names: ReturnType<typeof buildNameIndex>;
  onOpenPage: (rel: string) => void;
}) {
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    readFile(root, page.rel).then(content => {
      if (alive) setBody(splitFrontmatter(content).body);
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [root, page.rel]);

  if (error) return <p role="alert" className="text-xs text-destructive">页面读取失败，请返回列表后重试。</p>;
  if (body === null) return <p className="text-xs text-muted-foreground">加载中…</p>;
  return <WikiMarkdown body={body} names={names} fromType={page.type} rel={page.rel} onOpenPage={onOpenPage} />;
}
