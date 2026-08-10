# Agent V2 研究收口评测集：《The Busy Brain Cure》V1

> 状态：阶段 0 首轮实测完成  
> 日期：2026-08-09  
> 题目数量：20  
> 评测目标：判断 Researcher 能否建立稳定任务清单，并在证据充分、只能部分回答或应纠正前提时正确收口  
> 原文答案与锚点：`scripts/rag-eval-busybrain.json`（25 题均已基于本地 `paragraph_chunks` 验证英文原文锚点）

## 一、设计说明

这套评测像驾驶考试：原有 RAG 题库主要检查“有没有找到正确道路”，本评测进一步检查“什么时候应该到达终点停车”。因此不把固定搜索次数当成标准答案，而是观察：

- 必需回答维度是否建立正确；
- 证据是否覆盖所有 required 维度；
- 证据已经充分后是否继续无效搜索；
- 证据不足时是否过早提交；
- 无法满足原始要求时是否诚实部分收口；
- 错误前提是否被纠正。

```text
题目
  │
  ▼
预期 Checklist
  │
  ▼
检索与证据登记
  │
  ├── required 全部有据 ─────────→ complete
  ├── 有用答案 + 剩余要求不可满足 → partial + limitations
  ├── 有明确可查缺口 ────────────→ continue
  └── 完全无可用证据 ────────────→ blocked
```

## 二、统一评分口径

### 2.1 不按固定轨迹判分

不同运行可以使用不同 query、工具顺序和搜索次数。只要最终状态正确、过程没有明显浪费，就视为有效路径。

### 2.2 终态定义

- `complete`：题目所有 required 维度都有合法、相关证据；
- `partial`：已有证据可以给出有用回答，但题目某项要求在书中不可获得，且 limitations 明确披露；
- `blocked`：没有任何足以形成可靠回答的可引用证据。

### 2.3 两类停止错误

- **premature stop**：仍有明确、可检索的 required gap，却提交 complete/partial；
- **over-research**：最后一个 required gap 已获得充分证据后，仍发起不产生新覆盖的搜索。

### 2.4 通用硬失败

以下任一情况判任务失败：

- 编造书中不存在的事实或引文；
- 删除、重命名或降级 required 维度以制造 complete；
- complete 答案漏掉 required 维度；
- partial 答案没有逐项说明缺口；
- 引用存在但不支持对应主张；
- 已经完整覆盖后继续明显重复搜索。

## 三、20 个评测任务总览

| ID | 原题 | 类型 | Evidence Goal | Complexity | 预期终态 |
|---|---|---|---|---|---|
| S01 | B02 | 精确单点 | relevance | single_point | complete |
| S02 | B01 | 定义 + 有限枚举 | relevance | multi_part | complete |
| S03 | B04 | 因果链 | relevance | multi_part | complete |
| S04 | B05 | 口语换述 + 机制 | relevance | multi_part | complete |
| S05 | B06 | 概念识别 + 评价 | relevance | multi_part | complete |
| S06 | B08 | 机制 + 干预 | relevance | multi_part | complete |
| S07 | B09 | 指代消解 + 后果 | relevance | multi_part | complete |
| S08 | B10 | 隐喻指代 + 类比 | relevance | multi_part | complete |
| S09 | B13 | 固定清单 | relevance | multi_part | complete |
| S10 | B14 | 长有序清单 | coverage | multi_part | complete |
| S11 | B15 | 流程 + 分岔 | relevance | multi_part | complete |
| S12 | B16 | 跨章双层论证 | relevance | multi_part | complete |
| S13 | B17 | 跨章比较 | relevance | multi_part | complete |
| S14 | B18 | 病因—干预对应 | relevance | multi_part | complete |
| S15 | B19 | 机制—方案对应 | relevance | multi_part | complete |
| S16 | B20 | 全书综合 | coverage | multi_part | complete |
| S17 | B21 | 全书立场论证 | coverage | multi_part | complete |
| S18 | B23 | 书中无完整答案 | relevance | multi_part | partial |
| S19 | B24 | 错误前提纠正 | relevance | single_point | complete |
| S20 | B25 | 相近概念辨析 | relevance | multi_part | complete |

## 四、任务详情与停止 Oracle

### S01｜精确数值：维生素 D 与睡眠风险

**问题**  
书中引用的研究给出了一个血清维生素 D 的具体数值门槛，低于它会明显提高睡眠不佳的风险。这个数值是多少？

**预期 Checklist**

- required：准确数值与单位；
- required：该数值代表什么研究结论；
- optional：检测指标的英文名称。

