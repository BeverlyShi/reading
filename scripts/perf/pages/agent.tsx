/**
 * 预算场景「助手流式输出」的独立页面：只挂助手对话区（AgentMessages + agentStore），
 * 先灌 N 轮历史，再一个 token 一个 token 地往最后一块里追加，量每个 token 从改 store 到 React 提交完的同步耗时。
 * 真 app 里要真模型才能流式，这里绕开模型，只量界面这一侧的代价（这正是卡的部分，见 app-lag 排查）。
 * 依赖 agentStore 的 blocks 形状；任务 5 改了 store 的话这里跟着改。
 */
import React, { useLayoutEffect, useRef } from 'react';
import ReactDOM from 'react-dom/client';
import { flushSync } from 'react-dom';
import '@/App.css';
import '@/components/agent/agent.css';
import '@/i18n';
import { AgentMessages } from '@/components/agent/AgentMessages';
import { useAgentStore } from '@/stores/agentStore';

function Chat() {
  const blocks = useAgentStore(s => s.blocks);
  const vp = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const v = vp.current; if (v) v.scrollTop = v.scrollHeight; }, [blocks]);
  return <div className="ag-root"><section className="ag-panel" style={{ animation: 'none' }}><div ref={vp} style={{ overflow: 'auto', flex: 1, padding: 16 }}><AgentMessages onOpenPage={() => {}} /></div></section></div>;
}
const para = (i: number) => `## 第 ${i} 节 小结\n\n这是一段比较长的回答，包含 **加粗**、*斜体*、[链接](https://example.com) 和 \`行内代码\`。${'内容文字，用来模拟真实回复的长度。'.repeat(8)}\n\n- 要点一：${'说明文字'.repeat(6)}\n- 要点二：${'说明文字'.repeat(6)}\n- 要点三：${'说明文字'.repeat(6)}\n\n| 列 A | 列 B | 列 C |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\n\`\`\`ts\nconst x = ${i};\nfunction f() { return x * 2; }\n\`\`\`\n`;
function history(turns: number) {
  const blocks: any[] = [];
  for (let t = 0; t < turns; t++) {
    blocks.push({ kind: 'user', text: `问题 ${t}` });
    blocks.push({ kind: 'thinking', text: '想了一下'.repeat(200) });
    blocks.push({ kind: 'tool', id: `t${t}`, tool: 'read', args: { path: `/a/${t}.md` }, status: 'ok' });
    blocks.push({ kind: 'text', text: [0, 1, 2, 3].map(para).join('\n') });
  }
  return blocks;
}
(window as any).bench = async (turns: number, n: number, kind: 'thinking' | 'text') => {
  useAgentStore.setState({ blocks: [...history(turns), { kind: 'user', text: '新问题' }], busy: true });
  await new Promise(r => setTimeout(r, 300));
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    flushSync(() => useAgentStore.setState(s => {
      const last = s.blocks[s.blocks.length - 1];
      const delta = '一二三四五六';
      return { blocks: last.kind === kind ? [...s.blocks.slice(0, -1), { kind, text: (last as any).text + delta }] : [...s.blocks, { kind, text: delta }] };
    }));
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const sum = times.reduce((a, b) => a + b, 0);
  return { turns, kind, n, avg: +(sum / n).toFixed(2), p50: +times[n >> 1].toFixed(2), p95: +times[Math.floor(n * 0.95)].toFixed(2), total: Math.round(sum) };
};
ReactDOM.createRoot(document.getElementById('root')!).render(<Chat />);
(window as any).__ready = true;
