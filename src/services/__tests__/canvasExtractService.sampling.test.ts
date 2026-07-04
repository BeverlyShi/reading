/**
 * canvasExtractService.sampling.test.ts — S2 抽取层「人工打样」脚本（BEV-129）
 *
 * 这不是单元测试，而是一个**真实调用 DeepSeek** 的打样工具：用三段覆盖内容光谱的
 * 范例回答跑真实抽取，把结果打印出来，供人工对照 C 方案目标形态做产品验收。
 *
 * 默认跳过（不联网、不花钱）；仅当提供 DEEPSEEK_API_KEY 时运行。复用**生产代码本身**
 * （extractLogicGraph → buildUserPrompt → normalizeGraph → sanitizeSections），零逻辑漂移；
 * 只把 appFetch 换成真实 fetch、apiKeyStore（llmClient 底层）换成读环境变量。
 *
 * 运行：
 *   DEEPSEEK_API_KEY=sk-xxxx pnpm vitest run src/services/__tests__/canvasExtractService.sampling.test.ts
 * 或在 Claude Code 会话里：
 *   ! DEEPSEEK_API_KEY=sk-xxxx pnpm vitest run src/services/__tests__/canvasExtractService.sampling.test.ts
 *
 * 验收时对照：
 *   慢性压力（混合）→ 1 个 concept 富节点 + 一片并列 point，三条并列边各自从核心连出、不串链
 *   BTC（纯解释）   → 基本 1 个富节点 + 极少/空 edges，不硬凑边
 *   昼夜节律（关系）→ 一条因果级联链，详情挂在链上各节点
 */

import { describe, it, vi } from 'vitest';

const API_KEY = process.env.DEEPSEEK_API_KEY ?? '';

// 真实联网：appFetch → 全局 fetch；apiKeyStore → 环境变量
vi.mock('../httpClient', () => ({
  appFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: () => Promise.resolve(API_KEY) }));

import { extractLogicGraph } from '../canvasExtractService';
import type { BookContext } from '../aiChatService';
import type { Section } from '../canvasService';

// ── 三段范例回答（覆盖内容光谱两端）──────────────────────────────────────────

interface Sample { name: string; ctx: BookContext; reply: string }

const SAMPLES: Sample[] = [
  {
    name: '慢性压力（混合：核心富概念 + 一片并列机制）',
    ctx: { title: '忙碌的大脑', author: 'Mithu Storoni', currentChapter: '压力' } as BookContext,
    reply: `慢性压力指的是长期持续、看不到尽头的高压状态。只有当压力源持续很长一段时间、让人感觉永无止境时，才会被定义为慢性压力。常见的例子包括：与伴侣长期争吵、背负巨额债务、患有长期慢性疾病。

要理解它的危害，先要区分三种压力：急性压力是短暂的，临时放松（如休假、深呼吸）有效；急性阵发性压力反复发作，临时放松部分有效；而慢性压力是持续的，临时放松无效——因为大脑没有一个可以随时关掉的开关。

慢性压力会通过三条并列的路径损害大脑：第一，它诱发神经炎症，产生白细胞介素-1（IL-1）等炎性标志物；第二，它损害海马体与前额叶皮层这两个记忆与高阶认知的关键脑区；第三，它扰乱下丘脑-垂体-肾上腺轴（HPA 轴）与自主神经系统的正常功能。这三条路径如果不加干预，最终都会导致一系列脑健康疾病，如焦虑症、记忆障碍、抑郁和睡眠问题。`,
  },
  {
    name: 'BTC 市场（纯解释，图应很轻）',
    ctx: { title: '加密市场入门', author: '未知', currentChapter: '行情' } as BookContext,
    reply: `所谓 BTC 的「Up 市场」和「Down 市场」，其实是对比特币价格趋势的一种通俗描述。Up 市场（上行/牛市）指价格在一段时间内整体处于上涨通道，市场情绪偏乐观，买盘活跃；Down 市场（下行/熊市）则指价格整体处于下跌通道，情绪偏悲观，抛压较重。判断处于哪种市场，通常看价格相对于关键均线（如 200 日均线）的位置，以及高点低点是否依次抬高或降低。需要注意的是，这只是趋势的粗略划分，并不构成任何投资建议。`,
  },
  {
    name: '昼夜节律（关系主导：因果级联）',
    ctx: { title: '忙碌的大脑', author: 'Mithu Storoni', currentChapter: '节律' } as BookContext,
    reply: `慢性压力与神经炎症会直接打乱大脑的主时钟——视交叉上核（SCN）。SCN 是全身器官系统节律的总指挥，一旦它失调，整个身体的节律网络就会被打乱，这就是「忙碌大脑」的核心根本原因，即昼夜节律紊乱。

昼夜节律紊乱会引发一系列连锁的二次紊乱：核心体温调节失常、皮质醇水平异常、以及褪黑素分泌（SCN→松果体通路）受阻。表现在一天里，就是清晨醒来精力不足、白天既亢奋又疲惫、夜里难以入睡也无法保持睡眠。

最终，这些紊乱会表现为忙碌大脑的三大核心症状：反刍性焦虑、注意力缺陷和失眠。`,
  },
];

