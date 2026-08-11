import { describe, expect, it } from 'vitest';
import {
  applyOutcomeDecision,
  buildComposePayloadV2,
  COMPOSE_EVIDENCE_QUOTE_MAX_CHARS,
  COMPOSE_PARTIAL_FALLBACK_LIMITATION,
  createComposeServiceV2,
  type ComposeV2Input,
} from '../composeServiceV2';
import { ProtocolValidationError, type ResearchOutcome } from '../../protocol';
import type { ChatResult, LlmMessage } from '../../../llm/types';

function chatResult(content: string): ChatResult {
  return { content, finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
}

function outcome(overrides: Partial<ResearchOutcome> = {}): ResearchOutcome {
  return {
    status: 'partial',
    evidenceAliases: ['src_1'],
    limitations: ['缺 X'],
    submissionOrigin: 'legacy_researcher',
    packageTrigger: 'gate_sufficient',
    ...overrides,
  };
}

function input(overrides: Partial<ComposeV2Input> = {}): ComposeV2Input {
  return {
    contract: {
      resolvedQuestion: '比较两本书的观点',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [{ type: 'structure', value: '至少比较需求触发、锁定机制两个维度' }],
    },
    outcome: outcome(),
    notes: { answerDraft: '笔记正文 [[cite:src_1]]' },
    evidence: [
      { alias: 'src_1', sourceType: 'book', summary: '书A · 章1', quote: '引文原文一' },
      { alias: 'src_2', sourceType: 'web', summary: 'example.com', quote: 'quote two' },
    ],
    allowedAliases: ['src_1', 'src_2'],
    ...overrides,
  };
}

describe('buildComposePayloadV2', () => {
  it('payload 含任务边界(带 answerRequirements)、outcome 既定事实、笔记、证据引文', () => {
    const payload = buildComposePayloadV2(input());
    expect(payload).toContain('至少比较需求触发、锁定机制两个维度');
    expect(payload).toContain('笔记正文');
    expect(payload).toContain('引文原文一');
    expect(payload).toContain('src_2');
    expect(payload).toContain('"status":"partial"');
    expect(payload).toContain('缺 X');
    expect(payload).not.toContain('系统代为提交');
  });

  // WP-12：submissionOrigin/packageTrigger 是 Risk Gate 的路由信号，不是成文素材——
  // 泄漏进提示词只会诱导模型写"本次由系统代为提交"这类过程叙事。
  it('outcome 块不含 submissionOrigin/packageTrigger；来源不同的 payload 完全一致', () => {
    const payload = buildComposePayloadV2(input({
      outcome: outcome({ submissionOrigin: 'system_fallback', packageTrigger: 'protocol_fallback' }),
    }));
    expect(payload).not.toContain('system_fallback');
    expect(payload).not.toContain('protocol_fallback');
    expect(payload).toBe(buildComposePayloadV2(input()));
  });

  it('evidence_agent 出口没有要点大纲（notes 缺省）时 payload 不含 notes 块', () => {
    const { notes: _notes, ...withoutNotes } = input();
    const payload = buildComposePayloadV2(withoutNotes);
    expect(payload).not.toContain('notes');
    expect(payload).toContain('引文原文一');
  });

  it('evidenceGoal=coverage 时附概览回答形态指引；缺省/relevance 不附加', () => {
    const coveragePayload = buildComposePayloadV2(input({
      contract: { ...input().contract, evidenceGoal: 'coverage' },
    }));
    expect(coveragePayload).toContain('大板块');
    expect(coveragePayload).toContain('综合概括');

    const relevancePayload = buildComposePayloadV2(input({
      contract: { ...input().contract, evidenceGoal: 'relevance' },
    }));
    expect(relevancePayload).not.toContain('大板块');

    const noGoalPayload = buildComposePayloadV2(input());
    expect(noGoalPayload).not.toContain('大板块');
  });

  // 特斯拉方案 3 日期链路：证据条目不带日期时，提示词里"标注数据所属日期"那条规则没有数据
  // 可依据，等于空转；缺省一律显式标注日期未知，不能让模型默认这条证据是新的。
  it('web 证据带 publishedAt → payload 出现该日期；缺失 → 出现日期未知；book 证据不带日期栏', () => {
    const withDate = buildComposePayloadV2(input({
      evidence: [{ alias: 'src_2', sourceType: 'web', summary: 'example.com', quote: 'quote two', publishedAt: '2026-08-07' }],
    }));
    expect(withDate).toContain('2026-08-07');
    expect(withDate).not.toContain('日期未知');

    const withoutDate = buildComposePayloadV2(input({
      evidence: [{ alias: 'src_2', sourceType: 'web', summary: 'example.com', quote: 'quote two' }],
    }));
    expect(withoutDate).toContain('日期未知');

    const bookOnly = buildComposePayloadV2(input({
      evidence: [{ alias: 'src_1', sourceType: 'book', summary: '书A · 章1', quote: '引文原文一' }],
    }));
    expect(bookOnly).not.toContain('publishedDate');
  });

  it('超长引文按上限截断', () => {
    const long = 'x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS + 500);
    const payload = buildComposePayloadV2(input({
      evidence: [{ alias: 'src_1', sourceType: 'book', summary: 's', quote: long }],
    }));
    expect(payload).not.toContain('x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS + 1));
    expect(payload).toContain('x'.repeat(COMPOSE_EVIDENCE_QUOTE_MAX_CHARS));
  });
});

describe('createComposeServiceV2', () => {
  it('合法输出解析为 AnswerRepairOutput 形状，coverage/limitations 取自 outcome', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
    expect(result.coverage).toBe('partial');
    expect(result.limitations).toEqual(['缺 X']);
  });

  // WP-12（§3.11）：Compose 不得重新判定 coverage——模型即使照旧回带 coverage/limitations，
  // 也一律被 outcome 的既定事实覆盖。这是「收窄职责」最要紧的一条契约。
  it('模型回带 coverage=complete 但 outcome.status=partial → 结果仍是 partial（Compose 不重判）', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'complete',
        limitations: ['模型自己编的缺口'],
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(result.coverage).toBe('partial');
    expect(result.limitations).toEqual(['缺 X']);
  });

  it('outcome.status=complete → 结果 complete 且不带 limitations（模型回带的 partial 无效）', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'partial',
        limitations: ['模型自己编的缺口'],
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(
      input({ outcome: outcome({ status: 'complete', limitations: [] }) }),
      new AbortController().signal,
    );
    expect(result.coverage).toBe('complete');
    expect(result.limitations).toBeUndefined();
  });

  it('模型漏给 answerDraft → 首次失败后带错误信息重试一次', async () => {
    const calls: number[] = [];
    const service = createComposeServiceV2({
      complete: async (messages) => {
        calls.push(messages.length);
        if (calls.length === 1) return chatResult(JSON.stringify({ citationQuotes: [] }));
        return chatResult(JSON.stringify({
          answerDraft: 'a [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBeGreaterThan(calls[0]); // 重试带上了错误反馈消息
    expect(result.answerDraft).toBe('a [[cite:src_1]]');
  });

  it('两次都非法 → 抛 ProtocolValidationError', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult('不是 JSON'),
    });
    await expect(service.compose(input(), new AbortController().signal)).rejects.toThrow();
  });

  // ── BEV-378 P0：逐字引文依据 ────────────────────────────────────────────
  it('citationQuotes 被解析并透传', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        coverage: 'complete',
        citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
      })),
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(result.citationQuotes).toEqual([{ alias: 'src_1', quote: '引文原文一' }]);
  });

  // 收窄决策：citationQuotes 整体缺省视为空集参与一致性比对——正文有引用时不再放行给 Gate 判
  // quote_missing（那会消耗后续方案里仅剩一次的修复额度），改为在 Compose 自身重试内拦下。
  it('citationQuotes 整体缺省但正文有引用 → 视为空集触发一致性重试，第二次补全后成功', async () => {
    const calls: LlmMessage[][] = [];
    const service = createComposeServiceV2({
      complete: async messages => {
        calls.push(messages);
        if (calls.length === 1) {
          return chatResult(JSON.stringify({ answerDraft: '终稿 [[cite:src_1]]', coverage: 'complete' }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          coverage: 'complete',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    const retryMessage = calls[1][calls[1].length - 1];
    expect(retryMessage.content).toContain('正文引用了 src_1 但 citationQuotes 缺少该条');
    expect(result.citationQuotes).toEqual([{ alias: 'src_1', quote: '引文原文一' }]);
  });

  it('citationQuotes 两次均缺省而正文有引用 → 抛 ProtocolValidationError', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({ answerDraft: '终稿 [[cite:src_1]]' })),
    });
    await expect(service.compose(input(), new AbortController().signal))
      .rejects.toBeInstanceOf(ProtocolValidationError);
  });

  it('citationQuotes 形状非法（条目缺 quote）→ 走格式重试', async () => {
    let calls = 0;
    const service = createComposeServiceV2({
      complete: async () => {
        calls += 1;
        if (calls === 1) {
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]]',
            coverage: 'complete',
            citationQuotes: [{ alias: 'src_1' }],
          }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          coverage: 'complete',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toBe(2);
    expect(result.citationQuotes).toHaveLength(1);
  });

  it('系统提示词把「逐字复制」「保持原文语种」写成硬约束——这两条是验真能通过的前提', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async (messages) => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          coverage: 'complete',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('citationQuotes');
    expect(systemPrompt).toContain('逐字复制');
    expect(systemPrompt).toContain('原文语种');
    expect(systemPrompt).toContain('一字不差');
  });

  // P0-2：整体替换为经测评确认的新提示词——禁止虚构引用、逐字核对、不引用大纲是新版三条核心约束。
  it('系统提示词包含新版核心约束：禁止虚构引用、逐字核对、不要引用大纲', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '限定范围内的回答 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('禁止虚构引用');
    expect(systemPrompt).toContain('不得编造引文');
    expect(systemPrompt).toContain('不要引用大纲');
    expect(systemPrompt).toContain('系统会逐字核对');
    expect(systemPrompt).toContain('一字不差');
  });

  // P3：evidence 的输入说明须明示"已获批"，不再暗示模型可以自由挑选全部可引用材料——
  // Compose 只能引用研究判官批准的证据子集（allowedAliases），evidence 数组本身也已按此过滤。
  it('系统提示词把 evidence 描述为「研究判官已经批准」的证据，不再是「全部可引用证据」', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('研究判官已经批准');
    expect(systemPrompt).not.toContain('全部可引用证据');
  });

  // 特斯拉方案 3：时效性问题必须标注数据日期与来源——同日收盘价在不同源之间存在口径差异，
  // 只报数字不报日期与来源，用户没有校验抓手，也掩盖了"这个数字其实是三个月前的"。
  it('系统提示词要求时效性问题标注数据所属日期与来源', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('标注数据所属日期与来源');
    expect(systemPrompt).toContain('未找到某日的数据');
  });

  // 主线 B（诚实收口）：内容确实不在可及来源里、或只有邻近证据时，都要带引用地如实说，
  // 这样答案天然过 citation 校验，而不是零引用被拒后掉进兜底摘要。
  it('系统提示词包含诚实收口指引：不在可及来源中要如实说 + 给获取途径 + 引用缺席证明；邻近证据不得冒充', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('不在当前可及来源中');
    expect(systemPrompt).toContain('获取途径');
    expect(systemPrompt).toContain('引用那条说明缺席的原文');
    expect(systemPrompt).toContain('资料未提及该事物存在');
    expect(systemPrompt).toContain('最近可确认的是');
    expect(systemPrompt).toContain('未能确认');
  });

  it('系统提示词说明 web 证据带 publishedDate、[日期未知] 不得当作最新数据', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('publishedDate');
    expect(systemPrompt).toContain('[日期未知]');
  });

  // WP-12（§3.11）：输出契约收窄为 answerDraft + citationQuotes，不再要求模型判定 coverage。
  it('系统提示词输出契约只剩 answerDraft + citationQuotes，不含 coverage 判定要求', async () => {
    let systemPrompt = '';
    const service = createComposeServiceV2({
      complete: async messages => {
        systemPrompt = messages.find(m => m.role === 'system')?.content ?? '';
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    await service.compose(input(), new AbortController().signal);
    expect(systemPrompt).toContain('"answerDraft"');
    expect(systemPrompt).toContain('"citationQuotes"');
    expect(systemPrompt).not.toContain('"coverage"');
    expect(systemPrompt).not.toContain('继续搜索');
    expect(systemPrompt).not.toContain('checklist');
  });

  // ── P0-2：返回前跨字段一致性校验（正文 alias 集合 vs citationQuotes alias 集合） ──────
  it('正文零引用但 citationQuotes 非空 → 首次被拒，retry message 说明原因，第二次合法输出成功', async () => {
    const calls: LlmMessage[][] = [];
    const service = createComposeServiceV2({
      complete: async messages => {
        calls.push(messages);
        if (calls.length === 1) {
          return chatResult(JSON.stringify({
            answerDraft: '终稿正文，完全没有引用标记',
            citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
          }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    const retryMessage = calls[1][calls[1].length - 1];
    expect(retryMessage.content).toContain('没有任何引用标记');
    expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
  });

  it('正文引用的 alias 多于 citationQuotes（正文多）→ retry message 指出具体 alias，第二次成功', async () => {
    const calls: LlmMessage[][] = [];
    const service = createComposeServiceV2({
      complete: async messages => {
        calls.push(messages);
        if (calls.length === 1) {
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]] 另一句 [[cite:src_2]]',
            citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
          }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    const retryMessage = calls[1][calls[1].length - 1];
    expect(retryMessage.content).toContain('正文引用了 src_2 但 citationQuotes 缺少该条');
    expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
  });

  it('citationQuotes 的 alias 多于正文引用（清单多）→ retry message 指出具体 alias，第二次成功', async () => {
    const calls: LlmMessage[][] = [];
    const service = createComposeServiceV2({
      complete: async messages => {
        calls.push(messages);
        if (calls.length === 1) {
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]]',
            citationQuotes: [
              { alias: 'src_1', quote: '引文原文一' },
              { alias: 'src_2', quote: 'quote two' },
            ],
          }));
        }
        return chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]]',
          citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
        }));
      },
    });
    const result = await service.compose(input(), new AbortController().signal);
    expect(calls).toHaveLength(2);
    const retryMessage = calls[1][calls[1].length - 1];
    expect(retryMessage.content).toContain('citationQuotes 有 src_2 但正文没有任何 [[cite:src_2]]');
    expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
  });

  it('两次输出都存在 alias 不一致 → 抛 ProtocolValidationError', async () => {
    const service = createComposeServiceV2({
      complete: async () => chatResult(JSON.stringify({
        answerDraft: '终稿 [[cite:src_1]]',
        citationQuotes: [{ alias: 'src_2', quote: 'quote two' }],
      })),
    });
    await expect(service.compose(input(), new AbortController().signal))
      .rejects.toBeInstanceOf(ProtocolValidationError);
  });

  // ── P3（BEV-378/380 收敛 Gate → Compose 证据 allowlist）：正文/citationQuotes 的别名都
  // 不得越出 allowedAliases，即便该别名真实存在于 evidence 里（在 A 里但不在 B 里）。────────
  describe('allowedAliases —— Compose 只能引用研究判官批准的证据', () => {
    it('正文引用了 evidence 里存在但不在 allowedAliases 里的别名 → 首次被拒，retry message 指明越界 alias，第二次改用获批别名后成功', async () => {
      const calls: LlmMessage[][] = [];
      const service = createComposeServiceV2({
        complete: async messages => {
          calls.push(messages);
          if (calls.length === 1) {
            return chatResult(JSON.stringify({
              answerDraft: '终稿 [[cite:src_2]]',
              citationQuotes: [{ alias: 'src_2', quote: 'quote two' }],
            }));
          }
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]]',
            citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
          }));
        },
      });
      const result = await service.compose(
        input({ allowedAliases: ['src_1'] }),
        new AbortController().signal,
      );
      expect(calls).toHaveLength(2);
      const retryMessage = calls[1][calls[1].length - 1];
      expect(retryMessage.content).toContain('src_2');
      expect(retryMessage.content).toContain('不在本次研究判官批准可引用的证据范围内');
      expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
    });

    it('两次输出都越界 → 抛 ProtocolValidationError，不占用 Answer Repair 额度', async () => {
      const service = createComposeServiceV2({
        complete: async () => chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_2]]',
          citationQuotes: [{ alias: 'src_2', quote: 'quote two' }],
        })),
      });
      await expect(service.compose(
        input({ allowedAliases: ['src_1'] }),
        new AbortController().signal,
      )).rejects.toBeInstanceOf(ProtocolValidationError);
    });

    it('citationQuotes 越界（正文未引用但清单带越界别名）→ 同样被拒', async () => {
      const calls: LlmMessage[][] = [];
      const service = createComposeServiceV2({
        complete: async messages => {
          calls.push(messages);
          if (calls.length === 1) {
            return chatResult(JSON.stringify({
              answerDraft: '终稿 [[cite:src_1]][[cite:src_2]]',
              citationQuotes: [
                { alias: 'src_1', quote: '引文原文一' },
                { alias: 'src_2', quote: 'quote two' },
              ],
            }));
          }
          return chatResult(JSON.stringify({
            answerDraft: '终稿 [[cite:src_1]]',
            citationQuotes: [{ alias: 'src_1', quote: '引文原文一' }],
          }));
        },
      });
      const result = await service.compose(
        input({ allowedAliases: ['src_1'] }),
        new AbortController().signal,
      );
      expect(calls).toHaveLength(2);
      expect(result.answerDraft).toBe('终稿 [[cite:src_1]]');
    });

    it('allowedAliases 覆盖全部 evidence 别名时不受影响（回归：不误伤合法引用）', async () => {
      const service = createComposeServiceV2({
        complete: async () => chatResult(JSON.stringify({
          answerDraft: '终稿 [[cite:src_1]][[cite:src_2]]',
          citationQuotes: [
            { alias: 'src_1', quote: '引文原文一' },
            { alias: 'src_2', quote: 'quote two' },
          ],
        })),
      });
      const result = await service.compose(input(), new AbortController().signal);
      expect(result.answerDraft).toBe('终稿 [[cite:src_1]][[cite:src_2]]');
    });
  });
});

