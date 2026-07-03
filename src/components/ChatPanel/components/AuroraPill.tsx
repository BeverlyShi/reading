/* ── 极光胶囊（BEV-180 方案E）──
   蓝→紫→青流光胶囊 + 3 白点呼吸 + 文字。关键帧 flow / miniPulse 在 App.css。
   两个等待态共用：检索阶段「查阅书籍中」、候字阶段「思考中」。 */
function AuroraPill({ label }: { label: string }) {
  return (
    <div className="self-start py-2">
      <span
        className="relative inline-flex items-center gap-2 overflow-hidden rounded-full pl-3 pr-3.5 py-1.5 text-white font-semibold"
        style={{ fontSize: '12.5px', boxShadow: '0 2px 14px rgba(58,122,254,0.35)' }}
      >
        {/* 流光背景层 */}
        <span
          aria-hidden
          className="aurora-flow absolute inset-0 z-0"
          style={{
            background: 'linear-gradient(110deg, #3a7afe, #8b5cf6, #06b6d4, #3a7afe)',
            backgroundSize: '300% 100%',
            animation: 'flow 3s linear infinite',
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
