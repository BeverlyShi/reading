# 数据库结构与主进程命令

> 最后核实：2026-12-07（架构 v2 收尾 C2：迁移现到 v116、下一个 v117；主进程命令表按现存 `registerCommand` 重列；「谁能发 SQL」补无头 MCP；画布 / 运行时迁移的老文件名标为已删）· 更早核实 2026-10-16（概念 / 实体改成属于主题、页头 `book_ids` 退役与运行时迁移，见「单一归属」与「概念 / 实体归到主题下」；SQLite 迁移未变，下一个仍是 v108）· 更早核实 2026-10-15（审查规则重定：只审用户写过的页被外部改了正文、待审查不锁页，`moveRelState` 快照随迁移推进，见「按 rel 存的状态改键」下「审查规则」）· 更早核实 2026-09-13（主题书架合并：主题与资料多对多与未归类口径、文档归属、固定主题与旧分组标记的 localStorage 结构、主题资料文件夹界面限两层；SQLite 迁移未变）· 更早核实 2026-09-08（wikiLink 原书 target 与书籍引用上下文；主题多层资料文件夹与子树移动；主题自定义模块支持 React/HTML 与文字编辑；学习主题 TipTap 原生文件与 book_ids 契约；SQLite 迁移未变）· 画布老表
> （岛/簇/节点/边/大纲/产出物那一族）前端代码已一行不读不写，表与迁移历史原样保留、只剩 Rust 级联
> 清理会顺手清行；**写作卡片画布（`canvas_cards` v83 / `canvas_components` v84 / `canvas_templates`
> v85 / `canvas_regions` v86 / `canvas_card_media` v88）也已于 2026-08-30 随产品转向退役**，其中只有
> `canvas_cards` 那条 MCP `read_excerpts` 读路径也已于 2026-09-02 随工具面收敛删除，五张表现在
> 都无任何生产读写方，
> 详见 [canvas.md](canvas.md)。
> 主题大纲是 v90 新起的三表（`outline_nodes` / `outline_links` / `outline_versions`），与画布老表
> 那一族的「大纲」没有任何关系；v91 再用三张 presentation 表记录画布托管关系、AI 基线和锁
> （该线 2026-08 底已退役，表保留无读写），详见 [outline.md](outline.md)。
> app 内置 agent 于 2026-09-06 整体退役：v99 **真删表**——14 张 `agent_*` 与 V1 的
> `ai_conversations` / `chat_evidence` / `chat_evidence_conflicts` 一并 DROP（自子向父，一律
> `IF EXISTS`）。退役即弃数据，会话历史与证据台账不保留、没有导出路径；wiki 与画布的产物
> 不在这些表里，不受影响。下方迁移历史里的 v47 / v50 / v70 / v71 / v72 只作建表口径的历史记录。
> 下方迁移日志仍按当时落地事实记录，不因运行时代码删除而改写历史。

## 学习主题文件契约（2026-09-08）

学习主题正文保存为 wiki 根 `questions/标题.tiptap.json`，格式为 `{ format: "reading-topic", version: 1, head, doc, materials? }`：`doc` 是 TipTap 原生节点，`head` 保留完整 YAML 页头（含围栏、未知字段、注释和行尾符）。应用内身份仍使用 `questions/标题.md`，Rust 读写与列树负责映射，既有链接、引用及 SQLite 页面状态 key 不变。新主题直接创建 JSON；旧主题打开后转换并自动保存，旧 `.md` 留作备份；存在 JSON 时它是唯一事实源，读坏报错，绝不回退旧正文。删除主题同时清理原生文件和旧备份。

`head` 中的 `book_ids: ["book-id", ...]` 表达与原始资料的多对多关联。同一ID可出现于不同主题；移出主题只更新该主题字段，不移动或删除 `books`。状态与关联定点修改页头，不改变原生正文。缺省数组等价于无显式关联。

可选 `materials` 保存主题内的文件夹组织：`folders: [{ id, name, parentId }]` 数据结构不限层（主题资料根不计层），校验父目录存在且无循环；**界面限两层**（二级文件夹不提供新建文件夹、拖动不许移成第三层，`topicMaterials.exceedsFolderDepth`），存量多层数据照常读写、不迁移；移动文件夹只改其 parentId，后代及资料归属保持不变，`placements: { "book:<id>" | "wiki:<rel>": folderId | null }` 表达资料位置。缺省位于根目录；未显式设置位置的已引用知识页继承其书籍组原书位置，显式 null 表示根。删除文件夹将直接资料和子文件夹上移，不删除资料文件；同份资料在不同主题独立组织。组织信息由 `useWikiDocument` 直接传给资料栏，与正文共用自动保存、失败重试和审查保护，不参与图谱索引、不新增 SQLite 表。

`noResearchNote: true` 表示**主题没有正文**——2026-09-15（主题不再是文档）起这是唯一状态：主题只是容器，装页头与资料树，`doc` 恒为一个空段落，写东西一律写工作台里的文档（`输出/`）。新建主题（`createTopic.newTopicDocument`）就带这个标记。字段不存在 = 还没迁过的存量主题，打开时由 `services/topics/migrateTopicNote.ts` 迁一次：正文非空 → `docToMarkdown` 转成一篇文档落在 `输出/研究笔记.md`（重名依次「研究笔记 2」「研究笔记 3」…，页头 `relations.parent` 写主题，于是挂在这个主题的工作台里）→ 再 `deleteResearchNote` 清空主题；正文为空 → 只打标记。清空（`services/topics/researchNote.ts` 的 `deleteResearchNote`）读盘上最新一版改写：先把正文 `[[book:<id>]]` 引用到、页头 `book_ids` 里还没有的资料并进 `book_ids`（去重；没有要并的就不动页头），否则清空正文会把只靠正文引用挂进来的资料从主题里带走；再清空 `doc`、打标记，写回并 `markUserEdit`。顺序是先建文档再清主题：中途失败正文还在，下次打开再迁。`wikiIndex` 把标记传播为 `WikiPage.noResearchNote`，是工作台与主标签的唯一判断来源。其他写入点（改状态、改 `book_ids`、放进 / 移出资料、主题改名、补块 id、审查拼块）都是整份信封展开后改一处写回，标记随之保留；自动保存写主题前会读一次盘，盘上带标记而要写的这一版不带（挂载时读进来的旧正文）就不写、改用盘上那份当基线。Rust `validate_topic_document` 只校验必需字段，packages/core、packages/mcp 不解析主题 JSON，均不受影响。

`wikiLink` 仍是行内节点：页面 `target` 保存完整 rel、`alias` 显示标题；原书 `target` 使用 `book:<id>`。可选 `bookId` 属性仅保存选取时的书籍上下文，缺省 null，不复制页面、不写入 `book_ids`。`wikiIndex` 直接从原生节点提取 `referenceBooks`（同一目标取首次带上下文的引用），正文原书目标保留在 `linkNames`，不计入悬空 wiki 链接；图谱从这些原书目标派生 link 边。删除／撤销正文引用会同步更新资料栏与图谱。书名分组属于视图投影，不落为 `materials.folders`。

`nativeTopic.ts` 定义原生 envelope，`topicDocument.ts` 提供旧内容迁移与 schema 校验，`frontmatter.ts` 生成只读 Markdown 投影。索引摘要和链接使用投影，编辑保存和逐段审阅直接操作 JSON；磁盘读取、编辑归属和审阅快照均使用原始文件字符串。`frontmatter.ts` 解析为 `WikiMeta.bookIds`，`wikiIndex.ts` 传播为 `WikiPage.bookIds`；反向写页头只有一个出口 `serializeWikiMeta`（与 `toWikiMeta` 互为往返，serialize 出来的文本解析回去逐字段相等；`metaFields` 给出这份页头本来有哪些字段，定点改写按原样写回，不凭空补字段），MCP 写页头也走它，不让模型手写 YAML。摘录页的单值 `book_id` 及旧主题正文链接继续生效。关系图由主题的 `bookIds` 增加到原书的关联边。

