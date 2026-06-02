import { cn } from '@/lib/utils';
import type { Topic } from '@/services/knowledgeGraphService';

const TOPIC_COLORS = [
  '#818cf8', // indigo
  '#f59e0b', // amber
  '#34d399', // emerald
  '#f472b6', // pink
  '#fb923c', // orange
  '#2dd4bf', // teal
  '#a78bfa', // violet
  '#94a3b8', // slate
];

function getTopicColor(topicId: string): string {
  let h = 0;
  for (let i = 0; i < topicId.length; i++) {
    h = (h * 31 + topicId.charCodeAt(i)) | 0;
  }
  return TOPIC_COLORS[Math.abs(h) % TOPIC_COLORS.length];
}

interface TopicSidebarProps {
  topics: Topic[];
  selectedTopicId: string | null;
  isLoading: boolean;
  onSelectTopic: (id: string) => void;
}

export function TopicSidebar({
  topics,
  selectedTopicId,
  isLoading,
  onSelectTopic,
}: TopicSidebarProps) {
  return (
    <div className="w-[196px] h-full flex flex-col shrink-0 border-r border-border/40 bg-[#f9f9f9] dark:bg-sidebar overflow-hidden">
      {/* Header */}
      <div className="px-4 py-[14px] border-b border-border/30 shrink-0">
        <span className="text-[10.5px] font-semibold text-muted-foreground/70 tracking-[0.07em] uppercase">
          主题
        </span>
      </div>

      {isLoading ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/20 border-t-muted-foreground/60 animate-spin" />
        </div>
      ) : topics.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center px-5 gap-2.5 text-center">
          <svg
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            className="text-muted-foreground/20"
          >
            <circle cx="7" cy="14" r="4" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="21" cy="7" r="4" stroke="currentColor" strokeWidth="1.5" />
            <circle cx="21" cy="21" r="4" stroke="currentColor" strokeWidth="1.5" />
            <line x1="11" y1="12" x2="17" y2="9" stroke="currentColor" strokeWidth="1.2" />
            <line x1="11" y1="16" x2="17" y2="19" stroke="currentColor" strokeWidth="1.2" />
          </svg>
          <p className="text-[11.5px] text-muted-foreground/50 leading-relaxed">
            导入内容后<br />自动构建知识图谱
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto py-2 px-2">
          {topics.map((topic) => {
            const color = getTopicColor(topic.id);
            const isSelected = topic.id === selectedTopicId;
            return (
              <button
                key={topic.id}
                onClick={() => onSelectTopic(topic.id)}
                className={cn(
                  'w-full flex items-center gap-2 px-2.5 py-[7px] rounded-[7px] text-left transition-colors duration-100',
                  isSelected
                    ? 'bg-indigo-50 dark:bg-indigo-950/30'
                    : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.04]',
                )}
              >
                <span
                  className="w-[7px] h-[7px] rounded-full shrink-0"
                  style={{ background: color }}
                />
                <span
                  className={cn(
                    'flex-1 text-[13px] leading-none truncate font-medium',
                    isSelected
                      ? 'text-indigo-700 dark:text-indigo-300'
                      : 'text-foreground/80',
                  )}
                >
                  {topic.name}
                </span>
                <span
                  className={cn(
                    'text-[11px] shrink-0',
                    isSelected
                      ? 'text-indigo-400 dark:text-indigo-500'
                      : 'text-muted-foreground/50',
                  )}
                >
                  {topic.node_count}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
