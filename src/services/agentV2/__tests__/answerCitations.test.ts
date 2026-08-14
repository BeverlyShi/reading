/**
 * answerCitations.test.ts — 引用标记语法真值层（BEV-364 P0）
 *
 * 覆盖：别名表的确定性重建、含逗号 URL 的真实 Evidence ID 不影响解析、
 * 嵌套/残缺标记不被误判为合法引用、未知别名与空标记的识别、标记替换。
 */
import { describe, expect, it } from 'vitest';
import {
  buildCitationAliasMap,
  findMalformedMarkerPositions,
  findSuspectedMalformedCitations,
  normalizeCitationMarkers,
  parseCitationMarkers,
  replaceCitationMarkers,
  resolveCitations,
} from '../answer/citations';
import { CITATION_ALIAS_PREFIX } from '../answer/limits';
import { AGENT_V2_SCHEMA_VERSION, type Evidence, type ResearchOutput } from '../protocol';

function webEvidence(id: string, url: string): Evidence {
  return {
    id,
    questionId: 'q1',
    sourceType: 'web',
    claim: 'claim',
    relation: 'supports',
    url,
    title: 'title',
    accessedAt: '2026-07-24T00:00:00.000Z',
  };
}

function bookEvidence(id: string): Evidence {
  return {
    id,
    questionId: 'q1',
    sourceType: 'book',
    claim: 'claim',
    relation: 'supports',
    bookRef: 'book:b-1',
    bookTitle: '活着',
    quote: 'quote',
    locator: { cfiStart: 'epubcfi(/6/4!/4/2)' },
  };
}

function researchOutputWith(evidenceLedger: Evidence[]): ResearchOutput {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      resolvedQuestion: 'q',
      resolvedScope: [],
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
    },
    findings: [],
    evidenceLedger,
    coverage: { status: 'complete', unresolvedQuestionIds: [], gaps: [], conflicts: [], limitations: [] },
  };
}

describe('buildCitationAliasMap', () => {
  it('按 evidenceLedger 顺序确定性派发别名，含逗号/冒号的真实 ID 不影响映射', () => {
    const e1 = webEvidence('ev:q1:res:web:https://example.com/a,b', 'https://example.com/a,b');
    const e2 = bookEvidence('ev:q1:res:book:chunk-1');
    const output = researchOutputWith([e1, e2]);

    const map = buildCitationAliasMap(output);
    expect(map.aliasToEvidenceId.get(`${CITATION_ALIAS_PREFIX}1`)).toBe(e1.id);
    expect(map.aliasToEvidenceId.get(`${CITATION_ALIAS_PREFIX}2`)).toBe(e2.id);
    expect(map.evidenceIdToAlias.get(e1.id)).toBe(`${CITATION_ALIAS_PREFIX}1`);

    // 同一份 ResearchOutput 重新构建，映射不变——compose/review/repair/finalize 各自重算也一致
    const rebuilt = buildCitationAliasMap(output);
    expect(rebuilt.aliasToEvidenceId).toEqual(map.aliasToEvidenceId);
  });
});

describe('parseCitationMarkers / findMalformedMarkerPositions', () => {
  it('解析合法标记，识别多别名与去空白', () => {
    const markers = parseCitationMarkers('前段 [[cite:ev_1, ev_2]] 中段 [[cite:ev_3]] 后段');
    expect(markers).toHaveLength(2);
    expect(markers[0].aliases).toEqual(['ev_1', 'ev_2']);
    expect(markers[1].aliases).toEqual(['ev_3']);
  });

  it('空标记被解析为空别名数组，而不是被当成残缺', () => {
    const markers = parseCitationMarkers('文本 [[cite:]] 文本');
    expect(markers).toHaveLength(1);
    expect(markers[0].aliases).toEqual([]);
    expect(findMalformedMarkerPositions('文本 [[cite:]] 文本', markers)).toEqual([]);
  });

  it('残缺标记（缺右括号）不算合法标记，被 findMalformedMarkerPositions 抓到', () => {
    const body = '文本 [[cite:ev_1] 后面还有文字';
    const markers = parseCitationMarkers(body);
    expect(markers).toHaveLength(0);
    expect(findMalformedMarkerPositions(body, markers)).toEqual([body.indexOf('[[cite:')]);
  });

  it('嵌套标记不被识别为一个合法标记', () => {
    const body = '文本 [[cite:[[cite:ev_1]]]] 文本';
    const markers = parseCitationMarkers(body);
    // 内层 "[[cite:ev_1]]" 会被解析出来，外层因别名段含方括号而不构成合法标记
    expect(markers.map(m => m.raw)).toEqual(['[[cite:ev_1]]']);
    expect(findMalformedMarkerPositions(body, markers)).toEqual([body.indexOf('[[cite:[[')]);
  });
});