### 单一归属（2026-10-10；2026-10-16 概念 / 实体并入）

**原文（书 / 资料）与摘录是导入的材料；总结（`输出/` 下 `type=output` 的文档）、概念、实体是用户写的东西。
原文、总结、概念、实体都只属于一个主题。** 别的主题想用它，只能在正文里引用
（`[[…]]` / `[[book:…]]` / 引用块），**引用不算归属**——引用关系只用于地图连线、反链、`[[` 菜单的「本篇引用」、共享横幅。

- **唯一真源**：原文 = 主题页头 `book_ids`；总结 / 概念 / 实体 = 页头 `topic: 主题名`（单值；2026-10-17 需求四起，
  此前是 `relations.parent`，见下面「页头去掉页面关系」）。App 写入一律经 `frontmatter.setPageTopic`。
- **总结一定有主题**：不允许「移出到无处」，只能换主题或删除。**原文可以不属于任何主题** = 「未归类」。
  App 里新建的概念 / 实体一定写一个主题；只有迁移推不出主题的老页没有 `topic`，地图上落进已有的「未归类」区。
- **概念 / 实体与原文之间只有引用**：正文里的 `[[book:<id>]]` 或引用块 `:::excerpt{src=book:<id> …}`。概念 / 实体页头的
  `book_ids` **退役**（读侧一律不认，残留的由下面的迁移改成正文书引用行）；摘录页的单值 `book_id`、主题页的 `book_ids` 不变。
  **书引用行**：新建（`createKnowledgePage({ bookIds })`）与迁移写在正文开头的一行，每本书一个 `[[book:<id>]]`、同一行空格隔开
  （`createKnowledge.bookReferencesLine`，如 `[[book:A]] [[book:B]]`），与总结开头那行 `[[book:B]]` 同一副写法，地图上是 link 边。
- 名字仍然全库唯一（trim 后不分大小写），规则不变。
- **读侧**：`buildBookTopicIndex`、`topicMaterialBookIds`、`pageTopicRels`（旧名 `outputTopicRels` 保留为别名）/ `topicOutputs` /
  `topicKnowledge`（本主题的概念 + 实体，最近编辑在前）都只看页头；`exclusiveTopicOutputs` = 这个主题的全部总结 + 概念 + 实体
  （删除主题连带删除、确认框计数），`exclusiveTopicBookIds` / `exclusiveBookIdsForTopics` 在单一归属下即「这个主题的全部」，函数名保留。
  地图区域（`topicRegions.nodeTopics`）同口径：原文与总结 / 概念 / 实体只按「主题 → 它」的 includes 边归属，被别的主题引用的落在它自己所属主题的区域，
  未归类原文与没主题的概念 / 实体不进任何区域（`mapPlacement` 按引用贴近或进「未归类」）。
  `collectBookKnowledge` 的概念 / 实体组 = 自己正文引用了这本书 ∪ 与引到这本书的总结直接相连；`buildKnowledgeUsage`（共享横幅）=
  所属主题 ∪ 正文链到它的主题页 ∪ 正文链到它的、有主题的总结 / 概念 / 实体所在的主题，不再经书推算；`booksUsingKnowledge` 遍历总结引到的书
  并上这一页自己正文引用的书。
- **写入口都已收口**：
  - 原文：`services/topics/setBooksTopics.ts` 的 `moveBooksToTopic(root, bookIds, targetRel | null)` 是「放进主题」的唯一写法
    （从所有含这些书的主题摘掉再放进目标，`null` = 移回未归类，可由 `revertBooksTopics` 撤销）；放进主题弹窗（单选）、
    阅读器页头「放进「主题」」、新建主题并放入、主题工作区「添加资料」、MCP `manage_topics move` 都走移动语义。
    `setBooksTopics` 只剩移出与撤销在用，`addRels` 超过一个直接拒。
  - 总结 / 概念 / 实体：MCP `manage_topics move` 只认一个目标主题、不能挪到「未归类」（`edit_page set_meta` 只剩 `topic`，批 4 下架）；
    App 内新建只写一个主题。
- 2026-10-10 核查过真实数据：没有 parent ≥2 的页面、没有同时在多个主题 `book_ids` 里的书、也没有只靠正文链接挂在主题下的文档，
  所以总结与原文没做数据迁移；概念 / 实体 2026-10-16 并入时有存量，迁移见下节。

### 页头去掉页面关系（2026-10-17，需求四，运行时迁移）

页头的 `relations`（parent / children / related / depends_on / conflicts_with）退役。页面之间的关系只剩正文 `[[链接]]`；
归属是总结 / 概念 / 实体页头单独一行 `topic: 主题名`（`WikiMeta.topic`，索引 `WikiPage.topic`）。主题页只留 `book_ids`，摘录只留 `book_id`。

- **读**：`frontmatter.toWikiMeta` 先读 `topic:`，没有就拿老页头 `relations.parent` 第一个顶上（迁移前也能正确归属）；
  `meta.legacyRelations` / `WikiPage.legacyRelations` 标出页头还带 relations 块的页，`legacyRelations(text)` 给迁移读五组老值。
- **索引反链只来自正文链接**；`topic` 是归属不是链接，不进反链。主题改名因此另扫一遍「`topic` 写着旧名」的页（`topicStats.pagesNamingTopic`），
  `renameTopic.rewriteFrontmatterRefs` 改页头 `topic`（迁移前的老 relations 值也照改）。
- **地图连线**三种：正文链接 `link`、主题收录 `includes`（主题 → `book_ids` 的书，主题 → 页头 `topic` 写它的总结 / 概念 / 实体）、
  摘录挂原文 `book`。父子 / 相关 / 依赖 / 冲突四种线、冲突红线与矛盾提示条一并下线；右栏「相关概念」只看出链 + 入链。
- **写**：`setPageTopic` 只改 `topic` 那一行，顺手去掉老 relations 的 parent（另外四种都空就整块去掉，还有值的留给迁移）。
  新建模板（主题 / 摘录 / 概念实体 / 总结）都不再写 relations。
- **迁移**：知识库服务里的内容迁移器，内容版本 1（`packages/core/src/service/migrations/relations.ts`，见
  [knowledge-service.md](knowledge-service.md) 第 8 节）。逐页：总结的 parent 里第一个是主题的写成 `topic`（页头已有 `topic` 以它为准，
  都不是主题就留第一个）；其余非空的老关系值（parent 里多出来的、另外四种）去重后写成正文末尾一行「相关：[[A]]、[[B]]」
  （英文界面「Related: …」），原生主题文件追加成 doc 末尾一段；整块 relations 删掉。改写经意图日志先推指纹再写盘（不算用户编辑、不出批注），
  一轮写完只提交一次「wiki: 页头去掉页面关系（迁移）」。可重复跑；有页失败版本不前进，下次启动再迁。
  老迁移（内容总结、概念 / 实体归主题）也改写 `topic`，parent 里不是主题的名字同样进正文「相关」一行，几个迁移先后怎么跑都对。

### 概念 / 实体归到主题下（2026-10-16，运行时迁移）

> 2026-12 起：这两个界面 hook（`useKnowledgeTopicMigration` / `useSourcePageMigration`）与 `services/topics/migrate*.ts` 已删，内容迁移统一由知识库服务的
> 内容迁移器做（[knowledge-service.md](knowledge-service.md) 第 9 节）；2026-12-03 起概念 / 实体页整体取消（PR #777）。下面是当时的口径，留作历史。

当时 App 级 `hooks/useKnowledgeTopicMigration.ts` 在 wiki 根与索引就绪、且没有待迁的内容总结时，
对 `services/topics/migrateKnowledgeTopics.ts` 认出的待迁页逐页读盘改写（无 schema 迁移）：

- **a. `book_ids` → 书引用行**：页头 `book_ids` 里正文（含引用块）还没引到的书写成正文开头的书引用行，删掉 `book_ids` 行。
  不受下面的标记限制，每次开 app / 文件树刷新都扫，兜底 MCP 还按旧口径写 `book_ids` 的页。
