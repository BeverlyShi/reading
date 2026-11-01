/** 模块库里的便签缩略图：三张错落的小纸片 */
export function NotesThumb() {
  const note = (offset: string, widths: string[]) => (
    <div className={`flex flex-1 flex-col gap-1.5 rounded-sm border border-border bg-background p-2 ${offset}`}>
      {widths.map((width, index) => (
        <div key={index} className={`h-1.5 rounded-full ${index === 0 ? 'bg-foreground/80' : 'bg-foreground/15'} ${width}`} />
      ))}
    </div>
  );
  return (
    <div className="flex h-full items-start gap-2">
      {note('mt-2.5', ['w-3/5', 'w-11/12', 'w-2/3'])}
      {note('', ['w-1/2', 'w-5/6', 'w-4/5', 'w-2/5'])}
      {note('mt-4', ['w-1/2', 'w-3/4'])}
    </div>
  );
}
