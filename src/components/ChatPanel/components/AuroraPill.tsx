/* ── 极光胶囊（BEV-180 方案E）──
   AI 极光流光胶囊 + 3 白点呼吸 + 文字。关键帧 flow / miniPulse 在 App.css。
   渐变/字号/节奏对齐 design-spec §1.6/§2.1/§6：极光四色、12px、流光 4s。
   等待与生成态共用：「查阅书籍中」「思考中」「正在作答」。 */
function AuroraPill({ label }: { label: string }) {
  return (
    <div className="self-start py-2">
      <span
        className="relative inline-flex items-center gap-2 overflow-hidden rounded-full pl-3 pr-3.5 py-1.5 text-white text-xs font-semibold"
        style={{ boxShadow: '0 2px 14px rgba(52,87,213,0.30)' }}
      >
        {/* 流光背景层 */}
        <span
          aria-hidden
          className="aurora-flow absolute inset-0 z-0"
          style={{
            background: 'linear-gradient(110deg, #5E5CE6, #0A84FF, #5AC8FA, #BF5AF2, #5E5CE6)',
            backgroundSize: '300% 100%',
            animation: 'flow 4s linear infinite',
          }}
        />
        {/* 3 白点呼吸 */}
        <span className="relative z-[1] flex gap-[3px]">
          {[0, 0.2, 0.4].map((d) => (
            <i
              key={d}
              className="aurora-dot block w-1 h-1 rounded-full bg-white"
              style={{ opacity: 0.9, animation: 'miniPulse 1.4s ease-in-out infinite', animationDelay: `${d}s` }}
            />
          ))}
        </span>
        <span className="relative z-[1]">{label}</span>
      </span>
    </div>
  );
}

/* ── 正在查阅书籍内容 indicator（AI 调检索工具时）── */
export function SearchingIndicator() {
  return <AuroraPill label="查阅书籍中" />;
}

/* ── Loading indicator（检索完、等首字时）── */
export function LoadingBubble() {
  return <AuroraPill label="思考中" />;
}