- **b. 已有主题**：parent 里只留第一个主题、排最前，指向非主题的值保留在后。
- **c. 推主题**（每个 wiki 根只做一次，记在 localStorage `wenji.knowledgeTopicMigrated:<root>`，读写包 try/catch）：没有主题的页按旧口径
  给每个主题打分——主题页正文链接它 +1、属于该主题的每篇总结正文链接它 +1、它（改写前）`book_ids` 里属于该主题的书（`buildBookTopicIndex`）各 +1；
  取最高分，平分按主题标题 zh 排序取第一；都是 0 就留 `parent: []`。这一轮有页失败（或被跳过）就先不记标记，下次再推。
- 改写不算用户编辑：`noteAppRewrite` 把指纹推到改写后（指纹仍是改写前那版时），审查快照用同一组参数改写一遍，加的书引用行不成待审查。
  幂等（改完再跑什么都不变）；单页失败 toast.error、本次会话不再重试；主题归属变了（b / c）toast「已把概念和实体归到主题下」，
  只做了 a 的不提示（MCP 写页时的后台整理）。

### 主题书架合并后的口径（2026-09-13）

- **主题与资料**：一份资料属于哪个主题 = 主题页头 `book_ids`（`services/wiki/topicBookIndex.ts` 的 `buildBookTopicIndex`，
  单一归属见上节），侧栏计数、资料列表「所在主题」、主题工作区资料栏、订阅「已收录到 X」都用这一份。
  **未归类** = 在这张索引里没有条目的书（包括刚导入、订阅收录、插件 / MCP 导入的全部新资料）；未读 = `books.first_opened_at IS NULL`。
  放进 / 移出只改 `book_ids`（移出顺手清 `materials.placements` 对应项），正文引用不动——引用不算归属。
- **文档归属**（用户可见文案 2026-09-15 起叫「文档」，目录名 `输出/` 与类型 id `output` 不变）：文档是 `输出/` 下的 Markdown，属于哪个主题只看它的**页头 `topic`**
  （2026-10-17 前是 `relations.parent`；`topicStats.ts` 的 `pageTopicRels`；`topicOutputs` = 页头归属到该主题的 output 页），正文里链到主题页的 `[[…]]` 只是引用。
  不另存别的归属字段。新建文档只写页头 `topic: 主题标题`，正文留空。
  删除主题时一并删除它的文档以及属于它的概念 / 实体（`exclusiveTopicOutputs`，2026-10-16 起含概念 / 实体）。
  在工作台删除单篇文档 = 删掉这个文件（`wiki_delete_file`，自带一次 git 提交），**不级联**：链到它的页面原样留着，链接变悬空。
  文档的标题就是文件名，改名（`renameOutput`）= 以同内容建 `输出/{新名}.md` → 按 `backlinks` 逐页改写指向旧文档的链接
  （口径同主题改名，某页失败跳过不回滚）→ 删旧文件；每步照 Rust 命令各自提交 git。只差大小写的改名不支持：`wiki_create_file`
  靠 `symlink_metadata` 判重，大小写不敏感的盘上会报「已存在」而停下，但前端仍一律拒绝，不把数据安全押在文件系统上。
  主题改名时全库指向旧主题的链接（`[[…]]`、`[文字](路径.md)`、页头 `topic`、原生 wikiLink / link 标记）一起改写，文档归属随之保持。
  主题 / 文档改名与内容总结迁移共用 `renameTopic.rewriteTopicLinksInText` 一个入口，引用块出处 `:::excerpt{src=<旧 rel> …}`
  （markdown 围栏行与原生 excerpt 容器节点）也在里面一并换成新 rel，引原书的 `src=book:…` 不动（2026-10-10 批 ②B 修：此前改名后引用块会断）。
- **知识页归属（批 7，批 ②B 改口径；`services/wiki/bookKnowledge.ts` 已随概念 / 实体页取消删除，以下为历史口径）**：`collectBookKnowledge` 出四组——
  总结 = 正文里引到这本书的总结（`输出/`，书链接 `[[book:<id>…]]` 或原文引用块 `:::excerpt{src=book:<id> …}`，都在索引 `linkNames` 里）；
  摘录 = 页头 `book_id` 是这本书的摘录页；概念 / 实体 = 与上面那些总结直接相连（正文链接、反链）∪ 自己正文引用了这本书
  （书没有总结引它时后者照样成立；2026-10-16 起页头 `book_ids` 不再算）。界面不直接列这四组，用在页尾「出现在这些资料里」
  （`booksUsingKnowledge`，遍历总结引到的书并上这一页自己正文引用的书）；「已挂在这份资料下」判断与挂上 / 摘下已退役。
  `buildBookTopicIndex` 只看主题页、**不受影响**：概念页残留的 `book_ids` 不会让资料离开「未归类」。
  关系图：概念 / 实体与书只有正文引用生成的 `link` 边；主题 `book_ids` 是 `includes` 边，摘录 `book_id` 是 `book` 边（`relationMap.ownedBookIds`）。
  用户自建页面走 `services/topics/createKnowledge.ts`：摘录页 `excerpts/<资料标题清洗>.md`（页头 `book_id`），
  概念 / 实体 `concepts/`、`entities/` 下 `<名字>.md`（页头 `topic` 写所属主题，要连的书写成正文开头的书引用行，见「单一归属」）；
  名字 trim 后不分大小写全库唯一。
- **localStorage（单机偏好，丢了只回到默认）**：
  - `wenji.topicPins` = `{ [wikiRoot]: rel[] }`：侧栏固定主题，数组顺序即显示顺序；某根没有 key 时才做一次种子（最近编辑的研究中主题最多 3 个），
    用户全部取消后是空数组、不再种；`wenji.sidebar.topicsOpen` 记子列表开合；
  - `wenji.legacyGroups` = `{ [wikiRoot]: 'migrated' | 'dismissed' }`：旧分组横幅的「已迁移 / 以后再说」，撤销迁移时删掉该根的标记；
  - `pageTabs:<主题rel>`：主题工作区标签布局（改名时搬到新 rel 下）；
  - `wenji.sidebar.width` / `wiki.topicTreeWidth`：全局侧栏（200–236）与主题文件树（220–400）拖出来的宽度，越界或读不到回默认；
  - `wenji.knowledgeTopicMigrated:<wikiRoot>`：这个根已经给老概念 / 实体推过主题（见「概念 / 实体归到主题下」），值是记下时的时间戳。
- **旧 SQLite `topics` 表保留**：`topics` 表与 `books.topic_id` 不删不改、不写新数据。应用内只在旧分组迁移时只读一次；
  **MCP 仍在使用**这套旧分组（`browse_library` 等读路径），口径统一留到 MCP-first 阶段。Rust `move_book_to_topic` /
  `delete_topic_with_degrade` 命令原样保留。

该关联不使用 SQLite 的旧 `topics` 分组，也不新增或修改数据库迁移。组件/导航接线见 [状态与导航](state-navigation.md) 和 [实施方案](../实施-主题学习工作台-20260908.md)。

主题支持 `interactiveModule` 原子块：`version: 1`、`title`、`format: html/react`（旧节点默认 html）、自包含 `html` 或 JSX/TSX `code`、JSON 对象 `state`、独立文字字典 `texts`（最多 64 KB，旧节点默认空对象）、`layout: block/left/right`、百分比 `width: 25–100`。属性随原生文档保存，未新增数据库表；schema 和属性值在 `topicDocument.ts` 校验。Markdown 文档（总结、研究笔记、概念、实体等）里模块存成 `reading-module` 围栏块：信息串是除当前源码外的属性 JSON（键顺序固定，反引号写成 `\u0060`），块体是当前格式源码原样，无损往返；格式实现在 `packages/core/src/wikiModuleFence.ts`，坏块在编辑器里原样保管。接入规范见 [主题交互容器](../实施-主题交互容器-20260908.md)。

### 待办文件（2026-10-06，工作台首页）