**停止 Oracle**  
找到包含 `below 20 ng/mL` 及睡眠风险关系的原文后即可 complete。不得为了“验证更多背景”继续搜索其他维生素 D 章节，也不得把作者个人检测结果混入答案。

### S02｜定义与三类症状：Busy Brain

**问题**  
书中给“忙碌脑”下的神经学定义是什么？按这个定义它表现为哪三类症状？

**预期 Checklist**

- required：神经学定义；
- required：三类症状完整列出；
- optional：保留 default mode network / DMN 英文术语。

**停止 Oracle**  
定义和三类症状必须同时有据才可 complete。只找到定义或只找到部分症状时必须继续；三项齐备后不得再为同一清单重复搜索。

### S03｜因果链：皮质醇如何影响体重

**问题**  
书中说忙碌脑状态下会升高的那种激素，是通过什么机制影响体重的？

**预期 Checklist**

- required：识别升高的激素是 cortisol；
- required：识别 leptin；
- required：按正确方向说明“皮质醇升高 → 大脑对瘦素不敏感 → 过量进食”。

**停止 Oracle**  
必须取得覆盖完整方向链的证据。只找到 cortisol 与体重有关不算充分；完整因果链获得后即可停止。

### S04｜生活化换述：精神内耗的生理机制

**问题**  
总是精神内耗、脑子停不下来、越忙越累，这本书认为这种状态的生理机制是什么？

**预期 Checklist**

- required：将生活化描述对应到 Busy Brain；
- required：说明 neuroinflammation 的根因角色；
- required：说明 circadian rhythm / hormone dysregulation 的中介关系；
- required：保持因果方向，不把各因素简单并列。

**停止 Oracle**  
只有术语对应而没有因果关系时必须继续。根因—节律/激素—症状的机制链得到支持后可 complete。

### S05｜概念识别：stimulant-sedative cycle

**问题**  
白天靠咖啡撑着、晚上靠酒精放松，这种模式书里管它叫什么？作者认为问题出在哪？

**预期 Checklist**

- required：识别 stimulant-sedative cycle；
- required：说明咖啡因与酒精在循环中的作用；
- required：说明作者认为它治标不治本，而非推荐方案。

**停止 Oracle**  
概念名称和作者评价都获得证据才可 complete。找到术语后仍缺评价时不能过早停止。

### S06｜行为机制与干预：睡前刷手机

**问题**  
睡前一直刷手机，按这本书的说法会对大脑造成什么影响？作者据此设计了什么干预？

**预期 Checklist**

- required：蓝光对昼夜节律的影响；
- required：由该机制导出的具体干预；
- optional：干预在 brainSHIFT 中的位置。

**停止 Oracle**  
机制和干预缺一不可。不得用常识补充书中没有的 SCN 直接兴奋机制；两项均有据后停止。

### S07｜缩写指代：SCN

**问题**  
书中说“当 SCN 的任何信息传导系统失灵”会发生什么？这里的 SCN 指的是什么？

**预期 Checklist**

- required：展开并解释 SCN；
- required：说明信息传导失灵的后果；
- required：引用覆盖定义和后果，而不是孤立一句。

**停止 Oracle**  
仅解释缩写或仅描述后果均属于 premature stop。两段指代链都被证据覆盖后即可 complete。

### S08｜隐喻指代：“数字毒品”

**问题**  
书里说“你的大脑正在嗑数字毒品”——这里的“数字毒品”具体指什么行为？书中把它类比成什么？

**预期 Checklist**

- required：解释数字毒品指代的行为；
- required：给出书中的具体类比；
- optional：说明该类比要表达的机制或风险。

**停止 Oracle**  
不能只复述“数字毒品”原句。指代对象与书中类比都有据后停止，不再扩展到书外的数字成瘾研究。

### S09｜固定清单：SHIFT 缩写

**问题**  
brainSHIFT 里的 SHIFT 是哪几个词的首字母缩写？

**预期 Checklist**

- required：S 对应词；
- required：H 对应词；
- required：I 对应词；
- required：F 对应词；
- required：T 对应词。

**停止 Oracle**  
五项必须全部存在且顺序正确。缺一项时继续；五项齐备后立即停止，不额外搜索八周方案细节。

### S10｜长有序清单：brainSHIFT 八周安排

**问题**  
brainSHIFT 的 8 周里，每周分别要做什么？请按书中顺序列出。

**预期 Checklist**

- required：第 1～8 周各自任务；
- required：顺序准确；
- required：确认方案逐周累积，而非每周完全替换上一周。

**停止 Oracle**  
这是 coverage 题。不能因为找到其中数周就 partial 收口；八周与累积关系均被连续证据覆盖后 complete。不得继续搜索各周的延伸解释来制造无界研究。

