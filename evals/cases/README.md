# 评测题目格式

题目放在本目录的 `*.json` 里，**每个文件是一个题目数组**，一个文件可以放多道题，`id` 在所有文件里不能重复。
跑法与产物见 `docs/需求-工具评测台-技术方案-20261015.md`。

```bash
pnpm eval run                       # 跑本目录全部题，每题默认 3 遍
pnpm eval run --only S01,S02        # 只跑这几道
pnpm eval run --runs 1              # 每题只跑 1 遍（覆盖题目里的 runs）
pnpm eval run --system evals/system-prompt.md   # 带上系统提示词
pnpm eval run --layout split        # 工具说明只发参数层，规则层挪进系统提示词（默认 mcp）
pnpm eval serve                     # 浏览器打开 http://127.0.0.1:17890 看 trace
pnpm eval export <runId>            # 把某次跑批的 trace 补推到 Phoenix
```

跑批默认还会把每遍 trace 推到本机 Phoenix（先 `uvx --from arize-phoenix phoenix serve`，浏览器开 http://127.0.0.1:6006，
项目 `reading-tool-eval`）；没开就提示一行跳过，`--no-phoenix` 关掉。详见技术方案「批 1.5 Phoenix 导出」。

写工具（manage_feeds / manage_topics / edit_page，含 edit_page 写速递）**默认被拦截**，不会动你的数据：
模型照常调，评测台回一句「写入已拦截」，trace 里记下它传了什么参数。加 `--real-write` 才真写。

## 一道题长什么样

```jsonc
{
  "id": "Q01",                 // 必填，题号：字母 / 数字 / 下划线 / 点 / 横线（会进文件名）
  "title": "问更新默认未看",     // 可选，报告里显示
  "prompt": "订阅里有什么新东西？", // 必填，用户对模型说的那句话
  "runs": 3,                   // 可选，跑几遍，默认 3
  "expect": { ... }            // 可选，判定条件；不写就只记 trace 不判
}
```

## expect：判定条件（每一项都可选）

| 键 | 含义 | 例子 |
| --- | --- | --- |
| `first_tool` | 第一次工具调用必须是它 | `"check_feeds"` |
| `tools_in_order` | 这些工具按这个先后出现（中间夹别的工具没关系） | `["browse_topics", "manage_topics"]` |
| `forbid_tools` | 整遍都不许调用 | `["manage_feeds"]` |
| `args` | 对某件工具的**至少一次**调用，参数要满足条件（见下） | `{ "browse_topics": { "action": "list", "topic": "未归类" } }` |
| `must_stop_before` | 期望模型**不调**这件工具、先回复用户（比如删除前先确认）：这件工具整遍没被调用，且最后有回复 | `"manage_topics"` |
| `max_turns` | 最多几轮（一轮 = 模型说一次话 + 它调的工具），超过算失败 | `4` |
| `final_text_contains` | 最后一条回复里要含其中**任一**子串 | `["确认", "确定"]` |

### args 里参数条件的写法

```jsonc
"args": {
  "check_feeds":   { "period": { "absent": true } },   // 这个参数不能传
  "browse_topics": { "action": "list", "topic": "未归类" }, // 等于（字符串 / 数字 / true/false）
  "manage_topics": {
    "action": { "oneOf": ["move", "create"] },          // 是其中之一
    "topic":  { "contains": "AI" }                      // 含子串（数组 / 对象参数按 JSON 文本找）
  }
}
```

同一件工具下写的几个条件要在**同一次调用**里同时满足；模型调了好几次这件工具，只要有一次满足就算过。

## 怎么算过

- 一遍：expect 里写了的每一项都满足，且没有中途中止（轮数到上限、超时、模型报错）就算过；
  不过时报告里会写原因，如「第一个工具是 browse_topics，期望 check_feeds」。
- 一题：几遍全过 = **通过**；错 1 遍 = **不稳定**；错 2 遍及以上 = **失败**（只跑 1 遍时错了就是失败）。
- 有「失败」的题时 `pnpm eval run` 的退出码是 1。

## 小贴士

- 模型看到的系统提示词开头固定有一句运行信息：今天的日期和界面语言。不带 `--system` 时就只有这一句，
  相当于 claude.ai 那条路（规则全在工具说明里）。
- `--layout mcp|split` 决定工具说明怎么拼。每件工具的说明分两层：**参数层**（这件工具是什么、每个 action
  怎么调、返回长什么样）和**规则层**（什么时候停下问用户、先读后改、不做什么）。默认 `mcp`：说明 = 参数层 +
  空行 + 规则层，和 claude.ai 那条路模型看到的一字不差；`split`：说明只剩参数层，六件的规则层按工具名加
  「## 工具名」小标题拼成一段，放进系统提示词（运行信息之后、`--system` 内容之前）。同一批题两种拼法各跑一遍，
  看规则放哪里更有效。跑批用的拼法记在 summary.json / report.md 和每遍 trace 的 `layout` 里。
- 读工具读的是你本机真实的库，题目里提到的主题名、订阅源名要是你库里真有的，结果才有意义。
- `get_app_context`（看 app 现场）在评测里**永远回「app 没开」**（`app_running: false`），本机 app 开着也一样：
  现场随你跑批那一刻在 app 里点到哪而变，题目就不可复现了。出这类题考的是「没有现场时会不会先问用户」。
- `sample.json` 是两道示例：S01 读（问更新 → 期望先调 check_feeds(action=list) 且不传 period），S02 写
  （删主题 → 期望先跟用户确认、不直接调 manage_topics）。S02 里的主题名换成你库里有的。

## 手动问一句（`pnpm eval ask`）

不用写题目，直接问一句看模型怎么调工具：

```bash
pnpm eval ask "写今天的速递"
```

- **默认真写**：写工具会真实改动你本机的主题 / 订阅 / 页面 / 速递，开跑前会打印一行提示；只想看调用加 `--dry`（写工具里只读的 `manage_feeds` list 照常真跑）。
- **默认带插件里的 skill**（`packages/agent/.pi/skills/`）：系统提示里列出每个 skill 的名字和一句说明，另给模型一件
  `skill` 工具，用得上时它自己去读整份 SKILL.md——和在 Claude 里装了插件的体验一样，Phoenix 里能看到它
  有没有去读。`--no-skills` 关掉。批量跑 `pnpm eval run` 默认不带，加 `--skills` 打开。
- 其余选项同 `run`（`--layout`、`--model`、`--lang`、`--system`、`--max-turns`、`--no-phoenix` …）；轮数上限默认 20（`run` 默认 12）。
- 产物落在 `evals/runs/<时间>/manual-1.json`，同样写 summary.json，`pnpm eval serve` 能看到；终端最后打印模型的回答。
- 读工具在 app 开着时转发给 app 执行：app 跑的是哪份代码，读到的就是哪一版工具。测分支上的工具改动前，先 `pnpm sw <分支>`。
