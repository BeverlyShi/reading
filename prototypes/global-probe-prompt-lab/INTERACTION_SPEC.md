# Global Probe Prompt Lab — 单次真实调用版

## 本轮决策

Probe 仍然只调用一次模型。现有输入保留 `task`、`focus`、`memory` 与 `available_refs`，只新增 `workspace_catalog`：它描述全局主题、主题内书籍及轻量内容线索。Probe 在同一次调用里完成：

1. 理解当前问题与必要的历史指代；
2. 从全局目录判断最小且完整的主题/书籍范围；
3. 生成独立的 `resolvedQuestion`；
4. 在现有四个工具中选择一个路由。

`focus` 是当前页面线索，不是范围边界。问题可以关联一个主题、多个主题或不属于任何主题；`available_refs` 继续是 ref 合法性的唯一白名单。

## Demo 交互

- 左栏：可编辑 V3 System Prompt，可切换精简的当前 V2 参照。
- 中栏：可编辑真实 Probe 输入，内置跨主题、当前主题、历史指代与全局发现四个场景。
- 右栏：展示 DeepSeek 实际返回的 function call、参数、耗时、token 与原始 provider response。
- “隐藏标注”同时隐藏 Prompt 与 Input 上的修改说明。
- “运行真实 Probe”通过仅绑定 `127.0.0.1` 的本机代理调用模型。

## 安全边界

- API Key 优先读取进程环境变量 `DEEPSEEK_API_KEY`，否则读取 macOS Keychain：service=`reading-sby`、account=`deepseek`。
- Key 不返回浏览器、不写页面、不写日志。
- Demo 不修改生产 `src/services/agentV2/` 代码。

## 运行

```bash
node prototypes/global-probe-prompt-lab/server.mjs
```

打开 `http://127.0.0.1:4180/`。