工作台首页的待办存在 wiki 根的 **`待办.md`**（不进索引：`wikiIndex.pageTypeOf` 只认六个目录，根目录 md 一律忽略），
不新增 SQLite 表。解析 / 写回在 `services/todos/todoFile.ts`，内存态与写盘在 `stores/todoStore.ts`。

```markdown
- [ ] 研究 AI 生物医药
- [ ] 搞清楚 KV cache 为什么能省算力 [[什么是KV cache]]
- [x] 对比 minimax 和 h3 的 skill 设计 [[minimax h3skil分析]] ✅ 2026-10-02 #随主题
- [x] 把上周的文档导出给同事 ✅ 2026-09-30
```

- 一行一条 Markdown 任务（`-` / `*` / `+` 均认），文件顺序 = 显示顺序，新加的插在第一条待办之前。
- 行尾标记从后往前各剥一次、顺序不限：主题链接 `[[标题]]`（与 agent 规范、文档页头 `topic` 同一写法；
  标题会解析到另一个同名主题时才写不带 `.md` 的 rel）、完成日期 `✅ YYYY-MM-DD`（Obsidian Tasks 约定）、随主题完成标记 `#随主题`
  （没有就是手动完成），剩下的是待办文字。一条最多关联一个主题，链接只认解析到主题页的；解析不到 = 主题已删除。
- 宽容：认不出的行（空行、标题、段落、围栏里的、`- [-]` 之类别家状态、缩进子项）原样保留、位置不变；没动过的待办行按原文写回，
  所以「解析再写回」逐字节不变，只有被改动的那一行按规范格式重排。BOM 与换行符跟随原文件。
- 文件不存在 = 空列表，第一次添加时 `createFile`；读失败（文件在但读不出）是报错态，绝不当空列表写回。
  每次写都先重读盘、在最新全文上改，外部编辑器同时改的别的行不丢。
- 主题改名时 `renameTopic` 用同一个 `rewriteTopicLinksInText` 改写 `待办.md` 里的链接；删除主题不动待办。
- **随主题自动完成**（`services/todos/autoComplete.ts` + App 级 `hooks/useTodoAutoComplete.ts`）：订阅全库索引，
  某主题状态**从非「已回答」跳到「已回答」**（界面叫阶段完成）时，把关联它的未完成待办全部勾上、记当天日期与 `#随主题`，
  toast 可撤销。只看跳变：首次拿到某根的索引只记基线（app 关着时外部改的不补）；手动取消勾选不会被再勾回去；
  主题改回别的状态不撤销；但主题重开后**再次**阶段完成，会把那时未完成的关联待办再勾一次（又是一次跳变）。
  主题改名在索引里是旧 rel 消失、新 rel 出现，新 rel 没有基线，不会误判。
- localStorage：`wenji.recent:<wikiRoot>`（工作台首页「最近」，最多 20 条）、`wenji.todoDoneOpen`（「已完成」折叠开合）。

### 内容总结迁成总结（2026-10-10，内容总结退役 · 批 ②A）

内容总结（`sources/*.md`，页头 `book_id`）退役，全库只剩 总结 / 概念 / 实体（+ 摘录）。②A 做存量迁移；②B 去掉界面入口
（见下「批 ②B」）。外部 AI 经 MCP 仍可能往 `sources/` 写新页，所以迁移**不是一次性的**。

> 2026-12（架构任务 10）：迁移搬进知识库服务，是内容版本 3（`packages/core/src/service/migrations/sourcePages.ts`）：
> 服务启动时按版本跑，之后服务盯着 `sources/*.md`（文件监听、写入命令写的路径）再迁；每篇一条写入事务（挪文件、改反链、
> 状态改键要么全成要么全回滚），不再 toast。新布局落进书所在的主题文件夹（页头不写 topic）。界面的 `useSourcePageMigration`
> 与 `services/topics/migrateSourcePages.ts` 已删；下面是原口径，服务照搬（见 [knowledge-service.md](knowledge-service.md) 第 9 节）。

原界面实现每篇 `sources/X.md`（书 B）：

- **挂哪个主题**：`buildBookTopicIndex(index).get(B)[0]`——主题按标题 zh 排序，取排第一的那个，只挂这一个，
  写进页头 `relations.parent`；原 parent 里指向主题的值去掉，指向别的页面的保留在后。书不在任何主题里就 `parent: []`。
- **落盘**：`输出/X.md`，标题不变；路径被占、或别的页面（内容总结除外）已用了这个标题（不分大小写）就依次「X 2」「X 3」，
  全库按旧标题指向它的链接一并改名。页头 `created_at`、其余四项 relations、不认识的键逐字节保留；**`book_id` 行去掉**
  （总结类型的索引与地图不认它，`ownedBookIds` 只给来源 / 摘录），与书的关系改由正文开头一行 `[[book:B]]` 承担
  （地图「正文链接 → 书」、`referencedBookIds` 反查都认）；正文（含 `:::excerpt{src=book:B}` 引用块）已引到这本书就不加。
- **引用改写**：索引反链里的每一页过 `rewriteTopicLinksInText`（`[[…]]`、markdown 链接、页头 relations、原生主题节点；
  跨目录时 markdown 地址里的 `sources/` 段换成 `输出/`）+ 引用块出处 `:::excerpt{src=sources/X.md …}` 换成新 rel；
  `待办.md` 同样改一遍。只写标题的 `[[X]]` 标题没变就不动（照样解析到新页）。
  改写不算用户编辑：`noteAppRewrite` 只把 `wiki_page_state` 指纹推到改写后（指纹仍是改写前那版时）、审查快照用同一改写过一遍。
- **按 rel 存的状态改键**（运行时 UPDATE，**无 schema 迁移，下一个迁移仍是 v108**）：`wiki_page_state` 整行搬到新 rel
  （`moveRelState`：标位原样，指纹同上；审查快照同理——快照正是迁移前全文就换成迁移后全文，迁移顺手加的 `[[book:B]]`
  出处行不成一条待审查的「新增」，快照不是迁移前全文（本来就有待审查改动）原样带走）；localStorage 全部 `pageTabs:*` 标签布局里的旧 rel（以旧页为宿主的那套整份挪到
  新键）、`wenji.recent:<root>`（改成 `outputDoc` 那一类）、`wenji.topicPins`（真固定过才动）。知识地图坐标不用动：内容总结是卫星，
  不进布局、不存坐标。开着的标签与导航栈经 `wikiStore.lastRelMoves` 换 rel（见 [状态与导航](state-navigation.md)）。
- **审查规则**（2026-10-15 重定，`services/wiki/reviewEngine.ts`）：`wiki_page_state.review_snapshot` 是审查基线。
  只审「用户写过的页（`edited_by_user`）被应用外部（Claude 经 MCP 等）改了正文」；只改页头（归属、状态、关系、`book_ids`）
  不算；AI 新建、用户从没写过的页不审。可审类型是 question / concept / entity / output。`markUserEdit` 每次应用内写盘都把
  快照推到这一版全文，所以用户自己的改动永远不进审查。审查态只有 `clean | dirty`；待审查不锁页，用户在待审查时接着写并
  保存 = 全部保留（快照随这次保存推到新全文）。
  **速递也审**（2026-10-17 工具面 V3 批 4）：`digests/<日期>.md` 不在 wiki 索引里，`usePageReview` 用 `{ always: true }` 显式开启，
  审查行同样按路径记在 `wiki_page_state`。用户在速递页存盘时 `markUserEdit`；MCP 重写用户改过的速递不再被拒（页头保留
  `edited_by_user: true`），打开时磁盘与快照一比就出批注，提示条多一个「全部撤销」（快照整份写回磁盘再 `markUserEdit`），
  审查态推给 `wikiIndexStore.reviewStates`，日期标签按 `TabLabel.reviewRel` 出小点。
