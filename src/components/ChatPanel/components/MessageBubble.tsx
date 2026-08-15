import { useEffect, useMemo, useState } from 'react';
import { Sparkles, RotateCcw, Undo2, Copy, Check, RefreshCw } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly';
import remarkCjkFriendlyGfmStrikethrough from 'remark-cjk-friendly-gfm-strikethrough/parseOnly';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { cn } from '@/lib/utils';
import type { AgentProgressEvent, AIChatMessage, Citation } from '@/services/aiChatService';
import { isMessageExtracted } from '@/services/canvasService';
import { injectCitationMarkers, formatMessageTime, CITATION_SANITIZE_SCHEMA } from '../chatUtils';
import type { Anchor } from '../types';
import { CitationList } from './CitationList';
import { ResearchStageCard } from './ResearchStageCard';
import { WebCitationPopover } from './WebCitationPopover';
import { AttachmentChip } from './AttachmentChip';
import { ImportedBookCards } from './ImportedBookCards';
import { OutlineChangeCard } from './OutlineChangeCard';
import { splitAttachmentBlock, type ChatAttachment } from '../attachments';

/* ── Message bubble ── */

export function MessageBubble({
  message, anchor, onExtract, landing, busy, justExtracted, canUndo, onUndo, notice, onJumpToCitation,
  canExtract = true, isLast = false, streaming = false, onRegenerate, researchEvents,
}: {
  message: AIChatMessage;
  /** 该回答绑定的追问锚点（来自画布节点「深入追问」）；带锚点 → 提炼时自动连锚点边 */
  anchor?: Anchor;
  onExtract: (message: AIChatMessage) => void;
  /** BEV-174：该回答正在提炼落地中（状态行显示固定提示） */
  landing: boolean;
  /** BEV-174：有任一回答正在提炼落地（其它回答的提炼/重提/撤销按钮置灰） */
  busy: boolean;
  /** 本轮已提炼到画布 */
  justExtracted: boolean;
  /** BEV-174：该回答是最近一次提炼、且撤销令牌仍有效 → 显示「撤销此次」 */
  canUndo: boolean;
  /** 撤销此次（净删本次落地的新簇，必要时复原被覆盖的旧簇） */
  onUndo: () => void;
  /** 提炼提示（无结构 / 失败），仅来源回答展示 */
  notice: string | null;
  /** BEV-155：点击引用角标 / 来源项 → 跳转原文片段 */
  onJumpToCitation?: (citation: Citation) => void;
  /** 是否可提炼到画布：无画布镜头（书架页）时整组提炼动作不出 */
  canExtract?: boolean;
  /** 该条是最后一条 AI 回答（只有它能「重新回答」） */
  isLast?: boolean;
  /** 该条正在流式生成中（动作条随之隐藏，交给底部生成指示器） */
  streaming?: boolean;
  /** 重新回答（就地重出最后一条 AI 回答） */
  onRegenerate?: () => void;
  /** 本轮研究进展事件（transient，仅本会话期存在）；有则在回答上方给一个可展开的「过程」视图 */
  researchEvents?: AgentProgressEvent[];
}) {
  const isUser = message.role === 'user';
  const truncate = (t: string, max = 50) => t.length > max ? t.slice(0, max) + '...' : t;

  // BEV-155/BEV-329 PR2：引用归因（仅 assistant）。citations/webCitations 为空 → 不渲染任何引用 UI。
  const citations = message.citations;
  const webCitations = message.webCitations;
  const citeByNo = useMemo(
    () => new Map((citations ?? []).map(c => [c.no, c])),
    [citations],
  );

  // 分离引用前缀和正文
  const [quoteText, afterQuote] = (() => {
    if (isUser && message.content.startsWith('[引用] ')) {
      const nl = message.content.indexOf('\n\n');
      if (nl !== -1) {
        return [message.content.slice(5, nl), message.content.slice(nl + 2)];
      }
    }
    return [null, message.content];
  })();

  // 附件说明块同样从正文里摘出来单独渲成 chip——它是写给模型看的元信息，
  // 原样显示在气泡里就成了一串路径噪音。当轮优先用内存里的结构化原件（带体积），
  // 翻历史时只剩字符串，退回从说明块拆
  const { body: bodyText, attachments: parsedAttachments } = isUser
    ? splitAttachmentBlock(afterQuote)
    : { body: afterQuote, attachments: [] };
  const shownAttachments: ChatAttachment[] = message.attachments
    ?? parsedAttachments.map((a, i) => ({ id: `${message.id}-att-${i}`, ...a }));

  // 用户引文 chip 展开态（点击在截断/全文间切换）
  const [quoteExpanded, setQuoteExpanded] = useState(false);

  // BEV-329 PR2：网页引用 popover 状态（受控，含锚点位置）
  const [popoverState, setPopoverState] = useState<{ id: number; anchorRect: DOMRect } | null>(null);
  const openWebCitation = popoverState
    ? webCitations?.find(w => w.id === popoverState.id)
    : undefined;

  // 历史提炼状态：该消息此前是否已入库（挂载时查一次）
  const [historyExtracted, setHistoryExtracted] = useState(false);
  useEffect(() => {
    if (isUser || !canExtract) return;
    let alive = true;
    isMessageExtracted(message.id).then(done => { if (alive) setHistoryExtracted(done); });
    return () => { alive = false; };
  }, [isUser, canExtract, message.id]);

  const extracted = justExtracted || historyExtracted;
  // 流式生成中不出动作条（半截回答上的 提炼/复制 没有意义，状态交给底部生成指示器）
  const canShowButton = !isUser && bodyText.trim().length > 0 && !streaming;

  // 复制回答正文（Tauri WKWebView 支持 navigator.clipboard；兜底走临时 textarea）
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(bodyText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = bodyText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      data-message-id={message.id}
      className={cn(
        'group flex flex-col min-w-0',
        isUser ? 'self-end items-end max-w-[85%]' : 'self-stretch items-start',
      )}
    >
      {/* 用户引文 chip：气泡外、右对齐；点击展开/收起全文（与 AI 引用同等回看待遇） */}
      {isUser && quoteText && (
        <button
          type="button"
          onClick={() => setQuoteExpanded(v => !v)}
          title={quoteExpanded ? '收起引文' : '展开完整引文'}
          className="mb-1 max-w-[260px] rounded-md border border-border/50 bg-background/50 px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:bg-foreground/[0.04] transition-colors"
        >
          <span className={quoteExpanded ? 'whitespace-pre-wrap' : 'block truncate'}>
            {quoteExpanded ? quoteText : truncate(quoteText)}
          </span>
        </button>
      )}
      {/* 用户消息 meta：谁在问、当时浏览什么、什么时候问的。env 仅当轮内存，历史消息只剩时间 */}
      {isUser && (
        <div className="mb-1 flex items-center gap-1.5 text-[10px] text-muted-foreground/60 select-none">
          <span>你{message.env ? ` · 当时浏览 ${message.env}` : ''}</span>
          <span>{formatMessageTime(message.createdAt)}</span>
        </div>
      )}
      {/* 研究过程卡（三阶段 + 详情折叠）：渲在回答上方。runTurn 一开跑就写空事件数组，
          所以卡在「理解问题」态立即出现，回答上屏前它就是这条消息的全部可见内容 */}
      {!isUser && (researchEvents !== undefined || streaming) && (
        <ResearchStageCard
          events={researchEvents ?? []}
          streaming={streaming}
          hasContent={bodyText.trim().length > 0}
        />
      )}
      {/* 一字未出的在飞回答：只出过程卡，不撑空的 prose 容器（否则留白 + 双倍间距） */}
      {(isUser || bodyText.trim() !== '') && (
      <div
        className={cn(
          'text-sm leading-relaxed',
          isUser
            // 回合骨架：用户消息用钴蓝淡底气泡收住（替代原「右侧细竖线」的方案1）；AI 保持全宽静默文档流
            ? 'rounded-2xl bg-[var(--canvas-accent-tint)] px-3.5 py-2 text-foreground'
            : 'w-full text-foreground',
        )}
      >
        {isUser ? (
          <>
            {/* 气泡内附件 chip：发出去之后仍看得见这次带了哪些文件 */}
            {shownAttachments.length > 0 && (
              <span className="mb-1.5 flex flex-wrap gap-1.5">
                {shownAttachments.map(a => (
                  <AttachmentChip key={a.id} attachment={a} inBubble />
                ))}
              </span>
            )}
            {bodyText && <span className="block whitespace-pre-wrap">{bodyText}</span>}
          </>
        ) : (
          <div className="prose prose-sm prose-neutral dark:prose-invert max-w-none
                          [&>p]:my-1 [&>ul]:my-1 [&>ol]:my-1 [&>ul]:pl-4 [&>ol]:pl-4
                          [&>p:first-child]:mt-0 [&>p:last-child]:mb-0
                          [&>h2]:mt-4 [&>h2]:mb-1.5 [&>h3]:mt-4 [&>h3]:mb-1.5 [&>h4]:mt-3 [&>h4]:mb-1">
            <ReactMarkdown
              // cjk-friendly 两枚插件放在 gfm 之后（包文档要求的顺序）：CommonMark 的 flanking
              // 判定把 「」。 之类当标点，`**「xxx」**` 紧贴汉字时强调不生效，模型写的加粗小标题
              // 就会裸显成一串星号。strikethrough 那枚是 gfm 的 ~~ 配套（gfm 已开）
              remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough]}
              // rehypeRaw 解析模型输出的原始 HTML（如表格单元格里的 <br>、引用角标 <sup>）；
              // rehypeSanitize 紧随其后做安全白名单消毒（自定义 schema 放行 sup[data-cite]）
              rehypePlugins={[rehypeRaw, [rehypeSanitize, CITATION_SANITIZE_SCHEMA]]}
              components={{
                code: ({ children }) => (
                  <code className="bg-background/70 rounded px-1 py-0.5 text-[11px] font-mono">{children}</code>
                ),
                // BEV-238：围栏代码块（```）改浅色等宽块——not-prose 脱离 prose 默认近黑底，
                // 配浅底+细描边+横向滚动，与浅色「静默文档流」面板一致（模型常用代码块画 ASCII 图）。
                // [&_code] 清掉嵌套 code 的底色/内边距，避免与上面 code 覆盖叠成双重底。
                pre: ({ children }) => (
                  <pre className="not-prose my-2 overflow-x-auto rounded-lg border border-border/70 bg-foreground/[0.04] px-3 py-2.5 text-[11px] leading-relaxed text-foreground/85 font-mono [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit">
                    {children}
                  </pre>
                ),
                // BEV-155/BEV-329 PR2：引用角标。data-cite（书内）携带序号 no，data-cite-w（网页）携带 W id
                sup: ({ node, children }) => {
                  const props = (node?.properties as { dataCite?: unknown; dataCiteW?: unknown } | undefined);

                  // 处理书内引用 [E N]
                  if (props?.dataCite != null) {
                    const n = Number(props.dataCite);
                    const cite = Number.isNaN(n) ? undefined : citeByNo.get(n);
                    if (!cite) return <sup>{children}</sup>;
                    const jumpable = !!cite.jumpCfi && !!onJumpToCitation;
                    return (
                      <sup
                        onClick={jumpable ? () => onJumpToCitation!(cite) : undefined}
                        title={jumpable ? '跳转到原文' : undefined}
                        className={cn(
                          'mx-0.5 inline-flex items-center justify-center min-w-[20px] h-[20px] px-1',
                          'rounded-sm text-[10px] font-semibold align-super leading-none',
                          jumpable
                            ? 'cursor-pointer bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/15 transition-colors'
                            : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {children}
                      </sup>
                    );
                  }

                  // 处理网页引用 [W N]
                  if (props?.dataCiteW != null) {
                    const wId = Number(props.dataCiteW);
                    if (Number.isNaN(wId)) return <sup>{children}</sup>;
                    return (
                      <sup
                        onClick={(e) => {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          setPopoverState({ id: wId, anchorRect: rect });
                        }}
                        title="查看网页引用"
                        className={cn(
                          'mx-0.5 inline-flex items-center justify-center min-w-[20px] h-[20px] px-1',
                          'rounded-sm text-[10px] font-semibold align-super leading-none',
                          'cursor-pointer bg-[var(--type-article)]/12 text-[var(--type-article)]',
                          'hover:bg-[var(--type-article)]/20 transition-colors',
                        )}
                      >
                        {children}
                      </sup>
                    );
                  }

                  return <sup>{children}</sup>;
                },
                // 分隔不画线：把 --- 渲染成一段加大的留白，靠间距 + 标题层级组织结构
                hr: () => <div aria-hidden className="h-3" />,
                // 表格：用 not-prose 接管样式 —— 圆角描边容器、表头浅底、发丝线分隔、超宽横向滚动
                table: ({ children }) => (
                  <div className="not-prose my-2 overflow-hidden rounded-lg border border-border/70">
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-[13px]">{children}</table>
                    </div>
                  </div>
                ),
                thead: ({ children }) => (
                  <thead className="bg-foreground/[0.04]">{children}</thead>
                ),
                th: ({ children }) => (
                  <th className="text-left font-semibold text-foreground px-3 py-2 border-b border-border whitespace-nowrap">{children}</th>
                ),
                td: ({ children }) => (
                  <td className="px-3 py-2 border-b border-border/50 align-top">{children}</td>
                ),
              }}
            >
              {injectCitationMarkers(bodyText, citations, webCitations)}
            </ReactMarkdown>

            {/* BEV-155/BEV-329 PR2：底部引用列表（书内引用和网页引用） */}
            {(citations && citations.length > 0) || (webCitations && webCitations.length > 0) ? (
              <CitationList citations={citations} webCitations={webCitations} onJump={onJumpToCitation} />
            ) : null}
          </div>
        )}
      </div>
      )}

      {/* 对话内导入的书卡片（决策 5/15）：渲在这轮回答下方，点开该书的阅读器与画布。
          放在正文容器之外——回答还没吐字时卡片就该能点了，不该被「正文为空就不渲」那条挡住 */}
      {!isUser && message.importedBooks && message.importedBooks.length > 0 && (
        <ImportedBookCards books={message.importedBooks} />
      )}

      {/* Agent 大纲变更结果卡（PRD 八章）：同上放在正文容器之外——待确认那一档在回答吐字前
          就该能点，而它的确认/撤销入口是这条对话里唯一的一个 */}
      {!isUser && message.outlineChange && (
        <OutlineChangeCard card={message.outlineChange} />
      )}

      {/* 动作条 / 状态行（仅 AI 消息）：常显、左对齐——提炼是产品核心闭环，不再藏 hover 后面 */}
      {canShowButton && (
        <div className="flex items-center gap-1.5 mt-1.5 min-h-[24px]">
          {canExtract && (landing ? (
            // BEV-174：提炼落地中——状态行给固定提示，不再先出缩略草图
            <span className="inline-flex items-center gap-1.5 text-xs text-primary min-w-0 max-w-full">
              <Sparkles className="h-3 w-3 animate-pulse shrink-0" />
              <span className="truncate">正在提炼…</span>
            </span>
          ) : extracted ? (
            <span className="inline-flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground/60">
                <Sparkles className="h-3 w-3" />
                已提炼到画布
              </span>
              {/* BEV-174：撤销此次——落地后常显（非 hover），一键净删本次新增 */}
              {canUndo && (
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={busy}
                  title="撤销此次提炼，从画布移除本次新增"
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-destructive transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <Undo2 className="h-3 w-3" />
                  撤销此次
                </button>
              )}
              <button
                type="button"
                onClick={() => onExtract(message)}
                disabled={busy}
                title={busy ? '请等当前提炼完成' : '重新提炼，覆盖画布上已提取的内容'}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
              >
                <RotateCcw className="h-3 w-3" />
                重新提炼
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onExtract(message)}
              disabled={busy}
              title={busy ? '请等当前提炼完成' : undefined}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                'disabled:opacity-30 disabled:cursor-not-allowed',
                anchor
                  ? 'bg-anchor/10 text-anchor hover:bg-anchor/15'
                  : 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/15',
              )}
            >
              <Sparkles className="h-3 w-3" />
              {anchor ? `提炼到画布 · 连到「${anchor.label}」` : '提炼到画布'}
            </button>
          ))}
          {/* 复制 / 重新回答：提炼进行中不出（避免与进度行挤在一起） */}
          {!landing && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                title="复制回答"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04] transition-colors"
              >
                {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
                {copied ? '已复制' : '复制'}
              </button>
              {isLast && !extracted && onRegenerate && (
                <button
                  type="button"
                  onClick={onRegenerate}
                  disabled={busy}
                  title="重新回答（就地覆盖这条回答）"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04] transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <RefreshCw className="h-3 w-3" />
                  重新回答
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* 提示（无结构 / 提炼失败） */}
      {notice && (
        <div className="text-[11px] text-destructive/80 mt-0.5">{notice}</div>
      )}

      {/* BEV-329 PR2：网页引用浮层 */}
      {openWebCitation && popoverState && (
        <WebCitationPopover
          citation={openWebCitation}
          anchorRect={popoverState.anchorRect}
          open={true}
          onClose={() => setPopoverState(null)}
        />
      )}
    </div>
  );
}