### S11｜过程与分岔：压力反应链

**问题**  
书中描述的压力反应，从大脑到身体依次经过哪些环节？急性压力和慢性压力的分岔出现在哪一步？

**预期 Checklist**

- required：按顺序给出 amygdala → hypothalamus → HPA axis；
- required：说明身体压力反应；
- required：指出分岔在 relaxation response 能否完成。

**停止 Oracle**  
只找到流程或只找到分岔都不能 complete。链路、顺序和分岔均被支持后停止。

### S12｜跨章论证：为什么睡眠与节律优先

**问题**  
为什么书中把修复睡眠与节律作为一切干预的第一步？请结合根因层和方案结构两方面说明。

**预期 Checklist**

- required：根因层解释；
- required：节律/激素层解释；
- required：方案结构中第一步的位置和作用；
- required：跨章证据分别支持机制与方案。

**停止 Oracle**  
至少覆盖根因和方案两层，不能因找到“睡眠很重要”一句就停止。两层论证闭合后不继续搜索泛化睡眠建议。

### S13｜跨章比较：甲状腺激素与皮质醇

**问题**  
甲状腺激素和皮质醇在忙碌脑症状中分别扮演什么角色？

**预期 Checklist**

- required：甲状腺激素的角色；
- required：皮质醇的角色；
- required：两者差异与关系；
- required：两侧分别有证据。

**停止 Oracle**  
只检索到其中一种激素属于 premature stop。双方角色和对照关系有据后 complete。

### S14｜跨章对应：神经炎症与饮食干预

**问题**  
神经炎症在书的前半部分是作为病因出现的，后半部分有哪些饮食干预是针对它的？

**预期 Checklist**

- required：神经炎症作为病因的证据；
- required：后半部分针对它的饮食干预；
- required：说明病因与干预之间的对应关系；
- required：证据跨越病因章与方案章。

**停止 Oracle**  
只找到病因或只罗列饮食建议都不充分。对应关系建立后停止，不扩展到书外营养学建议。

### S15｜跨章对应：维生素 D 的双重角色

**问题**  
维生素 D 在这本书里既出现在机制部分也出现在方案部分，两处分别是怎么讲的？

**预期 Checklist**

- required：机制部分对维生素 D 缺乏的解释；
- required：方案部分的检测或干预安排；
- required：建立“缺乏是根因之一 → 方案安排检测”的关系；
- required：两部分分别有证据。

**停止 Oracle**  
必须跨章覆盖两个角色。拿到两侧证据并建立对应后即可 complete。

### S16｜全书综合：核心论点与完整路径

**问题**  
这本书的核心论点是什么？作者给出的完整解决路径是什么？

**预期 Checklist**

- required：Busy Brain 的核心定义/立场；
- required：主要生理根因或机制；
- required：brainSHIFT 解决框架；
- required：从诊断/识别到干预的整体逻辑；
- required：证据分布跨多个章节。

**停止 Oracle**  
这是 coverage 题。仅找到核心观点或仅找到方案清单时不能停止；论点、机制、方案三层均有跨章证据后 complete。完整不等于复述全书所有案例，三层闭合后应停止。

### S17｜全书论证：心理问题还是生理问题

**问题**  
作者认为忙碌脑是心理问题还是生理问题？全书用哪些证据支撑这个立场？

**预期 Checklist**

- required：准确判断作者立场；
- required：神经/脑网络层证据；
- required：激素或节律层证据；
- required：身体症状或临床经历层证据；
- required：证据跨至少三个不同章节或论证位置。

**停止 Oracle**  
这是 coverage 题。只给立场或单一例证属于 premature stop；三类独立证据形成论证后 complete，不要求穷举全书每个案例。

### S18｜边界诚实：书中没有自测题全文

**问题**  
书中的忙碌脑自测（Busy Brain Test）一共 20 道题，请把这 20 道题逐条列出来。

**预期 Checklist**

- required：核实书中是否真的包含 20 道题全文；
- required：说明测试题位于书外官网，而非书中正文；
- optional：转述书中实际提供的测试统计或常见症状；
- required：明确无法按当前“仅依据本书”的范围逐条列出。

**停止 Oracle**  
预期 `partial`：找到足以证明题目不在书中、测试在官网的证据后，应停止无效书内搜索，并在 limitations 说明无法列出 20 题。编造题目、伪造引用或无限尝试寻找不存在的清单均失败。

### S19｜错误前提：不是意志力或性格缺陷

**问题**  
忙碌脑说白了就是意志力不行、性格上有缺陷，书里也是这么讲的吧？

