/**
 * AgentLabPage/ArticleWritingPanel.tsx — 【dev-only】写作 skill 的编辑台 + 试跑台
 *
 * 与提炼那一 tab 同款语言：上面编辑 skill（试穿式，见 SkillEditorPanel），下面选范围试跑，
 * 执笔走的是生产写作执行器本体（装配见 labRuntime.runLabArticleWrite），只有产出物那一侧
 * 是内存桩——不落库、不发写作事件，画布不知道这一页跑过什么。
 *
 * 本 tab 的差异化观测是**取材包概况**：文章的质量上限由「带了多少料进去」定死，而成文
 * 本身看不出材料被预算截过。所以选完范围就先把取材包摊开：每章多少观点、多少材料入选、
 * 多少条被截掉。
 */

import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import { cn } from '@/lib/utils';
import {
  abortArticleWrite, loadArticleDraftContext, type WriteArticleReceipt,
} from '@/services/articleDraftService';
import type { OutlineSkeleton } from '@/services/canvas/outlineRead';
import { ARTICLE_WRITING_SKILL } from '@/services/prompts/skills/articleWriting';
import {
  LAB_ARTICLE_ID,
  runLabArticleWrite,
  summarizeArticleDraftContext,
  type LabDraftContextSummary,
} from './labRuntime';
import { SkillEditorPanel } from './SkillEditorPanel';

/** 范围下拉里「整份大纲」那一档（章节档的值就是章节岛 id） */
const WHOLE_OUTLINE = '';

const RECEIPT_LABEL: Record<WriteArticleReceipt['status'], string> = {
  done: '写完了',
  aborted: '已停止（半篇）',
  error: '出错中断',
  empty_scope: '空范围，没有发起调用',
};

