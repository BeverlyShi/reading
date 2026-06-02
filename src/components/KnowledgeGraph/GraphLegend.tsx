const NODE_TYPES = [
  { label: '概念', dot: '#818cf8', border: '#c7d2fe', fill: '#eef2ff' },
  { label: '观点', dot: '#fbbf24', border: '#fde68a', fill: '#fffbeb' },
  { label: '证据', dot: '#34d399', border: '#a7f3d0', fill: '#ecfdf5' },
  { label: '行动', dot: '#f472b6', border: '#fbcfe8', fill: '#fdf2f8' },
];

export function GraphLegend() {
  return (
    <div className="absolute bottom-4 left-4 flex flex-col gap-[5px] pointer-events-none select-none">
      {NODE_TYPES.map((t) => (
        <div key={t.label} className="flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-full border"
            style={{ background: t.fill, borderColor: t.dot, borderWidth: 1.5 }}
          />
          <span className="text-[10.5px] text-muted-foreground/50">{t.label}</span>
        </div>
      ))}
    </div>
  );
}