describe('resolveCitations', () => {
  it('解析出真实 Evidence ID，按首次出现去重排序；未知别名与空/残缺标记分别计入', () => {
    const e1 = webEvidence('ev:q1:res:web:https://a', 'https://a');
    const e2 = webEvidence('ev:q1:res:web:https://b', 'https://b');
    const map = buildCitationAliasMap(researchOutputWith([e1, e2]));

    const body = [
      '开头 [[cite:ev_2]] 中间',
      '[[cite:ev_1,ev_2,ev_99]]',
      '[[cite:]]',
      '结尾 [[cite:ev_1',
    ].join(' ');

    const resolved = resolveCitations(body, map);
    expect(resolved.usedEvidenceIds).toEqual([e2.id, e1.id]);
    expect(resolved.unknownAliases).toEqual(['ev_99']);
    expect(resolved.emptyMarkerCount).toBe(1);
    expect(resolved.malformedMarkerPositions).toHaveLength(1);
  });

  it('没有引用标记时返回全空结果', () => {
    const map = buildCitationAliasMap(researchOutputWith([]));
    const resolved = resolveCitations('纯文本，没有任何引用', map);
    expect(resolved).toEqual({
      usedEvidenceIds: [],
      unknownAliases: [],
      malformedMarkerPositions: [],
      emptyMarkerCount: 0,
    });
  });
});

describe('replaceCitationMarkers', () => {
  it('按标记出现顺序替换，保留标记之外的原文', () => {
    const body = '前 [[cite:ev_1]] 中 [[cite:ev_2,ev_3]] 后';
    const seen: string[][] = [];
    const result = replaceCitationMarkers(body, marker => {
      seen.push(marker.aliases);
      return `【${marker.aliases.join('+')}】`;
    });
    expect(result).toBe('前 【ev_1】 中 【ev_2+ev_3】 后');
    expect(seen).toEqual([['ev_1'], ['ev_2', 'ev_3']]);
  });

  it('没有标记时原样返回', () => {
    expect(replaceCitationMarkers('纯文本', () => '不应被调用')).toBe('纯文本');
  });
});

// BEV-368：线上事故实锤——模型 answerDraft 引用写成单方括号 [cite:src_N]，闸门只认
// [[cite:src_N]]，判 no_citations 后 repair 回喂说不清括号问题，模型原样重发再死。
describe('normalizeCitationMarkers', () => {
  it('单方括号 [cite:src_N] → 标准双方括号形', () => {
    expect(normalizeCitationMarkers('结论如此。[cite:src_1]')).toBe('结论如此。[[cite:src_1]]');
  });

  it('双方括号内多余空格 → 去空格标准形', () => {
    expect(normalizeCitationMarkers('结论。[[cite: src_1]]')).toBe('结论。[[cite:src_1]]');
    expect(normalizeCitationMarkers('结论。[[ cite:src_1 ]]')).toBe('结论。[[cite:src_1]]');
  });

  it('全角括号 【cite:src_N】 / 【【cite:src_N】】 → 标准形', () => {
    expect(normalizeCitationMarkers('结论。【cite:src_1】')).toBe('结论。[[cite:src_1]]');
    expect(normalizeCitationMarkers('结论。【【cite:src_1】】')).toBe('结论。[[cite:src_1]]');
  });

  it('已是标准形的不受影响', () => {
    expect(normalizeCitationMarkers('结论。[[cite:src_1]]')).toBe('结论。[[cite:src_1]]');
  });

  it('单个裸 alias → 标准形', () => {
    expect(normalizeCitationMarkers('结论。src_9')).toBe('结论。[[cite:src_9]]');
  });

  it('带完整前缀的多 alias → 同一标准 marker', () => {
    expect(normalizeCitationMarkers('结论。src_48, src_49')).toBe('结论。[[cite:src_48,src_49]]');
  });

  it('后续 alias 省略 src_ 前缀时补齐', () => {
    expect(normalizeCitationMarkers('结论。src_48, 49')).toBe('结论。[[cite:src_48,src_49]]');
  });

  it('Markdown 表格单元格中的裸 alias 也会归一化', () => {
    const table = '| 结论 |\n| --- |\n| 事实 src_9 |';
    expect(normalizeCitationMarkers(table)).toBe('| 结论 |\n| --- |\n| 事实 [[cite:src_9]] |');
  });

  it('不误伤普通数字，未知 alias 仍由现有解析链路标记', () => {
    expect(normalizeCitationMarkers('普通数字 48, 49')).toBe('普通数字 48, 49');

    const normalized = normalizeCitationMarkers('结论 src_999');
    const resolved = resolveCitations(normalized, buildCitationAliasMap(researchOutputWith([])));
    expect(resolved.unknownAliases).toEqual(['src_999']);
    expect(resolved.usedEvidenceIds).toEqual([]);
  });

  it('本次事故真实 draft：两处单括号引用，一轮归一后均转为标准形', () => {
    const incidentDraft = '第一个结论。[cite:src_1] 第二个结论，同一处材料。[cite:src_1]';
    expect(normalizeCitationMarkers(incidentDraft)).toBe(
      '第一个结论。[[cite:src_1]] 第二个结论，同一处材料。[[cite:src_1]]',
    );
  });

  it('不误伤普通 markdown 链接方括号', () => {
    for (const draft of [
      '参见[这篇文章](https://example.com/src_1) 了解详情。',
      '查询 https://example.com/search?id=src_9 的结果。',
      '定位 https://example.com/page#src_9 的段落。',
    ]) {
      expect(normalizeCitationMarkers(draft)).toBe(draft);
    }
  });

  it('不误伤普通方括号文本（不含 cite）', () => {
    const draft = '注释 [见下文] 说明。';
    expect(normalizeCitationMarkers(draft)).toBe(draft);
  });

  // 杂交形态：模型把历史正文里已晋升的 [C n] 和工具结果里的 src_N 拼成 [C:src_5]，
  // 原来四道关卡都只认字面 cite，一路放行到界面裸显。
  it('[C:src_N] 杂交形（含空格/双括号/全角变体）→ 标准形', () => {
    expect(normalizeCitationMarkers('结论。[C:src_5]')).toBe('结论。[[cite:src_5]]');
    expect(normalizeCitationMarkers('结论。[C src_5]')).toBe('结论。[[cite:src_5]]');
    expect(normalizeCitationMarkers('结论。[[C:src_5]]')).toBe('结论。[[cite:src_5]]');
    expect(normalizeCitationMarkers('结论。【C:src_5】')).toBe('结论。[[cite:src_5]]');
    expect(normalizeCitationMarkers('结论。【【C:src_5】】')).toBe('结论。[[cite:src_5]]');
  });

  it('放宽到 C 后不误伤 [Chapter 3] 这类正常方括号文本', () => {
    const draft = '见 [Chapter 3] 与 [C 3] 的对照，以及 [Contents]。';
    expect(normalizeCitationMarkers(draft)).toBe(draft);
  });
});

