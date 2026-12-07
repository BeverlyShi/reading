/* eslint-disable */
// 本文件由 scripts/gen-mcp-defs.mjs 从 packages/core/src/tools/defs.ts 生成，**请勿手改**。
// 改描述改源文件，然后 `pnpm gen:mcp-defs`。

/** 对外工具清单（name / description / inputSchema），与 core 的 defs.ts 逐字一致。 */
export const TOOLS = [
  {
    "name": "check_feeds",
    "description": "日常看订阅：看更新、读文章和速递、标已看或删除文章。关注、取关、分类设置用 `manage_feeds`。\n\n- `list` 看更新：筛选可以叠加，什么都不传是未看更新的概况。\n- `read` 读一篇（`item`，默认标已看）或一份速递（`digest`）。\n- `mark` 标已看或删除：必传 `status`；范围用 `items`、`feeds`、`categories`、`all`，可以并用，不用先列清单。\n\n示例：`{\"action\":\"mark\",\"status\":\"seen\",\"categories\":[\"AI科技\",\"投资\"]}`\n\n总结文章先逐篇 `read`，不凭清单里的摘要猜；默认答标题加一段总结，用户要原文再给。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "read",
            "mark"
          ]
        },
        "categories": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "list / mark：订阅分类名（用户给源分的组，不是研究主题），模糊匹配；没分组的源叫「未分类」"
        },
        "feeds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "list / mark：订阅源名，模糊匹配"
        },
        "period": {
          "type": "string",
          "description": "list：条目到达本机的时间，today / yesterday / week / 7d，或 YYYY-MM-DD..YYYY-MM-DD（可精确到 HH:mm）"
        },
        "status": {
          "type": "string",
          "enum": [
            "unseen",
            "seen",
            "saved",
            "all",
            "deleted"
          ],
          "description": "list 默认 unseen，带 period / query 时默认 all；mark 必传：seen 标已看，deleted 删除"
        },
        "items": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "mark：条目短 ID"
        },
        "all": {
          "type": "boolean",
          "description": "mark：订阅里全部文章"
        },
        "confirm": {
          "type": "boolean",
          "description": "mark：all + deleted 时，用户确认后才传 true"
        },
        "query": {
          "type": "string",
          "description": "list：搜标题和摘要，空格分开的词都要命中；查某篇在不在也用它"
        },
        "item": {
          "type": "string",
          "description": "read：条目短 ID"
        },
        "digest": {
          "type": "string",
          "description": "read：速递日期 YYYY-MM-DD 或 latest"
        },
        "mark_seen": {
          "type": "boolean",
          "default": true,
          "description": "read：读完标已看"
        },
        "offset": {
          "type": "number",
          "minimum": 0,
          "description": "翻页：填上次返回的 next_offset"
        },
        "max_chars": {
          "type": "number",
          "minimum": 1,
          "maximum": 20000,
          "description": "read：最多返回几个字"
        },
        "format": {
          "type": "string",
          "enum": [
            "concise",
            "detailed"
          ],
          "default": "concise",
          "description": "list：detailed 带原文链接"
        },
        "include_old": {
          "type": "boolean",
          "default": false,
          "description": "list + period：也列新关注源补拉的旧文章"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "看订阅",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": true
    }
  },
  {
    "name": "manage_feeds",
    "description": "整理订阅源：找源、关注、取消关注、改源的设置、管分类。除了 `list` 都会真实写入用户的数据。看更新、读文章、标已看和删除用 `check_feeds`。\n\n- `list` 看内置目录和用户自己加的源，已关注的带设置；用户已有的分类在返回的 `your_categories` 里。\n- `follow` 关注，`targets` 一次传完。\n- `unfollow` 取消关注：点名传 `feeds`，按范围传 `categories` 或 `all: true`。会连带删掉这些源的文章，已收进主题的资料不动。\n- `update` 改源的设置，要改哪些源用 `feeds`、`categories` 或 `all` 指定。\n- `category` 管分类本身：`category` 填分类名，带 `new_name` 改名，带 `delete_category: true` 删除，都不带就新建；一次删几个用 `categories`。\n\n示例：`{\"action\":\"update\",\"categories\":[\"投资\"],\"interval\":\"1d\"}`\n\n订阅的「分类」是用户给源分的组，不是研究主题；目录里的分组也不是用户的分类。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "follow",
            "unfollow",
            "update",
            "category"
          ]
        },
        "query": {
          "type": "string",
          "description": "list：搜源名、简介、地址和目录分组；几个说法空格分开，命中任一个就算"
        },
        "followed": {
          "type": "boolean",
          "description": "list：true 只看已关注，false 只看没关注"
        },
        "category": {
          "type": "string",
          "description": "订阅分类名，模糊匹配。list：只看这个分类；follow / update：放进这个分类（update 填「未分类」= 移出），用户没说就不传；category：要新建、改名或删除的分类"
        },
        "categories": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "unfollow / update：这些分类里的全部源；category：一次删几个分类"
        },
        "all": {
          "type": "boolean",
          "description": "unfollow / update：全部已关注的源"
        },
        "targets": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "follow 必传：目录里的源名、网站链接、RSS 直链或 rsshub:// 路由"
        },
        "new_category": {
          "type": "boolean",
          "description": "follow：category 不存在时，用户明确要新建才传 true"
        },
        "confirm": {
          "type": "boolean",
          "description": "unfollow：按范围取消、取消用户自己导入的源时，第一次调用不会删，只返回提醒和影响面；用户确认后带 true 再调"
        },
        "feeds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "update / unfollow：源名，模糊匹配"
        },
        "paused": {
          "type": "boolean",
          "description": "update：true 暂停拉取，false 恢复"
        },
        "interval": {
          "type": "string",
          "enum": [
            "15m",
            "1h",
            "6h",
            "1d"
          ],
          "description": "update：拉取频率"
        },
        "title": {
          "type": "string",
          "description": "update：源的新显示名称，一次只能改一个源"
        },
        "new_name": {
          "type": "string",
          "description": "category：分类的新名字"
        },
        "delete_category": {
          "type": "boolean",
          "description": "category：删掉分类，只删分组，里面的源变成未分类"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "管理订阅源",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "browse_topics",
    "description": "本工具主要查看主题里的内容：主题、文件夹和文件。`list` 看一个位置「里面有什么」，`read` 看「一个文件是什么样」，`search` 用来找东西，`map` 看关系。只看不改。创建编辑页面由 `edit_page` 负责；管理主题（创建、修改和删除）由 `manage_topics` 负责；订阅内容查询由 `check_feeds` 负责；用户此刻在app里面的状态，由get_app_context这个工具负责。\n\n1. 主题是 wiki 根目录下的一个文件夹，里面可以有子文件夹。文件分三类：资料、页面和摘录。\n   1. 资料是从外部导入的文件，格式有网页、PDF、EPUB、音视频、图片和文件（「文件」指 app 解析不了的格式，例如 Office 文件和压缩包）。一个资料只存放在一个主题里；别的主题文件夹里可以放它的替身（指向它，不是副本）。还没放进主题的资料在「待整理」里（它不是主题，是一个等用户整理的位置），每份资料最终都该放进一个主题。\n   2. 页面是用户或助手写的 Markdown 文件；摘录是用户在阅读器里从资料中选出的一段，只能读。\n   3. 每个文件和文件夹都有路径，从主题开始写，例如 `大模型评测/论文/Attention.pdf`。返回里给的路径原样填回 `path` 就能定位。\n   4. `kind` 的取值包括四个，分别是主题、资料、页面和摘录。`type` 的取值是资料、页面、摘录，或一种资料格式（网页、PDF、EPUB、音视频、图片、文件）。\n2. `action` 必传，只能四选一。\n   1. `list` 用来看一个位置「里面有什么」，只列清单。传什么决定列什么：\n      1. 什么都不传，列出所有的主题清单，按研究状态（研究中、待研究、阶段完成）分组，每个主题给出简介、资料数、页面数和最近更新时间。传 `status` 则只列这一个状态的主题。主题超过 30 个时只给分组概况（`mode: \"summary\"`，每组只有主题名），要看某一组的详情传 `status`，要看某个主题传 `path` 或 `topic`。\n      2. `path=主题或文件夹的路径`，逐行列出这个位置里的文件夹和文件，文件夹排前面。每行给名字 `name`、路径 `path`、类型 `type`（文件夹、资料、页面或摘录）、资料的格式 `format`、大小 `size`（文件夹给里面有几项）和更新日期 `updated`；资料给短 ID `book_id`；替身另给 `alias_of`（资料存放在哪个主题）。`path=\"待整理\"` 列出还没放进主题的资料。传 `type` 只列这一类或这一种格式；传 `recursive: true` 连子文件夹里的也平铺列出。摘录默认不列，传 `type=\"摘录\"` 才列。一页 100 行，没列完会给 `next_offset`，原样填进 `offset` 接着看。\n      3. `topic=X`，则给出这个主题的详细介绍，包括研究状态、简介、更新时间，以及包括的资料、页面、摘录。再传 `kind` 则只列主题中其中一类内容，要给出具体的题目。资料超过 30 份时精简成只有标题、短 ID、类型（`sources_mode: \"compact\"`）；超过 100 份只给前 100 条和总数，其余用 `kind=\"资料\"` 配 `topic` 和 `offset` 翻页，或用 `search` 找。\n      4. 只传 `kind`，则列出全库的这一类内容，每条带上所在主题。超过 100 条时不平铺，给按主题的分组概况（`mode: \"summary\"`：每组个数和最新几篇标题），按 `expand` 里的调用传 `topic` 展开某一组。按类型列一页 100 条，没列完会给 `next_offset`，原样填进 `offset` 接着看。\n   2. `search` 用来找东西，处理「在哪、有没有」的问题，必传 `query`。\n      1. 按关键词搜正文，不只搜标题。图片和「文件」格式没有正文，只按文件名找。传 `path` 则只在这个主题或文件夹里搜；传 `type` 则只搜这一类或这一种格式；`topic`、`kind` 照旧可用。\n      2. 每个命中给出类型、标题、所在主题、路径 `path`（资料另给短 ID）和命中次数。最多返回 20 个；超出时额外给全部命中的分布 `by_topic` / `by_kind`，按其中的 `topic` 或 `kind` 缩小范围再搜。\n      3. 资料的片段带字符位置，要接着读时，把位置填进 `read` 的 `offset`，直接跳到那一段。PDF 的片段另带页码 `page`。\n   3. `read` 用来看「一个文件是什么样」，`path` 和 `title` 二选一必传。\n      1. `path` 填路径（返回里给的原样填），也认资料短 ID；路径找不到时按标题模糊匹配。`title` 按标题找，传 `topic` 则只在特定主题里找，不传就找全库。只命中一个就直接读。\n      2. 读资料，先给文件卡片 `card`：名字、路径、类型、格式、大小、导入日期 `imported`、来源 `source`（网页给网址）、`also_in`（还有哪些主题放了它的替身）；再给所属主题和正文。如果没有阅读全部文章，要说明阅读了哪一部分的内容。「文件」格式 app 读不了内容，只给卡片。\n      3. 读图片，卡片另给宽高 `width` / `height`（读得到时给拍摄时间 `taken`），并附上这张图片本身（长边缩到 1024 像素）。一次 read 只看一张图。**本期不支持一次理解很多张图片**，用户要求时直接说明本期不支持，以后会有专门的工具。照片集只给卡片和里面有几张。\n      4. 读 PDF，卡片另给页数 `page_count` 和没有文字的页 `pages_without_text`（如「1, 5-7」，全都有字就不给）。不传 `pages` 时读全文，每页前面标着 `[第 n 页]`；传 `pages`（如 `\"30-40\"` 或 `\"5\"`，几段用逗号隔开，一次最多 20 页）只读这几页，没有文字的页转成图片附上，一次最多 4 张，没给图的页返回里会说怎么接着要。全书没有文字层（扫描版）时，用 `pages` 按页看图。\n      5. 读页面，返回标题、种类、路径和所在主题，末尾附上「谁引用了它」。\n      6. 正文里的自定义模块读出来是一行占位 `[reading-module m1: 标题 (react, code omitted)]`，再传 `module: \"m1\"` 则读这个模块的完整源码和属性。\n   4. `map` 用来处理「和谁有关」的问题，必传 `title`。\n      1. 以 `title` 指的那一篇为中心，取它周围的关系图。`hops` 默认 1，只看直接相关的；最多 2，再看相关的相关。\n      2. 返回周围的节点（带类型和短 ID）和按种类分组的连线，每条连线写成一句话。\n      3. 节点是资料和页面。连线有三种：主题收录（主题收录了它的资料和页面）、正文里的 `[[链接]]`、摘录挂在资料上。\n      4. 连线有方向：主题收录从主题指向它；摘录挂资料从摘录指向资料；正文链接从引用方指向被引用方。问「X 被谁引用」看指向 X 的线，问「X 引用了谁」看从 X 出去的线。\n3. 每个动作不返回什么：\n   1. `list` 只列清单，不给正文。\n   2. `search` 只给命中的片段，不给全文，也不懂近义词。\n   3. `read` 一次只读一个文件，读不了主题和文件夹（它们只是容器）。\n   4. `map` 只给节点和连线，不读内容，也不替你归纳。\n4. 调用示例：\n   1. 有哪些主题：`{\"action\":\"list\"}`\n   2. 一个主题里有什么：`{\"action\":\"list\",\"path\":\"大模型评测\"}`\n   3. 一个主题里有哪些图片：`{\"action\":\"list\",\"path\":\"大模型评测\",\"type\":\"图片\"}`\n   4. 在一个主题的 PDF 里找某个词：`{\"action\":\"search\",\"query\":\"注意力\",\"path\":\"大模型评测\",\"type\":\"PDF\"}`\n   5. 看一个文件：`{\"action\":\"read\",\"path\":\"大模型评测/论文/Attention.pdf\"}`\n   6. 按标题读某篇：`{\"action\":\"read\",\"title\":\"Attention Is All You Need\",\"kind\":\"资料\"}`\n   7. 按页读 PDF：`{\"action\":\"read\",\"path\":\"大模型评测/论文/Attention.pdf\",\"pages\":\"30-40\"}`\n   8. 围绕某个话题梳理相关内容：`{\"action\":\"map\",\"title\":\"Transformer\",\"hops\":2}`\n\n**少列全部主题**：什么都不传的 `list` 会把所有主题连同简介一起列出来（超过 30 个时只给每组的主题名），只在用户要看「有哪些主题」时用。要看某一个主题里有什么，直接 `list` 传 `path=主题名`（不命中会返回最接近的候选）；要找内容在哪，用 `search`。\n\n**引用 PDF 写页码**：引用 PDF 的内容时写上页码（全文里的 `[第 n 页]` 标记、`search` 片段的 `page`）。\n\n**匹配与重名**（与 `edit_page` 同一套规则）：先按路径找，路径找不到按短 ID 找，再找不到按标题模糊匹配；不命中时返回最接近的候选，照着问用户，不要自己挑一个接着做。只命中一个就直接用；同名但类型不同时报错列出「标题（类型）」，把 `kind` 传成括号里的类型再调一次；同名且同类型时逐个列出所属与关联（没有关联的列修改时间和正文第一句），每行末尾带一个路径（没落盘的资料是短 ID），让用户选，再把它原样填回报错里说的那个参数，**路径只用于回传，不必念给用户**。某个 action 用不上的参数传了会被忽略，返回里注明忽略了谁；缺了必传参数会被拒绝，并说明要补什么。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "search",
            "read",
            "map"
          ],
          "description": "要做哪件事，必传：list 里面有什么 / search 在哪、有没有 / read 一个文件是什么样 / map 和谁有关"
        },
        "path": {
          "type": "string",
          "description": "list：列这个主题或文件夹里的文件夹与文件（\"待整理\" = 还没放进主题的资料）；search：只在这个主题或文件夹里搜；read：要读的那个文件的路径（和 title 二选一），也认资料短 ID。路径从主题开始写，如 \"大模型评测/论文/Attention.pdf\"，返回里给的路径原样填。map 不用"
        },
        "topic": {
          "type": "string",
          "description": "list：看这个主题的全貌（模糊匹配，\"待整理\" = 还没放进任何主题的资料），配合 kind 只列其中一类；search / read：把范围限定在这个主题里。map 不用"
        },
        "kind": {
          "type": "string",
          "enum": [
            "主题",
            "资料",
            "页面",
            "摘录"
          ],
          "description": "list：不传 topic 时列全库这一类，传了 topic 时只列该主题里的这一类；search：只在这一类里找，不传全搜；read / map：同名时限定是哪一类（重名报错里括号中的类型原样填这里）"
        },
        "type": {
          "type": "string",
          "enum": [
            "资料",
            "页面",
            "摘录",
            "网页",
            "PDF",
            "EPUB",
            "音视频",
            "图片",
            "文件"
          ],
          "description": "list（传了 path 时）/ search：只看这一类文件（资料 / 页面 / 摘录）或这一种资料格式（网页 / PDF / EPUB / 音视频 / 图片 / 文件），可选"
        },
        "status": {
          "type": "string",
          "enum": [
            "待研究",
            "研究中",
            "阶段完成"
          ],
          "description": "list：只列这一组状态的主题，可选；传了 topic 或 path 时忽略"
        },
        "query": {
          "type": "string",
          "description": "search 用，必传：关键词，字面子串匹配。空格分隔多词表示都要命中，引号括起按整句匹配；至少 2 个字符"
        },
        "title": {
          "type": "string",
          "description": "map 必传、read 和 path 二选一：read 要读的那一篇，map 以哪一篇为中心。填标题（资料或页面），模糊匹配，不命中会返回候选；也认资料短 ID 和页面路径（重名候选行末给的那个，原样填回）。直接填用户说的名字，不用先 search"
        },
        "recursive": {
          "type": "boolean",
          "description": "list（传了 path 时）：true = 连子文件夹里的也平铺列出，默认 false"
        },
        "hops": {
          "type": "integer",
          "minimum": 1,
          "maximum": 2,
          "description": "map：取几跳，默认 1（直接相关），最多 2（相关的相关）"
        },
        "module": {
          "type": "string",
          "description": "read：可选，填 \"m1\" 这类占位 id = 读这个模块的完整源码与属性"
        },
        "offset": {
          "type": "number",
          "description": "read：从第几个字开始读；list（传了 path 或 kind 时）：从第几条开始列，每页 100 条。可选，默认 0；接着读、翻下一页都填上一次返回的 next_offset"
        },
        "max_chars": {
          "type": "number",
          "description": "read：这次最多返回多少字正文，可选"
        },
        "pages": {
          "type": "string",
          "description": "read：只用于 PDF，按页读，如 \"30-40\" 或 \"5\"，几段用逗号隔开如 \"1,3,5-7\"，一次最多 20 页；没有文字的页附上页面图片，一次最多 4 张。可选，不传读全文"
        },
        "format": {
          "type": "string",
          "enum": [
            "concise",
            "detailed"
          ],
          "description": "read：返回详略，默认 concise；detailed 会带上每段行尾的块 id（写带出处角标的引用要用）"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "看知识库",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    }
  },
  {
    "name": "manage_topics",
    "description": "本工具只管理主题本身：新建主题、改名、改状态、删除主题。会真实写入用户的数据。主题里的文件和文件夹（导入、挪动、改名、删除资料和页面、替身）由 `manage_files` 负责；页面正文由 `edit_page` 负责；查看主题由 `browse_topics` 负责；订阅内容查询由 `check_feeds` 负责。\n\n1. 通用做法\n   1. 在进行主题的创建、修改、删除时，`topic` 直接填用户说的主题名，不用先 `browse_topics` 核对。通过用户给的主题名称来模糊匹配，没命中会返回候选，到那时再照着候选问用户。\n   2. 用户点了名的操作直接做，不用先问「确认吗」，做完把结果告诉用户。每次写入都有提交记录，改错了能改回来。\n   3. 只在信息不够时才问：没说是哪个主题，或者名字没命中。\n2. `action` 必传，只能四选一。\n   1. `create` 用来新建主题，必传 `name` 和 `intro`。\n      1. `intro` 是一到三句简介，说明研究什么问题、关注什么。用户给了就直接建；没给就按主题名拟一句，连同名字一起回给用户确认，确认后再建。\n      2. 传 `status` 则设定初始状态，不传默认「待研究」。\n      3. 一次建几个主题：传 `new_topics`，每项是 `{name, intro, status?}`，一次传完，不要一个一个调。\n      4. 建好后往里放东西用 `manage_files`（`import` 从外部导入，`move` 挪库里已有的），`to` 填主题名。\n   2. `rename` 用来修改主题名称，必传 `topic` 和 `new_name`。\n      1. 直接改。改名会同时改掉别的页面里指向它的链接和归属，返回里说改了几处。\n      2. 新名字已被别的主题占用会被拒绝，如实告诉用户。\n   3. `set_status` 用来修改主题状态，必传 `status`，再用 `topic`（一个）或 `topics`（几个，同一个状态一次改完）指定主题。\n      1. `status` 只有三档：待研究、研究中、阶段完成。\n      2. 用户的说法按这个对照换成三档之一：研究结束、完成、做完了、归档 → 阶段完成；开始研究、在看、激活 → 研究中；先放着、以后再看 → 待研究。对得上就直接改，对不上才问。\n   4. `delete` 用来删除主题：用 `topic`（一个）或 `topics`（几个，一次删完）指定。\n      1. 用户说删就直接删，不用确认。\n      2. 主题里的页面被删除。主题里存放的资料不删：回到「待整理」；在别的主题有替身的资料，移到第一个替身的位置（和界面一致）。挂在资料上的摘录跟着资料走。别的页面指向这个主题的链接会失效。\n      3. 返回里给出影响：删了几篇页面（`removed_pages`）、几份资料回到「待整理」（`books_to_inbox`）、几份资料移到了别的主题（`books_handed_over`）。一次删几个时逐个给结果，回复用户时逐个说清。\n      4. 删资料、页面或文件夹用 `manage_files` 的 `delete`。\n3. 调用示例：\n   1. 新建主题：`{\"action\":\"create\",\"name\":\"大模型评测\",\"intro\":\"研究怎么评估大模型的能力和可靠性。\"}`\n   2. 改名：`{\"action\":\"rename\",\"topic\":\"大模型评测\",\"new_name\":\"LLM 评测\"}`\n   3. 几个主题一起改状态：`{\"action\":\"set_status\",\"topics\":[\"大模型评测\",\"美债\"],\"status\":\"阶段完成\"}`\n   4. 一次删几个：`{\"action\":\"delete\",\"topics\":[\"大模型评测\",\"美债\"]}`\n   5. 一次建几个：`{\"action\":\"create\",\"new_topics\":[{\"name\":\"大模型评测\",\"intro\":\"研究怎么评估大模型。\"},{\"name\":\"美债\",\"intro\":\"弄清美债收益率由什么决定。\"}]}`\n\n**一次几个的结果**：`topics` / `new_topics` 逐个执行，一个失败不影响其他的，返回逐个给结果和成功、失败计数；标失败的照 `reason` 处理。\n\n**匹配与报错**：`topic` / `topics` 模糊匹配，不命中时返回相近的名字，照着问用户，不要自己挑一个接着做。缺了必传参数会被拒绝，并说明要补什么。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "rename",
            "set_status",
            "delete"
          ],
          "description": "要做哪件事，必传：create 新建 / rename 改名 / set_status 改状态 / delete 删除主题"
        },
        "name": {
          "type": "string",
          "description": "create 用，必传：新主题的名字；名字里不能有文件名非法字符"
        },
        "intro": {
          "type": "string",
          "description": "create 必传：一到三句简介，说明研究什么问题、关注什么。用户没给就按主题名拟一句，先给用户确认"
        },
        "topic": {
          "type": "string",
          "description": "rename 必传，set_status / delete 只改一个时用：目标主题名，只给一个。直接填用户说的名字，模糊匹配，不命中会返回候选"
        },
        "topics": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "set_status / delete 一次改几个、删几个时用：主题名，各自模糊匹配；逐个给结果，一个没命中不影响其他的"
        },
        "new_topics": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "description": "新主题的名字"
              },
              "intro": {
                "type": "string",
                "description": "一到三句简介"
              },
              "status": {
                "type": "string",
                "enum": [
                  "待研究",
                  "研究中",
                  "阶段完成"
                ],
                "description": "可选，默认「待研究」"
              }
            },
            "required": [
              "name",
              "intro"
            ]
          },
          "description": "create 一次建几个时用：每项一个主题，各带名字和简介"
        },
        "new_name": {
          "type": "string",
          "description": "rename 用，必传：主题的新名字；已有同名主题会被拒绝"
        },
        "status": {
          "type": "string",
          "enum": [
            "待研究",
            "研究中",
            "阶段完成"
          ],
          "description": "set_status 必传；create 可选，不传默认「待研究」"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "管理主题",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    }
  },
  {
    "name": "manage_files",
    "description": "本工具管理主题里的文件和文件夹：从外部导入资料、新建文件夹、挪动、改名、删除，以及放置和删除替身。会真实写入用户的数据。本工具不改页面正文。页面里的链接用 `edit_page`。主题本身的新建、改名、改状态、删除由 `manage_topics` 负责；查看主题、文件夹和文件由 `browse_topics` 负责。\n\n1. 通用做法\n   1. 找东西用路径：`items`、`path`、`from` 可以传路径（如 `大模型评测/论文/Attention.pdf`）、资料短 ID（b_ 开头）或标题。先按路径找，再按短 ID，最后按标题模糊匹配；重名时返回带路径的候选，让用户选，再把路径原样传回。看一个位置里有什么用 `browse_topics` 的 `list`。\n   2. `to` 是目标位置：主题名、主题里的文件夹路径，或「待整理」。主题不存在时不会自动新建，返回相近的候选；用户确认要新建，再带 `new_topic: true` 和 `intro` 重调一次（`import` 和 `move` 可用）。`to` 是主题里还不存在的文件夹时会被拒绝，先用 `mkdir` 建好。\n   3. 用户点了名的操作直接做，不用先问「确认吗」，做完把结果告诉用户。\n2. `action` 必传，只能七选一。\n   1. `import` 从外部导入资料，必传 `items` 和 `to`。\n      1. `items` 可以是网址、本机文件或文件夹的完整路径、订阅条目短 ID（先用 `check_feeds` 拿到）。库里已经有的资料不用导入：要挪过来用 `move`，要在这里放替身用 `add_alias`。\n      2. 必须有目标位置：用户说了放哪就放哪；没说就挑一个最相关的主题，拿不准就放进「待整理」，回复时告诉用户放在了哪里。\n      3. 同一个主题里已经有的资料跳过；还在「待整理」的挪进来；在别的主题里的，在目标位置放一个替身，不复制。\n      4. 本机文件夹保留原来的文件夹结构，放在 `to` 下面。\n   2. `mkdir` 新建文件夹，必传 `path`（如 `大模型评测/论文`），上一级要已经存在。建主题用 `manage_topics` 的 `create`。\n   3. `move` 把库里的资料、页面、摘录或文件夹挪到 `to`，必传 `items` 或 `from`。\n      1. 可以跨主题。资料挪到已经有它替身的主题时，那个替身会被删掉。页面不能挪到「待整理」。\n      2. 整个位置一次挪：传 `from`（主题、文件夹或「待整理」），把里面的全部文件挪到 `to`。「把 A 的东西都挪到 B」「待整理的全放进 X」都这样一次调完，不要先列清单再一个个传。原来的主题不会被删，返回里说明它空了没有（`from_empty`），要删用 `manage_topics` 的 `delete`。\n   4. `rename` 改页面或文件夹的名字，必传 `path` 和 `new_name`。页面改名时，别的页面里指向它的链接跟着改，返回里说改了几个页面。同一个文件夹里已有这个名字会被拒绝。资料暂不支持改名；主题改名用 `manage_topics`。\n   5. `delete` 删除文件或文件夹，必传 `items`。\n      1. 用户说删就直接删，不用再问。\n      2. 删页面：能从提交记录找回。返回里列出链接到它的页面（`linked_from`），这些链接会失效，要告诉用户。\n      3. 删资料：不可恢复。`items` 必须是完整的标题、短 ID、路径或链接；标题只是相近的不删，返回候选，跟用户确认后再传完整的。别的主题有它替身的资料不删，移到第一个替身的位置（和界面一致）。\n      4. 删文件夹：文件夹不空时不删，返回里面有什么。先把这些告诉用户、问要不要连里面的东西一起删；用户确认后带 `with_contents: true` 再调。\n      5. 不删替身，删替身用 `remove_alias`；不删主题，删主题用 `manage_topics`。\n   6. `add_alias` 在 `to` 放资料的替身，必传 `items`（资料）和 `to`（主题里的位置，不能是「待整理」）。替身是指向资料的一行，不是副本；资料本身留在原来的主题。\n   7. `remove_alias` 删除替身，资料本身不动，必传 `items`（替身的路径；传资料时它只有一个替身就删那一个）。\n3. 替身和链接是两件事：在主题文件夹里放、删替身，用本工具的 `add_alias` / `remove_alias`；在页面正文里加、删链接，或引用别的页面的一段，用 `edit_page` 的 `edit`。\n4. 调用示例：\n   1. 导入两个网址到一个文件夹：`{\"action\":\"import\",\"items\":[\"https://…\",\"https://…\"],\"to\":\"大模型评测/论文\"}`\n   2. 新建文件夹：`{\"action\":\"mkdir\",\"path\":\"大模型评测/论文\"}`\n   3. 把一个 PDF 挪到别的主题：`{\"action\":\"move\",\"items\":[\"大模型评测/论文/Attention.pdf\"],\"to\":\"Transformer\"}`\n   4. 待整理的资料全部放进一个主题：`{\"action\":\"move\",\"from\":\"待整理\",\"to\":\"大模型评测\"}`\n   5. 页面改名：`{\"action\":\"rename\",\"path\":\"大模型评测/评测方法对比\",\"new_name\":\"评测方法总览\"}`\n   6. 删除一个页面：`{\"action\":\"delete\",\"items\":[\"大模型评测/评测方法对比\"]}`\n   7. 在一个文件夹里放替身：`{\"action\":\"add_alias\",\"items\":[\"b_9c1d\"],\"to\":\"旅行/2026\"}`\n\n**结果**：逐项执行，一项失败不影响其他项，不整批回滚。返回每项一行：输入、结果、路径、短 ID；超过 30 行时只列前 30 行和全部失败行，成功、失败计数见 `summary`。`import` 的结果有六种：已导入 / 已跳过（同主题已有）/ 已放替身（别的主题已有）/ 转写中 / 后台处理中 / 失败（附原因）。视频、播客返回「转写中」时告诉用户稍后用 `browse_topics` 看结果，不要原地等。\n\n**匹配与报错**：名字不命中时返回相近的候选，照着问用户，不要自己挑一个接着做；**路径只用于回传，不必念给用户**。某个 action 用不上的参数传了会被忽略，返回里注明忽略了谁；缺了必传参数会被拒绝，并说明要补什么。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "import",
            "mkdir",
            "move",
            "rename",
            "delete",
            "add_alias",
            "remove_alias"
          ],
          "description": "要做哪件事，必传：import 导入 / mkdir 建文件夹 / move 挪动 / rename 改名 / delete 删除 / add_alias 放替身 / remove_alias 删替身"
        },
        "items": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "import / move / delete / add_alias / remove_alias 用：要操作的东西。import 时是网址、本机文件或文件夹的完整路径、订阅条目短 ID；其余是库里的路径、短 ID 或标题（delete 资料要完整标题、短 ID、路径或链接，相近的不删）"
        },
        "to": {
          "type": "string",
          "description": "import / move / add_alias 必传：目标位置，主题名、主题里的文件夹路径或「待整理」（add_alias 不能是「待整理」）。文件夹要已经存在"
        },
        "path": {
          "type": "string",
          "description": "mkdir / rename 必传：一个文件或文件夹的路径，如 大模型评测/论文"
        },
        "new_name": {
          "type": "string",
          "description": "rename 必传：新的名字，不带扩展名"
        },
        "from": {
          "type": "string",
          "description": "move 可选：把这个位置（主题、文件夹或「待整理」）里的全部文件挪到 to；可与 items 并用，不能与 to 相同"
        },
        "new_topic": {
          "type": "boolean",
          "description": "import / move 用：to 的主题不存在时是否新建，默认 false。用户确认要新建后才传 true，同时要传 intro"
        },
        "intro": {
          "type": "string",
          "description": "new_topic=true 时必传：新主题的一到三句简介，说明研究什么问题、关注什么"
        },
        "with_contents": {
          "type": "boolean",
          "description": "delete 用，默认 false：true = 文件夹不空时连里面的东西一起删。只在用户确认后才传"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "整理文件",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "edit_page",
    "description": "本工具负责页面的创建，以及页面内容的编辑。会真实写入用户的数据，每次写入都有提交记录。本工具不改主题文件夹。替身用 `manage_files`；页面的删除、挪动和改名也用 `manage_files`。主题的创建、修改、删除由 `manage_topics` 负责；查看主题和阅读页面由 `browse_topics` 负责。\n\n1. 能写的页面\n   1. 页面：只属于一个主题，页头只记所属主题，由工具生成。要关联资料，就在正文里写资料链接。\n   2. 速递：订阅的每日信息速递，按日期整篇写。\n   3. 摘录只读：它是在阅读器里划选资料生成的，用户要改摘录，如实拒绝并说明原因。\n   4. 主题没有正文，不能用本工具写。\n2. `action` 必传，只能二选一。\n   1. `create` 用来新建页面，必传 `body`。\n      1. 页面必传 `title` 和 `topic`（一个主题），不用传 `kind`。用户没给标题就自己起一个，建完把标题告诉用户。传 `books` 则在正文开头写一行对这些资料的引用。\n      2. 传 `folder` 则建在主题里的这个文件夹（相对主题的路径，如 `论文`）；不传就建在主题根目录。文件夹不存在会被拒绝，先用 `manage_files` 的 `mkdir` 建好。\n      3. 写速递传 `kind: \"速递\"` 和 `body`，可选 `date`（YYYY-MM-DD，不传就是今天）。写之前按「速递写作规范」skill 的步骤来：先用 `check_feeds` 的 `read`（传 `digest`）拿到这次的素材时间范围和上一份速递的要点；再用 `check_feeds` 的 `list` 按这个时间范围拿素材，要细看的用 `read`（传 `mark_seen: false`，不替用户改状态）；最后在这里写入。没有这个 skill 时照常写，写入检查会退回哪里不对、怎么改。同一天再建会整篇覆盖。用户在 app 里改过的速递也照样写，app 会和其他页面一样，把改动标成批注给用户看，写完告诉用户这一点。\n      4. 同名页已经存在会被拒绝，改用 `edit` 补充。\n   2. `edit` 用来修改已有页面，必传 `title`。四种用法，每次只用一种：\n      1. 精确替换（默认）：传 `old_text` 和 `new_text`，`old_text` 必须在这一页里只出现一次。改句子、删段落（`new_text` 传空）、在指定位置插入（`old_text` 选那一段，`new_text` 写成那一段加上新内容）、加或去掉链接、新建模块，都用这种。写新模块或大改模块前，按「交互模块写作规范」skill 来；没有这个 skill 时照常写，写入检查会退回哪里不对、怎么改。改之前先用 `browse_topics` 的 `read` 读一遍，拿到原文片段。\n      2. 页尾追加：传 `position: \"end\"` 和 `new_text`，接在页面最后，不用先读。\n      3. 整页重写：传 `rewrite: true` 和 `new_text`，整页正文换掉。只在用户要求重写、或内容被新资料整体推翻时用，不要拿它顺手重排没变的段落：app 会把被大改的页面标出来给用户审查。\n      4. 改已有模块：传 `module`（占位里的编号，如 `m1`）和要改的 `code` / `module_format` / `module_title` / `layout` / `width`，页面其余文字不动。用户在模块里改过的文字和状态默认保留，传 `reset_texts` / `reset_state` 则清空。\n3. 正文怎么写\n   1. 正文就是 markdown：一到三级标题、列表、待办、代码块、表格、引用块、分割线、加粗、斜体、公式块（`$$`）、图片（`![说明](网址)`，或 wiki 目录里已有图片的相对路径），都直接写。\n   2. 页面名会在页头当大标题显示，正文不要再把页面名写成标题：开头写了同名的一级标题会自动去掉，返回里会说明。正文里的分节照常用一级、二级、三级标题。\n   3. 链接写 `[[标题]]`，可以指向任何主题里的任何页面或资料，但只能指向已经存在的；写错会被拒绝，并给出最接近的候选。取消链接就是把 `[[ ]]` 去掉，保留文字。\n   4. 引用别的页面某一段并带出处角标，写成 `[[页面#^块id]]`。块 id 要先用 `browse_topics` 的 `read`（`format: \"detailed\"`）读出来。\n   5. 不写页头：`body` 或 `new_text` 里出现 `---` 页头会被拒绝。\n4. 不做什么：\n   1. 不改页面在哪个主题、哪个文件夹，那是 `manage_files` 的 `move`。\n   2. 不删页面、不给页面改名，那是 `manage_files` 的 `delete` / `rename`。\n   3. 不建、不改、不删主题。\n   4. 一次只改一页。\n5. 调用示例：\n   1. 在主题里建一篇页面：`{\"action\":\"create\",\"topic\":\"大模型评测\",\"title\":\"评测方法对比\",\"body\":\"## 结论 …\"}`\n   2. 改一句话：`{\"action\":\"edit\",\"title\":\"评测方法对比\",\"old_text\":\"准确率最高\",\"new_text\":\"在中文题上准确率最高\"}`\n   3. 在页尾补一段：`{\"action\":\"edit\",\"title\":\"评测方法对比\",\"position\":\"end\",\"new_text\":\"## 补充 …\"}`\n   4. 整页重写：`{\"action\":\"edit\",\"title\":\"评测方法对比\",\"rewrite\":true,\"new_text\":\"…\"}`\n   5. 改一个模块：`{\"action\":\"edit\",\"title\":\"评测方法对比\",\"module\":\"m1\",\"code\":\"…\"}`\n   6. 在主题里的一个文件夹建页面：`{\"action\":\"create\",\"topic\":\"大模型评测\",\"folder\":\"论文\",\"title\":\"读后感\",\"body\":\"…\"}`\n   7. 写今天的速递：`{\"action\":\"create\",\"kind\":\"速递\",\"body\":\"## 今日总结 …\"}`\n\n**会被拒绝的情况**（拒绝时不落盘，返回里说清下一步）\n\n- **段尾的块 id `^xxxx` 原样保留**：跨页引用和出处角标靠它。精确替换时工具会核对替换前后的块 id，少了就拒绝，并指出少了哪一个。\n- **模块占位行原样保留**：读出来的 `[reading-module m1: …]` 一行代表一个模块。改别的文字时把它原样留着，模块就不变；删掉占位行就是删掉这个模块，只能用精确替换删。整页重写丢了占位会被拒绝；页尾追加和 `create` 里不能写占位。\n- **新模块写成完整的 `reading-module` 代码块**：写入前会自动编译检查，不过会带行列拒绝。\n\n**匹配与重名**（与 `browse_topics` 同一套规则）：页面标题、主题名一律模糊匹配；不命中时返回最接近的候选，照着问用户，不要自己挑一个接着写。同名但类型不同时，把 `kind` 传成报错里括号中的类型再调一次；同名且同类型时，让用户按所属主题选，再把候选行末的路径原样填回 `title`，**路径只用于回传，不必念给用户**。\n\n**返回里的 `warnings`** 不阻断写入：正文提到了已有页面的标题却没加 `[[ ]]`。照着补一次 `edit` 就好。\n\n**页面硬规则**（规范全文见 `reading-wiki` 技能）\n\n- 用户没要求的删除、取消订阅、整页重写不要做。\n- 对象说不准（重名、名字只是相近）时先问；工具返回候选或不命中时照着候选问用户，不自己挑一个接着做。\n- 主题是 wiki 根下的文件夹，页面属于哪个主题看它在哪个文件夹。主题文件夹里的 .md 只有一种页面：专门写某个概念、人物或东西，也写成普通页面。\n- 同一个主题里页面不重名，页面名要能独立读懂：`[[名字]]` 先在本主题里找，找不到再全库找。\n- 页头不写 type、topic、relations、book_ids。\n- 原文（PDF、EPUB、页头 `type: source` 的网页正文和转写稿）是只读快照：不改、不改名、不挪。\n- 摘录页（`<原文名> 摘录.md`）是用户划下的原文：不重排、不删条目。\n- 「主题介绍.md」里每个主题一行 `- [[主题名]]（状态）：简介`，括号里只写 待研究 / 研究中 / 阶段完成（固定写法，不翻译）。\n- 页面之间的关系只靠正文里的链接：关键论断链到出处，页面写 `[[页面名]]`，原文写 `[[book:<书籍 id>]]`；提到已有页面的名字也用 `[[ ]]`。\n- `[[ ]]` 只指向已经存在的页面或资料。\n- 不另写「相关页面」「支撑来源」这类清单段。来源之间有分歧就在正文写清、链到对方，不替用户裁决。\n- 段尾的块 id `^xxxx` 原样保留：跨页引用和出处角标靠它。引用别页某一段写 `[[页面名#^块id]]`。\n- 转存速递、摘录这类内容时，`[[feed:…]]`、`[[book:…]]` 引用原样保留（页面里显示成出处角标）。\n- 引用原文标出处，不整段照抄；没有依据的不编，宁可写明还没有答案。\n- 改哪段动哪段，不顺手重排没变的段落：用户要逐条审你的改动。\n- 用户撤销过的改写不要原样再写。\n- 页面名就是文件名，会在页头显示：正文开头不要再写一遍同名的一级标题。\n- 交互模块写成完整的 `reading-module` 代码块（写法见「交互模块写作规范」技能），写入时会做结构和编译检查。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "edit"
          ],
          "description": "要做哪件事，必传：create 新建页面 / edit 修改页面"
        },
        "title": {
          "type": "string",
          "description": "create：新页面的标题，全库唯一（建页面必传，用户没给就自己起）。edit：要改的页面，必传；直接填用户说的名字，模糊匹配，不命中会返回候选；也认页面的路径"
        },
        "kind": {
          "type": "string",
          "enum": [
            "页面",
            "速递"
          ],
          "description": "create 可选：不传就是页面，写速递时传「速递」。edit 可选：同名时限定是哪一类（重名报错里括号中的类型原样填这里）"
        },
        "topic": {
          "type": "string",
          "description": "create 页面时必传：属于哪个主题，只给一个，模糊匹配。建好以后换主题用 manage_files 的 move"
        },
        "folder": {
          "type": "string",
          "description": "create 页面时可选：建在主题里的哪个文件夹，相对主题的路径（如 论文）；不传建在主题根目录。文件夹要已经存在，没有就先用 manage_files 的 mkdir 建"
        },
        "books": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "create 可选：这篇引用了哪些资料（标题或短 ID），会在正文开头写一行引用"
        },
        "date": {
          "type": "string",
          "description": "create 速递时可选：速递日期 YYYY-MM-DD，默认本机今天"
        },
        "body": {
          "type": "string",
          "description": "create 必传：markdown 正文。不写 --- 页头，不要把页面名再写成开头的标题"
        },
        "old_text": {
          "type": "string",
          "description": "edit 精确替换用：要被换掉的原文片段，必须在这一页里只出现一次；先 read 再抄，不要凭印象写"
        },
        "new_text": {
          "type": "string",
          "description": "edit 用：精确替换时是替换成的新文本（传空 = 删掉这段）；配 position=\"end\" 是要追加的段落；配 rewrite=true 是整页新正文。原片段里的块 id ^xxxx 要一并带过来"
        },
        "position": {
          "type": "string",
          "enum": [
            "end"
          ],
          "description": "edit 可选：传 \"end\" = 把 new_text 接在页尾，不用 old_text"
        },
        "rewrite": {
          "type": "boolean",
          "description": "edit 可选，默认 false：true = 用 new_text 整页重写。只在用户要求重写或内容被整体推翻时用"
        },
        "module": {
          "type": "string",
          "description": "edit 改已有模块时必传：占位里的模块编号，如 m1"
        },
        "code": {
          "type": "string",
          "description": "edit 改模块时可选：模块的新源码（react 是 JSX/TSX，html 是 HTML），整段替换"
        },
        "module_format": {
          "type": "string",
          "enum": [
            "react",
            "html"
          ],
          "description": "edit 改模块时可选：改模块格式"
        },
        "module_title": {
          "type": "string",
          "description": "edit 改模块时可选：模块的新标题"
        },
        "layout": {
          "type": "string",
          "enum": [
            "block",
            "left",
            "right"
          ],
          "description": "edit 改模块时可选：独占一行 / 靠左 / 靠右（文字环绕）"
        },
        "width": {
          "type": "number",
          "description": "edit 改模块时可选：宽度百分比，25–100"
        },
        "reset_texts": {
          "type": "boolean",
          "description": "edit 改模块时可选，默认 false：清空用户在模块里改过的文字"
        },
        "reset_state": {
          "type": "boolean",
          "description": "edit 改模块时可选，默认 false：清空模块保存的交互状态"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "改页面",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    }
  },
  {
    "name": "transcribe_media",
    "description": "给一份音视频（播客、视频、录音）转出带时间点和说话人的文字稿，存进资料库。会真实写入用户的数据，用户自付费（阿里云百炼，一小时约 ¥0.1）。调用后立刻返回、不等结果，转写在 app 后台跑。\n\n从链接导入的播客本地没有音频也直接调：app 会自己下载再转写，不要自己去下。调用前先把这份音视频的时长（知道的话）和预估费用告诉用户。引用文字稿时带上行首的 `[mm:ss]` 时间点，方便用户回去听。",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "音视频在 wiki 里的路径，从主题开始写（如「播客/第265期.mp3」）；从链接导入、本地没有音频的播客传它那一页的 .md；和 book_id 给一个就行"
        },
        "book_id": {
          "type": "string",
          "description": "资料短 ID（b_ 开头）"
        },
        "cleanup": {
          "type": "boolean",
          "description": "转写后让 AI 整理文字稿（去口头禅、补标点）；不传按用户设置"
        },
        "force": {
          "type": "boolean",
          "default": false,
          "description": "已转写过也重转（重新计费），用户明确要求才传"
        }
      }
    },
    "annotations": {
      "title": "提取文字",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "get_app_context",
    "description": "本工具查看用户此刻在 app 里看着什么，只给现场，不读正文。没有参数，也没有 action，直接调。看资料和页面的内容由 `browse_topics` 负责；看订阅条目和速递由 `check_feeds` 负责。\n\n1. 返回哪些字段（拿不准的字段会省略，不会乱填）：\n   1. `view`：在哪个页面，比如主题首页、阅读器、订阅、速递。\n   2. `topic`：在哪个主题。\n   3. `book`：哪份资料，带短 ID 和路径 `path`。\n   4. `page`：哪一页，带类型和路径。\n   5. `feed_item`：哪条订阅，带短 ID。\n   6. `digest`：正在看哪一天的速递。\n   7. `selection`：选中的文字，最多 2000 字。\n   8. `open_tabs`：开着哪些标签。\n   9. `ui_language`、`captured_at`：界面语言和采集时间。\n2. 什么时候调：\n   1. 用户用「这篇」「这里」「当前」「我选中的」「我正在看的」指代，又没说是哪一篇时，先调它，再决定去读哪里。不要猜，不要拿最近读过的一篇凑数。\n   2. 用户问自己在哪：「我现在在看哪个主题」「我开着哪几个标签」。\n   3. 只在指代不清时调一次；用户没说换了地方，同一段对话里沿用上次的结果，不每轮都调。\n3. 拿到之后怎么读：\n   1. `book`、`page` 的路径 `path`，原样填进 `browse_topics` 的 `read` 的 `path`；资料没有路径时，把短 ID 填进 `title`。\n   2. `feed_item` 填进 `check_feeds` 的 `read` 的 `item`；`digest` 填进 `check_feeds` 的 `read` 的 `digest`。\n   3. 有 `selection` 就以选中的文字为准，解释、改写都针对这一段。\n4. 不做什么：只读，不操作 app，不切页面、不打开标签，也不读正文。\n5. 调用示例：`{}`\n\n**app 没开时**：只回 `app_running: false`、采集时间和一句提示。没有现场可看，直接问用户指的是哪一篇、哪个主题，不要自己搜一篇顶上。\n\n**提一句时间**：用户可能在手机或网页上聊，app 里的现场可能是几小时前留下的。用了它的结果，回答里带一句「按 app 里当前打开的 X」；`captured_at` 离现在很久时也点明，让用户有机会纠正。",
    "inputSchema": {
      "type": "object",
      "properties": {}
    },
    "annotations": {
      "title": "看 app 现场",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    }
  }
];