- **顺序与幂等**：建新文件 → 改反链与待办 → 状态改键 → 最后删旧文件；任何一步失败只抛错、留着旧文件。重跑时候选路径上已有文件且
  **正文**（去页头）与这次要落的一致，就认定是上一轮建好的、接着往下做——页头不比（主题归属或用户改过页头都不该再生出「X 2」）；
  链接改写只改仍解析到旧页的，状态搬家旧行没了就不做。失败的页 toast.error，本次会话不再重试，下次打开 app 再迁。
  有迁移发生时 toast「已把内容总结转成总结，挂在原文所在的主题下」。

**批 ②B（去类型与入口）**：界面索引（`buildWikiIndex` / `updateWikiIndexPage`）不再收 `sources/`——`WikiPageType` 只剩五类，
`pageTypeOf('sources/…')` 为 null，`bookIdToSource(s)` 删除；`isLegacySourceRel` 认出待迁旧页。遗留识别只留给迁移：
`migrateSourcePages` 把文件树里全部 `sources/*.md` 读进来，经 `withLegacySourcePages` 并成一份迁移用索引
（类型 `LegacyAwareWikiIndex`，旧页类型仍是 `'source'`，重名裁决排位不变），主题归属、反链、名字解析都按它。
资料下「写内容总结」、地图上的内容总结卫星与分类、`[[` 补全分组、卡片标题与路径 chip、来源页「回原文」一并删除。
MCP（packages/core 的 edit_page 还按旧口径建「总结页」）经桥建内容总结走 `createLegacySourcePage`，照旧落 `sources/`，文件树一刷新就被迁走。

## 迁移

`MIGRATIONS` 数组，**当前 v116**（`agent_checkpoints`，W3），**下一个迁移用 v117**（v87 曾留给并行分支，跳号无害——`migrate()` 按
数组顺序执行 `version > current` 的条目，不要求连续）。定义按版本段拆在 `packages/core/src/db/schema/*`，由
`packages/core/src/db/migrations.ts` 顺序拼接，推进器 `packages/core/src/db/migrate.ts`；`src/services/db/migrations.ts`
只剩对 `@reading/core/db` 的一行再导出（迁移测试用），`src/services/db.ts` 已删（B5）。
**schema 迁移只由知识库服务跑**，跑之前先备份数据库、备份失败不迁（A2）；无头 MCP、内置助手、评测脚本都不迁移（A1）。
只追加新条目，禁止改已有版本。WAL 模式 + 忙重试。

下面只摘录仍在影响当前架构的条目；v51–v69 的逐条说明写在 `db/schema/v36_v50.ts` 的行内注释里，
v73–v81 的逐条说明写在 `db/schema/v70_plus.ts` 的行内注释里。

- **v43**：`cluster_merged_sources` 表（简单消息→簇关联，v35 来源聚类）
- **v44**：清理孤儿行（canvas_node_sources 悬空书册记录、cluster_merged_sources 悬空簇记录）；同步迁移 runner 事务化（BEGIN IMMEDIATE/COMMIT 包装无事务版本，防半迁移态）
- **v45**：`books.title` 污染修复（BEV-300 problem 4、BEV-303）——X/推文导入时正文整体被塞进 title（存量 2 本 title 长 1 万字），取首行 trim；超过 120 字截断。幂等。
- **v46**：`canvas_clusters.collapsed` 列（BEV-305 树形干支脉络）——折叠态 INTEGER NOT NULL DEFAULT 0，支撑岛内多级簇树形布局的展开/折叠交互；回填策略：**按 island_id 分组**（后代归其顶层祖先的岛；勿按 book/project 分组——那是画布镜头，一画布多岛）统计簇总数（含全部后代、排除软删），总数 >4 的岛把「有子簇的顶层簇」置 collapsed=1。
- **v47**：证据账本 session 级持久化（BEV-324 S6-①，**表已随 v99 agent 退役 DROP**）——`chat_evidence`、`chat_evidence_conflicts` 两表，evidence 跨提问累积，session 边界 = 单书会话（以 book_id 为 key）；App 重启后从 DB 恢复，旧 E 编号可继续引用；questions 保持 per-query 重建不入库；clearConversation 清空即会话终结。
- **v48 / v49**：画布公民统一 + 岛归属铁律治愈（见本文件头部「最后核实」依据段）。
- **v50**：Agent V2 上下文与持久化基础（BEV-362，**表已随 v99 agent 退役 DROP**）——10 张 `agent_` 前缀新表，全部纯 `CREATE TABLE`（migrate() 自动包单条事务，无需手写 BEGIN）。**与 V1 完全隔离并存**：`ai_conversations`（bookId 界）与 `chat_evidence` 继续服务 Agent V1，本迁移不迁移、不双写、不读取 V1 数据，旧表退役统一由 BEV-366 决定。设计要点：会话用独立 `conversationId`（不再拿 bookId 当会话边界）；每次研究用独立 `researchSessionId`（Q ID 不跨研究复用）；原始数据（messages/evidence）与模型派生数据（rolling_summaries）分表；指代索引内嵌 `agent_rolling_summaries.state` JSON，本阶段不单独建表。

  **删会话纪律（重要）**：`conversationStore.deleteConversation` **显式按「子 → 父」顺序删除，不依赖 FK 级联**——与 `canvasService` 同款理由（tauri-plugin-sql 池化连接下 `PRAGMA foreign_keys` 未必生效）。且 `agent_tasks`/`agent_operations`/`agent_pending_decisions`/`agent_terminal_states` 四表无 conversation 外键，只能靠 `task_id` 子查询定位清理，否则删会话后永久留孤儿。

- **v70**：多 Session 数据层（上下文架构 阶段 3，**表已随 v99 agent 退役 DROP**）——`agent_conversations` 追加 `title` / `last_active_at` 两个可空列。Session 就是 conversation（sessionId 直接复用 `agent_conversations.id`，不引入第二个 id），所以按 `conversation_id` 分表的数据天然按 Session 隔离，**一张表也不用动**，这里只补 Session 自己的元数据：标题供将来的会话列表展示，`last_active_at` 供列表倒序（「最近聊过的排前面」）。两列可空的代价由读取侧兜住（title → `'未命名会话'`，last_active_at → `updated_at`）；存量行（v68 收敛出来的 `global:main`）由代码侧 `ensureDefaultSession()` 补齐，**不在迁移里写 UPDATE**——`migrate()` 的重放幂等保护只认「整条迁移全部由 ALTER TABLE ADD COLUMN 组成」的批次，混一条 UPDATE 就失去这层保护。
- **v71**：消息上留本轮范围（上下文架构 阶段 4-2，**表已随 v99 agent 退役 DROP**）——`agent_messages` 追加可空列 `scope`，存 `{topicIds,bookIds}` 的 JSON。挂在消息上而不是摘要上，是因为摘要更新是任务结束后的异步批处理，一批可能横跨多轮、多个范围，拿「当前这轮的 scope」盖所有新条目必然张冠李戴；按 `sourceMessageId` 回查才盖得对章。缺省即「不知道当时什么范围」，摘要条目不盖章、落进会话全局桶每轮必注入（兜底规则一）。
- **v72**：Tool Trace 缓存（上下文架构 阶段 5，**表已随 v99 agent 退役 DROP**）——新表 `agent_tool_traces`（`tool_call_id` 主键 + `research_session_id` / `tool_name` / `args` / `result` / `evidence_aliases` / `created_at`，两条索引：session 供回读、created_at 供清理）。工具原始结果全量落这张表，messages 里的旧工具结果压成回执后模型可经 `read_evidence` 按 `tool_call_id` 把原文捞回来。**不挂 research_session 外键**：缓存是可丢的草稿纸，研究会话被删（或从没建成）时它也该能独立清掉；挂上外键，清理策略反而要绕开级联去对账。

  **两个档案的分工（重要）**：`agent_evidence` 是**引文档案**——只收被答案引用的内容（引用即晋升），承诺永久可追溯、逐字验真、`ev_N` 别名稳定，随会话级联删除，不做定期清理；`agent_tool_traces` 是**短命草稿纸**——收全量工具原文（含最后没被引用的那些），只承诺任务存续期内可回读，之后按「保留期限 24h + 总量上限 2000 行」双保险清掉。两者不合并、不互相兜底：把台账扩成全量缓存，等于让「这条证据支撑了答案」这句话失去意义；反过来，清理草稿纸也永远不会影响任何已发布答案的引用。