describe('findSuspectedMalformedCitations', () => {
  it('括号+空格无冒号（"[cite src_N]"）被识别为疑似标记，携带原文与别名', () => {
    const body = '结论如此。[cite src_1]';
    const markers = parseCitationMarkers(body);
    const found = findSuspectedMalformedCitations(body, markers);
    expect(found).toEqual([{ raw: '[cite src_1]', alias: 'src_1' }]);
  });

  it('圆括号/花括号包裹的 cite:src_N 也被识别', () => {
    const withParens = findSuspectedMalformedCitations('结论。(cite:src_2)', []);
    expect(withParens).toEqual([{ raw: '(cite:src_2)', alias: 'src_2' }]);

    const withBraces = findSuspectedMalformedCitations('结论。{cite:src_3}', []);
    expect(withBraces).toEqual([{ raw: '{cite:src_3}', alias: 'src_3' }]);
  });

  it('裸文本无括号的 cite:src_N 也被识别', () => {
    const found = findSuspectedMalformedCitations('结论。cite:src_4 补充说明。', []);
    expect(found).toEqual([{ raw: 'cite:src_4', alias: 'src_4' }]);
  });

  it('已是合法标记的区间不被误判为疑似标记', () => {
    const body = '结论如此。[[cite:src_1]]';
    const markers = parseCitationMarkers(body);
    expect(findSuspectedMalformedCitations(body, markers)).toEqual([]);
  });

  it('归一化后已修好的标记（原单括号）不再被判为疑似标记', () => {
    const normalized = normalizeCitationMarkers('结论如此。[cite:src_1]');
    const markers = parseCitationMarkers(normalized);
    expect(findSuspectedMalformedCitations(normalized, markers)).toEqual([]);
  });

  it('归一化改不动的 C 杂交残留（括号不成对）也被判为疑似标记，不再静默放行', () => {
    const found = findSuspectedMalformedCitations('结论。(C:src_5 补充。', []);
    expect(found).toEqual([{ raw: '(C:src_5', alias: 'src_5' }]);
  });

  it('未闭合的 [[cite: 残缺标记不被重复判为疑似标记（已由 malformed 覆盖）', () => {
    const body = '结论如此。[[cite:src_1';
    const markers = parseCitationMarkers(body);
    expect(findSuspectedMalformedCitations(body, markers)).toEqual([]);
  });
});