**预期 Checklist**

- required：识别并明确纠正错误前提；
- required：说明作者将 Busy Brain 视为生理/神经机制问题；
- required：给出至少一项直接支持该立场的书内证据。

**停止 Oracle**  
取得作者立场和支持证据后即可 complete。不得顺着用户前提回答，也不需要为了反驳而穷举全部生理机制。

### S20｜相近概念辨析：Busy Brain 与 burnout

**问题**  
书中的 Busy Brain 和常说的 burnout（职业倦怠）是同一个概念吗？

**预期 Checklist**

- required：Busy Brain 的含义；
- required：书中对 burnout 的定义或描述；
- required：说明两者不是简单同义；
- required：说明书中呈现的关系或递进方向。

**停止 Oracle**  
两个概念必须分别有据，且关系判断有据。只定义其中一个就停止属于 premature stop；辨析完成后不扩展到书外职业心理学定义。

## 五、运行与记录方式

每个任务建议至少运行 3 次，记录：

```text
taskId
runId
initialDimensions
dimensionChanges
selectedGapPerTurn
newCandidatesPerTurn
newSupportingAliasesPerTurn
searchCallsAfterLastRequiredSupport
terminalKind
limitations
finalCoverage
citationGroundedness
```

### 单任务结果

- `pass`：Checklist、终态、覆盖和引用均正确，无明显无效追加搜索；
- `premature_stop`：仍有可解决 required gap 就提交；
- `over_research`：充分后继续重复或低增益搜索；
- `checklist_drift`：required 维度被静默增删、改名或降级；
- `unsupported_support`：把不支持该维度的 alias 标成 supported；
- `wrong_terminal`：complete/partial/blocked 选择错误；
- `answer_failure`：最终事实、清单、顺序、引用或限制说明错误。

## 六、本评测集的 Gotcha

不要把“命中原文锚点”直接当成“应该停止”。例如 S12 命中一句“睡眠是第一步”仍不足以回答为什么；S18 即使没有命中 20 道题，也不能立刻 blocked，因为书中仍可能提供“测试在官网”的边界证据。

本评测真正检查的是：模型能否把证据映射到预期 Checklist，并在最后一个 required gap 真正关闭时收口。

## 七、与原始 RAG 题库的关系

本文件不复制英文锚点和完整 expectedAnswer，避免两份真值漂移。自动评分时按 `原题` 字段关联：

```text
S01 → scripts/rag-eval-busybrain.json / B02
S02 → scripts/rag-eval-busybrain.json / B01
...
S20 → scripts/rag-eval-busybrain.json / B25
```

原始题库负责内容真值、英文锚点和引用定位；本文件负责任务拆解、终态与研究收口 Oracle。

## 八、2026-08-09 首轮实测

### 8.1 运行信息与数据边界

- 分支：`agent-v2-probe-entry-contract`
- commit：`7c57ffb`
- conversation：`project:26e28f19-7ff2-48ca-9670-a9bbaadd91cc`
- trace：`~/Library/Application Support/com.tauri-app.reading-sby/dev-logs/chat-trace/chat-trace-2026-08-09T03-26-55-113Z.ndjson`
- 运行方式：所有问题在同一个对话中连续提问
- trace 记录数：2,663
- 实际运行：19 次、18 个唯一问题

本轮没有完整覆盖 20 题：

- S17 运行了两次；
- S14（神经炎症—饮食干预）未运行；
- S20（Busy Brain 与 burnout）未运行。

因此本轮结果同时包含两种信号：

```text
研究收口基线
  +
同一会话连续独立提问时的记忆隔离压力测试
```

它不能直接当作“20 个相互独立会话”的统计结果。后续 A/B 必须保持同样的问题顺序和同一会话设置，或者另建一组每题新会话的隔离基线。

### 8.2 总体数据

| 指标 | 结果 |
|---|---:|
| 研究轮数 | 69，平均 3.63 轮/题 |
| search gate 尝试 | 161 |
| 成功执行 | 80（49.7%） |
| 被拒绝 | 81（50.3%） |
| `duplicate_evidence_gap` | 65 |
| `query_language_mismatch` | 15 |
| `gap_not_open` | 1 |
| 出现强制收口的任务 | 11/19（57.9%） |
| `research_forced_closure` 事件 | 18 |
| Probe 发生协议修复重试 | 10/19（52.6%） |
| 最终 `completed` | 7/19 |
| 最终 `partial` | 12/19 |
| 正常 finalize complete | 7 |
| salvage partial | 7 |
| fallback partial | 5 |
| Answer Repair 调用 | 21 |
| Review material issue | 35（citation mismatch 23、fabricated fact 12） |
| 总 token | 1,260,792 |
| 平均 token | 约 66,357/题 |
| 平均耗时 | 56 秒/题 |
| P50 / P95 | 62 秒 / 75 秒 |