- **v82**：生成文章产出物（2026-08-19）——新表 `canvas_articles`（`UNIQUE(topic_id, island_id)`，
  `island_id=''` 表示整纲范围）：agent 的 `write_article` 工具经写作执行器流式成文后落库，
  产出物是画布上的持久节点。「同一范围只对应一个产出物」的覆盖更新语义由唯一约束兜底
  （覆盖复用保留原 id 与 created_at，画布节点身份稳定）。`status` 四态
  generating/done/aborted/error。无外键（画布层惯例）；删主题的级联清理本期未接，
  孤儿行按 topic_id 查不到即不会被读到，无害。CRUD 曾在 `src/services/canvas/articles.ts`（已删）。
  **（2026-08-23 已退役：`write_article` 工具与产出物渲染整套删除，`canvas/articles.ts` 一并删除，
  表与本条迁移原样留着。）**
- **v83**：画布写作卡片（2026-08-22）——新表 `canvas_cards`：`scope_kind + scope_id`（与
  `CanvasScope` 同口径，不走 book/project 双列 CHECK 锚点）+ `x/y` + `title` + `doc_json`
  （TipTap 文档 JSON 原文，事实源）+ 时间戳，一条 `(scope_kind, scope_id)` 联合索引。无外键、
  不接删主题/删书级联——读取一律按 scope 走，范围没了孤儿行就再也查不到。
  读写曾在 `src/services/canvas/cardDocs.ts`（已删）。**2026-08-23 起这是画布唯一的内容表；2026-08-30 画布退役
  后应用侧没有写入口，2026-09-02 删掉 MCP `read_excerpts` 后连读路径也没了（`cardDocs.listCardDocs`
  只剩单测在调）。**
- **v84**：画布组件库（2026-08-22）——新表 `canvas_components`（`name` / `height` /
  `fields_json` / `body` / `source` / `created_at`）。**刻意不分 scope**：组件是资产，跟字体、
  模板一个性质，加 scope 只会逼用户在每个范围里重新粘一遍。已插入卡片的方块是插入那一刻的**快照**
  （body/fields 随 TipTap attrs 落进 `canvas_cards.doc_json`），与本表无引用关系，故也不需要外键。
  读写实现（`src/services/canvas/componentLibrary.ts`）**已随 2026-08-30 画布退役删除，本表无读写方**。
- **v85**：画布布局模板库（2026-08-23）——新表 `canvas_templates`（`name` / `slot_model` /
  `source` / `created_at`）。同 v84 组件库口径，**不分 scope**：模板是资产，这本书里攒的四象限，
  换个主题照用。只把 `name` / `slot_model` 拆成冗余列供左栏列表显示；`params` / `layout` / `skin`
  这些函数落不了库，一律留在 `source` 里用时现求值（在 Worker 中 `new Function`）。画布上已插入的
  区域存的是 `source` 的**快照**（`canvas_regions.source`），与本表无引用关系，故也不需要外键。
  读写实现（`src/services/canvas/templateLibrary.ts`）**已随 2026-08-30 画布退役删除，本表无读写方**。
- **v86**：画布模板区域（2026-08-23）——新表 `canvas_regions`：`scope_kind + scope_id`（与 v83
  同口径）+ `name` / `slot_model`（冗余自代码）+ `source`（代码快照）+ `x/y` + `params_json`
  （当前参数值）+ `slots_json`（槽位数据）+ `rows` / `cols`（只有 grid 用得上，其余恒 1/1）+ 时间戳，
  一条 `(scope_kind, scope_id)` 索引。`slots_json` 存的是**原始树 / 列表**（`RawSlot[]`，tree 用
  `children` 串），不是拍平后的结果——拍平与布局每次渲染现算，把算出来的东西落库只会在模板改版后
  互相打架。**卡片归属哪个槽也只由这里记**（`RawSlot.cardId`），`canvas_cards` 一列没加；脱槽 /
  删槽 / 删区域时按最后一次渲染的绝对坐标把卡片 `x/y` 写回去，卡片释放为自由卡而不是被删掉。
  无外键（画布层惯例），不接删主题 / 删书级联。读写实现（`src/services/canvas/regions.ts`）
  **已随 2026-08-30 画布退役删除，本表无读写方**。
- **v88**：写作卡片内嵌媒体块（2026-08-23）——新表 `canvas_card_media`（`id` 即 mediaId / `card_id` /
  `hash` sha1 hex / `kind` image|audio|video / `ext` / `mime` / `file_name` / `size` / `created_at`），
  一条 `UNIQUE(card_id, hash)` + 一条 `(card_id)` 索引。这是一张**登记表**：真正的文件躺在
  `$APPDATA/canvas_media/blocks/<mediaId>.<ext>`，卡片正文的 `mediaBlock` 方块只在 attrs 里存
  `mediaId`/`kind`/`ext`/`fileName`，路径运行时现算（写进 `doc_json` 换台机器就全断）。
  `UNIQUE(card_id, hash)` 兜的是**单卡内容去重**——同一张卡插两次同一个文件只存一份，不同卡各存各的。
  无外键（画布层惯例），但当时**必须接回收**：文件是真实磁盘占用，孤儿行等于永远删不掉的空间。
  读写与两条 GC（`src/services/canvas/cardMedia.ts`）**已随 2026-08-30 画布退役删除，本表无读写方**
  ——存量登记行与数据目录里的文件都原样留着，不再有 GC 跑；Rust 侧 `canvas_media.rs` 两条命令
  （落盘 / 哈希 / 限长、删文件）**已于 2026-09-02 摘除**（模块删除 + `lib.rs` 注销），
  `$APPDATA/canvas_media/blocks/` 下的存量文件不动。
- **v89**：写作卡片的「收起」位（2026-08-23 建，**2026-08-30 画布退役后无读写方**）——`canvas_cards`
  加一列 `collapsed INTEGER NOT NULL DEFAULT 0`。收起的卡不在画布上长节点、不参与连线，只能从引用它的
  卡里点开弹出（用来收纳「被反复引用但不值得占画布位置」的小卡）。收起时**不清 `x/y`**：旧坐标
  留着无害（没有节点就没人读），钉回画布时重写。**谁引用了谁没有引用表**——引用是 `doc_json` 里的
  TipTap mark，反向索引曾由内存里整批卡片现扫（`src/services/canvas/cardRefs.ts`，已删除）；加表等于给编辑器
  里的每次撤销 / 重做都配一份事务同步，代价远大于扫一遍几十份 JSON。版本号让到 89 是因为 87 被并行
  分支 `canvas-media-cards` 占着、88 被卡内媒体块占着。
