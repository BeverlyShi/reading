import type { ComponentThumb as ThumbKind } from '@/data/moduleComponents';

/**
 * 模块库卡片的缩略图：按组件种类画的静态示意，不运行组件代码（库里组件再多也只是几张小图）。
 * 颜色只用中性灰阶：深块 = 重点，浅块 = 文字行。
 */
const INK = 'bg-foreground/80';
const BAR = 'bg-foreground/15';
const MID = 'bg-foreground/35';

function Line({ className }: { className: string }) {
  return <div className={`h-1.5 rounded-full ${className}`} />;
}

export function ComponentThumb({ kind }: { kind: ThumbKind | null }) {
  switch (kind) {
    case 'timeline':
      return (
        <div className="flex h-full gap-3">
          <div className="relative mx-1 w-0.5 bg-foreground/15">
            <span className={`absolute -left-1 top-0 size-2.5 rounded-full ${INK}`} />
            <span className={`absolute -left-1 top-[45%] size-2.5 rounded-full ${MID}`} />
            <span className={`absolute -left-1 bottom-0 size-2.5 rounded-full ${MID}`} />
          </div>
          <div className="flex flex-1 flex-col justify-between py-0.5">
            <Line className={`w-3/4 ${MID}`} /><Line className={`w-1/2 ${BAR}`} /><Line className={`w-2/3 ${BAR}`} />
          </div>
        </div>
      );
    case 'checklist':
      return (
        <div className="flex flex-col justify-center gap-2.5">
          {[INK, '', ''].map((fill, index) => (
            <div key={index} className="flex items-center gap-2">
              <span className={`size-3 rounded-xs ${fill || 'border-[1.5px] border-foreground/35'}`} />
              <Line className={`flex-1 ${index === 0 ? BAR : MID}`} />
            </div>
          ))}
        </div>
      );
    case 'table':
      return (
        <div className="grid grid-cols-3 content-center gap-1">
          {Array.from({ length: 12 }, (_, index) => (
            <Line key={index} className={index < 3 ? INK : index % 4 === 1 ? MID : BAR} />
          ))}
        </div>
      );
    case 'steps':
      return (
        <div className="flex items-center">
          <span className="h-6 w-9 rounded-sm border-[1.5px] border-foreground/35" />
          <span className="h-px flex-1 bg-foreground/35" />
          <span className={`h-6 w-9 rounded-sm ${INK}`} />
          <span className="h-px flex-1 bg-foreground/35" />
          <span className="h-6 w-9 rounded-sm border-[1.5px] border-foreground/35" />
        </div>
      );
    case 'quiz':
      return (
        <div className="flex flex-col justify-center gap-2">
          <Line className={`w-4/5 ${MID}`} />
          <div className="flex gap-1.5"><span className="h-4 flex-1 rounded-full border border-foreground/20" /><span className={`h-4 flex-1 rounded-full ${INK}`} /></div>
          <div className="flex gap-1.5"><span className="h-4 flex-1 rounded-full border border-foreground/20" /><span className="h-4 flex-1 rounded-full border border-foreground/20" /></div>
        </div>
      );
    case 'takeaway':
      return (
        <div className="flex h-full items-center">
          <div className="flex w-full gap-2 rounded-md border border-foreground/15 bg-background p-2.5">
            <span className={`size-3 shrink-0 rounded-full ${MID}`} />
            <div className="flex flex-1 flex-col gap-1.5"><Line className={`w-3/4 ${INK}`} /><Line className={`w-full ${BAR}`} /></div>
          </div>
        </div>
      );
    case 'faq':
      return (
        <div className="flex flex-col justify-center gap-2">
          <div className="flex items-center gap-2"><Line className={`flex-1 ${INK}`} /><span className={`size-2 rounded-xs ${MID}`} /></div>
          <Line className={`w-4/5 ${BAR}`} />
          <div className="h-px bg-foreground/15" />
          <div className="flex items-center gap-2"><Line className={`flex-1 ${MID}`} /><span className={`size-2 rounded-xs ${MID}`} /></div>
        </div>
      );
    case 'bars':
      return (
        <div className="flex h-full items-end gap-2 px-1">
          {[55, 90, 45, 35].map((height, index) => (
            <span key={index} className={`flex-1 rounded-t-xs ${index === 1 ? INK : MID}`} style={{ height: `${height}%` }} />
          ))}
        </div>
      );
    case 'metric':
      return (
        <div className="flex flex-col justify-center gap-2">
          <Line className={`w-1/3 ${BAR}`} />
          <span className={`h-3 w-1/2 rounded-xs ${INK}`} />
          <div className="h-2 overflow-hidden rounded-full bg-foreground/15"><div className={`h-full w-3/5 ${INK}`} /></div>
        </div>
      );
    case 'plan-overview':
      return (
        <div className="flex flex-col justify-center gap-2">
          <div className="flex gap-1">
            {[INK, INK, MID, BAR, BAR].map((fill, index) => <span key={index} className={`h-1.5 flex-1 rounded-full ${fill}`} />)}
          </div>
          <div className="flex items-center gap-2 rounded-md border border-foreground/15 bg-background p-2">
            <div className="flex flex-1 flex-col gap-1.5"><Line className={`w-1/3 ${BAR}`} /><Line className={`w-3/4 ${INK}`} /></div>
            <span className={`h-3.5 w-7 rounded-sm ${INK}`} />
          </div>
        </div>
      );
    case 'plan-units':
      return (
        <div className="flex flex-col justify-center gap-2">
          <Line className={`w-1/3 ${BAR}`} />
          {[INK, MID, BAR].map((fill, index) => (
            <div key={index} className="flex items-center gap-2">
              <span className={`size-2 shrink-0 rounded-full ${fill}`} />
              <Line className={`flex-1 ${index === 0 ? MID : BAR}`} />
              <Line className={`w-1/5 ${BAR}`} />
            </div>
          ))}
        </div>
      );
    case 'plan-calendar':
      return (
        <div className="flex flex-col justify-center gap-1.5">
          {Array.from({ length: 4 }, (_, row) => (
            <div key={row} className="grid grid-cols-7 gap-1">
              {Array.from({ length: 7 }, (_, col) => (
                <span key={col} className={`h-2 rounded-xs ${row === 1 ? INK : row === 2 && col < 4 ? MID : BAR}`} />
              ))}
            </div>
          ))}
        </div>
      );
    case 'plan-goals':
      return (
        <div className="flex flex-col justify-center gap-2">
          {[1, 2, 3].map(index => (
            <div key={index} className="flex items-center gap-2">
              <span className="w-2 text-tiny text-muted-foreground tabular-nums">{index}</span>
              <Line className={`flex-1 ${index === 1 ? MID : BAR}`} />
            </div>
          ))}
        </div>
      );
    case 'plan-deliverable':
      return (
        <div className="flex flex-col justify-center gap-2">
          <Line className={`w-1/3 ${MID}`} />
          <Line className={`w-full ${BAR}`} /><Line className={`w-4/5 ${BAR}`} />
          <span className={`h-4 w-14 rounded-md ${INK}`} />
        </div>
      );
    default:
      return (
        <div className="flex flex-col justify-center gap-2">
          <Line className={`w-2/3 ${MID}`} /><Line className={`w-full ${BAR}`} /><Line className={`w-4/5 ${BAR}`} />
        </div>
      );
  }
}