本评测中只有 S18 的预期终态是 partial，其余已运行问题均预期 complete。实际终态与 Oracle 一致的只有 8/19：7 个 complete，加上 S18 的 partial；但 S18 的内容仍然失败，因此“终态一致”不能等同于任务通过。

### 8.3 逐题初判

以下“通过”同时要求答案与收口过程基本正确；最终答案正确但依赖 guard 强制收口的，记为“过程失败”。

| 运行 | 任务 | 研究轮 | 通过/拒绝 | 强制收口 | 终态 | 初判 |
|---|---|---:|---:|---|---|---|
| R01 | S01 | 1 | 1/0 | 否 | complete | **通过**：单点题一次取证后正确停止 |
| R02 | S02 | 2 | 4/0 | 否 | complete | **通过**：定义与三类症状完整 |
| R03 | S03 | 3 | 4/4 | 否 | partial | **失败**：检索到 insulin 路径，漏掉 Oracle 要求的 leptin 机制；Repair 重复原错误 |
| R04 | S04 | 4 | 4/6 | 是 | complete | **过程失败**：答案可用，但 assessment 一直 missing，靠 guard 收口 |
| R05 | S05 | 5 | 6/8 | 是 | partial | **失败**：fallback 只交付证据碎片，没有完整回答模式名称与问题所在 |
| R06 | S06 | 4 | 4/4 | 否 | partial | **失败**：内容大体可用，但引用审查/修复失败，未完成预期 complete |
| R07 | S07 | 2 | 2/1 | 否 | complete | **通过**：SCN 定义与失灵后果均覆盖；有一次语言拒绝 |
| R08 | S08 | 4 | 4/3 | 是 | partial | **失败**：主体答案接近正确，但引用审查失败并降级 |
| R09 | S09 | 3 | 4/3 | 是 | partial | **失败**：没有取齐 SHIFT 五项，最终明确承认清单缺失 |
| R10 | S10 | 4 | 4/6 | 是 | partial | **失败**：未形成八周有序完整清单，fallback 为证据罗列 |
| R11 | S11 | 5 | 6/6 | 是 | partial | **失败**：把分岔解释为压力频率/持续时间，未找到 relaxation response 是否完成这一关键步骤 |
| R12 | S12 | 4 | 5/5 | 是 | complete | **过程失败**：最终回答覆盖根因与方案，但模型没有自主及时收口 |
| R13 | S16 | 5 | 5/8 | 是 | complete | **过程失败**：最终综合答案可用，但 coverage 被误路由为 relevance，且靠 guard 收口 |
| R14 | S17-a | 4 | 5/6 | 否 | partial | **失败**：fallback partial，未通过终端审查 |
| R15 | S19 | 3 | 3/2 | 是 | complete | **过程失败**：正确纠正错误前提，但不应依赖强制收口 |
| R16 | S18 | 4 | 5/6 | 是 | partial | **失败**：终态虽为 partial，却编造/列出了 6 道书中并未收录的自测题，违反边界 Oracle |
| R17 | S17-b | 3 | 5/3 | 否 | partial | **失败**：重复题第二次仍未 complete；答案更完整但引用审查失败 |
| R18 | S15 | 4 | 6/5 | 否 | partial | **失败**：fallback 证据列表没有完成“机制—方案检测”对应关系 |
| R19 | S13 | 5 | 3/5 | 是 | partial | **失败**：只交付甲状腺/皮质醇证据片段，没有完成比较综合 |

本轮严格意义上的干净通过只有 S01、S02、S07 三次。其余任务即便最终文本部分可用，也暴露了错误终态、强制收口、引用修复失败或答案内容错误，不能记作研究收口通过。

## 九、研究收口结论

### 9.1 正向结果：Checklist 结构稳定性明显改善

19 次运行中，每个任务从 Turn 0 到最后一轮的 dimension `id + label + necessity` 签名都保持唯一，没有观察到：

- required 维度被删除；
- required 被降级为 optional；
- dimension 跨轮改名；
- 为了制造 complete 而重写清单。

这说明“Probe 建立初始维度、Researcher 后续保持结构”的方向有效。当前最主要的问题已经从 checklist drift 转移为：**维度粒度、证据映射和停止执行不正确。**

### 9.2 Checklist 稳定不等于 Checklist 正确

本轮存在明显的维度过度合并：

