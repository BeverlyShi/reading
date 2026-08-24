/* eslint-disable */
// 本文件由 scripts/gen-mcp-defs.mjs 从 packages/core/src/tools/defs.ts 生成，**请勿手改**。
// 改描述改源文件，然后 `pnpm gen:mcp-defs`。

/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */
export const TOOLS = [
  {
    "name": "browse_library",
    "description": "回答「用户库里有什么」：主题、书、以及每本书能不能被检索。纯查表，不读正文、不做语义检索。\n\n**什么时候用**\n\n- 用户提到「我书架上的」「我读过的那本」「我那个主题」时，先用这件工具把主题和书确认下来，不要凭书名猜。\n- 需要 book_id / topic_id 当别的工具的参数时，id 一律从这里拿，原样抄回去，不要改写、不要编。\n- 想知道某本书现在能不能搜（索引建好没有）时。\n\n**什么时候不要用**：这件工具按书名 / 作者找**书**，不搜书的内容。想在正文里找答案、找某个说法出自哪儿，用 search_library。\n\n**参数**（都可选，可组合）\n\n- `topic_id`：只列这个主题下的书。id 来自本工具的主题总览。\n- `query`：按书名 / 作者过滤，如「余华」「活着」。\n- `limit`：返回条数上限，默认 20，最多 50。\n\n一个参数都不传 = 主题总览：每个主题的 id、名称、摘要、这个主题下有几本书、主题是 AI 自动聚出来的（`source: ai`）还是用户自己建的（`source: user`），外加最近导入的几本书。第一次问「库里有什么」就这么调。\n\n**返回**\n\n主题总览：`topics`（每项含 `topic_id` / `name` / `summary` / `books` / `source`）、`uncategorized_books`（还没归类的书数）、`recent_books`（最近导入的几本）、`total_books`。\n\n列书：`books`，每本含 `book_id`、`title`、`author`、`type`、`topic`（主题名，未归类为 null）、`imported_at`、`index_status`。\n\n`index_status` 只有三种取值，照字面意思理解，别自己发挥：\n\n- `可搜` —— 索引已建好，search_library 能检索到这本书的内容。\n- `索引构建中` —— 还在建（刚导入的书要等一会儿）。这本书现在搜不到内容，不代表书里没有。\n- `索引失败` —— 建索引出错了，这本书暂时搜不到；如实告诉用户，让他在 app 里重建索引。\n\n**和别的工具怎么衔接**\n\nbrowse_library 拿到 `topic_id` / `book_id` → search_library 在这个范围里检索正文 → 拿命中的 `chunk_id` 去 read_source_context 读上下文。想看用户自己在某本书上写的卡片，用 read_excerpts。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "只列这个主题下的书，可选；原样抄自本工具的主题总览"
        },
        "query": {
          "type": "string",
          "description": "书名 / 作者关键词，可选；只过滤书目，不搜正文"
        },
        "limit": {
          "type": "number",
          "description": "返回条数，默认 20，最多 50"
        }
      }
    }
  },
  {
    "name": "search_library",
    "description": "在用户书库的**正文**里做语义检索，返回最相关的原文段落（含书名、章节、能不能当出处引用）。\n\n**什么时候用**\n\n- 回答「书里怎么说的」「这个观点出自哪儿」这类问题的主力工具：**先检索拿到原文再回答，不要凭印象转述**。\n- 用户问某个主题下的书都怎么讲某件事时，传 `topic_id` 一次搜完整个主题，不用逐本搜。\n\n**什么时候不要用**：想确认是哪本书、哪个主题，或者想知道库里有什么，用 browse_library——那件工具按书名 / 作者找书，这件工具只管正文内容。\n\n**参数**\n\n- `query`（必填）：检索问题或关键词。**用完整的一句话效果最好**，比如「作者怎么解释苦难与活着的关系」，比只给「苦难」准得多。\n- `topic_id`（可选）：把检索范围限定在这个主题下的所有书。id 原样抄自 browse_library。\n- `book_ids`（可选）：把检索范围限定在这几本书。id 原样抄自 browse_library。与 `topic_id` 同时传时取**并集**（主题下的书 + 额外点名的书）。\n- 两个范围参数都不传 = 全库检索。\n- `limit`（可选）：返回段落数，默认 10，最多 20。\n\n**返回**\n\n`passages` 数组，每条含：\n\n- `rank` —— 相关性名次。\n- `chunk_id` —— 这段原文在库里的 id。**要读这段的上下文就把它原样交给 read_source_context**，别自己拼、别猜。\n- `book_id` / `book_title` / `chapter` —— 这段出自哪本书的哪一章。\n- `text` —— 段落原文（过长会截断）。引用时照抄原文，不要改写成自己的话再说成是书里写的。\n- `quotable` —— 为 false 时这段定位不到原文位置，可以用来判断，但不要当作出处引用给用户。\n\n范围里有书的索引还没建好时，返回结果**开头**会有一段 `warning`，列出是哪几本书、什么状态。看到它就要照实转告用户「这几本这次没搜」，不要把结果当成全库的结论。范围内所有书都没就绪时，本次不会执行检索，工具直接报出这段警告——那不是「书里没有」。\n\n**和别的工具怎么衔接**\n\nbrowse_library 确认主题 / 书 → search_library 检索正文 → 命中不够完整、需要前因后果时，拿 `chunk_id` 调 read_source_context 往前后读。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "description": "检索问题或关键词，用完整的一句话效果最好"
        },
        "topic_id": {
          "type": "string",
          "description": "把范围限定在这个主题下的所有书，可选；原样抄自 browse_library"
        },
        "book_ids": {
          "type": "array",
          "description": "限定检索范围的书 id，可选；原样抄自 browse_library，与 topic_id 同传时取并集",
          "items": {
            "type": "string"
          }
        },
        "limit": {
          "type": "number",
          "description": "返回段落数，默认 10，最多 20"
        }
      },
      "required": [
        "query"
      ]
    }
  },
  {
    "name": "read_source_context",
    "description": "读某段命中原文的来龙去脉：把 search_library 命中的那一段，连同它在同一章里前后相邻的段落一起按原文顺序取回来。纯查表，不做检索。\n\n**什么时候用**\n\n- 检索命中的段落只说了半句、代词没有主语、结论没有前提——需要上下文才能准确回答时。\n- 用户追问「上下文是什么」「作者在这之前说了什么」「这一章还讲了什么」时。\n- 要长篇引用之前：先把上下文读全，避免断章取义。\n\n**什么时候不要用**：还没检索、手里没有 `chunk_id` 时。这件工具不做检索，先用 search_library 拿到命中段落。\n\n**参数**\n\n- `chunk_id`（必填）：**原样**抄自 search_library 返回的某条命中的 `chunk_id`。不要用 book_id、不要自己编。\n- `before`（可选）：向前多取几块，默认 2，最多 20。\n- `after`（可选）：向后多取几块，默认 2，最多 20。\n- `whole_chapter`（可选，true / false）：取整章。整章很长时会截断，用户明确要整章、或前后几块仍看不清脉络时才传。\n\n**返回**\n\n- `book_title` / `chapter` —— 这段出自哪本书的哪一章。\n- `position` —— 一句中文定位说明：本章共几块、本次返回的是第几到第几块、命中块是第几块。据此判断还能往哪个方向读。\n- `text` —— 按原文顺序拼好的正文。命中的那一块用 `>>>` 与 `<<<` 单独标出，那是 search_library 命中的位置，其余是上下文。\n- 正文过长会截断，此时带 `truncated: true` 和说明。要接着读就调整 `before` / `after` 再调一次。\n\n命中块正好在章首或章尾时，那个方向自然少取几块，不是错误，也不必重试。`chunk_id` 在库里查不到时会明确报错——那多半是 id 抄错或过期了，回到 search_library 重新检索一次拿新的 id。\n\n**和别的工具怎么衔接**\n\nbrowse_library 确认书 / 主题 → search_library 检索拿到 `chunk_id` → read_source_context 读上下文。上下文读全之后再回答用户，引用照抄原文。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "chunk_id": {
          "type": "string",
          "description": "命中段落的 id，原样抄自 search_library 的 chunk_id"
        },
        "before": {
          "type": "number",
          "description": "向前多取几块，默认 2，最多 20"
        },
        "after": {
          "type": "number",
          "description": "向后多取几块，默认 2，最多 20"
        },
        "whole_chapter": {
          "type": "boolean",
          "description": "取整章，可选；整章过长会截断"
        }
      },
      "required": [
        "chunk_id"
      ]
    }
  },
  {
    "name": "read_excerpts",
    "description": "读某一本书的写作卡片：用户在这本书的画布上写下的卡片（标题 + 正文）。这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——想知道用户从这本书里写下了什么时用它。book_id 原样抄自 browse_library。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "book_id": {
          "type": "string",
          "description": "书的 id，原样抄自 browse_library"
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
    "description": "读一个主题现在的大纲：议题 / 观点 / 材料三层结构、每个节点的 id 与属性、观点之间的链接、最新版本信息。纯查表，不做检索，也不改任何东西。\n\n**大纲是什么**\n\n一个主题至多一份大纲，它是这个主题「已经想明白的东西」的唯一事实来源；画布上的分区与卡片只是它的投影，由 app 自动渲染，不需要你摆位置。三层定死，宁浅勿深：\n\n- 一级 **议题**（issue）：短语，圈定讨论范围，本身不主张任何事（如「衰退的成因」）。\n- 二级 **观点**（claim）：完整陈述句，可被证实或推翻（如「本轮衰退主因在需求侧」）。可带**内容体** `body`（长篇展开的正文）与**确信度**。\n- 三级 **材料**（material）：证据（原文引文、数据、整理出来的对比），必须带出处。\n\n层级由父节点决定，没有「层级」这个字段：挂根下就是议题，挂议题下就是观点，挂观点下就是材料，材料下面不能再挂东西。\n\n**什么时候用**\n\n- **每次修订之前必读**：不看现状就改，你会重复已有的议题、把该挪的节点又建一遍，或者引用一个不存在的 id。\n- 用户问「这个主题我们整理到哪儿了」「都有哪些观点」「哪些还存疑」「这个说法的依据是什么」。\n- 想知道某个观点底下挂着哪些材料、哪两个观点被标了冲突。\n\n**什么时候不要用**：想在书的正文里找答案时——那是 search_library 的活；大纲只装已经整理进来的东西。\n\n**参数**\n\n- `topic_id`（必填）：**原样**抄自 browse_library 的主题总览。不是 book_id，也不能自己拼。\n\n**返回**\n\n- `topic` / `topic_id` —— 这份大纲属于哪个主题。\n- `version` —— 最新版本：`seq`（版本号）、`note`（那一版的人话说明）、`author`（`agent` = 你改的 / `user` = 用户改的 / `rollback` = 一次回滚）。\n- `counts` —— 议题 / 观点 / 材料 / 链接各有多少，一眼看出这份大纲的规模。\n- `outline` —— 嵌套的三层结构。**每个节点都带 `node_id`**：修订时引用节点靠的就是它，原样抄给 revise_outline，不要自己编。\n  - 议题：`node_id` / `text` / `attrs`（投影属性，其中 `attrs.template` 是这个议题在画布上用哪个模板）/ `claims`。\n  - 观点：`node_id` / `text` / `confidence` / `body`（内容体，没写就没有这个字段）/ `attrs` / `materials`。\n  - 材料：`node_id` / `text`（引文快照）/ `source_label`（人话出处）/ `source_chunk_id`（有它说明这条材料锚在库内原文上，用户点得回原文；没有则是自由文本出处）。\n- `confidence` 三态，照字面理解：`confirmed` 已证实 / `doubtful` 存疑 / `pending` 待查（新建的观点默认待查）。\n- `links` —— 观点之间的链接，每条带两端的 `a_node_id` / `b_node_id`（附上两端文本便于阅读）、`kind`（`conflict` 冲突 / `contrast` 对比）与 `note`。\n\n主题还没有大纲时，`outline` 是空数组并附一句说明——那不是错误，用 revise_outline 从零建起来即可（第一条 op 就是往根下加议题）。\n\n**和别的工具怎么衔接**\n\nbrowse_library 拿到 `topic_id` → read_outline 看现状 → search_library / read_source_context 找证据（材料的库内锚就是 search_library 命中里的 `chunk_id`）→ revise_outline 提交这一轮修订。改大纲**只有** revise_outline 一个入口，本工具只读。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "主题 id，原样抄自 browse_library 的主题总览"
        }
      },
      "required": [
        "topic_id"
      ]
    }
  },
  {
    "name": "revise_outline",
    "description": "修订一个主题的大纲：提交一串原语 + 一句人话说明 = 一个版本。**会真实写入用户的数据**，且直接生效（不做逐条预览确认，安全感来自版本历史与整版回滚）。写完 app 会把大纲重新投影到画布，渲染不是一件工具，不用再调别的东西。\n\n**动手之前（三条纪律）**\n\n1. **先 read_outline 看现状。** 节点 id 全在那儿；凭空编 id 一定失败，不看现状就改一定会重复建东西。\n2. **增量修订，不要推倒重来。** 能挪（`move`）、能改（`update`）、能合并（`merge`）就不要删了重建。`remove` 会连整棵子树一起带走，别拿它当「重写」的第一步。\n3. **议题必须互斥。** 新东西优先挂进已有议题；发现两个议题讲的是一回事，用 `merge` 合并；一个议题里明显装了两件事，用 `split` 拆开。议题重叠不靠画布补救，就靠你在这里维护。\n\n**材料分流：讨论产出往哪儿放**\n\n大纲总结的是人机讨论的成果，所以先分清这一句话是什么，再决定它落在哪一层：\n\n| 讨论里产出的东西 | 放哪儿 |\n|---|---|\n| 结论、判断（本身是完整陈述句，能被支持或推翻） | 二级 · **观点**：`add` 到某个议题下 |\n| 对某个观点的仔细展开、长篇论述 | 那个观点的**内容体** `body`：`update` 它，**不要**新建节点 |\n| 证据性产出（引文、数据、对比计算、整理出的时间线） | 三级 · **材料**：`add` 到观点下，出处用自由文本 `label`（如「2026-08-24 与 AI 讨论中的整理」） |\n\n材料层的准入标准不是「是不是引文」，而是「**是不是支撑这个观点的、可溯源的证据**」。把聊天记录往材料层堆，证据层就废了。\n\n**参数**\n\n- `topic_id`（必填）：原样抄自 browse_library 或 read_outline。\n- `note`（必填）：一句人话说明这一版干了什么，例如「新增议题『政策工具』，挪入 3 个观点，2 条与现有观点冲突已标存疑」。它会进版本历史，用户回滚时靠它认版本——别写「更新大纲」这种废话。\n- `ops`（必填）：原语数组，**整批原子**——有一条不合法，整批都不生效，返回的中文报错会说清是第几条、错在哪。改正后把整批重发一次。\n\n**八个原语**\n\n- `add` —— `{op:'add', parent_id, text, after_id?, body?, attrs?, source?, temp_id?}`。加节点。`parent_id: null` = 加议题，挂议题下 = 观点，挂观点下 = 材料；**层级由 parent_id 推出，没有 kind 字段**。`after_id` 指定插在同层某个节点后面，缺省排末尾。材料必须带 `source`。新建观点的确信度一律是「待查」，要改用 `update`。`temp_id` 给这个还没落库的新节点起个临时名字，同一批后面的 op 就能拿它当 `parent_id` / `node_id`——一次调用里建起整棵子树靠的就是它。\n- `remove` —— `{op:'remove', node_id}`。删节点，**连同整棵子树**和它身上的链接。没有二次确认。\n- `update` —— `{op:'update', node_id, text?, body?, confidence?, attrs?}`。只改内容不动位置。`body` 与 `confidence` 只有观点能用；`attrs` 与原有的**浅合并**（只传要改的那个键）。**材料的出处锚不可改**：传 `source` / `source_label` 会直接报错，锚错了只能删掉重加（防「引文还在、出处漂移」）。\n- `move` —— `{op:'move', node_id, new_parent_id?, after_id?}`。同层调顺序，或同层换父（观点换议题、材料换观点）。**不能跨层变身**：把观点挪到根下（它会变成议题）直接报错。「观点升格为议题」是 `add` + `move` + `remove` 的组合拳。\n- `merge` —— `{op:'merge', into_node_id, from_node_id, new_text?}`。把 from 并进 into：子节点与链接归拢去重，from 消失，文本可顺手重写。只能合并**同层**的议题或观点，**材料不能合并**（两段引文合不成一段，多余的直接删）。\n- `split` —— `{op:'split', node_id, into:[{text, child_ids:[…]},{text, child_ids:[…]}]}`。拆成恰好两份，原有子节点由你分配，**不重不漏**。只能拆议题或观点；节点身上还挂着链接时要先 `unlink`（拆完该连哪一半得你说了算）。\n- `link` —— `{op:'link', a, b, kind:'conflict'|'contrast', note?}`。只能连**观点↔观点**，不能自链，同一对观点同类型只能有一条。标出冲突时顺手把两边的 `confidence` 都 `update` 成 `doubtful`。\n- `unlink` —— `{op:'unlink', a, b, kind}`。断掉一条链接。\n\n**材料的出处（两种形态，二选一）**\n\n- `source: {chunk_id: '…'}` —— 库内锚。`chunk_id` **原样抄自 search_library 的命中**（或 read_source_context 返回的那个）。出处文字（《书名》· 章节）由 app 自动生成，用户在大纲上点它能跳回原文高亮。id 抄错查不到会报错。\n- `source: {label: '…'}` —— 自由文本出处：网页链接、别处看到的话、你在这次讨论里整理出来的分析。只记录、不跳转。库外证据用它，不要为了凑一个 chunk_id 把它塞进正文。\n\n出处一旦落定就不可修改，见上面 `update` 那条。\n\n**确信度与链接**\n\n- 确信度只在观点上：`pending` 待查（默认）/ `doubtful` 存疑 / `confirmed` 已证实。找到扎实材料就升级它，遇到反证就降级它——大纲因此是一块研究进度板，而不是一堆静态笔记。\n- 链接只有 `conflict`（冲突 / 反驳）和 `contrast`（对比 / 相关）两种，且只在观点之间。**没有「支持」链接**：材料挂在观点下面本身就是支持。\n- 两个议题看着对立，是建模信号而不是链接需求：把它们重组成同一个议题下的两个对立观点（`merge` + `move`），别去连议题。\n\n**画布投影：选模板也走这件工具**\n\n一级议题 = 画布上的一个分区，观点 = 分区里的一张卡片，材料 = 卡片里的引文。用哪个模板由该议题的投影属性 `attrs.template` 决定：`{op:'update', node_id:'on_…', attrs:{template:'timeline'}}`。三个模板：\n\n- `grid` —— 网格，**缺省与兜底**。不消费任何属性，观点按顺序铺格子。看不出这组观点有什么共同维度时就用它，别硬凑。\n- `timeline` —— 时间轴。消费**观点**的 `attrs.time`：同一个时间的观点排成一条竖泳道，泳道按时间从左到右（两边都是数字就按数字比，否则按字符串比），**没写 time 的观点排在最右一道「未定时」**。这组观点讲的是「先后 / 演变」时用它，`time` 写成可比较的形式（`'1776'`、`'2019-03'`、`'第三阶段'`），同一批里保持同一种写法。\n- `quadrant` —— 四象限。消费**观点**的 `attrs.x_value` 与 `attrs.y_value`（两个数，随便什么量纲，投影时按这一批的最小 / 最大归一化摆位；纵轴朝上），以及**议题**的 `attrs.axis_x` / `attrs.axis_y` 两个轴名。**两个值缺一个就当没给，那条观点摆正中央**。这组观点能按两个维度铺开时才用它，轴名要写清楚（`{op:'update', node_id:'议题', attrs:{template:'quadrant', axis_x:'成本', axis_y:'效果'}}`）。\n\n模板要额外属性时，同样用 `update` 把属性补到对应节点的 `attrs` 上——**缺属性就补属性，不要为了省事换模板**；反过来，属性凑不齐、也没法诚实地估出来，就老实退回 `grid`，别编一个时间或坐标。属性与模板可以在同一批 ops 里一起给。\n\n分区的位置、卡片在槽里的偏移都是**用户的**：投影只补内容、不重排已经存在的分区，所以你反复修订同一份大纲不会把用户摆好的画布推倒重来。\n\n**返回**\n\n`version`（这次记下的版本号）、`applied_ops`（应用了几条）、`note`、`counts`（修订后议题 / 观点 / 材料 / 链接各有多少）和一句确认。失败时返回中文原因，此时一条都没落库。\n\n**和别的工具怎么衔接**\n\nread_outline 看现状 → search_library / read_source_context 找证据并拿到 `chunk_id` → revise_outline 提交这一轮修订。修订完想确认落成了什么样，再 read_outline 一次。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "要修订的主题 id，原样抄自 browse_library / read_outline"
        },
        "note": {
          "type": "string",
          "description": "这一版干了什么的一句人话说明，必填；进版本历史，用户回滚时靠它认版本"
        },
        "ops": {
          "type": "array",
          "description": "这一批原语，整批原子：有一条不合法整批都不生效",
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
                    "description": "议题短语 / 观点陈述句 / 材料引文"
                  },
                  "body": {
                    "type": "string",
                    "description": "内容体正文，仅观点可带"
                  },
                  "attrs": {
                    "type": "object",
                    "description": "投影属性（议题的 template 在这里）"
                  },
                  "source": {
                    "type": "object",
                    "description": "材料的出处，必填且二选一：{chunk_id} 库内锚 / {label} 自由出处",
                    "properties": {
                      "chunk_id": {
                        "type": "string",
                        "description": "原样抄自 search_library 的命中"
                      },
                      "label": {
                        "type": "string",
                        "description": "自由文本出处，如「2026-08-24 与 AI 讨论中的整理」"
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
                "description": "改内容不动位置；材料的出处锚不可改（传 source 会报错）",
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
                  "body": {
                    "description": "内容体正文，仅观点；传 null 清空"
                  },
                  "confidence": {
                    "type": "string",
                    "enum": [
                      "confirmed",
                      "doubtful",
                      "pending"
                    ],
                    "description": "确信度，仅观点"
                  },
                  "attrs": {
                    "type": "object",
                    "description": "投影属性，与原有的浅合并"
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
  }
];
