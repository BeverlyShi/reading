/**
 * BookSwitcher — 顶栏面包屑「当前书名 ▾」展开的书籍切换器（B-1 mock）
 * 独立书态 = 切同主题的书；项目态 = 切项目来源的书（语义由 useBookSwitcherOptions 决定）。
 */

import { ChevronDown, Check } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  useBookSwitcherOptions,
  useWorkspaceMockStore,
} from '@/stores/workspaceMockStore';

export function BookSwitcher({ title, canSwitch }: { title: string; canSwitch: boolean }) {
  const options = useBookSwitcherOptions();
  const currentBookId = useWorkspaceMockStore(s => s.currentBookId);
  const mode = useWorkspaceMockStore(s => s.mode);
  const currentTopicName = useWorkspaceMockStore(s => s.currentTopicName);
  const switchBook = useWorkspaceMockStore(s => s.switchBook);

  if (!canSwitch) {
    return <span className="font-bold text-foreground">《{title}》</span>;
  }

  const head = mode === 'book'
    ? `本主题「${currentTopicName}」· ${options.length} 本书`
    : `本项目来源 · ${options.length} 本`;

  return (
    <Popover>
      <PopoverTrigger className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 -ml-1 font-bold text-foreground hover:bg-muted transition-colors">
        《{title}》
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <div className="px-2 py-1.5 text-[10.5px] font-medium text-muted-foreground border-b border-border mb-1">
          {head}
        </div>
        {options.map(b => {
          const active = b.id === currentBookId;
          return (
            <button
              key={b.id}
              onClick={() => switchBook(b.id)}
              className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-md hover:bg-muted text-left"
            >
              <div className={`w-6 h-8 shrink-0 rounded-sm bg-gradient-to-br ${b.cover} text-white text-[6px] font-black flex items-center justify-center whitespace-pre text-center leading-tight`}>
                {b.short}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold truncate">{b.title}</div>
                <div className="text-[10px] text-muted-foreground truncate">{b.author}</div>
              </div>
              {active && <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