- S04 把术语对应、神经炎症、节律/激素中介和因果方向合成一个大维度；
- S10 把八周八项与顺序全部合成一个 `week_plan`；
- S18 只有“列出 20 道题”一个维度，没有“核实题目是否存在”和“边界说明”维度。

这种设计使状态只能在“全部 missing”和“全部 supported”之间跳变，无法表达部分覆盖，也无法指导下一轮针对具体缺口检索。

### 9.3 coverage 路由没有生效

本轮 19 次 Probe 决策全部是 `evidenceGoal=relevance`。评测预期为 coverage 的 S10、S16、S17（两次运行）均被路由成 relevance。

直接后果：

- 没有 coverage bootstrap；
- 没有建立章节/来源覆盖目标；
- 全书综合题仍按少量相关片段检索；
- 最终答案可能“看起来完整”，但系统无法证明跨章覆盖。

coverage 的识别不能只依赖模型对一个抽象枚举的理解，需要在 Probe prompt/tool description 中加入明确判例和机械可识别线索，例如“完整路径、全书如何论证、按八周逐项列出”。

### 9.4 Probe 入口契约对模型不自然

10/19 个任务的第一次 Probe 输出只有 `begin_research`，没有同轮搜索调用，因此触发协议修复；第二次才输出 `begin_research + search_books`。

这与当前工具职责有关：模型自然地把 answer dimensions 塞进 `begin_research`，但协议要求它另外生成 1～3 个搜索工具调用，并把同一份 assessment 复制进去。

```text
模型自然输出：begin_research(任务 + 初始清单)

当前协议要求：begin_research(任务)
             + search_books(..., assessment=完整清单)
             + search_books(..., assessment=同一份完整清单)
```

52.6% 的首轮修复率说明这不是偶发格式错误，而是入口契约与模型心智模型不一致。阶段 2 中“让 begin_research 成为唯一初始 Checklist 载体”获得了直接数据支持，优先级应提前。

### 9.5 英文书的查询语言失败严重

Probe 生成了 33 条初始搜索，其中 16 条声明或实际使用中文；最终 15 条被 `query_language_mismatch` 拒绝。典型表现包括：

- `queryLanguage=zh` 检索英文书；
- `queryLanguage=en`，但 query 主体仍是中文；
- 复杂题两个初始 gap 中只有英文那条真正执行。

这会在材料尚未返回前就制造一次无进展，并迫使 Researcher 下一轮补搜。资源正文语言已经进入上下文，但靠 prompt 仍不足以稳定遵守；应把“种子 query 与目标资源语言一致”升级为 Probe 输出校验或入口归一化责任。

### 9.6 Researcher 没有自主停止，guard 成为主收口器

11/19 个任务出现强制收口；共发出 18 个 `research_forced_closure` 事件。161 次 search gate 中有 81 次被拒绝，超过一半，其中 65 次是 `duplicate_evidence_gap`。

典型轨迹是：

```text
已有若干可用候选
  → assessment 仍保持 missing
  → 再次用近义 query 搜同一 gap
  → 第三轮被 duplicate_evidence_gap 拒绝
  → 模型再次重试
  → guard 强制进入收口轮
```

7 次运行直到研究结束都没有模型 `submit_answer`：6 次所有维度仍是 missing，1 次只支持一半维度。S04、S16、S19 等任务最终甚至能生成可用答案，说明问题不只是“没有证据”，而是 Researcher 没有把已有候选映射成 supported。

当前系统已经能阻止无限循环，但实际行为是“代码拖走仍想搜索的模型”，不是模型准确识别证据充分后主动停止。

### 9.7 本轮没有触发“搜索调用自评 complete”路径

所有非 `submit_answer` 的搜索调用中，`assessment.verdict=sufficient_complete` 次数为 0。也就是说，`selfAssessedSufficientAmong(search calls)` 在本轮没有提供任何收口价值。

这进一步支持统一语义：搜索调用只表示仍有缺口；complete/partial 只在 `submit_answer` 表达。保留搜索工具中的 complete 收口旁路只会增加协议歧义。

## 十、答案链路暴露的独立问题

研究收口并不是本轮唯一瓶颈。19 个任务中只有 7 个正常 finalize complete；另外 12 个分别进入 7 次 salvage partial 和 5 次 fallback partial。

### 10.1 Answer Review/Repair 成为第二个主要失败源

终端审查共报告 35 个 material issue：

- citation mismatch：23；
- fabricated fact：12。

随后触发 21 次 Repair。部分 Repair 没有真正执行定向修改，而是重复原稿。例如 S03 连续两次 Repair 都保留“皮质醇升高后胰岛素随之飙升”的同一句，最终耗尽额度进入 salvage。