describe('applyOutcomeDecision — coverage/limitations 的唯一写入点', () => {
  it('partial + 非空 limitations → 原样附加', () => {
    const result = applyOutcomeDecision({ answerDraft: 'a' }, outcome({ limitations: ['缺 X'] }));
    expect(result.coverage).toBe('partial');
    expect(result.limitations).toEqual(['缺 X']);
  });

  it('partial + limitations 被滤空（系统代提交样板文案）→ 补内容性兜底说明，不泄漏过程叙事', () => {
    const result = applyOutcomeDecision({ answerDraft: 'a' }, outcome({ limitations: [] }));
    expect(result.limitations).toEqual([COMPOSE_PARTIAL_FALLBACK_LIMITATION]);
    expect(result.limitations?.[0]).not.toContain('系统');
  });

  it('complete → 不带 limitations（机械层要求 complete 不得附 limitations）', () => {
    const result = applyOutcomeDecision(
      { answerDraft: 'a', citationQuotes: [{ alias: 'src_1', quote: 'q' }] },
      outcome({ status: 'complete', limitations: ['不该被带出去'] }),
    );
    expect(result.coverage).toBe('complete');
    expect(result.limitations).toBeUndefined();
    expect(result.citationQuotes).toEqual([{ alias: 'src_1', quote: 'q' }]);
  });
});