// ── 打印 ──────────────────────────────────────────────────────────────────────

function describeSection(s: Section): string {
  switch (s.type) {
    case 'text':     return `text「${s.title}」: ${s.body}`;
    case 'list':     return `list「${s.title}」: [${s.items.join(' / ')}]`;
    case 'table':    return `table「${s.title}」: 表头[${s.headers.join('|')}] × ${s.rows.length} 行`;
    case 'timeline': return `timeline「${s.title}」: ${s.items.map(i => `${i.time}→${i.label}`).join('; ')}`;
    case 'quote':    return `quote「${s.title}」: "${s.body}"${s.source ? ` —${s.source}` : ''}`;
  }
}

describe.skipIf(!API_KEY)('S2 抽取打样（真实 DeepSeek，需 DEEPSEEK_API_KEY）', () => {
  for (const sample of SAMPLES) {
    it(sample.name, async () => {
      const g = await extractLogicGraph(sample.reply, sample.ctx);

      const lines: string[] = [];
      lines.push('');
      lines.push('═'.repeat(72));
      lines.push(`【范例】${sample.name}`);
      lines.push(`节点 ${g.nodes.length} 个 · 关系边 ${g.edges.length} 条`);
      lines.push('─'.repeat(72));

      g.nodes.forEach((n, i) => {
        const d = n.detail;
        const role = d ? d.role : '(无 detail · 小标签)';
        lines.push(`[节点 ${i}] ${n.label}  〔role: ${role}〕`);
        if (d) {
          if (d.summary) lines.push(`   摘要: ${d.summary}`);
          if (d.sections.length === 0) lines.push('   sections: (空)');
          d.sections.forEach(s => lines.push(`   · ${describeSection(s)}`));
        }
      });

      if (g.edges.length === 0) {
        lines.push('(无边 — 纯解释型「图很轻」预期)');
      } else {
        lines.push('— 关系边 —');
        const labelOf = (id: string) => g.nodes.find(n => n.id === id)?.label ?? '?';
        g.edges.forEach(e => {
          lines.push(`   ${labelOf(e.sourceNodeId)} --[${e.relationshipLabel}/${e.relationshipType}]--> ${labelOf(e.targetNodeId)}`);
        });
      }

      lines.push('─'.repeat(72));
      lines.push('原始 detail JSON（供逐字核对 sections 归类）：');
      lines.push(JSON.stringify(g.nodes.map(n => ({ label: n.label, detail: n.detail })), null, 2));
      lines.push('═'.repeat(72));

      // 打样脚本只打印、不断言对错（结构质量由人工对照判断）
      console.log(lines.join('\n'));
    }, 90_000);
  }
});