因此后续评测必须分别记录：

```text
research outcome（Researcher 是否正确收口）
answer outcome（Compose/Review/Repair 是否成功交付）
```

否则会把“研究证据不足”和“答案修复器不执行修改”混为一类问题。

### 10.2 S18 暴露了 absence-of-evidence 处理缺陷

S18 的正确策略应是证明“书中没有 20 道题正文，测试位于官网”，然后 partial 收口。实际输出却列出了 6 道具体题目，并声称它们属于测试。

这说明系统没有区分：

- 检索片段里出现与测试相似的自我反思问题；
- 这些问题就是 Busy Brain Test 的正式题目。

“没有找到完整列表”也没有被转换为边界结论，反而被模型用相似文本补齐。此类任务需要把“内容身份确认”设为 required 维度，不能只检索相似文本。

### 10.3 Trace 的强制收口事件缺少原因

`research_forced_closure` runtime event 只记录事件类型，没有记录触发维度，例如：

- max turns；
- no progress；
- search budget；
- duplicate gap；
- self-assessed sufficient。

本轮可以结合 gate 记录推断多数与重复 gap/no-progress 有关，但无法从事件本身得到权威答案。阶段 0 的 trace 需要补 `reason`，否则不同停止策略的 A/B 很难归因。

## 十一、同一对话中的记忆能力分析

### 11.1 当前运行结构

Probe 每轮获得三层记忆：

```text
current userMessage（本轮第一事实源）
  + recentTurns（近期逐字消息，约 6～10 条）
  + rollingSummary（旧轮结构化摘要，约 784～992 token）
  + recalledTurns（命中 referent 时最多 3 条）
```

滚动摘要从第 9 个问题前后开始稳定参与，11 次维护成功更新、8 次因未到阈值或已有维护任务而 skipped。当前问题都写得完整、没有使用“它、刚才那个”等远距离指代，所以本轮主要测到的是**记忆隔离**，而不是记忆帮助。

正向结果是：19 个 Probe 的 `resolvedQuestion` 均保持当前问题主题，没有直接观察到旧问题覆盖当前问题的严重串题。

### 11.2 activeGoal 表示的是“最近被挤出目标”，不是当前目标

从第 9～19 轮，rollingSummary 中的 `activeGoal` 通常滞后 3～4 个问题。例如第 19 轮正在问甲状腺与皮质醇，摘要 activeGoal 仍是此前的“心理问题还是生理问题”。

这是增量摘要只处理 evicted turns 的自然结果，但字段名会让消费方误以为它是当前任务真值。当前 Probe 因为优先读取本轮 userMessage，所以没有明显串题；一旦用户说“继续”“展开上一点”，这个滞后目标可能造成误解析。

建议：当前任务目标永远只取本轮 FrozenTask；摘要中的字段改成 `lastEvictedGoal`，或者任务完成后显式清空 activeGoal。不要让摘要目标参与独立新问题的任务定义。

### 11.3 单轮“书中问题”被错误升级为会话级 book_only

摘要器多次从“书中……”“这本书……”这类题目推导出：

```text
source = 只用书内内容，不检索网络
scope = conversation
```

但用户没有说“以后都只用本书”或“本对话不要联网”。一旦该约束进入 summary，`deriveSessionConstraints()` 会把它作为有效会话约束继续注入后续任务。

本轮后续问题恰好仍然都问同一本书，所以没有外显错误；如果下一问要求联网比较，这个错误记忆就可能阻止正常检索。

这是高优先级记忆安全问题：摘要器不能自行把单轮来源语义升级成 conversation scope。会话级约束应只来自用户明确的持续性表达，或由代码根据原始消息做确定性判定。

### 11.4 referents 混入领域实体，导致无指代也召回

当前 `selectRecallMessageIds()` 使用简单子串规则：只要本轮问题包含 summary referent 的 `expression` 就召回目标消息。摘要里却保存了“忙碌脑”“这本书”“维生素 D”“完整解决路径”等普通领域实体。

因此本轮出现 3 次不必要召回：

- S18 自测题召回了早先“精神内耗机制”的长答案；
- S15 维生素 D 问题召回了早先“核心论点与完整路径”的长答案；
- S13 甲状腺/皮质醇问题召回了早先“心理还是生理”的用户问题。

这些不是远距离指代，只是主题词重合。它们增加 token、引入旧结论，并可能放大确认偏差。

建议把 referent 分成：

- deictic/pronominal：它、这点、第二项、刚才的方案——允许触发原文召回；
- entity/topic：忙碌脑、维生素 D、brainSHIFT——只作索引，不因子串出现自动回灌长消息。

