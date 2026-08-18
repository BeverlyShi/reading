# 提炼到大纲 · 交互原型

「提炼到大纲」方案的可交互演示：左侧对话，右侧大纲视图 / 画布视图双切换。
演示的机制：提炼产出**大纲增量变更**（骨架先行 → 内容后填）、叶子升级为父节点时旧块迁入
「总述」、手改保护确认、agent 指令圈定范围、快照撤销。

方案背景：`docs/agent-v2-提炼到大纲方案讨论-20260814.md`

## 怎么起

单文件静态页，没有构建步骤：

```bash
open prototypes/outline-extract-demo/index.html
# 或者起个静态服务（想让 key.local.js 被加载就用这种）
npx serve prototypes/outline-extract-demo
```

## Key 怎么配

沿用 `tools/outline-lab` 的写法：浏览器直调 `https://api.deepseek.com/chat/completions`，
Key 有三个来源，按优先级：

1. 页面右上角的 API Key 输入框（存本 origin 的 `localStorage`，下次自动带出来）；
2. 同目录下的 `key.local.js`（已 gitignore）：

   ```bash
   cp key.local.example.js key.local.js   # 再把 sk-… 填进去
   ```

   本机 Key 可以从钥匙串取：
   `security find-generic-password -s reading-sby -a deepseek -w`

3. 同 origin 下 `outline-lab` 存过的 Key（`outline-lab:apikey`），省得再填一遍。

模型在右上角选，默认 `deepseek-v4-flash`。

## 两种模式

右上角切换，默认脚本模式。

| | 脚本模式 | 真实模式 |
|---|---|---|
| 是否要 Key | 不要 | 要（没 Key 时点了会被弹回脚本模式） |
| 挂载点判定 | 预置（`EXTRACT_PLAN` 写死每条回答落到哪） | 调 DeepSeek，输出 `{action, anchor, relation}` |
| 大纲变更 | 预置的标题与内容块 | 调 DeepSeek，输出 `{title, blocks}` |
| 输入 | 5 条预置问答 | 预置回答可**双击直接改**；也可以在下方自己写「问题 + 一段 AI 回答」提炼 |
| 8 步导览 | 完整可走通 | 机制一致，但落到哪个节点由模型现场判，导览里的节点名不会照着走 |

真实模式的两次调用之间是「骨架先行」：第一段判完挂载点就先把节点占位落到大纲上
（显示「内容块生成中」），第二段回来才填标题与块。

### 代码侧的护栏（不交给模型）

- **别名验真**：大纲序列化时临时给每个节点编 `n1/n2/…`，模型只能引用这些别名；
  返回的 `anchor` 不在别名表里就降级为开新岛（对齐 agent v2「模型不得生成资源 ID」的纪律）。
- **关系收敛**：`relation` 只认 `merge_into_leaf / child / sibling`；对非叶子节点要求
  `merge_into_leaf` 时自动改判 `child`（父节点永远不挂块）。
- **旧块迁移**：`child` 挂到「有内容块的叶子」上时，代码把旧块整体搬进新建的「总述」子节点，
  模型不参与。
- **手改保护**：目标节点被用户手改过且不是纯并列插入时，先弹确认；取消则回滚。
- **静默降级**：HTTP 失败 / 超时（60s）/ JSON 解析失败 / 没给标题，一律回滚本次改动 + toast 提示，
  然后走脚本行为（预置消息走 `EXTRACT_PLAN`，自定义问答兜底开新岛把原文照落）。页面不白屏、不丢内容。

## 已知边界

- agent 指令那段（圈定范围 → 对照大纲 → 变更）两种模式下都是脚本编排，只演示交互形态；
  它依赖脚本模式提炼第 1 条长出来的「政策与地缘」空叶子。
- 块级溯源的「看原文」是预置文案；真实模式生成的块没有溯源信息（模型不产出证据锚点）。
- 数据为演示虚构，与真实书籍内容无关。
