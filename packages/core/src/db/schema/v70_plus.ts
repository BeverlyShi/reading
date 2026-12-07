/**
 * v70_plus — schema 迁移分段（从 v36_v50 续写，仅数据，无运行时逻辑）。
 * 迁移为 append-only 历史记录，顺序即版本推进顺序；由 db/migrations.ts 汇总。
 */
export const SCHEMA_V70_PLUS: Array<{ version: number; sql: string }> = [
  {
    // v70: 多 Session 数据层（上下文架构 阶段 3）。Session 就是 conversation——sessionId 直接
    //  复用 agent_conversations.id，不引入第二个 id，于是所有按 conversation_id 分表的数据
    //  （agent_messages / agent_rolling_summaries / agent_tasks / agent_research_sessions /
    //  agent_evidence）天然就是 Session 隔离的，一张表也不用动。这里只补 Session 自己的元数据：
    //    title           会话标题（将来会话列表展示用）
    //    last_active_at  最近活跃时刻（列表按它倒序，"最近聊过的排前面"）
    //  两列都可空：存量行（v68 收敛出来的 'global:main'）由代码侧 ensureDefaultSession() 补齐，
    //  不在迁移里写 UPDATE——migrate() 的「重放场景幂等」保护只认「整条迁移全部由 ALTER TABLE
    //  ADD COLUMN 组成」的批次（见 db.ts parseAddColumnStatements），混进一条 UPDATE 就失去这层
    //  保护。读取侧对 NULL 有兜底（title → '未命名会话'，last_active_at → updated_at），
    //  即便补齐没跑到也不会读出空洞。
    version: 70,
    sql: `
      ALTER TABLE agent_conversations ADD COLUMN title TEXT;
      ALTER TABLE agent_conversations ADD COLUMN last_active_at INTEGER;
    `,
  },
  {
    // v71: 消息上留本轮范围（上下文架构 阶段 4-2）。摘要更新是任务结束后的异步批处理，一批
    //  可能横跨多轮、多个范围，拿「当前这轮的 scope」去盖所有新条目必然张冠李戴——scope 得能
    //  按 sourceMessageId 回查，所以挂在消息上。存 TaskScope 的 JSON（{topicIds,bookIds}）。
    //  可空：v71 之前的消息没有留痕，缺省即「不知道当时什么范围」，摘要条目就不盖章、
    //  落进会话全局桶每轮必注入（§4.2 兜底规则一）。
    version: 71,
    sql: `
      ALTER TABLE agent_messages ADD COLUMN scope TEXT;
    `,
  },
  {
    // v72: Tool Trace 缓存（上下文架构 阶段 5，方案 §4.5）。工具原始结果全量落这张表，
    //  messages 里的旧工具结果压成回执后，模型可经 read_evidence 按 tool_call_id 把原文捞回来。
    //
    //  为什么不复用 agent_evidence：两者的承诺完全不同。agent_evidence 是**引文档案**——
    //  只收被答案引用的内容（引用即晋升），承诺永久可追溯、逐字验真、ev_N 别名稳定；本表是
    //  **草稿纸**——收全量工具原文（含最后没被引用的那些），只承诺任务存续期内可回读，之后
    //  按期限/总量清理。把台账扩成全量缓存，等于让"这条证据支撑了答案"这句话失去意义。
    //
    //  为什么不加 research_session_id 外键：缓存是可丢的草稿纸，研究会话被删（或从没建成）时
    //  它也该能独立清掉；挂上外键，删会话会连带删缓存、清理策略反而要绕开级联去对账。
    //  两条索引各司其职：session 索引供按会话回读（read_evidence 的别名回查），
    //  created_at 索引供清理（过期 / 超量都按时间排序取行）。
    version: 72,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_tool_traces (
        tool_call_id        TEXT PRIMARY KEY,
        research_session_id TEXT NOT NULL,
        tool_name           TEXT NOT NULL,
        args                TEXT NOT NULL,
        result              TEXT NOT NULL,
        evidence_aliases    TEXT NOT NULL,
        created_at          INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tool_traces_session ON agent_tool_traces(research_session_id);
      CREATE INDEX IF NOT EXISTS idx_agent_tool_traces_created ON agent_tool_traces(created_at);
    `,
  },
  {
    // v73: 对话里导入落地的书卡片随消息落库。
    //
    //  卡片原先只活在前端内存里：刷新一次就没了，取消一轮更是连整条回答一起被丢掉——而书
    //  已经进了书架。写操作与取材不同，它**必须留痕**：会话历史里查无此事，用户过两天回来
    //  只会看到书架里莫名多了一本。
    //
    //  存 ImportedBookCard[] 的 JSON，与 citations 同一种口径（可空、宽松解析、坏值当没有）。
    //  不另开一张表：卡片是那条回答的一部分，脱离回答没有单独的语义，也没有第二个读者。
    version: 73,
    sql: `
      ALTER TABLE ai_conversations ADD COLUMN imported_books TEXT;
    `,
  },
  {
    // v74: 大纲 2.0 地基之一——大纲节点的形态标记。观点/问题的结构落点是**簇**（簇已有多级树、
    //  可挂子、将挂材料，正好对应大纲节点），所以 node_kind 加在 canvas_clusters 上：
    //    'claim'    观点卡：一句能独立成立的判断
    //    'question' 问题卡：尚未有结论的研究问题 / 框架维度
    //  NOT NULL DEFAULT 'claim'：存量簇全部按观点处理，无需回填，渲染层照旧。
    version: 74,
    sql: `
      ALTER TABLE canvas_clusters ADD COLUMN node_kind TEXT NOT NULL DEFAULT 'claim';
    `,
  },
  {
    // v75: 大纲 2.0 地基之二——材料独立成一等对象。材料原先埋在 canvas_nodes.detail_json 的
    //  sections 里，只能整卡读写；成为独立行后才能按条补充、融合、计数与撤销。
    //    role   材料对观点的作用（证据/例子/定义/机制/步骤），只为组织与呈现，可空=未标注
    //    origin 内容来源记账，与节点 detail.origin 同口径（ai / user / user-edited）
    //    order_index 观点内材料顺序，REAL 便于插空；null = 回退 created_at 旧序
    //  cluster_id 不加 FK（沿用 v34/v36 口径：pool 连接下 FK 未必生效，簇删除后的悬空材料由
    //  应用层兜底），但补索引——按观点取材料是最热的读法。
    version: 75,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_materials (
        id                TEXT    PRIMARY KEY,
        cluster_id        TEXT    NOT NULL,
        content           TEXT    NOT NULL,
        role              TEXT,
        source_message_id TEXT,
        origin            TEXT,
        order_index       REAL,
        created_at        INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_materials_cluster ON canvas_materials(cluster_id);
    `,
  },
  {
    // v76: 大纲 2.0 地基之三——章节（岛）的顺序与形态。
    //    order_index 章节在大纲里的写作顺序。可空：存量岛的顺序此刻仍由岛坐标派生，
    //      后续阶段由代码侧 ensure 按现坐标序补写后接管事实源（迁移里不回填，见 v70 纪律）。
    //    kind        'chapter' 正式章节 / 'inbox' 待整理区哨兵岛（每个研究主题一个）。
    //      NOT NULL DEFAULT 'chapter'：存量岛全是正式章节。
    version: 76,
    sql: `
      ALTER TABLE canvas_islands ADD COLUMN order_index REAL;
      ALTER TABLE canvas_islands ADD COLUMN kind TEXT NOT NULL DEFAULT 'chapter';
    `,
  },
  {
    // v77: 大纲 2.0 地基之四——ChangeSet（Agent 写入大纲的最小可撤销单位）。
    //  一次提炼提交一份计划，落一行 canvas_change_sets + N 行 canvas_change_ops：
    //    id                 = planId，系统对计划内容算的确定性指纹（模型不产任何 id）
    //    based_on_version   计划所依据的 projects.outline_version，执行前比对，过期整批驳回
    //    source_message_ids 本次提炼依据的消息 id（JSON 文本），供留痕与验真
    //    status             pending（已落、待执行）/ applied（已写入）/
    //                       awaiting_confirm（高风险待确认）/ rolled_back（已撤销）
    //  待确认方案不另建表：它就是一份 status='awaiting_confirm' 的 ChangeSet——另开一张表等于
    //  把同一份计划的两种状态拆成两套读写，撤销与恢复都要对账两处。
    //  ops 逐条留 risk / reason / applied_result_json：风险由系统重算（不信模型自报），
    //  reason 必填由提交协议保证，applied_result_json 存新对象真实 id 等执行产物，
    //  既供变更摘要展示，也是崩溃续跑时「这条已经做过了」的凭据。
    //  主键 (change_set_id, seq) = 顺序即执行顺序，重复提交同一条天然幂等。
    version: 77,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_change_sets (
        id                 TEXT    PRIMARY KEY,
        task_id            TEXT,
        topic_id           TEXT    NOT NULL,
        status             TEXT    NOT NULL,
        based_on_version   INTEGER NOT NULL DEFAULT 0,
        source_message_ids TEXT,
        summary_json       TEXT,
        created_at         INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS canvas_change_ops (
        change_set_id       TEXT    NOT NULL,
        seq                 INTEGER NOT NULL,
        op_type             TEXT    NOT NULL,
        target_id           TEXT,
        payload_json        TEXT,
        risk                TEXT,
        reason              TEXT,
        status              TEXT    NOT NULL,
        applied_result_json TEXT,
        PRIMARY KEY (change_set_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_change_ops_set ON canvas_change_ops(change_set_id);
    `,
  },
  {
    // v78: 大纲 2.0 地基之五——大纲乐观并发版本号。每次大纲结构写入自增一格，Agent 提交计划时
    //  带上 read_outline 时抄下的 based_on_version，对不上就整批驳回，防止按过期结构写入。
    //  挂在 projects 上：一个研究主题一个大纲，版本号与主题一一对应。
    //  NOT NULL DEFAULT 0：存量主题从 0 起步，不需要回填。
    version: 78,
    sql: `
      ALTER TABLE projects ADD COLUMN outline_version INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // v79: Agent 的大纲变更结果卡随消息落库（大纲 2.0 · 阶段 4）。
    //
    //  同 v73 的理由，而且更硬：卡片不只是留痕，还挂着「撤销本次」「全部应用 / 保留原状」
    //  三个入口——只活在内存里就意味着刷新一次，那份待确认方案在对话里再也找不回来
    //  （方案本身在 canvas_change_sets 里活得好好的，用户却没有入口）。
    //  存 OutlineChangeCard 的 JSON，与 imported_books 同一种口径（可空、宽松解析、坏值当没有）；
    //  变更的现状（已确认 / 已保留 / 已撤销）不存在这里，渲染时按 planId 回查 ChangeSet。
    version: 79,
    sql: `
      ALTER TABLE ai_conversations ADD COLUMN outline_change TEXT;
    `,
  },
  {
    // v81: 材料积木化（大纲 2.0 · 批次二）——材料从一段纯文本升级为「主题标题 + 一个积木」。
    //  版本号跳过 80：开发机的库曾被一个未入库的实验推到过 schema_version=80（遗留列
    //  section_json），若此处用 80 会被迁移器当作「已应用」跳过，列加不上。
    //  block_json 存这个积木的 JSON（形状同节点内积木 Section：text / list / table / timeline / quote），
    //  它是**事实源**；原有的 content 列降级为写入时自动压平出来的纯文本，文章生成、向量召回等
    //  下游读取方一个字都不用改。
    //  可空且不回填存量（沿用「不迁移存量」的既定决策）：block_json 为空的行，语义上就是
    //  一块文本积木（正文 = content），读取侧 toMaterial 按此降级。
    version: 81,
    sql: `
      ALTER TABLE canvas_materials ADD COLUMN block_json TEXT;
    `,
  },
  {
    // v82: 生成文章的产出物落库（write_article 批次一）。文章不再是一次性的流式草稿——
    //  它是画布上的一个持久节点，刷新、切主题、重开 app 都得还在。
    //
    //  island_id 是范围：''=整纲，非空=单章（章节岛 id）。用 NOT NULL DEFAULT '' 而不是可空列，
    //  是因为 SQLite 的 UNIQUE 把每个 NULL 视作彼此不同——整纲那行会被放行成无数份。
    //  UNIQUE(topic_id, island_id) 兜住「一个范围只对应一个产出物」：重写同一范围是**覆盖**
    //  （保留原 id 与 created_at，画布节点的身份不变），不是新增一个节点。
    //
    //  status 四态：generating 流式写作中 / done 正常收尾 / aborted 用户中止 /
    //  error 出错中断。中断态照样留行——写了一半的文章仍是产出物，用户该看得见、删得掉。
    //
    //  无外键（沿用 v34/v36/v75 的画布层口径：pool 连接下 PRAGMA foreign_keys 不可靠），
    //  删主题的级联清理本期也不接：孤儿行无害——读取一律按 topic_id 走，主题没了就再也查不到它。
    version: 82,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_articles (
        id          TEXT    PRIMARY KEY,
        topic_id    TEXT    NOT NULL,
        island_id   TEXT    NOT NULL DEFAULT '',
        title       TEXT    NOT NULL DEFAULT '',
        content     TEXT    NOT NULL DEFAULT '',
        status      TEXT    NOT NULL DEFAULT 'generating',
        instruction TEXT    NOT NULL DEFAULT '',
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL,
        UNIQUE(topic_id, island_id)
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_articles_topic ON canvas_articles(topic_id);
    `,
  },
  {
    // v83: 画布写作卡片（画布交互重构 · 批 1）。卡片是画布上新的一等公民——一个子主题一张卡，
    //  内部是 Notion 式文档流，用户直接在画布上写。与岛 / 簇 / 节点共存，不迁移存量数据：
    //  这一批是产品方向验证，旧模型照旧跑，新卡片另起一张表，将来整体重构时删表即可退干净。
    //
    //  scope_kind + scope_id 与画布 CanvasScope 同口径（'project' | 'book'），不拆成两列
    //  book_id / project_id 走 CHECK 锚点：卡片层不参与簇/节点那套锚点不变量，两列一个索引
    //  就够读了，多态锚点的复杂度这里不值当。
    //
    //  doc_json 存 TipTap 的文档 JSON（editor.getJSON() 序列化），它是**事实源**；title 单独
    //  成列而不塞进文档里，是因为卡头标题要能被列表 / 检索单独读到，不该为拿一个标题去解析整份文档。
    //  两者都 NOT NULL DEFAULT ''：新卡建出来就是空白的，空串即「还没写」，读取侧按空文档降级。
    //
    //  无外键（沿用 v34/v36/v75/v82 的画布层口径：pool 连接下 PRAGMA foreign_keys 不可靠）；
    //  删主题 / 删书的级联清理不接——孤儿行无害，读取一律按 scope 走，范围没了就再也查不到它。
    version: 83,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_cards (
        id         TEXT    PRIMARY KEY,
        scope_kind TEXT    NOT NULL,
        scope_id   TEXT    NOT NULL,
        x          REAL    NOT NULL DEFAULT 0,
        y          REAL    NOT NULL DEFAULT 0,
        title      TEXT    NOT NULL DEFAULT '',
        doc_json   TEXT    NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_cards_scope ON canvas_cards(scope_kind, scope_id);
    `,
  },
  {
    // v84: 画布组件库（画布交互重构 · 批 2）。用户把 coding agent 产出的「说明书头 + 自包含
    //  HTML/CSS/JS」整段粘进来，解析后入库，之后在卡片里经 / 菜单当沙箱方块插入。
    //
    //  刻意**不分 scope**：组件是资产，跟字体、模板一个性质——在这本书里攒的行程卡，换个主题
    //  照样想用。加 scope 只会逼用户在每个范围里重新粘一遍。
    //
    //  fields_json 存说明书里声明的数据字段（[{key,label,default}]），body 存说明书之后的
    //  组件体；source 是用户粘贴的原文（含说明书头），留着是为了「改组件」时能原样回填输入框——
    //  从 body + 头重新拼一份出来会丢掉用户的排版与注释。
    //
    //  插入进卡片的方块是**快照**（body/fields 随 TipTap attrs 落进 canvas_cards.doc_json），
    //  与本表没有引用关系：库里改了、删了，已插入的方块照常渲染。所以这里也不需要外键
    //  （沿用 v34/v36/v75/v82/v83 的画布层口径：pool 连接下 PRAGMA foreign_keys 不可靠）。
    version: 84,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_components (
        id          TEXT    PRIMARY KEY,
        name        TEXT    NOT NULL,
        height      INTEGER NOT NULL DEFAULT 160,
        fields_json TEXT    NOT NULL DEFAULT '[]',
        body        TEXT    NOT NULL,
        source      TEXT    NOT NULL,
        created_at  INTEGER NOT NULL
      );
    `,
  },
  {
    // v85: 画布布局模板库（画布布局模板 · 批 1）。用户把模板代码整段粘进模板库面板，解析
    //  通过后入库，之后从库里「插到画布」长出一块模板区域。
    //
    //  与 v84 组件库同口径，**不分 scope**：模板是资产，这本书里攒的四象限，换个主题照用。
    //
    //  只拆出 name / slot_model 两列做冗余（左栏列表要显示，不想为了列个名字把每行代码都
    //  求值一遍）；params / layout / skin 这些函数没法落库，一律留在 source 里，用时现求值。
    //
    //  插到画布上的区域存的是 source 的**快照**（canvas_regions.source），与本表没有引用
    //  关系：库里改了、删了，画布上已有的区域照常渲染（同组件方块的快照口径）。
    version: 85,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_templates (
        id         TEXT    PRIMARY KEY,
        name       TEXT    NOT NULL DEFAULT '',
        slot_model TEXT    NOT NULL DEFAULT 'list',
        source     TEXT    NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    // v86: 画布上的模板区域（画布布局模板 · 批 2）。一条 = 画布上实际长出来的一块区域：
    //  模板代码的**快照** + 当前参数 + 槽位数据 + 落点。
    //
    //  scope_kind + scope_id 与 canvas_cards（v83）同口径：区域是某块画布上的东西，跟着
    //  范围走；库（v85）是全局资产，两者不共用一张表也不设外键——插入即快照，库里改了删了
    //  都影响不到已插入的区域。
    //
    //  slots_json 存的是**原始树 / 列表**（RawSlot[]，tree 用 children 串），不是拍平后的
    //  结果：拍平与布局是每次渲染现算的，把算出来的东西落库只会在模板改版后互相打架。
    //  卡片归属哪个槽也只由这里记（cardId），canvas_cards 一列没加——卡在槽里时它自己的
    //  x/y 不再有意义，脱槽 / 删区域时再按最后一次渲染的绝对坐标写回去。
    //
    //  rows / cols 只有 grid 模型用得上（其余恒 1/1）：格数是用户「加一行 / 加一列」加出来的，
    //  推不出来也不该从槽位反推——空行空列反推就没了。
    //
    //  无外键（沿用 v34/v36/v75/v82/v83 的画布层口径：pool 连接下 PRAGMA foreign_keys 不可靠）。
    version: 86,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_regions (
        id          TEXT    PRIMARY KEY,
        scope_kind  TEXT    NOT NULL,
        scope_id    TEXT    NOT NULL,
        name        TEXT    NOT NULL DEFAULT '',
        slot_model  TEXT    NOT NULL DEFAULT 'list',
        source      TEXT    NOT NULL DEFAULT '',
        x           REAL    NOT NULL DEFAULT 0,
        y           REAL    NOT NULL DEFAULT 0,
        params_json TEXT    NOT NULL DEFAULT '{}',
        slots_json  TEXT    NOT NULL DEFAULT '[]',
        rows        INTEGER NOT NULL DEFAULT 1,
        cols        INTEGER NOT NULL DEFAULT 1,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_regions_scope ON canvas_regions(scope_kind, scope_id);
    `,
  },
  {
    // v88: 写作卡片内嵌媒体块的登记表（写作卡片内嵌媒体块 · 批 1）。一行 = 一个落进
    //  `$APPDATA/canvas_media/blocks/<id>.<ext>` 的文件，卡片正文里的 mediaBlock 方块只存 id，
    //  路径与 MIME 现算——把 asset URL 写进 doc_json，换台机器就全断了。
    //
    //  去重口径是**单卡内按内容哈希**：同一张图在一张卡里插两次只存一份文件（UNIQUE(card_id, hash)
    //  是这条纪律的硬保障），换张卡各存各的——跨卡共享一份文件就得引用计数，删卡时谁都不敢动手。
    //
    //  无外键（沿用 v34/v36/v75/v82/v83 的画布层口径：pool 连接下 PRAGMA foreign_keys 不可靠）：
    //  卡删了留下的孤儿行由前端挂载时的 gcOrphanCardMedia 扫掉。
    version: 88,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_card_media (
        id         TEXT    PRIMARY KEY,
        card_id    TEXT    NOT NULL,
        hash       TEXT    NOT NULL,
        kind       TEXT    NOT NULL,
        ext        TEXT    NOT NULL,
        mime       TEXT    NOT NULL DEFAULT '',
        file_name  TEXT    NOT NULL DEFAULT '',
        size       INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_canvas_card_media_dedup ON canvas_card_media(card_id, hash);
      CREATE INDEX IF NOT EXISTS idx_canvas_card_media_card ON canvas_card_media(card_id);
    `,
  },
  {
    // v89: 写作卡片的「收起」位（卡片引用与关联卡 · 批 1）。collapsed=1 的卡不在画布上长节点、
    //  不参与连线，只能从引用它的卡里点开弹出——用来收纳那些「被反复引用但不值得占画布位置」的
    //  小卡（术语、片段、素材）。
    //
    //  版本号让到 89：87 被并行分支 canvas-media-cards 占着，88 被写作卡片内嵌媒体块占着（那条
    //  已经合入 main，不能改号）。migrate() 是按数组顺序逐条执行 version > current 的迁移，不
    //  要求版本号连续，跳号无害。
    //
    //  收起时**不清 x/y**：旧坐标留着无害（没有节点就没人读它），钉回画布时按当前视口重写。
    //  另：谁引用了谁没有单独的引用表——引用是 doc_json 里的 TipTap mark，反向索引由内存里
    //  整批卡片现扫（services/canvas/cardRefs.ts）。加表就等于给编辑器里的每次撤销/重做都配一份
    //  事务同步，代价远大于扫一遍几十份 JSON。
    version: 89,
    sql: `ALTER TABLE canvas_cards ADD COLUMN collapsed INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // v90: 主题大纲三表（提炼到画布 · 批 1）。一主题至多一份大纲，三层定死：
    //  一级议题(issue) / 二级观点(claim) / 三级材料(material)——层级由父节点推出，
    //  kind 只是冗余存储便于查询，权威判断在 src/outline 的纯函数里。
    //
    //  parent_id 自引用 FK CASCADE 只是最后一道兜底：命令层写入走「整主题 DELETE + 重插」，
    //  子树级联删在纯函数里就算完了（pool 连接下 PRAGMA foreign_keys 不可靠，见 v34/v86 口径）。
    //  source_chunk_id 刻意不设 FK：书删了锚失效，但材料自带 source_label 快照，仍然自足。
    //
    //  outline_versions 每版存**全量快照**而非逆操作：大纲规模小（几十节点），回滚=恢复快照
    //  并记一个新版本（author='rollback'），绕开逆原语的复杂度。
    version: 90,
    sql: `
      CREATE TABLE IF NOT EXISTS outline_nodes (
        id               TEXT    PRIMARY KEY,
        topic_id         TEXT    NOT NULL,
        parent_id        TEXT    NULL REFERENCES outline_nodes(id) ON DELETE CASCADE,
        kind             TEXT    NOT NULL,
        position         INTEGER NOT NULL DEFAULT 0,
        text             TEXT    NOT NULL DEFAULT '',
        body             TEXT    NULL,
        confidence       TEXT    NULL,
        attrs_json       TEXT    NOT NULL DEFAULT '{}',
        source_kind      TEXT    NULL,
        source_chunk_id  TEXT    NULL,
        source_label     TEXT    NOT NULL DEFAULT '',
        canvas_region_id TEXT    NULL,
        canvas_card_id   TEXT    NULL,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outline_nodes_topic ON outline_nodes(topic_id);
      CREATE INDEX IF NOT EXISTS idx_outline_nodes_parent ON outline_nodes(parent_id);
      CREATE TABLE IF NOT EXISTS outline_links (
        id         TEXT    PRIMARY KEY,
        topic_id   TEXT    NOT NULL,
        a_node_id  TEXT    NOT NULL REFERENCES outline_nodes(id) ON DELETE CASCADE,
        b_node_id  TEXT    NOT NULL REFERENCES outline_nodes(id) ON DELETE CASCADE,
        kind       TEXT    NOT NULL,
        note       TEXT    NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_outline_links_topic ON outline_links(topic_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_outline_links_pair ON outline_links(a_node_id, b_node_id, kind);
      CREATE TABLE IF NOT EXISTS outline_versions (
        id            TEXT    PRIMARY KEY,
        topic_id      TEXT    NOT NULL,
        seq           INTEGER NOT NULL,
        note          TEXT    NOT NULL DEFAULT '',
        author        TEXT    NOT NULL,
        ops_json      TEXT    NOT NULL DEFAULT '[]',
        snapshot_json TEXT    NOT NULL,
        created_at    INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_outline_versions_seq ON outline_versions(topic_id, seq);
    `,
  },
  {
    // v91: 大纲可视化呈现元数据。画布正文、区域和坐标仍由 canvas_cards / canvas_regions
    // 保存；这三张表只记录呈现版本、受管理对象绑定，以及 AI 最近一次成功写入的属性基线。
    // 当前值与 user_modified 在读取时计算，避免画布每次编辑都同步两份事实源。
    //
    // 不给 canvas_* / topics 加 FK：延续 v83/v86 的画布口径，pool 连接下 foreign_keys
    // 不能作为可靠清理机制。多态 entity_id 也无法用单一 FK 表达，删除与降级由命令层同批处理。
    version: 91,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_presentations (
        topic_id        TEXT    PRIMARY KEY,
        version         INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
        last_plan_id    TEXT    NULL,
        last_plan_hash  TEXT    NULL,
        outline_version INTEGER NOT NULL CHECK (outline_version >= 1),
        last_note       TEXT    NOT NULL,
        catalog_version INTEGER NOT NULL CHECK (catalog_version >= 1),
        updated_at      INTEGER NOT NULL CHECK (updated_at >= 0)
      );

      CREATE TABLE IF NOT EXISTS canvas_presentation_bindings (
        topic_id             TEXT    NOT NULL,
        entity_type          TEXT    NOT NULL CHECK (entity_type IN ('region', 'card', 'block')),
        entity_id            TEXT    NOT NULL,
        parent_entity_id     TEXT    NULL,
        outline_node_ids_json TEXT   NOT NULL DEFAULT '[]'
          CHECK (json_valid(outline_node_ids_json) AND json_type(outline_node_ids_json) = 'array'),
        plan_block_key       TEXT    NULL,
        content_mode         TEXT    NULL
          CHECK (content_mode IS NULL OR content_mode IN ('auto', 'overridden', 'suppressed', 'detached')),
        last_outline_version INTEGER NOT NULL CHECK (last_outline_version >= 1),
        created_at           INTEGER NOT NULL CHECK (created_at >= 0),
        updated_at           INTEGER NOT NULL CHECK (updated_at >= 0),
        PRIMARY KEY (entity_type, entity_id),
        CHECK (
          (entity_type = 'region' AND parent_entity_id IS NULL
            AND plan_block_key IS NULL AND content_mode IS NULL
            AND json_array_length(outline_node_ids_json) = 1)
          OR
          (entity_type = 'card' AND parent_entity_id IS NOT NULL
            AND plan_block_key IS NULL AND content_mode IS NULL
            AND json_array_length(outline_node_ids_json) = 1)
          OR
          (entity_type = 'block' AND parent_entity_id IS NOT NULL
            AND plan_block_key IS NOT NULL AND content_mode IS NOT NULL)
        )
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_presentation_bindings_topic
        ON canvas_presentation_bindings(topic_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_canvas_presentation_bindings_block_key
        ON canvas_presentation_bindings(topic_id, parent_entity_id, plan_block_key)
        WHERE entity_type = 'block';

      CREATE TABLE IF NOT EXISTS canvas_presentation_aspects (
        entity_type       TEXT    NOT NULL CHECK (entity_type IN ('region', 'card', 'block')),
        entity_id         TEXT    NOT NULL,
        aspect            TEXT    NOT NULL
          CHECK (aspect IN ('title', 'layout', 'presentation', 'content', 'component_data', 'lifecycle')),
        locked            INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        last_ai_hash      TEXT    NULL,
        last_ai_value_json TEXT   NULL
          CHECK (last_ai_value_json IS NULL OR json_valid(last_ai_value_json)),
        updated_at        INTEGER NOT NULL CHECK (updated_at >= 0),
        PRIMARY KEY (entity_type, entity_id, aspect)
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_presentation_aspects_entity
        ON canvas_presentation_aspects(entity_type, entity_id);
    `,
  },
  {
    // v92: 洗掉 v91 三表里的存量孤儿。绑定行只用字符串记住大纲节点与画布实体，没有 FK
    // 兜着（见 v91 注释），而 revise_outline 是整主题重写——大纲被推倒重来一次，旧节点 id
    // 全废，绑定与属性基线却原样留着。实测一个主题下积了 76 条孤儿绑定 + 170 条孤儿基线。
    //
    // 只删呈现元数据：canvas_cards / canvas_regions 一行不动（卡片是用户内容，节点没了它
    // 降级成普通卡片），canvas_presentations 的总账行也不动（version 还要给冲突检测计数）。
    //
    // 判据与命令层（commands/presentationCleanup.ts）同一套，保守取「引用的节点一个都不在」
    // 才算孤儿：部分节点还在的留给下一次 present_outline 修正，空数组的块级绑定本就不挂节点。
    // a) 里 json_each 是表值函数，引用外层列必须写全限定名，否则 SQLite 认不出这是相关子查询。
    version: 92,
    sql: `
      DELETE FROM canvas_presentation_bindings
      WHERE json_array_length(outline_node_ids_json) > 0
        AND NOT EXISTS (
          SELECT 1 FROM json_each(canvas_presentation_bindings.outline_node_ids_json) je
          JOIN outline_nodes n ON n.id = je.value
        );

      DELETE FROM canvas_presentation_bindings
      WHERE (entity_type = 'region' AND entity_id NOT IN (SELECT id FROM canvas_regions))
         OR (entity_type = 'card'   AND entity_id NOT IN (SELECT id FROM canvas_cards))
         OR (entity_type = 'block'  AND parent_entity_id NOT IN (SELECT id FROM canvas_cards));

      DELETE FROM canvas_presentation_bindings
      WHERE entity_type = 'block'
        AND NOT EXISTS (
          SELECT 1 FROM canvas_presentation_bindings p
          WHERE p.entity_type = 'card'
            AND p.entity_id = canvas_presentation_bindings.parent_entity_id
        );

      DELETE FROM canvas_presentation_aspects
      WHERE NOT EXISTS (
        SELECT 1 FROM canvas_presentation_bindings b
        WHERE b.entity_type = canvas_presentation_aspects.entity_type
          AND b.entity_id = canvas_presentation_aspects.entity_id
      );
    `,
  },
  {
    // v93: 样式预设与资产草稿（画布资产 V2.1 · 批 2）。
    //
    //  canvas_style_presets 一行 = 一个**不可变版本**：预设就是一组画布 token 的覆盖值
    //  （不含可执行代码），改一次就是同 id 的新版本行，旧版本原样留着——画布上已经引用了
    //  旧版本的区域不该因为库里改了名字就换个样子。status 只做「还能不能被新方案选中」的
    //  开关（retired 的版本不进 Catalog），不删行。
    //
    //  canvas_asset_drafts 是四个创作工具的落脚点：AI 先写草稿、校验、预览，用户确认后才
    //  发布成正式资产。V2.1 只开放 asset_kind='style_preset'（不需要审批），approval_token
    //  留给 V2.2 的代码资产闸门。两张表都不设外键（沿用画布层口径）。
    //
    //  应用状态与受管理状态的改动拆到 v94 / v95：migrate() 的「重放幂等」保护只认整批都是
    //  ALTER TABLE ADD COLUMN，漂移自愈只认整批都是 CREATE IF NOT EXISTS（见 v70 注释），
    //  混在一批里两道保护都失效，所以这里只留纯建表。
    version: 93,
    sql: `
      CREATE TABLE IF NOT EXISTS canvas_style_presets (
        id          TEXT    NOT NULL,
        version     INTEGER NOT NULL CHECK (version >= 1),
        name        TEXT    NOT NULL,
        description TEXT    NOT NULL DEFAULT '',
        tokens_json TEXT    NOT NULL DEFAULT '{}'
          CHECK (json_valid(tokens_json) AND json_type(tokens_json) = 'object'),
        origin      TEXT    NOT NULL DEFAULT 'user' CHECK (origin IN ('builtin', 'user')),
        status      TEXT    NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'retired')),
        created_at  INTEGER NOT NULL CHECK (created_at >= 0),
        PRIMARY KEY (id, version)
      );

      CREATE TABLE IF NOT EXISTS canvas_asset_drafts (
        draft_id        TEXT    PRIMARY KEY,
        asset_kind      TEXT    NOT NULL
          CHECK (asset_kind IN ('style_preset', 'template', 'component')),
        asset_id        TEXT    NOT NULL,
        payload_json    TEXT    NOT NULL CHECK (json_valid(payload_json)),
        content_hash    TEXT    NOT NULL,
        status          TEXT    NOT NULL
          CHECK (status IN ('draft', 'validated', 'previewed', 'needs_user_review', 'published', 'rejected')),
        validation_json TEXT    NULL
          CHECK (validation_json IS NULL OR json_valid(validation_json)),
        approval_token  TEXT    NULL,
        created_at      INTEGER NOT NULL CHECK (created_at >= 0),
        updated_at      INTEGER NOT NULL CHECK (updated_at >= 0)
      );
      CREATE INDEX IF NOT EXISTS idx_canvas_asset_drafts_asset
        ON canvas_asset_drafts(asset_kind, asset_id);
    `,
  },
  {
    // v94: 样式引用的落点（画布资产 V2.1 · 批 2）。画布级一份、区域级一份，都存资产引用
    //  （{kind,id,version}）而不是 token 值本身——预设改版后画布上引用的仍是那个确定版本。
    //  NULL = 该级没有样式，逐级向上继承到主题默认。
    //
    //  只放 ALTER TABLE ADD COLUMN，好让 migrate() 的重放幂等窄验证兜得住（见 v70 注释）。
    version: 94,
    sql: `
      ALTER TABLE canvas_presentations ADD COLUMN canvas_style_json TEXT NULL;
      ALTER TABLE canvas_presentation_bindings ADD COLUMN style_ref_json TEXT NULL;
    `,
  },
  {
    // v95: 放宽 canvas_presentation_aspects 的两处 CHECK（画布资产 V2.1 · 批 2）。
    //  entity_type 增 'canvas'（entity_id = topic_id）——整块画布是唯一一个没有绑定行的
    //  受管理对象；aspect 增 'style'，画布级与区域级样式共用同一套锁定/基线机制。
    //
    //  SQLite 改不了 CHECK，只能整表重建。表里只有元数据（锁位与 AI 基线），照搬即可。
    //  整段天然幂等：重放一次就是再重建一次，与拨回版本号重跑的场景兼容。
    version: 95,
    sql: `
      DROP TABLE IF EXISTS canvas_presentation_aspects_v95;
      CREATE TABLE canvas_presentation_aspects_v95 (
        entity_type       TEXT    NOT NULL CHECK (entity_type IN ('canvas', 'region', 'card', 'block')),
        entity_id         TEXT    NOT NULL,
        aspect            TEXT    NOT NULL
          CHECK (aspect IN ('title', 'layout', 'presentation', 'content', 'component_data', 'style', 'lifecycle')),
        locked            INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        last_ai_hash      TEXT    NULL,
        last_ai_value_json TEXT   NULL
          CHECK (last_ai_value_json IS NULL OR json_valid(last_ai_value_json)),
        updated_at        INTEGER NOT NULL CHECK (updated_at >= 0),
        PRIMARY KEY (entity_type, entity_id, aspect)
      );
      INSERT INTO canvas_presentation_aspects_v95
        (entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at)
      SELECT entity_type, entity_id, aspect, locked, last_ai_hash, last_ai_value_json, updated_at
        FROM canvas_presentation_aspects;
      DROP TABLE canvas_presentation_aspects;
      ALTER TABLE canvas_presentation_aspects_v95 RENAME TO canvas_presentation_aspects;
      CREATE INDEX IF NOT EXISTS idx_canvas_presentation_aspects_entity
        ON canvas_presentation_aspects(entity_type, entity_id);
    `,
  },
  {
    // v96: 代码资产版本化（画布资产 V2.2 · 批 5）。组件库与模板库各加 version / origin，
    //  存量行吃 DEFAULT（version=1、origin='user'）——库里现有的都是用户自己粘进来的。
    //
    //  与 canvas_style_presets 的「一版一行」**不同**：这两张表主键仍是 id，发布新版本
    //  是原地更新那一行的 body / source 并把 version +1，不新增行。理由是画布上已插入的
    //  组件方块与模板区域存的都是插入那一刻的**源码快照**（compBlock attrs /
    //  canvas_regions.source），旧版本天然被快照持有，库里不必再留一份；而组件库 / 模板库
    //  面板与 CRUD 全按「一个 id 一行」工作，改成复合主键要连带重做整套面板，不划算。
    //  Catalog 因此始终只暴露每个 id 的最新版本。
    //
    //  只放 ALTER TABLE ADD COLUMN，好让 migrate() 的重放幂等窄验证兜得住（见 v70 注释）。
    version: 96,
    sql: `
      ALTER TABLE canvas_components ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE canvas_components ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';
      ALTER TABLE canvas_templates ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE canvas_templates ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';
    `,
  },
  {
    // v97: 代码资产也软删（画布可视化迭代 · 批 1）。组件库与模板库各加 status，存量行吃
    //  DEFAULT 'published'，删除从此与样式预设同一口径：置 'retired' 就是「以后别再选它了」，
    //  行留着。画布上已插入的组件方块与模板区域存的是源码快照，本来就不看这张表；留着行是为了
    //  「恢复」还有东西可恢复。库面板与 Catalog 一律只列 published，「我的资产」列表两种都列。
    //
    //  只放 ALTER TABLE ADD COLUMN，好让 migrate() 的重放幂等窄验证兜得住（见 v70 注释）。
    version: 97,
    sql: `
      ALTER TABLE canvas_components ADD COLUMN status TEXT NOT NULL DEFAULT 'published';
      ALTER TABLE canvas_templates ADD COLUMN status TEXT NOT NULL DEFAULT 'published';
    `,
  },
  {
    // v98: wiki 页面的编辑者归属与审查快照（问题导向知识库 · 批 2d）。wiki 文件在磁盘上，
    //  主要写入者是外部 agent，应用只是观察者——「这一页被谁编辑过」没有任何权威来源，只能靠
    //  应用自己记一份内容指纹反推：应用内保存时打「用户」标并同步指纹；扫描时发现指纹变了而
    //  又不是应用刚存的，那就是外部 agent 写的，记「AI」。两个标位只加不减（编辑过就是编辑过）。
    //
    //  主键 (root, rel)：wiki 根是用户运行时自选的目录，换根就是另一套页面，rel 会撞。
    //  review_snapshot / reviewed_at 是批 4 审查要的「上次审查时全文」，本批只建列不写。
    //  页面从磁盘消失时不删行——审查历史还要用。
    //
    //  纯 CREATE TABLE IF NOT EXISTS，吃得到 healCreateDrift 的结构漂移自愈（见 migrate.ts）。
    version: 98,
    sql: `
      CREATE TABLE IF NOT EXISTS wiki_page_state (
        root            TEXT    NOT NULL,
        rel             TEXT    NOT NULL,
        last_seen_hash  TEXT    NOT NULL,
        edited_by_user  INTEGER NOT NULL DEFAULT 0,
        edited_by_ai    INTEGER NOT NULL DEFAULT 0,
        review_snapshot TEXT    NULL,
        reviewed_at     INTEGER NULL,
        updated_at      INTEGER NOT NULL,
        PRIMARY KEY (root, rel)
      );
    `,
  },
  {
    // v99: 内置 agent 整块退役——drop 掉全部 agent_* 表（14 张），外加更早的 V1 对话三表
    //  （ai_conversations / chat_evidence / chat_evidence_conflicts）。应用不再自带对话式
    //  agent，逻辑层（services/agentV2、aiChatStore、aiChatLedgerStore、conversationKey）
    //  与前端入口（components/ChatPanel）同批删除，这些表从此无人读写；留着只会让新库白建
    //  一堆空表，也让后来人误以为还有活着的写入方。
    //
    //  不可逆：会话历史、证据台账（agent_evidence / chat_evidence）、逐轮 transcript 随之
    //  清空。退役即弃数据，没有导出/降级路径——画布与 wiki 的产物不在这些表里，不受影响。
    //
    //  删除顺序自子向父（candidates → attempts/research_sessions → conversations，账本两表
    //  → ai_conversations）：库里 PRAGMA foreign_keys=ON，先删父表会撞上子表里的存量行报
    //  FK 违例。
    //  索引不单独 drop——DROP TABLE 连带删掉表上的索引，13 个 idx_agent_* 与 V1 侧的
    //  idx_ai_conv_conv / idx_chat_evidence_conv 全是单表索引，这些表上既没有跨表索引，
    //  也没有 FTS 虚表（chunk_fts 只挂 chunk 侧）和触发器/视图。
    //  一律 IF EXISTS：这些表分别由 v13/v47/v50/v53/v72 建出，老库未必每张都在。
    version: 99,
    sql: `
      DROP TABLE IF EXISTS agent_search_candidates;
      DROP TABLE IF EXISTS agent_search_attempts;
      DROP TABLE IF EXISTS agent_research_transcript;
      DROP TABLE IF EXISTS agent_research_state;
      DROP TABLE IF EXISTS agent_evidence;
      DROP TABLE IF EXISTS agent_tool_traces;
      DROP TABLE IF EXISTS agent_research_sessions;
      DROP TABLE IF EXISTS agent_messages;
      DROP TABLE IF EXISTS agent_rolling_summaries;
      DROP TABLE IF EXISTS agent_tasks;
      DROP TABLE IF EXISTS agent_operations;
      DROP TABLE IF EXISTS agent_pending_decisions;
      DROP TABLE IF EXISTS agent_terminal_states;
      DROP TABLE IF EXISTS agent_conversations;

      DROP TABLE IF EXISTS chat_evidence_conflicts;
      DROP TABLE IF EXISTS chat_evidence;
      DROP TABLE IF EXISTS ai_conversations;
    `,
  },
  {
    // v100: 资料的「未读」位（资料库未读提示）。新导入的资料在用户点开之前算未读，
    //  资料库 tab 与书卡上各亮一个小红点，点开即消。
    //
    //  语义：first_opened_at IS NULL = 未读；一旦点开（进资料空间或进阅读器）写入时间戳，
    //  之后不再回退。选「首次打开时间」而不是布尔位，是因为时间戳还能顺带回答「这本什么时候
    //  第一次被翻开」，成本一样。新导入的行天然为 NULL——所有 INSERT INTO books 都是显式列
    //  清单，不写这列。
    //
    //  只放 ALTER TABLE ADD COLUMN，好让 migrate() 的重放幂等窄验证兜得住（见 v70 注释）；
    //  存量回填是 DML，另起 v101。
    version: 100,
    sql: `
      ALTER TABLE books ADD COLUMN first_opened_at INTEGER;
    `,
  },
  {
    // v101: 存量资料一律算已读（承接 v100）。回填 created_at——老库没记过真实的首次打开时间，
    //  用「添加时间」近似即可；不回填的话升级后整个书库突然全是红点。
    //
    //  与 v100 分开是为了重放：v100 是纯 ADD COLUMN，拨回版本重放走 duplicate column 窄验证；
    //  这条只有 DML，重放不报错。代价是重放会把「升级后新导入、还没点开」的资料也一并标成已读
    //  （红点消失）。重放只出现在多分支共用开发库把 schema_version 拨回去的场景，丢的是几个
    //  红点，不动正文数据，接受。
    version: 101,
    sql: `
      UPDATE books SET first_opened_at = created_at WHERE first_opened_at IS NULL;
    `,
  },
  {
    // v102: 收件箱 · 关注源监测（批 0）。两张新表：feeds 是用户登记的订阅源，feed_items 是
    //  拉回来的条目流。条目去重不在应用层比对，靠 UNIQUE(feed_id, guid) + INSERT OR IGNORE：
    //  guid 优先用 feed 自带的，缺失时由解析层退化为「link 归一化后的哈希」（见
    //  core/src/feeds/parseFeed.ts），所以这一列永远非空。
    //
    //  status 是条目的一生：unseen（新到）→ seen（扫过）→ saved（收进资料库）/ ignored（不要）；
    //  14 天没处理的由调度器 sweep 成 archived，收件箱不许变成第二个永远读不完的待读列表。
    //  saved_book_id 指向 books.id，但**不建外键**：资料被用户删掉时，条目只该退回「没收录」的
    //  展示，不该被级联删掉——收件箱的历史与资料库的存亡是两件事。
    //  feed_id 反过来是真外键 + ON DELETE CASCADE：删源就是连它的条目一起不要了。
    //
    //  两个索引对应两条唯一的读路径：按状态+到达时间取「今天有什么」（含红点计数与归档 sweep），
    //  按源+发布时间倒序取左栏筛选后的单源流。
    //
    //  纯 CREATE ... IF NOT EXISTS，吃得到 healCreateDrift 的结构漂移自愈（见 migrate.ts）；
    //  books 的新列是 ADD COLUMN，另起 v103，理由同 v100/v101 的拆分。
    version: 102,
    sql: `
      CREATE TABLE IF NOT EXISTS feeds (
        id              TEXT    PRIMARY KEY,
        title           TEXT    NOT NULL,
        url             TEXT    NOT NULL UNIQUE,
        site_url        TEXT,
        icon_data_url   TEXT,
        interval_min    INTEGER NOT NULL DEFAULT 60,
        enabled         INTEGER NOT NULL DEFAULT 1,
        etag            TEXT,
        last_modified   TEXT,
        last_fetched_at INTEGER,
        last_error      TEXT,
        fail_count      INTEGER NOT NULL DEFAULT 0,
        created_at      INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS feed_items (
        id            TEXT    PRIMARY KEY,
        feed_id       TEXT    NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        guid          TEXT    NOT NULL,
        title         TEXT    NOT NULL,
        link          TEXT,
        summary       TEXT,
        content_html  TEXT,
        published_at  INTEGER,
        fetched_at    INTEGER NOT NULL,
        status        TEXT    NOT NULL DEFAULT 'unseen',
        saved_book_id TEXT,
        UNIQUE(feed_id, guid)
      );

      CREATE INDEX IF NOT EXISTS idx_feed_items_status_fetched ON feed_items(status, fetched_at);
      CREATE INDEX IF NOT EXISTS idx_feed_items_feed ON feed_items(feed_id, published_at DESC);
    `,
  },
  {
    // v103: 资料记一笔「从哪个订阅源来的」（承接 v102）。本期只写不读——收录时带上，
    //  为将来资料库「按来源筛选」留数据，免得日后回填。手动导入的资料这一列为空。
    //
    //  与 v102 分开是为了重放：这条是纯 ADD COLUMN，版本被拨回重跑时吃 migrate() 的
    //  duplicate column 窄验证；混进 CREATE TABLE 那批就失去这层保护（见 v100/v101）。
    version: 103,
    sql: `
      ALTER TABLE books ADD COLUMN feed_id TEXT;
    `,
  },
  {
    // v104: 订阅文件夹（订阅侧栏改版）。侧栏「订阅」下挂文件夹、文件夹下挂源，只有一层，
    //  一个源最多属于一个文件夹；没归类的源直接挂在「订阅」下。归属记在 feeds.folder_id（v105），
    //  这张表只存文件夹本身：名字（不加唯一约束，同名由用户自己分辨）与侧栏顺序 sort_order。
    //
    //  删文件夹只拆文件夹、不动订阅：里面的源退回未归类。所以 folder_id **不建外键**——
    //  ON DELETE SET NULL 依赖 PRAGMA foreign_keys 的连接状态，改由 feedRepo.deleteFolder
    //  在同一事务里先把成员置 NULL 再删行（同 v102 saved_book_id 不建外键的思路）。
    //
    //  纯 CREATE ... IF NOT EXISTS，吃得到 healCreateDrift 的结构漂移自愈；feeds 的新列是
    //  ADD COLUMN，另起 v105，理由同 v102/v103 的拆分。
    version: 104,
    sql: `
      CREATE TABLE IF NOT EXISTS feed_folders (
        id         TEXT    PRIMARY KEY,
        name       TEXT    NOT NULL,
        sort_order INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    // v105: 源归属哪个文件夹（承接 v104）。NULL = 未归类；新订阅的源（目录订阅、添加来源）
    //  一律落未归类，OPML 导入按分组名落到同名文件夹。
    //
    //  不建索引：feeds 是用户手动登记的短表（百来行顶天），侧栏按文件夹分组在内存里做，
    //  而且这批一旦混进 CREATE INDEX 就失去 migrate() 对纯 ADD COLUMN 的重放保护（见 v100/v101）。
    version: 105,
    sql: `
      ALTER TABLE feeds ADD COLUMN folder_id TEXT;
    `,
  },
  {
    // v106: 精选目录 v1 里两个订阅地址已失效，v2 目录换了新地址，但老用户 feeds 表里存的还是
    //  旧地址，只能靠迁移改过去：Paul Graham 的 aaronsw.com 域名已停放；阮一峰的 atom.xml 被
    //  Cloudflare 人机验证拦。新地址与 src/data/feedDirectory.json 逐字一致——目录「已订阅」
    //  按 url 精确匹配，差一个字符就显示成没订阅。
    //
    //  换地址时一并重置抓取状态：
    //  - etag / last_modified 属于旧地址，带着去对新地址发条件请求会出错，必须清掉；
    //  - last_fetched_at 置 NULL 是故意的：core/src/feeds/fetchFeed.ts 以 lastFetchedAt == null
    //    判定首次拉取，首次拉取走 limitFirstFetch 并以 seen 入库，新源带回的历史文章不会冲进
    //    收件箱当「新到」；
    //  - last_error / fail_count 是旧地址攒下的失败记录，一并归零。
    //
    //  NOT EXISTS：用户若已同时订阅了新地址，feeds.url 是 UNIQUE，直接改会撞约束；这种情况
    //  保留旧行不动，不替用户删数据。旧地址下已有的条目原样保留——guid 不同，新地址拉回的条目
    //  可能与旧条目重复显示在该源下，接受。
    //
    //  纯 DML，重放（多分支共用开发库把 schema_version 拨回）无害：旧地址已不存在就什么都不改。
    version: 106,
    sql: `
      UPDATE feeds
         SET url = 'https://raw.githubusercontent.com/Olshansk/pgessays-rss/main/feed.xml',
             etag = NULL, last_modified = NULL, last_fetched_at = NULL,
             last_error = NULL, fail_count = 0
       WHERE url = 'http://www.aaronsw.com/2002/feeds/pgessays.rss'
         AND NOT EXISTS (SELECT 1 FROM feeds WHERE url = 'https://raw.githubusercontent.com/Olshansk/pgessays-rss/main/feed.xml');

      UPDATE feeds
         SET url = 'https://feeds.feedburner.com/ruanyifeng',
             etag = NULL, last_modified = NULL, last_fetched_at = NULL,
             last_error = NULL, fail_count = 0
       WHERE url = 'https://www.ruanyifeng.com/blog/atom.xml'
         AND NOT EXISTS (SELECT 1 FROM feeds WHERE url = 'https://feeds.feedburner.com/ruanyifeng');
    `,
  },
  {
    // v107: 未看消息一次性清零。侧栏主题红点 = 该主题下还有 unseen 条目；但动态列表过去默认只看
    //  「今天」，更早的未看条目不在列表里，「当前全部已看」够不着，红点永远灭不掉。默认时间改成
    //  「全部」的同时，把这一刻之前攒下的 unseen 一次性视为已看：之后新拉到的才提示。
    //
    //  只动 unseen → seen；saved / ignored / archived 是用户处理过（或 sweep 过）的结果，不碰。
    //  纯 DML，重放（多分支共用开发库把 schema_version 拨回）会把当时的 unseen 再清一遍——
    //  只影响开发库，接受。
    version: 107,
    sql: `
      UPDATE feed_items SET status = 'seen' WHERE status = 'unseen';
    `,
  },
  {
    // v108: 照片集（照片导入批 1）。照片集不另起实体：它就是 books 里 format='photos' 的一行，
    //  资料表、主题归属、地图、删除、改名全部复用原文那套。books.file_path 的取值：
    //  - 文件夹导入的 = 源文件夹绝对路径。作唯一键用：同一文件夹再导一次，并入原照片集；
    //  - 零散照片 / 新建的空照片集 = `photos://<id>`。
    //
    //  photos 是照片集里的一张张照片。file_path 是复制进 <appData>/photos/<albumId>/ 的正片
    //  （HEIC/RAW 已转 JPG），thumb_path 是长边 512 的缩略图（生成失败为 NULL）；source_path /
    //  file_name+size_bytes 记原文件，用于再导时去重。taken_at 取 EXIF 拍摄时间，缺省取文件 mtime。
    //  live_video_path 是 Live Photo 配对的 mov（一并复制，不进音视频）。
    //
    //  photo_album_videos 记「随照片一起导进来的视频」：视频本身仍是独立的 books 行（音视频原文），
    //  这里只登记它属于哪个照片集、拍摄时间，供照片集页面按天穿插。
    //
    //  两张表的外键都 ON DELETE CASCADE：删照片集（deleteBookWithDegrade 删 books 行，连接开着
    //  foreign_keys）连带删照片行与视频登记；磁盘上的文件由 bookService.removeBook 另调
    //  remove_photo_album_files 清目录。删掉一个视频原文也只拆登记、不动照片集。
    //
    //  纯 CREATE ... IF NOT EXISTS，吃得到 healCreateDrift 的结构漂移自愈（见 migrate.ts）。
    version: 108,
    sql: `
      CREATE TABLE IF NOT EXISTS photos (
        id              TEXT    PRIMARY KEY,
        album_id        TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        file_path       TEXT    NOT NULL,
        thumb_path      TEXT,
        source_path     TEXT    NOT NULL,
        file_name       TEXT    NOT NULL,
        size_bytes      INTEGER NOT NULL,
        width           INTEGER,
        height          INTEGER,
        taken_at        INTEGER,
        lat             REAL,
        lng             REAL,
        camera          TEXT,
        live_video_path TEXT,
        created_at      INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_photos_album_taken ON photos(album_id, taken_at);
      CREATE INDEX IF NOT EXISTS idx_photos_source ON photos(source_path);

      CREATE TABLE IF NOT EXISTS photo_album_videos (
        album_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        book_id  TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        taken_at INTEGER,
        PRIMARY KEY (album_id, book_id)
      );
    `,
  },
  {
    // v110（v109 让给了 apps-dev 分支的应用表，本机库已经跑过它）: 主题即文件夹——原文的「位置」和「身份」分开。book_id 仍是身份，挂在它上面的表一张不动；
    //  这两列只记位置：
    //  - rel_path：原文文件相对 wiki 根的路径（PDF / EPUB 是复制进主题文件夹的副本，网页 / 转写稿是
    //    生成的 .md 快照）。NULL = 还没落盘（只出现在一次性迁移完成之前）；
    //  - file_hash：文件内容的 sha1。用户在 Finder 里挪了文件，靠它认回是哪一本。
    //  按 rel_path 找书走 v111 的索引。
    //
    //  纯 ADD COLUMN，版本被拨回重放时吃 migrate() 的 duplicate column 窄验证；索引另起 v111，
    //  理由同 v102/v103 的拆分（混进 CREATE INDEX 就失去这层保护）。
    version: 110,
    sql: `
      ALTER TABLE books ADD COLUMN rel_path TEXT;
      ALTER TABLE books ADD COLUMN file_hash TEXT;
    `,
  },
  {
    // v111: books.rel_path 的索引（承接 v110）。挪动文件夹时按前缀批量改 rel_path、文件监听按路径认书都走它。
    //  纯 CREATE INDEX IF NOT EXISTS，重放无害。
    version: 111,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_books_rel_path ON books(rel_path);
    `,
  },
  {
    // v112: 主题资料整理——books.source_hash 记导入时原文件的内容指纹，全库查重用。
    //  file_hash 记的是落盘文件：网页和转写稿落的是生成的 .md，指纹和原文件对不上，不能复用。
    //  纯 ADD COLUMN，版本被拨回重放时吃 migrate() 的 duplicate column 窄验证；索引另起 v113，理由同 v110/v111。
    version: 112,
    sql: `
      ALTER TABLE books ADD COLUMN source_hash TEXT;
    `,
  },
  {
    // v113: 查重要按这两列找书（承接 v112）。纯 CREATE INDEX IF NOT EXISTS，重放无害。
    version: 113,
    sql: `
      CREATE INDEX IF NOT EXISTS idx_books_source_hash ON books(source_hash);
      CREATE INDEX IF NOT EXISTS idx_books_file_hash ON books(file_hash);
    `,
  },
  {
    // v114: PDF 按页存文字——一页一行，page 从 1 起，空白页 / 扫描页也有行（text 为空、has_text = 0），
    //  助手据此报页码、按页读、把无字页转图片。content_raw 照旧存拼好的全文（全库搜索不改）。
    //  page = 0 是存量补抽失败的哨兵行（见 core 的 bookPages），读页时不算。
    //  外键 CASCADE 同 content_raw：删书时随书本体一起清掉。纯 CREATE TABLE IF NOT EXISTS，重放无害。
    version: 114,
    sql: `
      CREATE TABLE IF NOT EXISTS book_pages (
        book_id  TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        page     INTEGER NOT NULL,
        text     TEXT NOT NULL DEFAULT '',
        has_text INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (book_id, page)
      );
    `,
  },
  {
    // v115: 模型用量按天累加（架构 v2 任务 B6）：一天 × 任务 × 服务商 × 模型一行，models.usage 读它，重启不清零。
    //  day 是本地日期 YYYY-MM-DD；只有计数，没有正文。纯 CREATE TABLE IF NOT EXISTS，重放无害。
    version: 115,
    sql: `
      CREATE TABLE IF NOT EXISTS model_usage_daily (
        day               TEXT NOT NULL,
        task              TEXT NOT NULL,
        provider          TEXT NOT NULL,
        model             TEXT NOT NULL,
        calls             INTEGER NOT NULL DEFAULT 0,
        failures          INTEGER NOT NULL DEFAULT 0,
        prompt_tokens     INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens      INTEGER NOT NULL DEFAULT 0,
        cost_usd          REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (day, task, provider, model)
      );
    `,
  },
  {
    // v116: 助手每轮检查点（架构 v2 · W3）：一轮开始记基线提交，结束记这一轮动到的文件与它们收尾时的指纹、挪动；
    //  撤销按它逐文件核对，撤销本身也记一行（undo_of 指回去），可以再撤销。纯 CREATE IF NOT EXISTS，重放无害。
    version: 116,
    sql: `
      CREATE TABLE IF NOT EXISTS agent_checkpoints (
        id          TEXT PRIMARY KEY,
        root        TEXT NOT NULL,
        session_id  TEXT,
        prompt      TEXT NOT NULL DEFAULT '',
        base_commit TEXT,
        commit_sha  TEXT,
        files       TEXT NOT NULL DEFAULT '[]',
        moves       TEXT NOT NULL DEFAULT '[]',
        status      TEXT NOT NULL DEFAULT 'open',
        undo_of     TEXT,
        created_at  INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_checkpoints_session ON agent_checkpoints(session_id, created_at);
    `,
  },
];
