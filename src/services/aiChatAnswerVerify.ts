/**
 * aiChatAnswerVerify.ts — BEV-325 S7-① 作答段蕴含校验
 *
 * 负责：
 * - 结构校验：段内全部 [E编号] 是否存在于账本（悬空检测）
 * - 蕴含校验：按段打包一次 NLI 调用，判定段内陈述句是否被原文支撑
 *
 * 校验失败处理：
 * - 调用本身失败（throw/JSON 解析错）→ callFailed=true，调用方降级放行
 * - 校验 verdict=partial/unsupported → 触发局部重写
 * - 重写后仍失败 → 删除相关 claim 句
 */

import { chatComplete } from './llm/llmClient';
import { evidenceMarkerRegExp, webEvidenceMarkerRegExp } from './aiChatHistory';
import type { LedgerState } from './aiChatLedger';

/** 蕴含校验返回结构 */
export interface VerifySegmentResult {
  verdicts: Array<{
    claim: string;  // claim 原文
    eIds: number[];  // 该 claim 引用的 E 编号
    verdict: 'supported' | 'partial' | 'unsupported';
  }>;
  callFailed: boolean;  // 调用或解析失败
}

/**
 * 结构校验：检测段内 [E编号] 和 [W编号] 是否全部存在于账本
 * @param segment 段落正文
 * @param ledger 账本
 * @returns { danglingEIds: 悬空的 E 编号列表, danglingWIds: 悬空的 W 编号列表 }
 */
export function verifySegmentStructure(
  segment: string,
  ledger: LedgerState,
): { danglingEIds: number[]; danglingWIds?: number[] } {
  const ledgerEIds = new Set(ledger.evidence.filter(e => e.source !== 'web').map(e => e.id));
  const ledgerWIds = new Set(ledger.evidence.filter(e => e.source === 'web').map(e => e.id));

  const eIdSet = new Set<number>();
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(segment)) !== null) {
    eIdSet.add(parseInt(m[1], 10));
  }

  // BEV-329：检测 W 标记
  const wIdSet = new Set<number>();
  const reW = webEvidenceMarkerRegExp();
  while ((m = reW.exec(segment)) !== null) {
    wIdSet.add(parseInt(m[1], 10));
  }

  const danglingEIds = Array.from(eIdSet)
    .filter(eid => !ledgerEIds.has(eid))
    .sort((a, b) => a - b);

  const danglingWIds = Array.from(wIdSet)
    .filter(wid => !ledgerWIds.has(wid))
    .sort((a, b) => a - b);

  return { danglingEIds, danglingWIds };
}

/**
 * 按段打包蕴含校验：一次 LLM 调用判定段内全部 claim
 * 若段中无 [E编号] 或 [W编号] 引用，直接返回（无需校验）
 * @param segment 段落正文
 * @param ledger 账本
 * @param apiKey API 密钥
 * @returns 校验结果
 */
export async function verifySegmentEntailment(
  segment: string,
  ledger: LedgerState,
  apiKey: string,
): Promise<VerifySegmentResult> {
  // 提取段内所有 [E编号] 和 [W编号]
  const eIdSet = new Set<number>();
  const re = evidenceMarkerRegExp();
  let m: RegExpExecArray | null;
  while ((m = re.exec(segment)) !== null) {
    eIdSet.add(parseInt(m[1], 10));
  }

  // BEV-329：提取 W 编号
  const wIdSet = new Set<number>();
  const reW = webEvidenceMarkerRegExp();
  while ((m = reW.exec(segment)) !== null) {
    wIdSet.add(parseInt(m[1], 10));
  }

  // 若无引用，直接返回（无需校验）
  if (eIdSet.size === 0 && wIdSet.size === 0) {
    return {
      verdicts: [],
      callFailed: false,
    };
  }

  // 构造证据清单：E id → quote 原文；W id → quote 原文（带 URL）
  const evidenceMap = new Map(ledger.evidence.map(e => [
    e.source === 'web' ? `W${e.id}` : `E${e.id}`,
    e.quote,
  ]));

  const refQuotes = Array.from(eIdSet)
    .sort((a, b) => a - b)
    .map(id => {
      const quote = evidenceMap.get(`E${id}`);
      return quote ? `E${id}: 「${quote}」` : `E${id}: （无）`;
    })
    .concat(
      Array.from(wIdSet)
        .sort((a, b) => a - b)
        .map(id => {
          const evidence = ledger.evidence.find(e => e.source === 'web' && e.id === id);
          const quote = evidence?.quote || '';
          const url = evidence?.web?.url || '未知';
          return quote ? `W${id}: 「${quote}」(来自 ${url})` : `W${id}: （无）`;
        }),
    )
    .join('\n');

  // 构造校验提示词
  const verifyPrompt = `你是引用核对员。对给定回答段落中每个带 [E编号] 的陈述句（claim），对照所附证据原文判定：
- supported = 原文直接支撑
- partial = 部分支撑（如原文"相关"被写成"因果"、限定条件被删）
- unsupported = 原文不支撑

转述必须不改变强度与限定。

【回答段落】
${segment}

【附加证据】
${refQuotes}

输出 JSON，格式如下：
{"verdicts":[{"claim":"句子原文","e_ids":[3],"verdict":"supported"}]}

开始转述逐一判定：`;

  try {
    const result = await chatComplete(
      'chat',
      [
        {
          role: 'system',
          content: verifyPrompt,
        },
      ],
      {
        apiKey,
        temperature: 0,
        maxTokens: 1000,
        thinking: false,
      },
    );

    // 提取 JSON：多策略容错
    const content = result.content.trim();
    let jsonStr: string | null = null;

    // 策略1：直接 parse 全文
    try {
      JSON.parse(content);
      jsonStr = content;
    } catch {
      // 策略2：括号配平扫描找第一个 { 到配平点
      const openBraceIdx = content.indexOf('{');
      if (openBraceIdx !== -1) {
        let braceCount = 0;
        let inString = false;
        let escapeNext = false;
        for (let i = openBraceIdx; i < content.length; i++) {
          const ch = content[i];
          if (escapeNext) {
            escapeNext = false;
            continue;
          }
          if (ch === '\\') {
            escapeNext = true;
            continue;
          }
          if (ch === '"' && !escapeNext) {
            inString = !inString;
            continue;
          }
          if (!inString) {
            if (ch === '{') braceCount++;
            if (ch === '}') braceCount--;
            if (braceCount === 0) {
              jsonStr = content.substring(openBraceIdx, i + 1);
              break;
            }
          }
        }
      }
    }

    if (!jsonStr) {
      return {
        verdicts: [],
        callFailed: true,
      };
    }

    const parsed = JSON.parse(jsonStr);
    const verdicts = Array.isArray(parsed.verdicts) ? parsed.verdicts : [];

    return {
      verdicts,
      callFailed: false,
    };
  } catch {
    // 调用失败或 JSON 解析失败
    return {
      verdicts: [],
      callFailed: true,
    };
  }
}