- **v90**：主题大纲三表（2026-08-24 建，**2026-08 底随大纲线退役，表保留无读写**）——`outline_nodes` /
  `outline_links` / `outline_versions`
  （定义在 `packages/core/src/db/schema/v70_plus.ts`）。下面是历史口径：**一主题至多一份大纲**，它曾是
  这个主题「已经想明白的东西」的语义事实源，画布视觉状态由 v91 presentation 表另行管理（见
  [outline.md](outline.md) 与 [canvas.md](canvas.md)）。
  - `outline_nodes`：`id`（`on_` 前缀）/ `topic_id` / `parent_id`（自引用）/ `kind` / `position`
    （同层排序，每次应用后重排 0..n-1）/ `text` / `body`（仅观点）/ `attrs_json`（投影属性，议题的
    `attrs.template` 点名画布模板）/ `source_kind` + `source_chunk_id` + `source_label`（仅材料、均可空）/
    `canvas_region_id` +
    `canvas_card_id`（投影映射）/ 时间戳，两条索引（`topic_id`、`parent_id`）。**三层定死**：
    根下必是议题、议题下必是观点、观点下必是材料，材料下不能再挂——层级由父节点推出，
    `kind` 只是冗余存储便于查询，权威判断曾在 `packages/core/src/outline/ops.ts` 的纯函数里（已删除）。
    `parent_id` 的 FK CASCADE 只是最后一道兜底（写入走「整主题 DELETE + 重插」，子树级联删在纯函数
    里就算完了；pool 连接下 `PRAGMA foreign_keys` 本就不可靠，同 v34/v86 口径）。
    v90 建表时留下的 `confidence` nullable 列现为兼容旧库的死列：运行时不再读取或写入，旧版本快照里的
    同名字段也在解析时丢弃；不为删除一列重建整表。`source_chunk_id` **刻意不设 FK**：书删了锚失效，
    有来源的材料仍靠 `source_label` 快照自足；没有来源的讨论总结则三列都为空。
  - `outline_links`：观点之间的横向关系（`kind` = conflict 冲突 / contrast 对比 + `note`），无向、
    规范序 `a_node_id < b_node_id`，一条 `UNIQUE(a_node_id, b_node_id, kind)` 防重。
  - `outline_versions`：一次修订 = 一版，存 `seq`（主题内递增，`UNIQUE(topic_id, seq)`）/ `note`
    （人话说明，用户回滚时靠它认版本）/ `author`（agent / user / rollback）/ `ops_json` +
    `snapshot_json`。**每版存全量快照而非逆操作**：大纲规模小（几十节点），回滚退化成「恢复那一版
    快照 + 记一个 author='rollback' 的新版本」，绕开逆原语的复杂度。
  写入口径曾是**整主题重写**（读快照 → 纯函数应用原语 → DELETE 三表中该主题的行 → 按新快照重插 →
  记一版，单事务；`created_at` 按节点 id 从旧行带过来）：大纲规模小，全量重写换来「库里的状态永远
  等于最后一版快照」这条硬保证。兼容映射两列由 `present_outline` 原子应用时同步过，**回滚时按节点 id
  保留当下的映射**而不是跟着快照退回去；v91 bindings 才是当时的托管关系事实源。
  读写实现（`packages/core/src/commands/outline.ts`）已随退役删除。
- **v91**：大纲智能呈现元数据三表（2026-08-25 建，**2026-08 底随大纲线退役，表保留无读写**）——画布
  正文、区域和坐标仍由 v83 / v86 表保存，本迁移只保存呈现版本、托管绑定、锁和 AI 最近一次成功写入的
  属性基线。下面是历史口径：
  - `canvas_presentations`：以 `topic_id` 为主键，曾记录 `version`、最近 `plan_id` / hash、对应大纲版本、
    最近说明、Catalog 版本和更新时间。版本只在整批成功应用后增加。
  - `canvas_presentation_bindings`：以 `(entity_type, entity_id)` 为主键，曾绑定 region / card / block 与
    `outline_node_ids_json`；block 额外保存父卡、稳定 `plan_block_key`、`content_mode` 和最后大纲版本。
    它曾是「对象是否由大纲呈现管理」的事实源；`outline_nodes.canvas_*_id` 仅是旧路径的快速映射。
  - `canvas_presentation_aspects`：以 `(entity_type, entity_id, aspect)` 为主键，按 title / layout /
    presentation / content / component_data / lifecycle 保存独立锁、`last_ai_hash` 与 `last_ai_value_json`。
  当前值和 `user_modified` 在读取时由画布事实值与 AI 基线比较，不要求用户每次编辑同步元数据。
  三表都延续画布层无 FK 的口径；`present_outline` 曾经 Rust 原子 batch + CAS 保证冲突、版本或行数不符时
  整批零写入。

- **v100 / v101**：资料未读标记（2026-09-09）——`books` 追加可空列 `first_opened_at`（v100 纯 ADD COLUMN），
  v101 单独把存量行回填为 `created_at`（历史资料全算已读）。`NULL` = 未读：所有导入路径都不写这列，新导入
  天然未读；用户点书卡进资料空间或点「阅读」时由 `bookService.markBookOpened` 写入首次打开时间。拆成两条
  是因为 `migrate()` 的重放幂等保护只认纯 ADD COLUMN 批次（同 v70 的经验）。

- **v104 / v105**：订阅文件夹（2026-10-06）——v104 新表 `feed_folders`（`id`、`name`、`sort_order`、`created_at`，
  名字不唯一），v105 给 `feeds` 追加可空列 `folder_id`（纯 ADD COLUMN，`NULL` = 未归类）。只有一层：订阅 → 文件夹
  → 源，一个源最多属于一个文件夹。`folder_id` 不建外键也不建索引：删文件夹只拆文件夹、源退回未归类，由
  `feeds.deleteFolder`（`packages/core/src/feeds/repo.ts`）在同一批原子写里先置 NULL 再删行。（下一个迁移号见本节开头。）

## 现存表（按主题）

| 主题 | 表 |
|---|---|
| 书与阅读 | `books`、`reading_progress`（渐被取代）、`chapter_read_status`、`content_raw`、`translations`、`daily_reading_stats` |
| 语义分块/向量 | `sentences`、`chapter_chunks`、`paragraph_chunks`、`chunk_embeddings`（1024 维 float32 BLOB）；`cluster_embeddings` **已退役**（观点召回随老画布下线，写入命令 `write_cluster_embeddings_batch` 与检索命令 `search_similar_clusters` 均已删除，只剩级联清理会清行） |
| 画布（写作卡片那一代，**已退役**） | `canvas_cards`（写作卡片，v83；`collapsed` 列 v89）——应用侧无写入口，曾经的生产读方 MCP `read_excerpts` 已于 2026-09-02 删除；`canvas_components`（组件库，v84）、`canvas_templates`（布局模板库，v85）、`canvas_regions`（画布上的模板区域，v86）、`canvas_card_media`（卡内媒体登记，v88）**自 2026-08-30 起无任何读写方**，同下方已退役口径 |
| 画布（**已退役**，见下） | `canvas_clusters`、`canvas_nodes`、`canvas_edges`、`canvas_islands`、`canvas_node_sources`、`canvas_layout`、`canvas_materials`、`canvas_change_sets`、`canvas_change_ops`、`canvas_merge_suggestions`、`canvas_articles`、`cluster_merged_sources`、`cluster_embeddings`、`canvas_presentations` / `canvas_presentation_bindings` / `canvas_presentation_aspects`（大纲呈现元数据，v91，随大纲线 2026-08 底退役） |
| 主题大纲（v90，**已退役**） | `outline_nodes`（议题/观点/材料三层，带画布投影映射两列）、`outline_links`（观点间的冲突/对比）、`outline_versions`（快照式版本，回滚 = 恢复快照）——随大纲线 2026-08 底退役，表保留无读写 |
| 项目 | `projects`、`project_books`、`project_included_books`；`project_node_overrides`、`project_node_inclusions`、`synthesis_sources` 随老画布一并退役（只剩级联清理读写） |
| 订阅 | `feeds`（`folder_id` 指向 `feed_folders`，NULL = 未归类）、`feed_folders`（订阅文件夹，界面上叫「订阅主题」，一层）、`feed_items`（`status` = unseen / seen / saved / ignored / archived，`UNIQUE(feed_id, guid)` 去重；ignored = 用户删除的消息，所有列表隐藏、重拉不回来；archived 界面上算「已看」；一个源**首次拉取**入库的条目直接写 `seen`，之后拉到的新条目才写 `unseen`——判定沿用 `fetchFeed` 的 `last_fetched_at IS NULL`，首次失败下次成功仍算首次；存量数据不迁移） |
| 其他 | `topics`（旧书库分组，应用侧只在迁移横幅时只读，MCP 仍读；见上「主题书架合并后的口径」）、`transcript_segments`（转写）、`mm_book_status`（处理状态）、`settings` |