/** 英文版工具清单（界面语言为英文时用），与 core 的 TOOLS_EN 逐字一致。 */
export const TOOLS_EN = [
  {
    "name": "check_feeds",
    "description": "Everyday feed reading: see what's new, read articles and briefings, mark articles seen or delete them. Following, unfollowing and category settings belong to `manage_feeds`.\n\n- `list` shows what's new: filters can be combined; with nothing passed it gives an overview of unseen items.\n- `read` reads one article (`item`, marked seen by default) or one briefing (`digest`).\n- `mark` marks seen or deletes: `status` is required; scope with `items`, `feeds`, `categories`, `all` (combinable), no need to list items first.\n\nExample: `{\"action\":\"mark\",\"status\":\"seen\",\"categories\":[\"AI科技\",\"投资\"]}`\n\nTo summarize articles, `read` each one first instead of guessing from the list's summary; by default answer with the title and a short summary, and give the original text only when asked.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "read",
            "mark"
          ]
        },
        "categories": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "list / mark: feed category names (groups the user puts feeds in, not research Topics), fuzzy-matched; feeds without a group are \"未分类\" (pass the literal value)"
        },
        "feeds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "list / mark: feed names, fuzzy-matched"
        },
        "period": {
          "type": "string",
          "description": "list: when items arrived on this machine — today / yesterday / week / 7d, or YYYY-MM-DD..YYYY-MM-DD (HH:mm allowed)"
        },
        "status": {
          "type": "string",
          "enum": [
            "unseen",
            "seen",
            "saved",
            "all",
            "deleted"
          ],
          "description": "list: default unseen, or all with period / query. Required for mark: seen = mark seen, deleted = delete"
        },
        "items": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "mark: item short IDs"
        },
        "all": {
          "type": "boolean",
          "description": "mark: every article in the feeds"
        },
        "confirm": {
          "type": "boolean",
          "description": "mark: with all + deleted, pass true only after the user confirms"
        },
        "query": {
          "type": "string",
          "description": "list: searches titles and summaries; every space-separated word must match. Also checks whether an article is there"
        },
        "item": {
          "type": "string",
          "description": "read: item short ID"
        },
        "digest": {
          "type": "string",
          "description": "read: briefing date YYYY-MM-DD, or latest"
        },
        "mark_seen": {
          "type": "boolean",
          "default": true,
          "description": "read: mark it seen after reading"
        },
        "offset": {
          "type": "number",
          "minimum": 0,
          "description": "Paging: pass the previous next_offset"
        },
        "max_chars": {
          "type": "number",
          "minimum": 1,
          "maximum": 20000,
          "description": "read: maximum characters returned"
        },
        "format": {
          "type": "string",
          "enum": [
            "concise",
            "detailed"
          ],
          "default": "concise",
          "description": "list: detailed adds original links"
        },
        "include_old": {
          "type": "boolean",
          "default": false,
          "description": "list + period: also list old articles pulled in by newly followed feeds"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Check feeds",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": true
    }
  },
  {
    "name": "manage_feeds",
    "description": "Organizes feeds: find feeds, follow, unfollow, change feed settings, manage categories. Every action except `list` really writes the user's data. What's new, reading articles, marking seen and deleting belong to `check_feeds`.\n\n- `list` shows the built-in directory and feeds the user added; followed ones include their settings. The user's categories are in `your_categories` in the result.\n- `follow` follows; pass all `targets` in one call.\n- `unfollow` unfollows: name them with `feeds`, or give a scope with `categories` or `all: true`. Their articles are deleted too; Sources already saved into Topics stay.\n- `update` changes feed settings; pick the feeds with `feeds`, `categories` or `all`.\n- `category` manages a category itself: `category` is its name; add `new_name` to rename, `delete_category: true` to delete, neither to create. Delete several at once with `categories`.\n\nExample: `{\"action\":\"update\",\"categories\":[\"投资\"],\"interval\":\"1d\"}`\n\nA subscription \"category\" is a group the user puts feeds in, not a research Topic; groups in the directory are not the user's categories either.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "follow",
            "unfollow",
            "update",
            "category"
          ]
        },
        "query": {
          "type": "string",
          "description": "list: searches feed names, descriptions, addresses and directory groups; several words space-separated, any one matching counts"
        },
        "followed": {
          "type": "boolean",
          "description": "list: true = only followed, false = only not followed"
        },
        "category": {
          "type": "string",
          "description": "Feed category name, fuzzy-matched. list: only this category; follow / update: put them in it (update with \"未分类\" takes them out), omit if the user didn't say; category: the category to create, rename or delete"
        },
        "categories": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "unfollow / update: every feed in these categories; category: delete several categories at once"
        },
        "all": {
          "type": "boolean",
          "description": "unfollow / update: every followed feed"
        },
        "targets": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "Required for follow: directory feed names, website links, direct RSS links or rsshub:// routes"
        },
        "new_category": {
          "type": "boolean",
          "description": "follow: when category doesn't exist, pass true only if the user explicitly wants it created"
        },
        "confirm": {
          "type": "boolean",
          "description": "unfollow: by scope, or for feeds the user imported, the first call deletes nothing and only returns a reminder and the impact; pass true after the user confirms"
        },
        "feeds": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "update / unfollow: feed names, fuzzy-matched"
        },
        "paused": {
          "type": "boolean",
          "description": "update: true pauses fetching, false resumes"
        },
        "interval": {
          "type": "string",
          "enum": [
            "15m",
            "1h",
            "6h",
            "1d"
          ],
          "description": "update: fetch interval"
        },
        "title": {
          "type": "string",
          "description": "update: the feed's new display name; one feed only"
        },
        "new_name": {
          "type": "string",
          "description": "category: the category's new name"
        },
        "delete_category": {
          "type": "boolean",
          "description": "category: delete the category — only the grouping; its feeds become uncategorized"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Manage feeds",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "browse_topics",
    "description": "This tool looks at what is inside Topics: Topics, folders and files. `list` shows \"what is inside\" a location, `read` shows \"what one file is like\", `search` finds things, and `map` shows relations. It only reads. Creating and editing pages belongs to `edit_page`; managing Topics (create, change, delete) belongs to `manage_topics`; subscription content belongs to `check_feeds`; what the user has open in the app right now belongs to `get_app_context`.\n\n1. A Topic is a folder under the wiki root, and it can contain subfolders. Files are of three kinds: Sources, pages and excerpts.\n   1. Sources are files imported from outside, in the formats web page, PDF, EPUB, audio/video, image and file (\"file\" means a format the app cannot parse, such as Office files and archives). Each Source is stored in exactly one Topic; other Topic folders can hold an alias of it (it points to the Source and is not a copy). Sources not yet in a Topic wait in \"待整理\" (To sort) — not a Topic, just a place for the user to sort; every Source should end up in a Topic.\n   2. Pages are Markdown files written by the user or the assistant; excerpts are passages the user selected from a Source in the reader, and are read-only.\n   3. Every file and folder has a path that starts at the Topic, e.g. `\"大模型评测/论文/Attention.pdf\"`. Pass a path from a result back unchanged in `path` to locate it.\n   4. `kind` takes four **fixed Chinese values**: `\"主题\"` (Topic) / `\"资料\"` (Source) / `\"页面\"` (Page) / `\"摘录\"` (Excerpt). `type` takes `\"资料\"` / `\"页面\"` / `\"摘录\"`, or a Source format: `\"网页\"` (web page) / `\"PDF\"` / `\"EPUB\"` / `\"音视频\"` (audio/video) / `\"图片\"` (image) / `\"文件\"` (file). Pass them exactly as written; results may show the English names, and the English names are also accepted.\n2. `action` is required — one of four.\n   1. `list` shows \"what is inside\" a location; it only lists. What you pass decides what is listed:\n      1. With nothing passed, all Topics are listed, grouped by research status (In progress, To research, Done for now), each with its intro, number of Sources and pages, and last update. Pass `status` for one status only — the fixed Chinese values `\"待研究\"` (To research) / `\"研究中\"` (In progress) / `\"阶段完成\"` (Done for now). With more than 30 Topics only a grouped overview comes back (`mode: \"summary\"`, Topic names only per group); pass `status` for one group's details, or `path` or `topic` for one Topic.\n      2. With `path=<path of a Topic or folder>`, the folders and files at that location, one per row, folders first. Each row gives `name`, `path`, `type` (`\"文件夹\"` (folder), `\"资料\"` (Source), `\"页面\"` (page) or `\"摘录\"` (excerpt)), the Source's `format`, `size` (for a folder, how many items it holds) and the date `updated`; Sources give their short ID `book_id`; an alias also gives `alias_of` (the Topic the Source is stored in). `path=\"待整理\"` lists the Sources not yet in a Topic. Pass `type` to list only that kind or format; pass `recursive: true` to list the contents of subfolders too, flattened. Excerpts are not listed unless you pass `type=\"摘录\"`. 100 rows per page; if not finished there is a `next_offset` — pass it back unchanged as `offset` to continue.\n      3. With `topic=X`, Topic X in detail: research status, intro, last update, and the Sources, pages and excerpts it contains. Add `kind` to list only one kind inside the Topic, with the actual titles. With more than 30 Sources they are compacted to title, short ID and type only (`sources_mode: \"compact\"`); with more than 100 only the first 100 and the total are given — page through the rest with `kind=\"资料\"` plus `topic` and `offset`, or use `search`.\n      4. With only `kind`, everything of that kind in the whole library, each with its Topic. With more than 100 items they are not listed flat: a grouped overview by Topic comes back (`mode: \"summary\"`: count and newest few titles per group); expand one group by passing `topic` as in the call given in `expand`. Listing by kind gives 100 per page; if not finished there is a `next_offset` — pass it back unchanged as `offset` to continue.\n   2. `search` finds things: \"where is it, is there any\"; `query` is required.\n      1. Searches body text by keyword, not just titles. Images and the \"file\" format have no body text and are found by file name only. With `path`, only within that Topic or folder; with `type`, only that kind or format; `topic` and `kind` still work.\n      2. Each hit gives kind, title, its Topic, its `path` (Sources also give a short ID), and number of matches. At most 20 hits come back; beyond that the spread of all hits is added as `by_topic` / `by_kind` — narrow by one of those `topic` or `kind` values and search again.\n      3. Snippets from Sources carry a character offset — when reading on, put it into `read`'s `offset` to jump straight to that passage. PDF snippets also carry a page number `page`.\n   3. `read` shows \"what one file is like\"; one of `path` or `title` is required.\n      1. `path` takes a path (pass the one from a result unchanged) and also accepts a Source short ID; when the path is not found it falls back to fuzzy title matching. `title` finds by title; with `topic`, only within that Topic, otherwise the whole library. A single match is read directly.\n      2. Reading a Source first gives a file card `card`: name, path, type, format, size, import date `imported`, `source` (the URL for a web page), and `also_in` (other Topics that hold an alias of it); then its Topic and the text — summarize it. If you didn't read the whole article, say which part you read. The app cannot read the contents of the \"file\" format, so it gives only the card.\n      3. Reading an image: the card also gives `width` / `height` (and the capture time `taken` when available), and the image itself is attached (long edge scaled to 1024 px). One read views one image. **Understanding many images at once is not supported in this version** — if the user asks for it, say plainly that it is not supported yet and a dedicated tool will come later. A photo collection gives only the card and how many photos it holds.\n      4. Reading a PDF: the card also gives the page count `page_count` and the pages without text `pages_without_text` (e.g. \"1, 5-7\"; omitted when every page has text). Without `pages` the whole text is read, each page starting with `[Page n]`; with `pages` (e.g. `\"30-40\"` or `\"5\"`, several ranges separated by commas, at most 20 pages per call) only those pages are read, and pages without text are attached as images, at most 4 per call — the result says how to ask for the pages that got no image. When the whole PDF has no text layer (a scan), view it page by page as images with `pages`.\n      5. Reading a page returns its title, kind, path and Topic, followed by \"who references it\".\n      6. Custom modules in the body come back as a one-line placeholder `[reading-module m1: title (react, code omitted)]`; pass `module: \"m1\"` to read that module's full source and attributes.\n   4. `map` answers \"what is it connected to\"; `title` is required.\n      1. Takes the relation graph around the item named by `title`. `hops` defaults to 1, direct connections only; at most 2, connections of connections.\n      2. Returns the surrounding nodes (with kind and short ID) and the connections grouped by kind, each written as a sentence.\n      3. Nodes are Sources and pages. There are three kinds of connection: filed in a Topic (a Topic includes its Sources and pages), a `[[link]]` in the body, and an excerpt of a Source.\n      4. Connections have a direction: filed-in points from the Topic to the item; excerpt-of points from the excerpt to the Source; a body link points from the page that links to the page linked. For \"who references X\" look at lines pointing to X; for \"what does X reference\" look at lines going out of X.\n3. What each action does not return:\n   1. `list` only lists, with no body text.\n   2. `search` only gives matching snippets, not full text, and doesn't understand synonyms.\n   3. `read` reads one file at a time and can't read a Topic or folder (they are only containers).\n   4. `map` only gives nodes and connections — it doesn't read content or summarize for you.\n4. Examples:\n   1. Which Topics are there: `{\"action\":\"list\"}`\n   2. What is in a Topic: `{\"action\":\"list\",\"path\":\"大模型评测\"}`\n   3. Which images are in a Topic: `{\"action\":\"list\",\"path\":\"大模型评测\",\"type\":\"图片\"}`\n   4. Find a term in a Topic's PDFs: `{\"action\":\"search\",\"query\":\"注意力\",\"path\":\"大模型评测\",\"type\":\"PDF\"}`\n   5. Look at one file: `{\"action\":\"read\",\"path\":\"大模型评测/论文/Attention.pdf\"}`\n   6. Read one by title: `{\"action\":\"read\",\"title\":\"Attention Is All You Need\",\"kind\":\"资料\"}`\n   7. Read a PDF by page: `{\"action\":\"read\",\"path\":\"大模型评测/论文/Attention.pdf\",\"pages\":\"30-40\"}`\n   8. Map out everything around a subject: `{\"action\":\"map\",\"title\":\"Transformer\",\"hops\":2}`\n\n**Don't list every Topic**: `list` with nothing passed returns every Topic with its intro (only names per group beyond 30 Topics) — use it only when the user wants to see what Topics there are. To see what is in one Topic, call `list` with `path=<Topic name>` (when nothing matches it returns the closest candidates); to find where something is, use `search`.\n\n**Cite PDF page numbers**: when quoting a PDF, give the page number (the `[Page n]` marks in the text, a `search` snippet's `page`).\n\n**Matching and duplicate names** (same rules as `edit_page`): a path is tried first, then a short ID, then fuzzy title matching; when nothing matches the result lists the closest candidates — ask the user, don't pick one yourself and carry on. If only one thing matches, use it; if the same name exists with different kinds, the error lists \"title (kind)\" — call again with `kind` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with what it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for a Source not stored on disk) — let the user choose, then pass it back unchanged in the parameter the error names; **the path is only for passing back, no need to read it out to the user**. Parameters an action doesn't use are ignored, and the result notes which ones; a missing required parameter is rejected with what to add.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "list",
            "search",
            "read",
            "map"
          ],
          "description": "What to do, required: list = what is inside / search = where is it, is there any / read = what one file is like / map = what is it connected to"
        },
        "path": {
          "type": "string",
          "description": "list: the folders and files inside this Topic or folder (\"待整理\" = Sources not yet in a Topic); search: only within this Topic or folder; read: the path of the file to read (instead of title); a Source short ID is also accepted. A path starts at the Topic, e.g. \"大模型评测/论文/Attention.pdf\"; pass the one from a result unchanged. Not used by map"
        },
        "topic": {
          "type": "string",
          "description": "list: everything inside this Topic (fuzzy-matched; \"待整理\" = Sources not yet in any Topic), with kind only that kind; search / read: limit the scope to this Topic. Not used by map"
        },
        "kind": {
          "type": "string",
          "enum": [
            "主题",
            "资料",
            "页面",
            "摘录"
          ],
          "description": "Pass the Chinese value exactly: \"主题\" (Topic) / \"资料\" (Source) / \"页面\" (Page) / \"摘录\" (Excerpt). list: without topic, this kind across the library; with topic, only this kind inside the Topic; search: only this kind, omit to search everything; read / map: among things with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)"
        },
        "type": {
          "type": "string",
          "enum": [
            "资料",
            "页面",
            "摘录",
            "网页",
            "PDF",
            "EPUB",
            "音视频",
            "图片",
            "文件"
          ],
          "description": "list (with path) / search: only this kind of file (\"资料\" (Source) / \"页面\" (page) / \"摘录\" (excerpt)) or this Source format (\"网页\" (web page) / \"PDF\" / \"EPUB\" / \"音视频\" (audio/video) / \"图片\" (image) / \"文件\" (file)), optional. Pass the Chinese value exactly"
        },
        "status": {
          "type": "string",
          "enum": [
            "待研究",
            "研究中",
            "阶段完成"
          ],
          "description": "list: only Topics in this status, optional; ignored when topic or path is passed. Pass the Chinese value exactly: \"待研究\" (To research) / \"研究中\" (In progress) / \"阶段完成\" (Done for now)"
        },
        "query": {
          "type": "string",
          "description": "For search, required: keywords, literal substring match. Space-separated words must all match; wrap in quotes to match a whole phrase; at least 2 characters"
        },
        "title": {
          "type": "string",
          "description": "Required for map; for read, this or path: the item read reads, or the center of map. A title (Source or page), fuzzy-matched; returns candidates when nothing matches; also accepts a Source short ID or a page path (the one at the end of a duplicate-name candidate line, passed back unchanged). Pass the name the user said — no need to search first"
        },
        "recursive": {
          "type": "boolean",
          "description": "list (with path): true = also list the contents of subfolders, flattened; default false"
        },
        "hops": {
          "type": "integer",
          "minimum": 1,
          "maximum": 2,
          "description": "map: how many hops, default 1 (direct connections), at most 2 (connections of connections)"
        },
        "module": {
          "type": "string",
          "description": "read, optional: a placeholder id like \"m1\" = read that module's full source and attributes"
        },
        "offset": {
          "type": "number",
          "description": "read: character offset to start from; list (with path or kind): item offset to list from, 100 per page. Optional, default 0; to keep reading or get the next page pass the next_offset from the previous result"
        },
        "max_chars": {
          "type": "number",
          "description": "read: maximum number of body characters returned this time, optional"
        },
        "pages": {
          "type": "string",
          "description": "read: PDF only, read by page, e.g. \"30-40\" or \"5\", several ranges separated by commas like \"1,3,5-7\", at most 20 pages per call; pages without text come with page images, at most 4 per call. Optional; without it the whole text is read"
        },
        "format": {
          "type": "string",
          "enum": [
            "concise",
            "detailed"
          ],
          "description": "read: level of detail, default concise; detailed also includes the block id at the end of each paragraph (needed for quotes with source citations)"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Browse topics",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    }
  },
  {
    "name": "manage_topics",
    "description": "This tool manages Topics themselves only: creating Topics, renaming them, changing their status and deleting them. It really writes the user's data. Files and folders inside Topics (importing, moving, renaming, deleting Sources and pages, aliases) belong to `manage_files`; page bodies belong to `edit_page`; viewing Topics belongs to `browse_topics`; subscription content belongs to `check_feeds`.\n\n**Topic statuses are fixed Chinese values**: pass them exactly as written, never translated — `\"待研究\"` (To research), `\"研究中\"` (In progress), `\"阶段完成\"` (Done for now).\n\n1. General approach\n   1. When creating, changing or deleting a Topic, pass the Topic name the user said straight into `topic` — no need to check with `browse_topics` first. It is fuzzy-matched against the name the user gave; when nothing matches the result gives candidates — then ask the user using those.\n   2. When the user names what to do, just do it — don't ask \"are you sure?\" first; tell the user the result afterwards. Every write is committed, so mistakes can be undone.\n   3. Ask only when information is missing: which Topic, or a name that didn't match.\n2. `action` is required — one of four.\n   1. `create` creates a Topic; `name` and `intro` are required.\n      1. `intro` is a one-to-three-sentence description: what question it studies and what it focuses on. If the user gave one, create it directly; if not, draft a sentence from the Topic name and give it back to the user with the name to confirm, then create it.\n      2. Pass `status` to set the starting status; default \"待研究\".\n      3. To create several Topics, pass `new_topics`, each entry `{name, intro, status?}`, all in one call instead of one call each.\n      4. To put things in it afterwards use `manage_files` (`import` from outside, `move` for what is already in the library) with `to` set to the Topic name.\n   2. `rename` renames a Topic; `topic` and `new_name` are required.\n      1. Just do it. Renaming also updates the links and memberships pointing to it in other pages; the result says how many places changed.\n      2. If the new name is taken by another Topic it is rejected — tell the user plainly.\n   3. `set_status` changes a Topic's status; `status` is required, plus `topic` (one) or `topics` (several, all set to the same status in one call).\n      1. `status` has three values: \"待研究\", \"研究中\", \"阶段完成\".\n      2. Map what the user says onto one of the three: finished research, done, completed, archive → \"阶段完成\"; start researching, reading it now, activate → \"研究中\"; put it aside, look later → \"待研究\". If it maps, change it directly; ask only when it doesn't.\n   4. `delete` deletes Topics: pass `topic` (one) or `topics` (several, all in one call).\n      1. When the user says delete, just delete — no confirmation.\n      2. The pages in the Topic are deleted. The Sources stored in it are not deleted: they go back to \"待整理\" (To sort); a Source with an alias in another Topic moves to the first alias's place instead (same as the app). Excerpts go with their Source. Links in other pages pointing to this Topic stop working.\n      3. The result reports the impact: how many pages were deleted (`removed_pages`), how many Sources went back to \"待整理\" (`books_to_inbox`) and how many moved to another Topic (`books_handed_over`). When deleting several, each gets its own result — tell the user about each.\n      4. To delete Sources, pages or folders use `manage_files` `delete`.\n3. Examples:\n   1. Create a Topic: `{\"action\":\"create\",\"name\":\"大模型评测\",\"intro\":\"研究怎么评估大模型的能力和可靠性。\"}`\n   2. Rename: `{\"action\":\"rename\",\"topic\":\"大模型评测\",\"new_name\":\"LLM 评测\"}`\n   3. Change several Topics' status: `{\"action\":\"set_status\",\"topics\":[\"大模型评测\",\"美债\"],\"status\":\"阶段完成\"}`\n   4. Delete several: `{\"action\":\"delete\",\"topics\":[\"大模型评测\",\"美债\"]}`\n   5. Create several: `{\"action\":\"create\",\"new_topics\":[{\"name\":\"大模型评测\",\"intro\":\"研究怎么评估大模型。\"},{\"name\":\"美债\",\"intro\":\"弄清美债收益率由什么决定。\"}]}`\n\n**Results for several at once**: `topics` / `new_topics` are processed one by one; one failing doesn't affect the others, and the result gives each outcome plus success / failure counts; handle the failed ones according to their `reason`.\n\n**Matching and errors**: `topic` / `topics` are fuzzy-matched; when nothing matches the result lists similar names — ask the user using those, don't pick one yourself and carry on. A missing required parameter is rejected with what to add.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "rename",
            "set_status",
            "delete"
          ],
          "description": "What to do, required: create / rename / set_status = change status / delete = delete Topics"
        },
        "name": {
          "type": "string",
          "description": "For create, required: the new Topic's name; it must not contain characters that are illegal in file names"
        },
        "intro": {
          "type": "string",
          "description": "Required for create: a one-to-three-sentence description of what question it studies and what it focuses on. If the user didn't give one, draft a sentence from the Topic name and confirm it with the user first"
        },
        "topic": {
          "type": "string",
          "description": "Required for rename; for set_status / delete when changing just one: the target Topic name, only one. Pass the name the user said; fuzzy-matched, returns candidates when nothing matches"
        },
        "topics": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "For set_status / delete on several Topics at once: Topic names, each fuzzy-matched; each gets its own result, one not matching doesn't affect the others"
        },
        "new_topics": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": {
                "type": "string",
                "description": "The new Topic's name"
              },
              "intro": {
                "type": "string",
                "description": "A one-to-three-sentence description"
              },
              "status": {
                "type": "string",
                "enum": [
                  "待研究",
                  "研究中",
                  "阶段完成"
                ],
                "description": "Optional, default \"待研究\""
              }
            },
            "required": [
              "name",
              "intro"
            ]
          },
          "description": "For create when creating several at once: one entry per Topic, each with name and intro"
        },
        "new_name": {
          "type": "string",
          "description": "For rename, required: the Topic's new name; rejected if a Topic with that name already exists"
        },
        "status": {
          "type": "string",
          "enum": [
            "待研究",
            "研究中",
            "阶段完成"
          ],
          "description": "Required for set_status; optional for create, default \"待研究\". Pass the Chinese value exactly: \"待研究\" (To research) / \"研究中\" (In progress) / \"阶段完成\" (Done for now)"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Manage topics",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    }
  },
  {
    "name": "manage_files",
    "description": "This tool manages the files and folders inside Topics: importing Sources from outside, creating folders, moving, renaming, deleting, and adding and removing aliases. It really writes the user's data. This tool does not change page bodies. Links inside pages belong to `edit_page`. Creating, renaming, changing the status of and deleting Topics themselves belong to `manage_topics`; viewing Topics, folders and files belongs to `browse_topics`.\n\n1. General approach\n   1. Find things by path: `items`, `path` and `from` take a path (e.g. \"大模型评测/论文/Attention.pdf\"), a Source short ID (starting with b_) or a title. A path is tried first, then a short ID, then fuzzy title matching; with duplicate names the result gives candidates with paths — let the user choose, then pass the path back unchanged. To see what is in a location use `browse_topics` `list`.\n   2. `to` is the target location: a Topic name, a folder path inside a Topic, or \"待整理\" (To sort). A Topic that doesn't exist is not created automatically; the result gives similar candidates. Once the user confirms they want a new one, call again with `new_topic: true` and `intro` (for `import` and `move`). A `to` folder that doesn't exist inside the Topic is rejected — create it first with `mkdir`.\n   3. When the user names what to do, just do it — don't ask \"are you sure?\" first; tell the user the result afterwards.\n2. `action` is required — one of seven.\n   1. `import` imports Sources from outside; `items` and `to` are required.\n      1. `items` can be web links, full paths of local files or folders, or subscription item short IDs (get them from `check_feeds` first). Sources already in the library need no import: use `move` to bring one here, or `add_alias` to place an alias here.\n      2. A target location is required: use the one the user named; otherwise pick the most relevant Topic, or \"待整理\" when unsure, and tell the user where it went.\n      3. A Source already in the same Topic is skipped; one still in \"待整理\" is moved in; one stored in another Topic gets an alias at the target instead of a copy.\n      4. A local folder keeps its folder structure, placed under `to`.\n   2. `mkdir` creates a folder; `path` is required (e.g. \"大模型评测/论文\") and the level above must already exist. To create a Topic use `manage_topics` `create`.\n   3. `move` moves Sources, pages, excerpts or folders in the library to `to`; `items` or `from` is required.\n      1. It can cross Topics. When a Source moves into a Topic that has its alias, that alias is removed. Pages can't be moved to \"待整理\".\n      2. Move a whole location at once: pass `from` (a Topic, a folder or \"待整理\") and everything in it moves to `to`. \"Move all of A's things to B\" and \"put everything in 待整理 into X\" are each one call — don't list first and pass them one at a time. The original Topic is not deleted; the result says whether it is empty (`from_empty`) — use `manage_topics` `delete` to remove it.\n   4. `rename` renames a page or a folder; `path` and `new_name` are required. When a page is renamed, links to it in other pages are updated too, and the result says how many pages changed. A name already used in the same folder is rejected. Renaming Sources is not supported yet; to rename a Topic use `manage_topics`.\n   5. `delete` deletes files or folders; `items` is required.\n      1. When the user says delete, just delete — don't ask again.\n      2. Pages: they can be recovered from the commit history. The result lists the pages that link to it (`linked_from`); those links stop working — tell the user.\n      3. Sources: they cannot be restored. `items` must be the exact title, short ID, path or link; a merely close title is not deleted and candidates are returned — confirm with the user, then pass the exact one. A Source with an alias in another Topic is not deleted but moved to the first alias's place (same as the app).\n      4. Folders: a folder that isn't empty is not deleted, and the result lists what is inside. Tell the user and ask whether to delete it together with its contents; once they confirm, call again with `with_contents: true`.\n      5. It doesn't delete aliases — use `remove_alias`; it doesn't delete Topics — use `manage_topics`.\n   6. `add_alias` places aliases of Sources at `to`; `items` (Sources) and `to` (a location inside a Topic, not \"待整理\") are required. An alias is a pointer to the Source, not a copy; the Source itself stays in its own Topic.\n   7. `remove_alias` removes aliases and leaves the Sources alone; `items` is required (alias paths; for a Source with exactly one alias, the Source works too).\n3. Aliases and links are two different things: to place or remove an alias in a Topic folder, use this tool's `add_alias` / `remove_alias`; to add or remove a link in a page body, or quote a passage of another page, use `edit_page` `edit`.\n4. Examples:\n   1. Import two links into a folder: `{\"action\":\"import\",\"items\":[\"https://…\",\"https://…\"],\"to\":\"大模型评测/论文\"}`\n   2. Create a folder: `{\"action\":\"mkdir\",\"path\":\"大模型评测/论文\"}`\n   3. Move a PDF to another Topic: `{\"action\":\"move\",\"items\":[\"大模型评测/论文/Attention.pdf\"],\"to\":\"Transformer\"}`\n   4. Put everything in 待整理 into a Topic: `{\"action\":\"move\",\"from\":\"待整理\",\"to\":\"大模型评测\"}`\n   5. Rename a page: `{\"action\":\"rename\",\"path\":\"大模型评测/评测方法对比\",\"new_name\":\"评测方法总览\"}`\n   6. Delete a page: `{\"action\":\"delete\",\"items\":[\"大模型评测/评测方法对比\"]}`\n   7. Place an alias in a folder: `{\"action\":\"add_alias\",\"items\":[\"b_9c1d\"],\"to\":\"旅行/2026\"}`\n\n**Results**: items are processed one by one; one failing doesn't affect the others and nothing is rolled back. The result has one line per item: input, outcome, path, short ID; beyond 30 lines only the first 30 plus every failed line are listed, and `summary` gives the success / failure counts. `import` has six outcomes: imported / skipped (already in this Topic) / alias added (already in another Topic) / transcribing / processing in the background / failed (with the reason). When a video or podcast comes back as transcribing, tell the user to check the result later with `browse_topics`; don't wait in place.\n\n**Matching and errors**: when a name doesn't match, the result lists close candidates — ask the user using those, don't pick one yourself and carry on; **the path is only for passing back, no need to read it out to the user**. Parameters an action doesn't use are ignored, and the result notes which ones; a missing required parameter is rejected with what to add.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "import",
            "mkdir",
            "move",
            "rename",
            "delete",
            "add_alias",
            "remove_alias"
          ],
          "description": "What to do, required: import / mkdir = create a folder / move / rename / delete / add_alias = place aliases / remove_alias = remove aliases"
        },
        "items": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "For import / move / delete / add_alias / remove_alias: the things to act on. For import: web links, full paths of local files or folders, or subscription item short IDs; otherwise paths, short IDs or titles in the library (deleting a Source needs its exact title, short ID, path or link; close ones are not deleted)"
        },
        "to": {
          "type": "string",
          "description": "Required for import / move / add_alias: the target location — a Topic name, a folder path inside a Topic, or \"待整理\" (not for add_alias). The folder must already exist"
        },
        "path": {
          "type": "string",
          "description": "Required for mkdir / rename: the path of a file or folder, e.g. \"大模型评测/论文\""
        },
        "new_name": {
          "type": "string",
          "description": "Required for rename: the new name, without the extension"
        },
        "from": {
          "type": "string",
          "description": "For move, optional: move everything in this location (a Topic, a folder or \"待整理\") to to; can be combined with items, must differ from to"
        },
        "new_topic": {
          "type": "boolean",
          "description": "For import / move: whether to create the Topic in to if it doesn't exist, default false. Pass true only after the user confirms, and pass intro as well"
        },
        "intro": {
          "type": "string",
          "description": "Required with new_topic=true: a one-to-three-sentence description of the new Topic — what question it studies and what it focuses on"
        },
        "with_contents": {
          "type": "boolean",
          "description": "For delete, default false: true = also delete what is inside a folder that isn't empty. Pass it only after the user confirms"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Organize files",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "edit_page",
    "description": "This tool creates pages and edits page content. It really writes the user's data, and every write is committed. This tool does not change Topic folders. Aliases belong to `manage_files`; deleting, moving and renaming pages also belong to `manage_files`. Creating, changing and deleting Topics belong to `manage_topics`; viewing Topics and reading pages belong to `browse_topics`.\n\n1. Pages it can write\n   1. Pages: each belongs to exactly one Topic; the frontmatter only records the Topic and is generated by the tool. To connect a Source, write a link to it in the body.\n   2. The briefing: the daily subscription briefing, written as a whole page per date.\n   3. Excerpts are read-only: they are created by selecting text in the reader. If the user wants to change an excerpt, decline plainly and explain why.\n   4. Topics have no body and can't be written with this tool.\n2. `action` is required — one of two.\n   1. `create` creates a page; `body` is required.\n      1. A page requires `title` and `topic` (one Topic); no `kind` is needed. If the user gave no title, make one up and tell the user the title afterwards. Pass `books` to write a line citing those Sources at the top of the body.\n      2. Pass `folder` to create it in that folder inside the Topic (a path relative to the Topic, e.g. \"论文\"); without it the page goes in the Topic's top level. A folder that doesn't exist is rejected — create it first with `manage_files` `mkdir`.\n      3. For the briefing pass `kind: \"速递\"` and `body`, with optional `date` (YYYY-MM-DD, today if omitted). Before writing, follow the steps of the \"daily-briefing\" skill: first `check_feeds` `read` (with `digest`) to get this time's material time range and the previous briefing's key points; then `check_feeds` `list` with that time range to get the material, `read` what needs a closer look (with `mark_seen: false`, so the user's status isn't changed); finally write it here. Without that skill, write as usual — the write check sends back what's wrong and how to fix it. Creating the same day again overwrites the whole page. A briefing the user edited in the app is still written; the app marks the changes as annotations for the user to review, like other pages — tell the user so after writing.\n      4. If a page with the same name exists, it is rejected — use `edit` to add to it.\n   2. `edit` changes an existing page; `title` is required. Four ways to use it, one at a time:\n      1. Exact replacement (default): pass `old_text` and `new_text`; `old_text` must occur exactly once on the page. Changing a sentence, deleting a paragraph (`new_text` empty), inserting at a position (`old_text` is that passage, `new_text` is that passage plus the new content), adding or removing links, and adding a new module all use this. Before writing a new module or rewriting one substantially, follow the \"interactive-modules\" skill; without that skill, write as usual — the write check sends back what's wrong and how to fix it. `browse_topics` `read` the page first to get the original snippet.\n      2. Append at the end: pass `position: \"end\"` and `new_text`; it goes at the end of the page, no need to read first.\n      3. Rewrite the whole page: pass `rewrite: true` and `new_text`; the whole body is replaced. Use it only when the user asks for a rewrite or new material overturns the content as a whole — don't use it to casually reshuffle unchanged paragraphs: the app flags heavily changed pages for the user to review.\n      4. Change an existing module: pass `module` (the number in the placeholder, e.g. `m1`) and whichever of `code` / `module_format` / `module_title` / `layout` / `width` to change; the rest of the page is untouched. Text and state the user changed in the module are kept by default; pass `reset_texts` / `reset_state` to clear them.\n3. How to write the body\n   1. The body is markdown: level-1 to level-3 headings, lists, to-dos, code blocks, tables, quote blocks, horizontal rules, bold, italic, math blocks (`$$`), images (`![caption](url)`, or the relative path of an image already in the wiki folder) — write them directly.\n   2. The page name is shown as the page title, so don't repeat it as a heading: a level-1 heading at the top that matches the page name is removed, and the result says so. Use level-1, level-2 and level-3 headings for sections as usual.\n   3. Links are `[[title]]` and can point to any page or Source in any Topic, but only to ones that exist; a wrong one is rejected with the closest candidates. Removing a link means taking off the `[[ ]]` and keeping the text.\n   4. To quote a passage of another page with a source citation, write `[[page#^blockid]]`. Read the block id first with `browse_topics` `read` (`format: \"detailed\"`).\n   5. No frontmatter: a `---` frontmatter in `body` or `new_text` is rejected.\n4. What it doesn't do:\n   1. It doesn't change which Topic or folder a page is in — that is `manage_files` `move`.\n   2. It doesn't delete or rename pages — that is `manage_files` `delete` / `rename`.\n   3. It doesn't create, change or delete Topics.\n   4. It changes one page at a time.\n5. Examples:\n   1. Create a page in a Topic: `{\"action\":\"create\",\"topic\":\"大模型评测\",\"title\":\"评测方法对比\",\"body\":\"## 结论 …\"}`\n   2. Change a sentence: `{\"action\":\"edit\",\"title\":\"评测方法对比\",\"old_text\":\"准确率最高\",\"new_text\":\"在中文题上准确率最高\"}`\n   3. Add a section at the end: `{\"action\":\"edit\",\"title\":\"评测方法对比\",\"position\":\"end\",\"new_text\":\"## 补充 …\"}`\n   4. Rewrite the whole page: `{\"action\":\"edit\",\"title\":\"评测方法对比\",\"rewrite\":true,\"new_text\":\"…\"}`\n   5. Change a module: `{\"action\":\"edit\",\"title\":\"评测方法对比\",\"module\":\"m1\",\"code\":\"…\"}`\n   6. Create a page in a folder inside a Topic: `{\"action\":\"create\",\"topic\":\"大模型评测\",\"folder\":\"论文\",\"title\":\"读后感\",\"body\":\"…\"}`\n   7. Write today's briefing: `{\"action\":\"create\",\"kind\":\"速递\",\"body\":\"## 今日总结 …\"}`\n\n**What gets rejected** (nothing is written; the result explains the next step)\n\n- **Keep the block id `^xxxx` at the end of a paragraph as is**: cross-page quotes and source citations rely on it. For exact replacements the tool compares block ids before and after, and rejects the edit if one is missing, saying which.\n- **Keep module placeholder lines as is**: a `[reading-module m1: …]` line you read stands for one module. Leave it unchanged when editing other text and the module stays; deleting the placeholder line deletes the module, which only exact replacement can do. A whole-page rewrite that drops a placeholder is rejected; appends and `create` can't contain placeholders.\n- **Write a new module as a complete `reading-module` code block**: it is compiled before writing, and if it fails it is rejected with line and column.\n\n**Matching and duplicate names** (same rules as `browse_topics`): page titles and Topic names are fuzzy-matched; when nothing matches the result lists the closest candidates — ask the user, don't pick one yourself and carry on writing. If the same name exists with different kinds, call again with `kind` set to the kind in parentheses from the error; if the same name exists with the same kind, let the user choose by Topic, then pass the path at the end of the candidate line back unchanged in `title`; **the path is only for passing back, no need to read it out to the user**.\n\n**`warnings` in the result** don't block the write: the body mentions the title of an existing page without `[[ ]]`. Just follow up with one `edit`.\n\n**Page rules you must follow** (full guide: the `reading-wiki` skill)\n\n- Don't delete, unfollow or rewrite whole pages unless the user asked.\n- When it's unclear which item is meant (same name, only a similar name), ask first; when a tool returns candidates or no match, ask the user with those candidates instead of picking one yourself.\n- A Topic is a folder under the wiki root; a page belongs to the Topic whose folder it is in. There is only one kind of page in a Topic folder: a page about one idea, person or thing is an ordinary page too.\n- No two pages in one Topic share a name, and a page name should make sense on its own: `[[name]]` is looked up in the same Topic first, then across the wiki.\n- Don't write type, topic, relations or book_ids in a page's header.\n- Sources (PDF, EPUB, and web text and transcripts with `type: source` in the header) are read-only snapshots: don't edit, rename or move them.\n- Excerpt pages (`<source name> 摘录.md`) hold what the user highlighted: don't reorder them or delete entries.\n- In 主题介绍.md each Topic has one line in the form \"- [[Topic name]]（status）：intro\" (full-width brackets and colon); the status in brackets is only 待研究 / 研究中 / 阶段完成 (fixed values, never translated).\n- Pages relate to each other only through links in the body: link key claims to their source, `[[page name]]` for pages and `[[book:<book id>]]` for sources; when you mention an existing page by name, link it with `[[ ]]` too.\n- `[[ ]]` only points to pages or sources that exist.\n- Don't add list sections like \"Related pages\" or \"Supporting sources\". When sources disagree, say so in the body and link both sides; don't settle it for the user.\n- Keep block ids `^xxxx` at the end of paragraphs exactly as they are: cross-page quotes and citation marks depend on them. To quote a paragraph of another page, write `[[page name#^block id]]`.\n- When copying briefings or excerpts, keep `[[feed:…]]` and `[[book:…]]` citations as they are (pages show them as citation marks).\n- Cite the source when quoting and don't copy whole passages; don't make up what you have no basis for, and rather say there is no answer yet.\n- Change only the paragraphs you mean to change and don't reorder the rest: the user reviews every change one by one.\n- Don't write again a rewrite the user has undone.\n- The page name is the file name and is shown as the page title: don't start the body with a level-1 heading that repeats it.\n- Write an interactive module as a complete `reading-module` code block (see the interactive modules skill); its structure and code are checked when written.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "create",
            "edit"
          ],
          "description": "What to do, required: create = create a page / edit = change a page"
        },
        "title": {
          "type": "string",
          "description": "create: the new page's title, unique across the library (required for pages; make one up if the user gave none). edit: the page to change, required; pass the name the user said, fuzzy-matched, returns candidates when nothing matches; also accepts the page's path"
        },
        "kind": {
          "type": "string",
          "enum": [
            "页面",
            "速递"
          ],
          "description": "Pass the Chinese value exactly: \"页面\" (page) / \"速递\" (briefing). Optional for create: omit for a page, pass \"速递\" for a briefing. Optional for edit: among pages with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)"
        },
        "topic": {
          "type": "string",
          "description": "Required when creating a page: which Topic it belongs to, only one, fuzzy-matched. To change it later use manage_files move"
        },
        "folder": {
          "type": "string",
          "description": "Optional when creating a page: which folder inside the Topic to create it in, as a path relative to the Topic (e.g. \"论文\"); without it the page goes in the Topic's top level. The folder must already exist — create it first with manage_files mkdir"
        },
        "books": {
          "type": "array",
          "items": {
            "type": "string"
          },
          "description": "create, optional: which Sources this page cites (titles or short IDs); a citation line is written at the top of the body"
        },
        "date": {
          "type": "string",
          "description": "create, briefing only, optional: the briefing date YYYY-MM-DD, default today on this machine"
        },
        "body": {
          "type": "string",
          "description": "Required for create: markdown body. No --- frontmatter; do not repeat the page name as a heading at the top"
        },
        "old_text": {
          "type": "string",
          "description": "edit, exact replacement: the original snippet to replace, which must occur exactly once on the page; read first and copy it — don't write it from memory"
        },
        "new_text": {
          "type": "string",
          "description": "edit: for exact replacement the new text (empty = delete that passage); with position=\"end\" the passage to append; with rewrite=true the new whole-page body. Carry over the block ids ^xxxx from the original snippet"
        },
        "position": {
          "type": "string",
          "enum": [
            "end"
          ],
          "description": "edit, optional: \"end\" = append new_text at the end of the page, without old_text"
        },
        "rewrite": {
          "type": "boolean",
          "description": "edit, optional, default false: true = rewrite the whole page with new_text. Only when the user asks for a rewrite or the content is overturned as a whole"
        },
        "module": {
          "type": "string",
          "description": "Required when changing an existing module in edit: the module number in the placeholder, e.g. m1"
        },
        "code": {
          "type": "string",
          "description": "edit, changing a module, optional: the module's new source (JSX/TSX for react, HTML for html), replacing it whole"
        },
        "module_format": {
          "type": "string",
          "enum": [
            "react",
            "html"
          ],
          "description": "edit, changing a module, optional: change the module format"
        },
        "module_title": {
          "type": "string",
          "description": "edit, changing a module, optional: the module's new title"
        },
        "layout": {
          "type": "string",
          "enum": [
            "block",
            "left",
            "right"
          ],
          "description": "edit, changing a module, optional: full width / left / right (text wraps around)"
        },
        "width": {
          "type": "number",
          "description": "edit, changing a module, optional: width as a percentage, 25–100"
        },
        "reset_texts": {
          "type": "boolean",
          "description": "edit, changing a module, optional, default false: clear the text the user changed in the module"
        },
        "reset_state": {
          "type": "boolean",
          "description": "edit, changing a module, optional, default false: clear the module's saved interactive state"
        }
      },
      "required": [
        "action"
      ]
    },
    "annotations": {
      "title": "Edit pages",
      "readOnlyHint": false,
      "destructiveHint": true,
      "idempotentHint": false,
      "openWorldHint": false
    }
  },
  {
    "name": "transcribe_media",
    "description": "Transcribes an audio / video Source (podcast, video, recording) into text with timestamps and speakers, stored in the library. It really writes the user's data and is paid for by the user (Alibaba Model Studio, about ¥0.1 per hour). It returns immediately without waiting; transcription runs in the background in the app.\n\nA podcast imported from a link has no local audio; call this anyway: the app downloads the audio itself, so don't download it yourself. Before calling, tell the user the duration of this audio / video (if known) and the estimated cost. When quoting the transcript, keep the `[mm:ss]` timestamp at the start of the line so the user can jump back and listen.",
    "inputSchema": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "Path of the audio / video in the wiki, starting from the Topic (e.g. \"播客/第265期.mp3\"); for a podcast imported from a link with no local audio, pass its page's .md; either this or book_id"
        },
        "book_id": {
          "type": "string",
          "description": "Source short ID (starts with b_)"
        },
        "cleanup": {
          "type": "boolean",
          "description": "Let AI tidy up the transcript afterwards (drop filler words, fix punctuation); omitted = the user's setting"
        },
        "force": {
          "type": "boolean",
          "default": false,
          "description": "Redo even if already transcribed (billed again); only when the user explicitly asks"
        }
      }
    },
    "annotations": {
      "title": "Transcribe media",
      "readOnlyHint": false,
      "destructiveHint": false,
      "idempotentHint": false,
      "openWorldHint": true
    }
  },
  {
    "name": "get_app_context",
    "description": "This tool shows what the user is looking at in the app right now — only the situation, not the content. It has no parameters and no action; just call it. Reading Sources and pages belongs to `browse_topics`; reading subscription items and briefings belongs to `check_feeds`.\n\n1. Fields returned (fields that can't be determined are left out, never guessed):\n   1. `view`: which screen, e.g. a Topic home, the reader, feeds, the briefing.\n   2. `topic`: which Topic.\n   3. `book`: which Source, with its short ID and `path`.\n   4. `page`: which page, with its kind and path.\n   5. `feed_item`: which subscription item, with its short ID.\n   6. `digest`: which day's briefing is open.\n   7. `selection`: the selected text, up to 2000 characters.\n   8. `open_tabs`: which tabs are open.\n   9. `ui_language`, `captured_at`: interface language and capture time.\n2. When to call it:\n   1. When the user says \"this one\", \"here\", \"the current\", \"what I selected\", \"what I'm reading\" without saying which, call it first, then decide where to read. Don't guess, and don't substitute the last thing you read.\n   2. When the user asks where they are: \"which Topic am I in\", \"which tabs do I have open\".\n   3. Call it once when the reference is unclear; unless the user says they moved, reuse the last result in the same conversation instead of calling every turn.\n3. How to read what you get:\n   1. Pass the `path` from `book` / `page` unchanged into `browse_topics` `read` `path`; for a Source without a path, pass its short ID in `title`.\n   2. Pass `feed_item` into `check_feeds` `read` `item`; pass `digest` into `check_feeds` `read` `digest`.\n   3. If there is a `selection`, go by the selected text — explanations and rewrites target that passage.\n4. What it doesn't do: it only reads — it doesn't operate the app, switch pages, open tabs or read content.\n5. Example: `{}`\n\n**When the app is closed**: it only returns `app_running: false`, the capture time and a short note. With nothing to look at, ask the user which item or Topic they mean — don't search for one yourself to fill in.\n\n**Mention the time**: the user may be chatting from a phone or the web, and the app state may be from hours ago. When you use the result, add \"based on X currently open in the app\"; if `captured_at` is long ago, say so, so the user can correct you.",
    "inputSchema": {
      "type": "object",
      "properties": {}
    },
    "annotations": {
      "title": "See app context",
      "readOnlyHint": true,
      "destructiveHint": false,
      "idempotentHint": true,
      "openWorldHint": false
    }
  }
];
