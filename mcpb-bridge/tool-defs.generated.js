/* eslint-disable */
// 本文件由 scripts/gen-mcp-defs.mjs 从 packages/core/src/tools/defs.ts 生成，**请勿手改**。
// 改描述改源文件，然后 `pnpm gen:mcp-defs`。

/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */
export const TOOLS = [
  {
    "name": "browse_library",
    "description": "逛用户的内容库：从主题钻到书，再钻到书的原文。**一件工具三档**，靠传哪个参数区分。\n\n**什么时候用**\n\n1. 用户问「库里有哪些主题 / 有哪些书」时。\n2. 要回答某本书里写了什么时——本工具直接给原文，读完再答，不要凭印象转述。\n3. 需要拿 `topic_id` / `book_id` 当参数时，先从这里取 id，别自己编。\n\n**三档怎么调**\n\n- **第 1 档 · 不传参** = 主题总览。返回 `topics`（每项 `topic_id` / `name` / `books` 书数）、`uncategorized`（未归类的书数，它的 `topic_id` 就是字面值 `uncategorized`）、`total_books`（全库书数）。第一次问「库里有什么」就这么调。\n- **第 2 档 · 只传 `topic_id`** = 列这个主题下的书。每本含 `book_id`、`title`、`author`、`type`、`source_url`、`imported_at`、`status`。传 `topic_id: \"uncategorized\"` 列还没归类的书。\n- **第 3 档 · 传 `book_id`** = 读这本书的原文。返回 `text`（正文片段）、`total_chars`（全文字符数）、`offset`（本次片段的起点）、`returned_chars`、`has_more`。`has_more` 为 true 说明还没读完，把返回里的 `next_offset` 原样填进 `offset` 再调一次接着读；为 false 就是读完了，别再翻。\n\n`book_id` 与 `topic_id` 同时传时**以 `book_id` 为准**（直接读原文），不要指望它们组合出别的语义。\n\n**返回里的 `status`**\n\n- `正常` —— 内容已就绪，可以读。\n- `转写中` —— 视频 / 播客还在转写，现在读不到正文。如实告诉用户「还在转写，等一会儿再查」，不要编内容。\n- 第 3 档遇到没有纯文本正文的书（多为 EPUB 这类要在 app 内阅读的格式）会返回 `status: \"无可读原文\"` 并说明，照实转告即可。\n\n`book_id` 在库里查不到时会报错——那多半是 id 抄错了，回到第 1 / 2 档重新取一次 id。\n\n**什么时候不要用**：库里没有的内容不要在这里找，先跟用户确认再用 import_article 导进来。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "topic_id": {
          "type": "string",
          "description": "第 2 档：列这个主题下的书，可选；id 原样抄自第 1 档的主题总览，特殊值 \"uncategorized\" 列还没归类的书"
        },
        "book_id": {
          "type": "string",
          "description": "第 3 档：读这本书的原文，可选；id 原样抄自第 2 档的书单。与 topic_id 同时传时以本参数为准"
        },
        "offset": {
          "type": "number",
          "description": "第 3 档的字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset"
        },
        "max_chars": {
          "type": "number",
          "description": "第 3 档单次返回的字符数上限，可选；默认 20000，最多 50000"
        }
      }
    }
  },
  {
    "name": "import_article",
    "description": "把一个链接交给本地的 Reading app 抓取、解析并存进用户书库，**会真实写入数据**。定位很窄：**你自己 fetch 不到的链接**（反爬、要登录态的站点）和**需要转写的视频 / 播客**，交给 app 去导。你能直接 fetch 到的网页不需要调它——直接读就好，除非用户明确说要收藏进书库。导入哪一条链接要先跟用户确认，不要把对话里顺带提到的链接都导进去。整个过程可能要几分钟。返回的 status：imported = 导入完成（用 browse_library 传 book_id 读原文）；transcribing / background = 还在转写或后台导入，先记下 book_id，过一会儿再用 browse_library 查；exists = 这个链接已经在书库里了，返回的就是已有那本的 book_id，没有重复导入；failed = 没导成，看 reason 里写的下一步动作，不要拿同一个地址反复重试。本工具要求 Reading app 正在运行；app 没开时会明确告诉你，让用户打开 app 再重试。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "description": "完整网页地址，必须以 http:// 或 https:// 开头"
        }
      },
      "required": [
        "url"
      ]
    }
  }
];