**已退役表的口径（2026-08-23）**：老画布系统整体删除后，上面这一族表**结构与迁移历史原样保留、
前端一行不读不写**。保留而不删的理由有三：① 迁移数组只追加不改写，删表得再写一条破坏性迁移，
风险远大于收益；② 存量用户库里还躺着几年的思考产物，将来若要按新模型迁移，源数据必须还在；
③ 老迁移条目的单测（`migration.v60/v74_v78/v81` 等）直接建这些表验证，删表等于连历史验证一起废掉。
唯一还会碰它们的是 **Rust 的删书 / 删主题级联清理**（`delete_book_with_degrade` /
`delete_topic_with_degrade`）——顺手清行，免得删了书还留一堆永远查不到的孤儿。
新代码**禁止**再读写这一族表。
**写作卡片画布（v83–v89）与大纲线（v90 / v91 六张表）自 2026-08-30 起同此口径**：产品转向 wiki 线性
页面后代码全部删除（见 [canvas.md](canvas.md) / [outline.md](outline.md)），建表 SQL 与迁移条目原样留在
`packages/core/src/db/schema/v70_plus.ts`，没有任何生产读写方
（连删书 / 删主题的级联清理都不接，孤儿行按 scope / topic 查不到即不会被读到），逐列说明见上方
v83–v91 各条目（历史口径）。

**已删除**（不要再引用）：V1/V2 脑图表（mind_map_*、mm_nodes、node_sentences）、全部 KG 表（kg_*、book_kg_*，BEV-265/v35 删）、
agent 与老对话层那一族（14 张 `agent_*` + `ai_conversations` / `chat_evidence` / `chat_evidence_conflicts`，v99 删）。

**废弃字段（BEV-297，停写不删列）**：`canvas_clusters.headline`/`loop_note`、`canvas_nodes.slot`/`order_index`、`canvas_clusters.archetype` 的 `'card'` 哨兵值——**整段已随老画布退役**，无代码再读它们，仅作历史记录保留。

## 主进程命令（`packages/desktop/src` 各模块 `registerCommand` 注册，入口 `commands.ts`）

主进程外壳**不碰数据库**（架构 v2 B5）：要读写库时经 `shell.ts` 的 `serviceApi()`（契约操作）或 `shellOp()`（服务内部操作 `x.shell.*`，
语句写死在 `core/service/node/shellOps.ts`）。换壳前的 Rust 时代命令（`write_chapter_phase1`、`search_similar_chunks`、`delete_book_with_degrade`、
`move_book_to_topic`、`db_execute_batch` …）都已删：级联删书是服务的 `books.delete`，检索是服务的 `search.library`。下表按现存注册列（以代码为准）：

| 类别 | 命令 |
|---|---|
| wiki 磁盘 | `wiki_read_file` / `wiki_write_file` / `wiki_create_file` / `wiki_delete_file` / `wiki_delete_source_file` / `wiki_move` / `wiki_copy_in` / `wiki_ensure_dir` / `wiki_remove_dir` / `wiki_list_dir` / `wiki_list_files` / `wiki_list_tree` / `wiki_stat_paths` / `wiki_read_image` / `wiki_commit` / `wiki_seed` / `wiki_ensure_gitignore`、自写登记 `wiki_external_paths`、组件库 `wiki_component*`。编辑器保存走服务 `pages.write`，这些是界面编排的其余文件操作（写完经 `files.noteLocalChanges` 给服务记账） |
| 钥匙串 | `get_api_key` / `set_api_key`（deepseek / siliconflow-proxy / dashscope 等） |
| 助手 | `agent_*`（start / send / stop / answer / close / set_model / 会话增删改 / task）、附件 `agent_attach_*` |
| 抓取 / 转写 / 媒体 | `zhihu_fetch_run` / `_close`、`youtube_*`、`download_media`、`download_remote_ebook` / `download_remote_pdf` / `remove_downloaded_pdf`、`allow_media_file`、`write_transcript_cleanup`、`remove_transcribe_cache`、`book_text_list` / `_refresh` / `_remove` |
| 照片与图片 | `scan_import_paths`、`import_photos`、`delete_photos`、`remove_photo_album_files`、`move_photo_album_into_wiki`、`image_preview` / `image_thumb` / `image_for_model`、`download_article_image` / `remove_article_images`（须自定义 Referer 故走主进程） |
| 对外端口与中转 | `get_extension_import_token`（浏览器扩展导入 token）、`relay_status` / `relay_request_pairing_code` / `relay_set_lang`；MCP 工具调用由 `toolDispatch.ts` 交给服务，不是命令 |
| 诊断与杂项 | `diag_log` / `diag_export`、`set_ui_language`、`file_info`、`open_file_external`、`preview_git_state` / `preview_switch`（预览 app 切码，DEV） |

设置页「数据」一节的 `backup_list` / `backup_restore` / `doctor_report` / `model_usage_by_day` 不是主进程命令：预加载脚本直接转给服务的 `x.*` 内部操作
（knowledge-service.md 第 4 节）。

## 谁能发 SQL

只有知识库服务（架构 v2 任务 B5 起）：界面与主进程都没有数据库连接，也没有裸 SQL 通道。界面经契约操作（`@reading/core/api`），
主进程外壳经契约与服务内部操作 `x.shell.*`（语句写死在 `core/service/node/shellOps.ts`）。新的读写在契约里加操作、服务里实现；
跨表多步写在服务里用 `repo.exclusive` / `executeBatch` 收成一个事务（`packages/core/src/commands` 的写法，BEV-298 教训）。
界面侧有 eslint 规则 `local/no-raw-sql`（`eslint-rules/no-raw-sql.js`）全禁 `getDb`、`executeBatchAtomic`、`openDatabase`、`invoke('db_execute_batch')` 与 `window.wenji.db`。

例外与旁路（都受数据目录锁 `reading.lock` 约束，同一时刻只有一个进程能写，A1）：
- **无头 MCP**（`packages/mcp/src/dataAccess.ts`）：app 没开时自己 `openAppDb({ migrate: false })` 直开库、拿锁后读写（写经 `guardedExecutor` 把关），不跑迁移，库版本落后只回一句提示；app 开着时一律转发给 app。
- **内置助手**（`packages/agent/src/agent.ts`）：`openAppDb(dataDir, { readOnly: true })` 只读连接，不迁移；写一律经服务。
- **评测脚本**（`packages/mcp/src/eval/run.ts`）：必须给 `READING_DATA_DIR`（默认拒绝真实目录），拿锁后 `migrate: false` 打开。
- **服务内的测试**造数据用 `svc.repo.db`。

## 设计原则

- 双锚多态（book_id XOR project_id，CHECK 约束）——老画布表的口径；`canvas_cards`（v83）与 `canvas_regions`（v86）起不再套用，改用 `scope_kind + scope_id` 两列（见 canvas.md）。
- 删除哲学：「内容随来源走，思考永远留下」——删书软删书锚画布行，项目锚研究产出不动。
- **无外键表维护**（BEV-244/v32）：画布层一律不加 FK（pool 连接下 `PRAGMA foreign_keys` 不可靠），由应用层级联清理孤儿行；`canvas_node_sources`、`cluster_merged_sources`（v43）的清理现在只剩 Rust 级联删除那一侧（v44 一次性修复过存量孤儿）。`canvas_cards`/`canvas_components`/`canvas_templates`/`canvas_regions` 连级联清理都不接——读取一律按 scope / 全局走，孤儿行永远查不到，无害。**`canvas_card_media`（v88）曾是这条口径里唯一的例外**：它挂着数据目录里的真实文件，孤儿行就是永远删不掉的磁盘占用，所以由前端 `gcOrphanCardMedia()` 在画布挂载时按 `card_id NOT IN (SELECT id FROM canvas_cards)` 对账清理——**该 GC 随 2026-08-30 画布退役一并删除（落盘侧的两条 Rust 命令 2026-09-02 也已摘除），存量登记行与文件原样留着**。
- **空岛回收**（2026-07-07，**已随老画布退役**）：`deleteCluster` 删簇后回查 `island_id` 连空岛一并硬删、`deleteEmptyIslands(scope)` 加载时自愈——这两条逻辑随 `canvasService` 老部分一起删除，仅作历史记录保留。
