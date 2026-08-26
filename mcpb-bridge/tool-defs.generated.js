/* eslint-disable */
// 本文件由 scripts/gen-mcp-defs.mjs 从 packages/core/src/tools/defs.ts 生成，**请勿手改**。
// 改描述改源文件，然后 `pnpm gen:mcp-defs`。

/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */
export const TOOLS = [
  {
    "name": "browse_library",
    "description": "检索目前内容库里面有哪些主题，以及主题下面有哪些书籍。\n\n**什么时候用**\n\n1. 用户询问「有哪些书」「有哪些主题」这种问题时，使用该工具。\n2. 需要先确定 book_id 或者 topic_id 当别的工具参数时，先从这里拿 id。\n3. 想知道对应书籍的索引状态时。\n\n**什么时候不要用**：这件工具按书名 / 作者找**书**，不搜书的内容。想在正文里找答案、找某个说法出自哪儿，用 search_library。search_library 的命中里已经带书名和 book_id，不需要再用本工具复核是哪本书。用户问某本书的**内容**时，也不要把本工具和 search_library 并行各调一次「顺便确认书在不在」——直接 search，书不存在时命中自然为空。\n\n参数都可选、可组合；一个参数都不传 = 主题总览：每个主题的 id、名称、摘要、这个主题下有几本书、主题是 AI 自动聚出来的（`source: ai`）还是用户自己建的（`source: user`），外加最近导入的几本书。第一次问「库里有什么」就这么调。\n\n知道主题名想拿 topic_id 或列该主题的书时，直接传 query（如 query: \"压力管理与神经健康\"），不必先拉主题总览。\n\n**返回**\n\n主题总览：`topics`（每项含 `topic_id` / `name` / `summary` / `books` / `source`）、`uncategorized_books`（还没归类的书数）、`recent_books`（最近导入的几本）、`total_books`。\n\n列书：`books`，每本含 `book_id`、`title`、`author`、`type`、`topic`（主题名，未归类为 null）、`imported_at`、`index_status`。\n\n`index_status` 只有三种取值，照字面意思理解，别自己发挥：\n\n- `可搜` —— 索引已建好，search_library 能检索到这本书的内容。\n- `索引构建中` —— 还在建（刚导入的书要等一会儿）。这本书现在搜不到内容，不代表书里没有。\n- `索引失败` —— 建索引出错了，这本书暂时搜不到；如实告诉用户，让他在 app 里重建索引。\n\n**和别的工具怎么衔接**\n\nbrowse_library 拿到 `topic_id` / `book_id` → search_library 在这个范围里检索正文 → 拿命中的 `chunk_id` 去 read_source_context 读上下文。想看用户自己在某本书上写的卡片，用 read_excerpts。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "只列这个主题下的书，可选；id 原样抄自本工具的主题总览"
        },
        "query": {
          "type": "string",
          "description": "按主题名 / 书名 / 作者过滤，如「压力管理」「余华」「活着」，可选；命中主题时返回 matched_topics（含 topic_id），只命中唯一主题时直接返回该主题下的书单；只过滤书目与主题，不搜正文"
        },
        "limit": {
          "type": "number",
          "description": "返回条数上限，默认 20，最多 50"
        }
      }
    }
  },
  {
    "name": "search_library",
    "description": "在用户书库的**正文**里做语义检索，返回最相关的原文段落（含书名、章节、能不能当出处引用）。\n\n**什么时候用**\n\n- 回答「书里怎么说的」「这个观点出自哪儿」这类问题的主力工具：**先检索拿到原文再回答，不要凭印象转述**。用户点名某本书问内容时也直接用本工具，**不要同时并行调用 browse_library 去找那本书**——命中自带 `book_id` / `book_title`，一次检索就够。\n- 用户问某个主题下的书都怎么讲某件事时，传 `topic_id` 一次搜完整个主题，不用逐本搜。\n\n**什么时候不要用**：想确认是哪本书、哪个主题，或者想知道库里有什么，用 browse_library——那件工具按书名 / 作者找书，这件工具只管正文内容。\n\n两个范围参数（`topic_id` / `book_ids`）都不传 = 全库检索。\n\n**返回**\n\n`passages` 数组，每条含：\n\n- `rank` —— 相关性名次。\n- `chunk_id` —— 这段原文在库里的 id。**要读这段的上下文就把它原样交给 read_source_context**，别自己拼、别猜。\n- `book_id` / `book_title` / `chapter` —— 这段出自哪本书的哪一章。\n- `text` —— 段落原文（过长会截断）。引用时照抄原文，不要改写成自己的话再说成是书里写的。\n- `quotable` —— 为 false 时这段定位不到原文位置，可以用来判断，但不要当作出处引用给用户。\n\n范围里有书的索引还没建好时，返回结果**开头**会有一段 `warning`，列出是哪几本书、什么状态。看到它就要照实转告用户「这几本这次没搜」，不要把结果当成全库的结论。范围内所有书都没就绪时，本次不会执行检索，工具直接报出这段警告——那不是「书里没有」。\n\n**和别的工具怎么衔接**\n\nbrowse_library 确认主题 / 书 → search_library 检索正文 → 命中不够完整、需要前因后果时，拿 `chunk_id` 调 read_source_context 往前后读。命中结果已含 `book_id` / `book_title` / `chapter`，**确认是哪本书不需要再调 browse_library**——不要为了核对书目而回头调用它。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "检索问题或关键词，必填；用完整的一句话效果最好，比如「作者怎么解释苦难与活着的关系」，比只给「苦难」准得多"
        },
        "topic_id": {
          "type": "string",
          "description": "把检索范围限定在这个主题下的所有书，可选；id 原样抄自 browse_library"
        },
        "book_ids": {
          "type": "array",
          "description": "把检索范围限定在这几本书，可选；id 原样抄自 browse_library，与 topic_id 同时传时取并集（主题下的书 + 额外点名的书）",
          "items": {
            "type": "string"
          }
        },
        "limit": {
          "type": "number",
          "description": "返回段落数，可选；默认 10，最多 20"
        }
      },
      "required": [
        "query"
      ]
    }
  },
  {
    "name": "read_source_context",
    "description": "读某段命中原文的来龙去脉：把 search_library 命中的那一段，连同它在同一章里前后相邻的段落一起按原文顺序取回来。纯查表，不做检索。\n\n**什么时候用**\n\n- 检索命中的段落只说了半句、代词没有主语、结论没有前提——需要上下文才能准确回答时。\n- 用户追问「上下文是什么」「作者在这之前说了什么」「这一章还讲了什么」时。\n- 要长篇引用之前：先把上下文读全，避免断章取义。\n\n**什么时候不要用**：还没检索、手里没有 `chunk_id` 时。这件工具不做检索，先用 search_library 拿到命中段落。\n\n**返回**\n\n- `book_title` / `chapter` —— 这段出自哪本书的哪一章。\n- `position` —— 一句中文定位说明：本章共几块、本次返回的是第几到第几块、命中块是第几块。据此判断还能往哪个方向读。\n- `text` —— 按原文顺序拼好的正文。命中的那一块用 `>>>` 与 `<<<` 单独标出，那是 search_library 命中的位置，其余是上下文。\n- 正文过长会截断，此时带 `truncated: true` 和说明。要接着读就调整 `before` / `after` 再调一次。\n\n命中块正好在章首或章尾时，那个方向自然少取几块，不是错误，也不必重试。`chunk_id` 在库里查不到时会明确报错——那多半是 id 抄错或过期了，回到 search_library 重新检索一次拿新的 id。\n\n**和别的工具怎么衔接**\n\nbrowse_library 确认书 / 主题 → search_library 检索拿到 `chunk_id` → read_source_context 读上下文。上下文读全之后再回答用户，引用照抄原文。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "chunk_id": {
          "type": "string",
          "description": "命中段落的 id，必填；原样抄自 search_library 返回的某条命中的 chunk_id，不要用 book_id、不要自己编"
        },
        "before": {
          "type": "number",
          "description": "向前多取几块，可选；默认 2，最多 20"
        },
        "after": {
          "type": "number",
          "description": "向后多取几块，可选；默认 2，最多 20"
        },
        "whole_chapter": {
          "type": "boolean",
          "description": "取整章，可选；整章很长时会截断，用户明确要整章、或前后几块仍看不清脉络时才传"
        }
      },
      "required": [
        "chunk_id"
      ]
    }
  },
  {
    "name": "read_excerpts",
    "description": "读某一本书的写作卡片：用户在这本书的画布上写下的卡片（标题 + 正文）。这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——想知道用户从这本书里写下了什么时用它。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "book_id": {
          "type": "string",
          "description": "书的 id，必填；原样抄自 browse_library"
        }
      },
      "required": [
        "book_id"
      ]
    }
  },
  {
    "name": "import_article",
    "description": "把一个网页链接导入用户的书库，**会真实写入数据**：app 抓取正文入库，再由 app 内的 AI 按正文判定主题归类，索引在后台建立（刚导入的书要过一会儿才检索得到）。同一个 URL 已经在书库里时返回已有的那本书（status 为 exists），不会重复导入。刚导入的书要等索引建好才检索得到，用 browse_library 看它的 index_status。导入哪一条链接要先跟用户确认，不要把对话里顺带提到的链接都导进去。整个过程可能要几分钟。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "完整网页地址，必须以 http:// 或 https:// 开头"
        },
        "topic_hint": {
          "type": "string",
          "description": "可选，且当前不生效：主题归类固定由 app 内的 AI 按正文判定，传了只会在结果里被告知未生效"
        }
      },
      "required": [
        "url"
      ]
    }
  },
  {
    "name": "read_outline",
    "description": "读一个主题现在的大纲：议题 / 观点 / 材料三层结构、每个节点的 id 与属性、观点之间的链接、最新版本信息。纯查表，不做检索，也不改任何东西。\n\n**大纲是什么**\n\n一个主题最多一份大纲，是这个主题的关键性总结；画布呈现是独立的视觉状态，需要通过 inspect_canvas_presentation 与 present_outline 显式规划和更新。三层定死，宁浅勿深：\n\n- 一级 **议题**（issue）：简短精悍的短语或者句子，是对内容的关键性概括或总结。议题是**问题域**，标题里不预设答案：「反直觉立场：不靠节食反而吃 comfort food」这种冒号后接结论句的写法是替观点层抢戏，结论要下沉成观点。\n- 二级 **观点**（claim）：仅次于议题的总结性内容，是一个完整的句子，是对一部分内容的概括——**一句话说完（30 字上下，一行能读完）**。观点和观点之间要有区分性；如果一句话已经完整表达了讨论内容，下面可以没有材料。观点必须**对议题有回答力**：纯背景性、传记性的事实（比如作者本人的患病经历）不单独立为观点，确有叙事价值就作为相关观点的材料。观点可以带一个**可选的出处锚点**（`source`）：这句结论直接锚在库内某段原文上，用户点它就能跳回原文。\n- 三级 **材料**（material）：对观点的可选展开，是**可见的人机对话中已经形成的具体阐释**——可以是一个机制、一个步骤、一份数据、一个例子或一个清单。建不建材料先过**边际信息测试**：这条材料必须比它的观点多总结出实质内容（机制细节、操作步骤、数据、例子、清单），多不出来就不建，该观点的材料数量就是 0。**禁止为了保留出处而创建材料——出处直接挂在观点上。** 也绝不能为了让观点拥有材料而重新检索、引用原文或扩写。\n\n层级由父节点决定，没有「层级」这个字段：挂根下就是议题，挂议题下就是观点，挂观点下就是材料，材料下面不能再挂东西。\n\n**什么时候用**\n\n- **每次修订之前必读**：不看现状就改，你会重复已有的议题、把该挪的节点又建一遍，或者引用一个不存在的 id。本 session 早些时候读过**也不豁免**——大纲随时可能被用户或别的入口改动，凭记忆用旧 id 会踩空或错位。\n- 用户问「这个主题我们整理到哪儿了」「都有哪些观点」「哪些还存疑」「这个说法的依据是什么」。\n- 想知道某个观点底下挂着哪些材料、哪两个观点被标了冲突。\n\n**什么时候不要用**：想在书的正文里找答案时——那是 search_library 的活；大纲只装已经整理进来的东西。\n\n**返回**\n\n- `topic` / `topic_id` —— 这份大纲属于哪个主题。\n- `version` —— 最新版本：`seq`（版本号）、`note`（那一版的人话说明）、`author`（`agent` = 你改的 / `user` = 用户改的 / `rollback` = 一次回滚）。\n- `counts` —— 议题 / 观点 / 材料 / 链接各有多少，一眼看出这份大纲的规模。\n- `outline` —— 嵌套的三层结构。**每个节点都带 `node_id`**：修订时引用节点靠的就是它，原样抄给 revise_outline，不要自己编。\n  - 议题：`node_id` / `text` / `attrs` / `claims`。\n  - 观点：`node_id` / `text` / `attrs` / `materials`；观点身上也可能带 `source_label` / `source_chunk_id`——那说明这句结论本身就锚在库内原文上，没有锚点时这两个字段整个不出现。\n  - 材料：`node_id` / `text`（对观点的具体展开）/ `source_label`（可为空的人话出处）/ `source_chunk_id`（有它说明这条材料锚在库内原文上，用户点得回原文）。\n- `links` —— 观点之间的链接，每条带两端的 `a_node_id` / `b_node_id`（附上两端文本便于阅读）、`kind`（`conflict` 冲突 / `contrast` 对比）与 `note`。\n\n主题还没有大纲时，`outline` 是空数组并附一句说明——那不是错误，用 revise_outline 从零建起来即可（第一条 op 就是往根下加议题）。\n\n**和别的工具怎么衔接**\n\nbrowse_library 拿到 `topic_id` → read_outline 看现状 → revise_outline 提交这一轮可见讨论已经形成的内容。只有用户明确要求继续查证或补充依据时，才用 search_library / read_source_context 找资料；不要为了给材料凑内容或出处而重新检索。隐藏思考、搜索命中和工具返回里有、但可见回答没说的内容，不属于可沉淀内容。改大纲**只有** revise_outline 一个入口，本工具只读。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "主题 id，必填；原样抄自 browse_library 的主题总览，不是 book_id，也不能自己拼"
        }
      },
      "required": [
        "topic_id"
      ]
    }
  },
  {
    "name": "revise_outline",
    "description": "修订一个主题的语义大纲：提交一串原语 + 一句人话说明 = 一个版本。**会真实写入用户的数据**，且直接生效（不做逐条预览确认，安全感来自版本历史与整版回滚）。本工具不选择模板、不修改卡片正文，也不更新画布；需要呈现时继续调用 inspect_canvas_presentation 和 present_outline。\n\n**什么时候用**：从零创建大纲（read_outline 返回空大纲不是错误，第一批 ops 从往根下加议题开始，`parent_id: null`），以及把这轮讨论已经表达的内容对照现状增量沉淀时，调用该工具。每次改之前都要先 read_outline 取最新现状和节点 id，把候选逐条对照现状再决定 ops。\n\n**沉淀回答时的硬边界（优先级最高）**\n\n用户说「把上面的回答沉淀到大纲」时，**唯一内容来源是用户所指的那段可见回答**。隐藏思考、搜索命中、工具返回和没有展示给用户的原文，即使你已经看过，也一律不能拿来补全大纲；除非用户另行明确要求继续研究或补充依据。\n\n- 可见回答只表达了结论，没有进一步解释 → 只创建观点，材料数量为 0；不要创建空字符串材料。\n- 可见回答对某点展开过，但一句观点已经把这些信息说完了 → 仍然只建这条观点，材料数量为 0；要留住原文锚点就把 `source` 挂在**观点**上。\n- 可见回答展开了解释但没有引文或出处 → 可以把解释总结成材料，但**不要传 `source`，也不要添加任何原文引用**。\n- 可见回答既展开了解释又明确包含引文或出处 → 材料仍应以解释性总结为正文；`source` 也只是可选元数据，不是必填项。\n- 禁止为了让材料「比观点更充分」而继续检索、从工具结果挑原文、补数据或扩写回答没有讲过的机制。\n- 这条边界要查到**材料内部的每一个论断**，不是只看材料整体像不像回答里的话：材料里的每一句判断都必须能在本轮可见回答中找到对应表述。清单式、多段式的长材料最容易夹带——写着写着就把检索命中里的细节顺进去了。\n\n**禁止示例（材料内部偷渡）**：可见回答只说了 IL-1「尤其危险」，材料却写成「IL-1 是脑内免疫细胞招募与活动的总调控者」。这个定性来自检索命中而不是可见回答，属于偷渡，**禁止**；材料里只能保留「尤其危险」这一层可见回答给出的说法。\n\n**禁止示例**：观点「HPA 轴紊乱与大脑胰岛素抵抗改变多巴胺代谢，诱发焦虑与抑郁样行为」在可见回答中没有继续展开，却创建材料「【机制】“……”【后果】“……” 出处：《The Busy Brain Cure》……」。正确做法是保留观点，**不创建任何材料 op**。同样禁止把材料写成「【机制】+ 原文引用」「【后果】+ 原文引用」「出处：+ 引用」这类引用拼贴。\n\n**禁止示例（复读式材料）**：观点「久坐让大脑长期处于低唤醒状态」下面挂一条材料「久坐 → 低唤醒 → 注意力下降」——它只是同一句话换个写法（陈述句改成箭头链），没有多出任何机制细节、步骤、数据或例子，过不了边际信息测试，**不创建**。想保留那段原文的锚点，就把 `source` 挂到那条观点上，而不是拿材料当出处的壳。\n\n**动手之前（三条纪律）**\n\n1. **每次调用之前都先 read_outline 看现状。** 节点 id 全在那儿；凭空编 id 一定失败，不看现状就改一定会重复建东西。这是硬规则，本 session 早些时候读过**也不豁免**：大纲可能已被用户或别的入口改过，凭记忆引用旧 id 会踩空或错位。\n2. **增量修订，不要推倒重来。** 能挪（`move`）、能改（`update`）、能合并（`merge`）就不要删了重建。`remove` 会连整棵子树一起带走，别拿它当「重写」的第一步。\n3. **议题必须互斥。** 新东西优先挂进已有议题；发现两个议题讲的是一回事，用 `merge` 合并；一个议题里明显装了两件事，用 `split` 拆开。议题重叠不靠画布补救，就靠你在这里维护。\n\n**大纲是由三层构成的，具体体现为**\n\n- 一级 **议题**（issue）：简短精悍的短语或者句子，是对内容的关键性概括或总结。议题是**问题域**，标题里不预设答案：「反直觉立场：不靠节食反而吃 comfort food」这种冒号后接结论句的写法是替观点层抢戏，结论要下沉成观点。\n- 二级 **观点**（claim）：仅次于议题的总结性内容，是一个完整的句子，是对一部分内容的概括——**一句话说完（30 字上下，一行能读完）**。观点和观点之间要有区分性；如果一句话已经完整表达了讨论内容，下面可以没有材料。观点必须**对议题有回答力**：纯背景性、传记性的事实（比如作者本人的患病经历）不单独立为观点，确有叙事价值就作为相关观点的材料。观点可以带一个**可选的出处锚点**（`source`）：这句结论直接锚在库内某段原文上，用户点它就能跳回原文。\n- 三级 **材料**（material）：对观点的可选展开，是**可见的人机对话中已经形成的具体阐释**——可以是一个机制、一个步骤、一份数据、一个例子或一个清单。建不建材料先过**边际信息测试**：这条材料必须比它的观点多总结出实质内容（机制细节、操作步骤、数据、例子、清单），多不出来就不建，该观点的材料数量就是 0。**禁止为了保留出处而创建材料——出处直接挂在观点上。** 也绝不能为了让观点拥有材料而重新检索、引用原文或扩写。\n\n层级由父节点决定，没有「层级」字段：挂根下就是议题，挂议题下就是观点，挂观点下就是材料，材料下面不能再挂东西。\n\n**八个原语**\n\n- `add` —— `{op:'add', parent_id, text, after_id?, attrs?, source?, temp_id?}`。加节点。`parent_id: null` = 加议题，挂议题下 = 观点，挂观点下 = 材料；**层级由 parent_id 推出，没有 kind 字段**。`after_id` 指定插在同层某个节点后面，缺省排末尾。`source` 是**观点和材料**的可选出处锚点（议题带 `source` 会报错）；被沉淀的可见内容没有引文或出处时必须省略。`temp_id` 给这个还没落库的新节点起个临时名字，同一批后面的 op 就能拿它当 `parent_id` / `node_id`——一次调用里建起整棵子树靠的就是它。**新结论和某条既有观点共享主语或主题时，`add` 是次选**：先看能不能 `update` 把既有观点扩写成更完整的一句，或者 `merge` 到一起；两条「各自都对但撞车」的观点并存，比少一条观点更糟。\n- `remove` —— `{op:'remove', node_id}`。删节点，**连同整棵子树**和它身上的链接。没有二次确认。\n- `update` —— `{op:'update', node_id, text?, attrs?}`。只改内容不动位置。`attrs` 与原有的**浅合并**（只传要改的那个键）。**出处一旦落定不可改**（观点与材料同理）：改出处只能把这个节点删掉重加（防「正文还在、出处漂移」）。\n- `move` —— `{op:'move', node_id, new_parent_id?, after_id?}`。同层调顺序，或同层换父（观点换议题、材料换观点）。**不能跨层变身**：把观点挪到根下（它会变成议题）直接报错。「观点升格为议题」要按顺序组合：先 `add` 新议题和它下面的观点，把原观点的材料 `move` 到新观点下，**最后**才 `remove` 原观点——`remove` 连子树一起删，材料不先挪走就没了。\n- `merge` —— `{op:'merge', into_node_id, from_node_id, new_text?}`。把 from 并进 into：子节点与链接归拢去重，from 消失，文本可顺手重写。只能合并**同类**节点——议题并议题、观点并观点，可以跨父（把两个议题下讲同一件事的观点并到一起是常规操作）；**材料不能合并**（每条材料聚焦一件事，重复的直接删）。出处按「不丢锚点」处理：into 自己有出处就保留自己的，into 没有而 from 有就继承 from 的。\n- `split` —— `{op:'split', node_id, into:[{text, child_ids:[…]},{text, child_ids:[…]}]}`。拆成恰好两份，原有子节点由你分配，**不重不漏**。只能拆议题或观点；节点身上还挂着链接时要先 `unlink`（拆完该连哪一半得你说了算）。两半各复制一份原节点的 `attrs`。\n- `link` —— `{op:'link', a, b, kind:'conflict'|'contrast', note?}`。只能连**观点↔观点**，不能自链，同一对观点同类型只能有一条。新内容和既有观点存在互补、支撑、交叠关系时（典型情况：同一个机制在两个议题下各有一条观点），**要主动建一条 `contrast` link 把关系显式化**，而不是在材料正文里口头写一句「这正是某某观点的依据」——写在文本里的关系用户点不动，link 才是结构。\n- `unlink` —— `{op:'unlink', a, b, kind}`。断掉一条链接。\n\n**观点与材料的可选出处（可见内容已带明确出处时才考虑，二选一；议题不能带出处）**\n\n- `source: {chunk_id: '…'}` —— 库内锚。`chunk_id` **原样抄自 search_library 的命中**（或 read_source_context 返回的那个）。出处文字（《书名》· 章节）由 app 自动生成，用户在大纲上点它能跳回原文高亮。id 抄错查不到会报错。\n- `source: {label: '…'}` —— 自由文本出处：网页链接、访谈名称或其他明确的外部资料。只记录、不跳转。库外依据用它，不要为了凑一个 chunk_id 把它塞进正文。\n\n**能锚就锚，别留白**：核心主张只要在本轮检索里命中过原文，就把锚点挂上去——可见回答里引用过原句的更是如此，那个 chunk_id 你手上就有，不挂等于把用户回原文的路掐了。材料同理：材料内容出自某个检索命中的 chunk 时，也给它带上 `source`，用户就能从材料跳回原文。\n\n出处一旦落定就不可修改，见上面 `update` 那条。没有明确出处就省略 `source`，不要填写「本次讨论」之类的占位文字，也不要为了找到出处而重新检索。即使有出处，材料正文也应是讨论中已有的解释性总结，不能退化成标签加长段引文。\n\n**一句结论就说完的时候，出处挂观点，别为它多建一条材料**：材料只有过了边际信息测试（比观点多出机制细节、步骤、数据、例子或清单）才建，「为了有地方放 chunk_id」不是理由。\n\n**观点链接**\n\n- 链接只有 `conflict`（冲突 / 反驳）和 `contrast`（对比 / 相关）两种，且只在观点之间。**没有「支持」链接**：材料挂在观点下面就是对它的展开。\n- 两个议题看着对立，是建模信号而不是链接需求：把它们重组成同一个议题下的两个对立观点（`merge` + `move`），别去连议题。\n\n**返回**\n\n`version`（这次记下的版本号）、`applied_ops`（应用了几条）、`note`、`counts`（修订后议题 / 观点 / 材料 / 链接各有多少）和一句确认。失败时返回中文原因，此时一条都没落库。\n\n**和别的工具怎么衔接**\n\nread_outline 看现状 → revise_outline 提交这一轮可见讨论已经形成的内容。只有用户明确要求继续查证或补充依据时，才用 search_library / read_source_context；不要为了凑材料或 source 而检索，也不要把隐藏思考或工具结果中未展示给用户的内容沉淀进去。修订后如需刷新画布，重新 read_outline，再依次调用 inspect_canvas_presentation 和 present_outline。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "要修订的主题 id，必填；原样抄自 browse_library 或 read_outline"
        },
        "note": {
          "type": "string",
          "description": "一句人话说明这一版干了什么，必填，例如「新增议题『政策工具』，挪入 3 个观点，2 条与现有观点冲突已标存疑」；它会进版本历史，用户回滚时靠它认版本——别写「更新大纲」这种废话"
        },
        "ops": {
          "type": "array",
          "description": "这一批原语，必填；整批原子——有一条不合法，整批都不生效，返回的中文报错会说清是第几条、错在哪，改正后把整批重发一次",
          "items": {
            "type": "object",
            "description": "一条大纲原语，八选一；各字段语义见工具描述",
            "oneOf": [
              {
                "type": "object",
                "title": "add",
                "description": "加节点：parent_id 为 null 加议题，挂议题下即观点，挂观点下即材料（层级由父推出，不传 kind）",
                "properties": {
                  "op": {
                    "const": "add"
                  },
                  "parent_id": {
                    "description": "父节点 id；null = 加一级议题"
                  },
                  "after_id": {
                    "description": "插在同层这个节点后面；缺省即排末尾"
                  },
                  "text": {
                    "type": "string",
                    "description": "议题短语 / 观点一句话 / 材料正文。材料只总结可见对话中已经展开的解释，且必须比观点多出实质内容；不要写成「【机制】+ 原文引用」「【后果】+ 原文引用」「出处：+ 引用」等引用拼贴"
                  },
                  "attrs": {
                    "type": "object",
                    "description": "节点的语义扩展属性；不要在这里选择画布模板"
                  },
                  "source": {
                    "type": "object",
                    "description": "观点或材料的可选出处元数据（议题带它会报错），不是节点本身。只有被沉淀的可见内容已经明确带有该出处时才传；没有引文或出处就省略，禁止从隐藏思考、搜索命中或工具结果里另找出处补上，更不要为了安放出处而多建一条材料。二选一：{chunk_id} 库内锚 / {label} 自由出处",
                    "properties": {
                      "chunk_id": {
                        "type": "string",
                        "description": "原样抄自 search_library 的命中"
                      },
                      "label": {
                        "type": "string",
                        "description": "明确的外部出处，如网页地址、访谈名称或资料名"
                      }
                    }
                  },
                  "temp_id": {
                    "type": "string",
                    "description": "给这个新节点起的临时名字，同批后续 op 可引用它"
                  }
                },
                "required": [
                  "op",
                  "parent_id",
                  "text"
                ]
              },
              {
                "type": "object",
                "title": "remove",
                "description": "删节点：连同整棵子树与它身上的链接一起删",
                "properties": {
                  "op": {
                    "const": "remove"
                  },
                  "node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  }
                },
                "required": [
                  "op",
                  "node_id"
                ]
              },
              {
                "type": "object",
                "title": "update",
                "description": "改内容不动位置；出处锚不可改（观点与材料同理，传 source 会报错）",
                "properties": {
                  "op": {
                    "const": "update"
                  },
                  "node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "text": {
                    "type": "string",
                    "description": "改写后的文本"
                  },
                  "attrs": {
                    "type": "object",
                    "description": "节点的语义扩展属性，与原有值浅合并"
                  }
                },
                "required": [
                  "op",
                  "node_id"
                ]
              },
              {
                "type": "object",
                "title": "move",
                "description": "同层调顺序或同层换父（观点换议题、材料换观点）；不能跨层变身",
                "properties": {
                  "op": {
                    "const": "move"
                  },
                  "node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "new_parent_id": {
                    "description": "新父节点；缺省 = 不换父"
                  },
                  "after_id": {
                    "description": "排在同层这个节点后面"
                  }
                },
                "required": [
                  "op",
                  "node_id"
                ]
              },
              {
                "type": "object",
                "title": "merge",
                "description": "把 from 并进 into（子节点与链接归拢去重）；仅议题 / 观点，材料不能合并",
                "properties": {
                  "op": {
                    "const": "merge"
                  },
                  "into_node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "from_node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "new_text": {
                    "type": "string",
                    "description": "合并后的新文本，可选"
                  }
                },
                "required": [
                  "op",
                  "into_node_id",
                  "from_node_id"
                ]
              },
              {
                "type": "object",
                "title": "split",
                "description": "拆成恰好两份，原有子节点由发起方分配（不重不漏）；仅议题 / 观点",
                "properties": {
                  "op": {
                    "const": "split"
                  },
                  "node_id": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "into": {
                    "type": "array",
                    "description": "恰好两项",
                    "items": {
                      "type": "object",
                      "properties": {
                        "text": {
                          "type": "string",
                          "description": "拆出来这一份的文本"
                        },
                        "child_ids": {
                          "type": "array",
                          "items": {
                            "type": "string"
                          },
                          "description": "分到这一份的子节点 id"
                        }
                      },
                      "required": [
                        "text",
                        "child_ids"
                      ]
                    }
                  }
                },
                "required": [
                  "op",
                  "node_id",
                  "into"
                ]
              },
              {
                "type": "object",
                "title": "link",
                "description": "给两个观点拉一条链接（只在观点↔观点之间）",
                "properties": {
                  "op": {
                    "const": "link"
                  },
                  "a": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "b": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "kind": {
                    "type": "string",
                    "enum": [
                      "conflict",
                      "contrast"
                    ],
                    "description": "conflict 冲突 / contrast 对比"
                  },
                  "note": {
                    "type": "string",
                    "description": "一句说明，画布上即连线标注"
                  }
                },
                "required": [
                  "op",
                  "a",
                  "b",
                  "kind"
                ]
              },
              {
                "type": "object",
                "title": "unlink",
                "description": "断掉一条链接",
                "properties": {
                  "op": {
                    "const": "unlink"
                  },
                  "a": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "b": {
                    "description": "节点 id（抄自 read_outline），或同批 add 起的 temp_id"
                  },
                  "kind": {
                    "type": "string",
                    "enum": [
                      "conflict",
                      "contrast"
                    ],
                    "description": "要断的那种链接"
                  }
                },
                "required": [
                  "op",
                  "a",
                  "b",
                  "kind"
                ]
              }
            ]
          }
        }
      },
      "required": [
        "topic_id",
        "note",
        "ops"
      ]
    }
  },
  {
    "name": "inspect_canvas_presentation",
    "description": "读取一个主题当前的画布呈现状态，以及 AI 此刻可以使用的模板、组件和卡片基础块能力。只读，不修改大纲或画布。\n\n**什么时候用**\n\n- 准备将已有大纲呈现到画布时。\n- revise_outline 成功后，需要更新已有画布时。\n- present_outline 提示大纲、Catalog 或画布版本已经变化时。\n\n只有接下来准备生成呈现方案（要调 present_outline）时，才需要先用 read_outline 取最新大纲；只是查看画布状态、可用模板或组件，不必先调 read_outline——本工具返回的 outline_version 已足够判断画布和大纲是否同步。\n\n本工具返回 PresentationInspection，其中包含 outline_version、动态 PresentationCatalog 和 CanvasPresentationState。画布为空时 state.is_empty=true，这是正常结果；主题尚无项目时也只返回空状态，不创建项目。主题尚无大纲时同样正常返回画布状态，并带 outline_missing=true 标记，此时画布上的内容都是用户自由内容，要往画布铺大纲得先用 revise_outline 建大纲。\n\n**什么时候不要用**\n\n- 读取议题、观点或材料正文时，用 read_outline。\n- 修改语义大纲时，用 revise_outline。\n- 写入画布时，用 present_outline。\n\nCatalog 只列当前真实可用的资产，不得猜测未返回的模板、组件、参数或数据字段；excluded_components 列的是库里存在但说明书不全、当前不可用的组件，不要把它们写进呈现方案。State 只给受管理对象的保护状态和用户自由内容数量，不返回自由内容全文。这里的风险信息用于预判，最终冲突以 present_outline 提交时的最新检查为准。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "主题 id，必填；原样抄自 browse_library 或 read_outline，不能传 book_id"
        }
      },
      "required": [
        "topic_id"
      ]
    }
  },
  {
    "name": "present_outline",
    "description": "把一个确定版本的大纲可视化方案应用到主题画布。**会真实写入用户的数据**；写入前会校验大纲、Catalog 和画布版本，以及模板、槽位、组件数据和用户冲突。\n\n调用前必须依次取得最新 read_outline 与 inspect_canvas_presentation，并严格使用它们返回的版本和资产 id 生成完整 PresentationPlan。不要用本工具修改大纲、用户自由内容、已 detached 内容或绝对画布坐标。\n\n返回 status=applied 表示整份方案已原子写入；status=needs_decision 表示存在用户修改或锁定冲突，本次零写入，应向用户展示全部冲突并用原 plan_id 和完整裁定重试；status=rejected 表示方案或版本无效，本次同样零写入。needs_decision 与 rejected 都是可读取的正常结构结果，不是 MCP 运行错误。\n\n只有用户在当前指令中对精确 target_path 明确授权时才能传 preauthorized_overwrites；不得替用户选择 accept_ai，也不得把宽泛授权扩展到整张画布。用户显式锁定的切面（conflict_kind=locked）不接受 preauthorized_overwrites，预授权对它无效；只能在 needs_decision 后由用户逐条裁定。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "schema_version": {
          "const": 1
        },
        "topic_id": {
          "type": "string",
          "minLength": 1
        },
        "note": {
          "type": "string",
          "minLength": 1
        },
        "plan": {
          "type": "object",
          "properties": {
            "schema_version": {
              "const": 1
            },
            "plan_id": {
              "type": "string",
              "minLength": 1
            },
            "topic_id": {
              "type": "string",
              "minLength": 1
            },
            "outline_version": {
              "type": "integer",
              "minimum": 1
            },
            "base_presentation_version": {
              "oneOf": [
                {
                  "type": "integer",
                  "minimum": 0
                },
                {
                  "type": "null"
                }
              ]
            },
            "catalog_version": {
              "type": "integer",
              "minimum": 1
            },
            "canvas_style": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "kind": {
                      "const": "style_preset"
                    },
                    "id": {
                      "type": "string",
                      "minLength": 1
                    },
                    "version": {
                      "type": "integer",
                      "minimum": 1
                    }
                  },
                  "required": [
                    "kind",
                    "id",
                    "version"
                  ],
                  "additionalProperties": false
                },
                {
                  "type": "null"
                }
              ]
            },
            "issues": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "issue_id": {
                    "type": "string",
                    "minLength": 1
                  },
                  "template": {
                    "type": "object",
                    "properties": {
                      "asset": {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "const": "template"
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1
                          },
                          "version": {
                            "type": "integer",
                            "minimum": 1
                          }
                        },
                        "required": [
                          "kind",
                          "id",
                          "version"
                        ],
                        "additionalProperties": false
                      },
                      "params": {
                        "type": "object"
                      },
                      "reason": {
                        "type": "string",
                        "minLength": 1
                      },
                      "confidence": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1
                      }
                    },
                    "required": [
                      "asset",
                      "params",
                      "reason",
                      "confidence"
                    ],
                    "additionalProperties": false
                  },
                  "claims": {
                    "type": "array",
                    "items": {
                      "type": "object",
                      "properties": {
                        "claim_id": {
                          "type": "string",
                          "minLength": 1
                        },
                        "slot_data": {
                          "type": "object"
                        },
                        "blocks": {
                          "type": "array",
                          "items": {
                            "oneOf": [
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "text": {
                                    "type": "string"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "type": {
                                    "const": "paragraph"
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "text",
                                  "outline_node_ids"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "text": {
                                    "type": "string"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "type": {
                                    "enum": [
                                      "heading2",
                                      "heading3"
                                    ]
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "text",
                                  "outline_node_ids"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "type": {
                                    "enum": [
                                      "bullet_list",
                                      "ordered_list"
                                    ]
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "items": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "text": {
                                          "type": "string"
                                        },
                                        "outline_node_ids": {
                                          "type": "array",
                                          "minItems": 1,
                                          "items": {
                                            "type": "string",
                                            "minLength": 1
                                          }
                                        }
                                      },
                                      "required": [
                                        "text",
                                        "outline_node_ids"
                                      ],
                                      "additionalProperties": false
                                    }
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "outline_node_ids",
                                  "items"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "type": {
                                    "const": "task_list"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "items": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "text": {
                                          "type": "string"
                                        },
                                        "checked": {
                                          "type": "boolean"
                                        },
                                        "outline_node_ids": {
                                          "type": "array",
                                          "minItems": 1,
                                          "items": {
                                            "type": "string",
                                            "minLength": 1
                                          }
                                        }
                                      },
                                      "required": [
                                        "text",
                                        "outline_node_ids"
                                      ],
                                      "additionalProperties": false
                                    }
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "outline_node_ids",
                                  "items"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "text": {
                                    "type": "string"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "type": {
                                    "const": "blockquote"
                                  },
                                  "source_label": {
                                    "type": "string"
                                  },
                                  "source_chunk_id": {
                                    "oneOf": [
                                      {
                                        "type": "string",
                                        "minLength": 1
                                      },
                                      {
                                        "type": "null"
                                      }
                                    ]
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "text",
                                  "outline_node_ids",
                                  "source_label",
                                  "source_chunk_id"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "type": {
                                    "const": "table"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "columns": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string"
                                    }
                                  },
                                  "rows": {
                                    "type": "array",
                                    "items": {
                                      "type": "object",
                                      "properties": {
                                        "cells": {
                                          "type": "array",
                                          "items": {
                                            "type": "string"
                                          }
                                        },
                                        "outline_node_ids": {
                                          "type": "array",
                                          "minItems": 1,
                                          "items": {
                                            "type": "string",
                                            "minLength": 1
                                          }
                                        }
                                      },
                                      "required": [
                                        "cells",
                                        "outline_node_ids"
                                      ],
                                      "additionalProperties": false
                                    }
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "outline_node_ids",
                                  "columns",
                                  "rows"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "type": {
                                    "const": "divider"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "maxItems": 0
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "outline_node_ids"
                                ],
                                "additionalProperties": false
                              },
                              {
                                "type": "object",
                                "properties": {
                                  "key": {
                                    "type": "string",
                                    "minLength": 1
                                  },
                                  "type": {
                                    "const": "component"
                                  },
                                  "outline_node_ids": {
                                    "type": "array",
                                    "minItems": 1,
                                    "items": {
                                      "type": "string",
                                      "minLength": 1
                                    }
                                  },
                                  "component": {
                                    "type": "object",
                                    "properties": {
                                      "kind": {
                                        "const": "component"
                                      },
                                      "id": {
                                        "type": "string",
                                        "minLength": 1
                                      },
                                      "version": {
                                        "type": "integer",
                                        "minimum": 1
                                      }
                                    },
                                    "required": [
                                      "kind",
                                      "id",
                                      "version"
                                    ],
                                    "additionalProperties": false
                                  },
                                  "data": {
                                    "type": "object"
                                  },
                                  "reason": {
                                    "type": "string",
                                    "minLength": 1
                                  }
                                },
                                "required": [
                                  "key",
                                  "type",
                                  "outline_node_ids",
                                  "component",
                                  "data",
                                  "reason"
                                ],
                                "additionalProperties": false
                              }
                            ]
                          }
                        }
                      },
                      "required": [
                        "claim_id",
                        "slot_data",
                        "blocks"
                      ],
                      "additionalProperties": false
                    }
                  },
                  "style": {
                    "oneOf": [
                      {
                        "type": "object",
                        "properties": {
                          "kind": {
                            "const": "style_preset"
                          },
                          "id": {
                            "type": "string",
                            "minLength": 1
                          },
                          "version": {
                            "type": "integer",
                            "minimum": 1
                          }
                        },
                        "required": [
                          "kind",
                          "id",
                          "version"
                        ],
                        "additionalProperties": false
                      },
                      {
                        "type": "null"
                      }
                    ]
                  }
                },
                "required": [
                  "issue_id",
                  "template",
                  "claims"
                ],
                "additionalProperties": false
              }
            }
          },
          "required": [
            "schema_version",
            "plan_id",
            "topic_id",
            "outline_version",
            "base_presentation_version",
            "catalog_version",
            "issues"
          ],
          "additionalProperties": false
        },
        "policy": {
          "type": "object",
          "properties": {
            "preauthorized_overwrites": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "target_path": {
                    "type": "string",
                    "minLength": 1
                  },
                  "reason": {
                    "type": "string",
                    "minLength": 1
                  }
                },
                "required": [
                  "target_path",
                  "reason"
                ],
                "additionalProperties": false
              }
            },
            "conflict_resolutions": {
              "type": "array",
              "items": {
                "oneOf": [
                  {
                    "type": "object",
                    "properties": {
                      "conflict_id": {
                        "type": "string",
                        "minLength": 1
                      },
                      "resolution": {
                        "enum": [
                          "keep_user",
                          "accept_ai"
                        ]
                      }
                    },
                    "required": [
                      "conflict_id",
                      "resolution"
                    ],
                    "additionalProperties": false
                  },
                  {
                    "type": "object",
                    "properties": {
                      "conflict_id": {
                        "type": "string",
                        "minLength": 1
                      },
                      "resolution": {
                        "const": "manual_merge"
                      },
                      "merged_value": {
                        "type": [
                          "null",
                          "boolean",
                          "number",
                          "string",
                          "array",
                          "object"
                        ],
                        "x-json-value": true
                      }
                    },
                    "required": [
                      "conflict_id",
                      "resolution",
                      "merged_value"
                    ],
                    "additionalProperties": false
                  }
                ]
              }
            }
          },
          "required": [
            "preauthorized_overwrites",
            "conflict_resolutions"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "schema_version",
        "topic_id",
        "note",
        "plan",
        "policy"
      ],
      "additionalProperties": false
    }
  },
  {
    "name": "upsert_canvas_asset_draft",
    "description": "新建或修改一份**画布资产草稿**：样式预设（`style_preset`）、布局模板（`template`）或卡片组件（`component`）。\n\n资产的生命周期是四步：**草稿 → 预览 → 用户点头 → 发布**。本工具只做第一步，只写草稿表，画布上一个像素都不会变。\n\n**什么时候用**\n\n- 用户说「换个暖一点的配色」「字再大些」「这版太挤了」，而 inspect_canvas_presentation 返回的 `catalog.style_presets` 里没有合用的现成预设——那就自己造一个。\n- 用户要一种现有组件表达不了的呈现（比如一张对比条形图），`catalog.components` 里没有对得上的，就写一个新组件。\n- 用户看完预览要改：把上次返回的 `draft_id` 原样传回来，在同一份草稿上改，别每改一次就新建一份。**改一次内容，之前拿到的 approval_token 就作废**，代码资产要重新送审。\n\n**两类资产，两种 payload**\n\n- `asset_kind='style_preset'` → `payload = { name, description, tokens }`。样式预设是一组画布 CSS 变量的覆盖值，**不含任何可执行代码**，改的是观感不是结构。键必须落在画布 token 白名单内——照着 `catalog.style_presets` 里现有预设用过的键名写，别自己发明变量名。值只能是颜色 / 字号 / 字体族 / 行高 / 间距 / 圆角 / 阴影这类纯 CSS 值，不能出现 `;`、`{}`、`@` 或 `url(`。\n- `asset_kind='template'` / `'component'` → `payload = { name?, code }`，`code` 是**整段资产源码**。组件是「`<!--@component {...} -->` 说明书头 + 自包含 HTML/CSS/JS」一整个字符串；模板是求值得出 `({ name, slotModel, layout, skin })` 的模板源码。`name` 不传就取源码里声明的那个。\n\n**代码资产的红线**（违反即校验不过，`validation.issues` 里 `kind='security'`）：沙箱**禁网**——不许出现 `import()` / `importScripts`，不许引用任何 `http(s)://` 或 `//` 开头的远程地址。图片、字体一律内联成 `data:` URI，依赖直接写进代码里。\n\n**返回**：`draft_id` / `asset_kind` / `asset_id` / `status` / `content_hash` / `validation`。`status='validated'` = 校验通过，去预览；`status='draft'` = 有问题，看 `validation.issues`（每条含 `kind`：`schema` 结构不全 / `security` 触了沙箱红线 / `runtime` 代码跑不起来）改完用同一个 `draft_id` 再调一次。\n\n`validation.warnings` 不拦人，但要看：出现 `duplicate_asset` 说明这份内容与某个**已发布资产一模一样**——先跟用户确认是不是直接复用那一份，别在资产库里堆两个一样的东西。\n\n**和别的工具怎么衔接**：三类资产同一条路——本工具 → preview（样式预设在画布上临时套用，代码资产做试渲染；两者都随即送进 App 的资产审核面板）→ 用户在面板上裁定 → inspect_canvas_asset_review 拿 approval_token → publish 带上它。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "asset_kind": {
          "type": "string",
          "enum": [
            "style_preset",
            "template",
            "component"
          ],
          "description": "资产种类，必填；决定 payload 的形状（预设是 tokens，代码资产是 code）"
        },
        "draft_id": {
          "type": "string",
          "description": "要修改的草稿 id，可选；原样抄自本工具上一次的返回，不传就是新建一份草稿。换种类必须新建"
        },
        "asset_id": {
          "type": "string",
          "description": "要更新的已有资产 id，可选；抄自 inspect_canvas_presentation 里那条资产的 id，发布时版本号自动 +1。不传 = 造一个全新资产"
        },
        "payload": {
          "type": "object",
          "description": "资产内容：style_preset 传 name/description/tokens；template / component 传 code（可带 name）",
          "properties": {
            "name": {
              "type": "string",
              "description": "资产名；样式预设必填，代码资产不传就取源码里声明的名字"
            },
            "description": {
              "type": "string",
              "description": "样式预设用：一句话说清这个风格的意图与适用场合"
            },
            "tokens": {
              "type": "object",
              "description": "样式预设用：画布变量覆盖表，键是 `--canvas-*` 变量名（必须在白名单内），值是纯 CSS 值；白名单外的键与不安全的值会被列进 validation.issues 且不采纳",
              "additionalProperties": {
                "type": "string"
              }
            },
            "code": {
              "type": "string",
              "description": "代码资产用：整段资产源码。组件 = 说明书头 + 自包含 HTML/CSS/JS；模板 = 求值得出 ({ name, slotModel, layout, skin }) 的源码。禁动态 import、禁任何远程地址"
            }
          }
        }
      },
      "required": [
        "asset_kind",
        "payload"
      ]
    }
  },
  {
    "name": "preview_canvas_asset_draft",
    "description": "让用户看一眼草稿，并把它**提交 App 的资产审核面板**。**三类资产都要过这一关**：预览成功即把草稿置 `'needs_user_review'`，你生成的东西一律由用户过目一遍才作数。预览前会把草稿重新校验一遍——有问题就把 `status` 打回 `'draft'` 并在 `validation.issues` 里列明，此时既不套画布也不送审，改完草稿再来。\n\n**样式预设**：**临时**套到用户正开着的画布上，让他当场看见效果。不落库、可退出——画布上会浮出一条「样式预览：<预设名>」，用户点「退出预览」就恢复原样；再预览一份别的、或者发布一份预设，也会顶掉当前这次预览。用户此刻没开着画布视图不算失败，返回里会说明「打开画布即可见」。画布上那一眼只是他做判断的依据，**不等于批准**：仍要等他在审核面板上点头，publish_canvas_asset 才拿得到 `approval_token`。\n\n**代码资产（template / component）**：先做一次**试渲染冒烟**（组件拼一次沙箱文档，模板按自带样例槽位跑一遍 layout + skin），跑得通才送审。代码要在用户机器上真执行，这一关只能由人裁定：用户在面板里预览、切测试数据、按「批准 / 要求修改 / 放弃」。\n\n别催、别替他决定，用 inspect_canvas_asset_review 查裁定结果，批准了才拿得到 `approval_token`。\n\n**返回**：`draft_id` / `asset_kind` / `status` / `validation`；样式预设另有 `preview_applied`（有没有当场套到正在看的那块画布上）与 `note`，代码资产另有 `message`。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "draft_id": {
          "type": "string",
          "description": "草稿 id，必填；原样抄自 upsert_canvas_asset_draft 的返回"
        }
      },
      "required": [
        "draft_id"
      ]
    }
  },
  {
    "name": "publish_canvas_asset",
    "description": "把一份已经校验、并且用户已经点头的草稿正式发布进资产库。**会真实写入用户的数据**。\n\n**谁来点这个头**\n\n**三类资产（样式预设 / 模板 / 组件）一律必须带 `approval_token`**——用户在 App 资产审核面板上批准这一版时生成的凭证。token 缺失、对不上、或草稿在批准之后又被改过（`content_hash` 变了），一律拒绝且零写入。token 不能自己编，只能从 inspect_canvas_asset_review 拿；用户在对话里说的「行，就它了」也不算凭证，还是要他在面板上按下批准。所以顺序永远是：preview_canvas_asset_draft 送审 → 用户裁定 → inspect_canvas_asset_review 取 token → 本工具。\n\n**版本规则**：同一个资产 id 每发布一次版本号 +1（第一次是 1）。样式预设每个版本单独留一行，永不可变；代码资产是把库里那一行更新成新版本——画布上已经插入的组件方块与模板区域存的是插入那一刻的源码快照，不会因为这次发布而变样。\n\n**发布 ≠ 应用**：发布只是把资产放进库里，画布不会自动用上它。要真的应用，发布后重新调 inspect_canvas_presentation 拿到新的 `catalog_version` 和这条资产的 `{id, version}`，再用 present_outline 显式引用：样式预设走 `plan.canvas_style` / `plan.issues[].style`，组件走内容块的 `component`。**用户模板目前不能由 present_outline 选用**，只能由用户自己在模板库面板插到画布上。\n\n草稿状态不对（没校验过、或还没送审）会直接报错，本次零写入。发布前还会把草稿内容重验一遍，坏内容进不了资产库。\n\n**返回**：`id` / `version` / `name` / `asset_kind` / `status` / `note`。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "draft_id": {
          "type": "string",
          "description": "草稿 id，必填；原样抄自 upsert_canvas_asset_draft 的返回"
        },
        "approval_token": {
          "type": "string",
          "description": "审批凭证；三类资产一律必填。原样抄自 inspect_canvas_asset_review 里用户批准这份草稿后给出的 token，不能自己构造"
        }
      },
      "required": [
        "draft_id"
      ]
    }
  },
  {
    "name": "inspect_canvas_asset_review",
    "description": "查一份资产草稿的**审核结果**：用户批了没有、有没有留下修改意见、批准的话凭证是什么。样式预设、模板、组件都走这里。只读，不写任何数据。\n\n**什么时候用**：preview_canvas_asset_draft 把草稿送进 App 的资产审核面板之后。你生成的资产要落到用户自己的数据与机器上，这一关只能由人裁定——他在面板里看样式预设的效果、或预览组件 / 模板并切测试数据（少量 / 典型 / 超量），再按「批准发布 / 要求修改 / 放弃」。\n\n**别把它当轮询用**：用户不会秒回。送审之后就去做别的事，或者干脆告诉他「造好了，面板里看一眼」，隔一会儿再查一次。反复空转地查只是浪费他的时间。\n\n**四种结局，看 `status` 与 `has_approval_token`**\n\n- `has_approval_token=true`：用户批准了这一版，返回里的 `approval_token` 原样带进 publish_canvas_asset 就能发布。凭证**一次性**：发布成功、或你再改一次草稿内容，它立刻作废。\n- `status='needs_user_review'` 且没有 token：还在等他裁定。\n- `status='draft'` 且 `review_decision='request_changes'`：他要求修改，`review_note` 是他的原话。照着改，用同一个 `draft_id` 重新 upsert，再 preview 送审一次。\n- `status='rejected'`：他放弃了这份草稿，终态。别把同一份内容再送一次，除非他改口。\n\n**返回**：`draft_id` / `asset_kind` / `asset_id` / `status` / `content_hash` / `has_approval_token`，批准后另有 `approval_token`，裁定过另有 `review_decision` 与 `review_note`，外加 `validation`（送审时那次校验的结果）与一句 `note`（说清此刻该轮到谁动）。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "draft_id": {
          "type": "string",
          "description": "草稿 id，必填；原样抄自 upsert_canvas_asset_draft 的返回"
        }
      },
      "required": [
        "draft_id"
      ]
    }
  }
];
