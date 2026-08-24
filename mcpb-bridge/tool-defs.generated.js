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
  }
];