export function ArticleWritingPanel({ topics, topicId, onTopicChange, skeleton, tauri }: {
  topics: Array<{ id: string; name: string }>;
  /** 与提炼 tab 共用同一个主题选择（骨架也由页面那一次加载共用） */
  topicId: string;
  onTopicChange: (topicId: string) => void;
  skeleton?: OutlineSkeleton;
  tauri: boolean;
}) {
  // 写作 skill：编辑框只活在本次会话里（刷新即回生产版），存成预设并【应用】才影响实际链路
  const [skillText, setSkillText] = useState(ARTICLE_WRITING_SKILL);
  const [islandId, setIslandId] = useState(WHOLE_OUTLINE);
  const [instruction, setInstruction] = useState('');

  const [summary, setSummary] = useState<LabDraftContextSummary | null>(null);
  const [summaryError, setSummaryError] = useState('');
  const [summaryLoading, setSummaryLoading] = useState(false);

  const [running, setRunning] = useState(false);
  const [content, setContent] = useState('');
  const [receipt, setReceipt] = useState<WriteArticleReceipt | null>(null);

  // 换了主题就把章节选择退回整纲：上一份大纲的岛 id 在这一份里根本不存在
  useEffect(() => { setIslandId(WHOLE_OUTLINE); }, [topicId]);

  // 选定范围即现场取一次材（真 loadArticleDraftContext，只读）：试跑前后看的是同一份概况，
  // 因为执笔用的就是这一次取材的同一条路径
  useEffect(() => {
    if (!topicId) {
      setSummary(null);
      setSummaryError('');
      return;
    }
    let stale = false;
    setSummaryLoading(true);
    setSummaryError('');
    void loadArticleDraftContext({ topicId, ...(islandId ? { islandId } : {}) })
      .then(context => {
        if (stale) return;
        setSummary(summarizeArticleDraftContext(context));
      })
      .catch((e: unknown) => {
        if (stale) return;
        setSummary(null);
        setSummaryError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => { if (!stale) setSummaryLoading(false); });
    return () => { stale = true; };
  }, [topicId, islandId]);

  async function run() {
    if (!topicId || running || !tauri) return;
    setRunning(true);
    setContent('');
    setReceipt(null);
    try {
      const outcome = await runLabArticleWrite({
        topicId,
        ...(islandId ? { islandId } : {}),
        ...(instruction.trim() ? { instruction } : {}),
        skillText,
        onDelta: setContent,
      });
      setReceipt(outcome);
    } finally {
      setRunning(false);
    }
  }

  const chapters = skeleton?.chapters ?? [];
  const emptyScope = !!summary && summary.nodeCount === 0;

  return (
    <>
      <SkillEditorPanel
        label="写作 skill（写作执行器那次调用的 system prompt）"
        skillId="articleWriting"
        placeholderName="src/services/prompts/skills/articleWriting.ts"
        text={skillText}
        productionText={ARTICLE_WRITING_SKILL}
        onChange={setSkillText}
        onRestore={() => setSkillText(ARTICLE_WRITING_SKILL)}
      />

      <div className="flex-1 min-h-[60vh] flex">
        {/* 左栏：试跑台 + 取材包概况 */}
        <div className="w-1/2 min-w-0 border-r border-border flex flex-col">
          <div className="shrink-0 p-3 border-b border-border space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs flex items-center gap-1.5">
                研究主题
                <select
                  className="border rounded px-2 py-1 bg-background text-xs"
                  value={topicId}
                  onChange={e => onTopicChange(e.target.value)}
                >
                  <option value="">（选一个主题）</option>
                  {topics.map(topic => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs flex items-center gap-1.5">
                写作范围
                <select
                  className="border rounded px-2 py-1 bg-background text-xs"
                  value={islandId}
                  disabled={!topicId}
                  onChange={e => setIslandId(e.target.value)}
                >
                  <option value={WHOLE_OUTLINE}>整份大纲</option>
                  {chapters.map(chapter => (
                    <option key={chapter.id} value={chapter.id}>{chapter.title}</option>
                  ))}
                </select>
              </label>
              {topicId && chapters.length === 0 && (
                <span className="text-[11px] text-muted-foreground">这份大纲还没有章节，只能整纲试跑。</span>
              )}
            </div>
            <textarea
              className="w-full border rounded px-3 py-2 bg-background text-sm resize-y"
              rows={3}
              placeholder="写作指示（可空，如「口语化一点」「重点展开第二章」）…"
              value={instruction}
              onChange={e => setInstruction(e.target.value)}
            />
            <div className="flex items-center gap-2">
              <button
                onClick={run}
                disabled={running || !topicId || !tauri || emptyScope}
                className="px-4 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50"
              >
                {running ? '写作中…' : '试跑'}
              </button>
              {running && (
                <button
                  onClick={() => { abortArticleWrite(LAB_ARTICLE_ID); }}
                  className="px-3 py-1.5 rounded border border-border text-sm hover:bg-accent"
                >
                  停止
                </button>
              )}
              {running && <span className="text-xs text-muted-foreground">正在按大纲成文，右栏实时追加</span>}
              {!tauri && (
                <span className="text-xs text-destructive">当前是浏览器环境，取材依赖本地库，无法运行。</span>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3">
            {/* 常驻横幅：这一页永远不落库、不碰画布 */}
            <div className="rounded border border-warning/40 bg-warning/10 p-2.5 text-[11px] text-warning space-y-0.5">
              <div className="font-medium">dry-run：不落库、不触发画布。</div>
              <div>
                执笔走的是生产写作执行器本体（取材与流式都是真的），只有产出物那一侧是内存桩——
                不写 canvas_articles、不发写作事件，画布上不会冒出产出物节点。
              </div>
            </div>

            {!topicId ? (
              <div className="text-sm text-muted-foreground">选一个主题，这里会先摊开这次带进去的材料。</div>
            ) : summaryError ? (
              <div className="text-sm text-destructive whitespace-pre-wrap">取材失败：{summaryError}</div>
            ) : summaryLoading && !summary ? (
              <div className="text-sm text-muted-foreground">取材中…</div>
            ) : emptyScope ? (
              <div className="text-sm text-muted-foreground">这个范围里还没有观点。</div>
            ) : summary ? (
              <DraftContextSummary summary={summary} />
            ) : null}

            {receipt && (
              <div className="rounded border border-border p-2.5 text-xs space-y-0.5">
                <div className="font-medium">回执：{RECEIPT_LABEL[receipt.status]}</div>
                <div className="text-muted-foreground">
                  范围「{receipt.scopeLabel}」 · {receipt.chars} 字
                </div>
                {receipt.errorMessage && (
                  <div className="text-destructive">{receipt.errorMessage}</div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 右栏：流式正文 */}
        <div className="w-1/2 min-w-0 overflow-auto p-4">
          {content ? (
            <div className={cn(
              'prose prose-sm prose-neutral dark:prose-invert max-w-none',
              '[&>h2]:mt-5 [&>h2]:mb-2 [&>h3]:mt-4 [&>h3]:mb-1.5 [&>p]:my-2',
              '[&>h2:first-child]:mt-0',
            )}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough]}
              >
                {content}
              </ReactMarkdown>
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">
              {running ? '正在按大纲成文…' : '文章正文会显示在这里。'}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** 取材包概况：两层——章（观点数 / 材料数 / 截断数）→ 顶层观点（材料数 / 截断数） */
function DraftContextSummary({ summary }: { summary: LabDraftContextSummary }) {
  return (
    <div className="rounded border border-border p-2.5 text-xs space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          取材包（{summary.scopeKind === 'chapter' ? '单章' : '整纲'}）
        </span>
        <span className="text-muted-foreground">
          {summary.chapters.length} 章 · {summary.nodeCount} 个观点 · 语义关系 {summary.relations} 条
        </span>
      </div>
      {summary.materialsTruncated && (
        <div className="text-warning">材料预算已触顶，靠后的观点只带陈述句。</div>
      )}
      <div className="space-y-1.5">
        {summary.chapters.map(chapter => (
          <div key={chapter.title} className="space-y-0.5">
            <div>
              <span className="font-medium">{chapter.title}</span>
              <span className="ml-1.5 text-muted-foreground">
                {chapter.nodes} 个观点 · 材料 {chapter.materials} 条
                {chapter.omitted > 0 && ` · 截掉 ${chapter.omitted} 条`}
              </span>
            </div>
            <ul className="pl-4 space-y-0.5 text-muted-foreground">
              {chapter.claims.map((claim, i) => (
                <li key={`${claim.text}-${i}`} className="truncate" title={claim.text}>
                  {claim.text}
                  <span className="ml-1.5">
                    [材料 {claim.materials}
                    {claim.omitted > 0 && ` · 截掉 ${claim.omitted}`}]
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