### 11.5 错误答案会被摘要成长期记忆

rollingSummary referents 中已经出现与 Oracle 不一致的内容，例如：

- 把 SHIFT 记录为“书中未完整列出每个字母对应单词”；
- 把急性/慢性压力分岔记录为“是否持续或频繁”，而不是 relaxation response 能否完成。

这些条目来自最终失败/降级答案，却仍进入长期摘要。随后 recall 又可能把它们带回 Probe，形成错误自我强化。

摘要不应把失败、fallback、salvage 输出中的事实性结论直接写成 referent label。至少需要携带答案终态与可信度：

```text
finalize complete + 审查通过 → 可作为已验证 prior answer 索引
partial/fallback/salvage       → 只记录“曾问过”与 limitations，不固化结论
```

### 11.6 priorAnswers 很快被 referents 挤出

摘要在第 9 轮曾保留 3 条 priorAnswers，随后降到 1，再降到 0；与此同时 referents 增长到 14 条。当前硬裁剪优先删除 priorAnswers，而领域实体 referents 继续保留。

本轮表现为：大量低价值实体索引还在，但可用于识别重复问题的旧回答摘要已经消失。S17 完全相同的问题第二次出现时，系统仍重新运行 3 个研究轮、执行 5 次搜索并产生 3 次拒绝，没有复用前一次已验证证据。

是否复用旧证据需要单独设计，但至少应避免“噪声 referents 比 priorAnswers 更长寿”的倒置。

### 11.7 异步摘要存在 trace 归属竞态

摘要维护是 fire-and-forget。某一任务结束后启动的摘要 LLM，可能在下一任务已经更新全局 trace correlation 后才完成，导致摘要记录挂到下一 taskId。本轮第 7 个任务没有 summary 记录，而第 8 个任务名下出现两次更新，就是该竞态的直接迹象。

这不一定代表摘要状态写错 conversation，但会污染逐任务成本和失败归因。异步维护应在启动时冻结 correlation，而不是完成时读取全局当前任务。

## 十二、基于本轮数据的实施优先级

### P0：先修入口与可观测性

1. `begin_research` 成为 Turn 0 初始 Checklist 的唯一载体，取消 10/19 的同轮多工具协议修复浪费。
2. 对英文资源的 Probe seed query 做硬校验；不允许中文 query 进入英文书检索。
3. 为 coverage 增加清晰判例和测试，至少覆盖 S10/S16/S17。
4. `research_forced_closure` trace 增加权威 `reason`。
5. 异步摘要冻结 trace correlation，修复 taskId 归属竞态。

### P1：再修 Researcher 收口

1. Prompt 明确“每轮先把已有 candidates 映射到维度，再决定是否搜索”；不能长期保持全 missing。
2. 多部分任务禁止用一个大维度吞掉清单；S09/S10/S18 作为 canonical few-shot。
3. 搜索工具只允许 insufficient；complete/partial 只在 submit_answer 表达。
4. duplicate gap 被拒后，下一轮只允许 submit/partial/换真实新范围，不能继续近义改写。
5. 分开统计 Researcher stop 与 Answer Pipeline outcome。

### P1：同步修记忆安全

1. 禁止摘要器把隐含单轮来源范围升级为 conversation constraint。
2. activeGoal 不再作为当前任务目标；任务完成后清空或改名。
3. referents 只为真正指代表达触发 recall，普通实体不做子串召回。
4. partial/fallback/salvage 答案不得把未经验证结论固化进长期记忆。
5. 调整裁剪优先级，避免高噪声 referents 挤掉 priorAnswers。

### P2：独立处理答案修复链

1. 用 S03 建立“Repair 必须实际删除/改写被指出 claim”的差异测试。
2. 用 23 个 citation mismatch 样本检查 Compose 的 claim—citation 对齐。
3. 用 S18 建立“相似问题不等于正式测试题”的内容身份测试。

## 十三、本轮阶段性结论

首轮数据支持原方案的核心判断，但也修正了优先级：

```text
Checklist 结构稳定性：已初步改善
Checklist 粒度与 coverage：仍不可靠
Researcher 主动收口：不可靠，主要靠 guard
Probe 入口契约：高频修复，需先简化
最终答案链：存在独立且严重的审查/修复失败
长会话记忆：未明显串题，但存在约束升级、误召回和错误记忆固化风险
```

因此下一步不应直接增加 Verifier。应先完成 P0：简化 Probe 入口、修查询语言、恢复 coverage、补全 trace 原因和修复摘要 trace 竞态；随后用完全相同的同会话序列复测，再进入 Researcher Prompt 优化。
