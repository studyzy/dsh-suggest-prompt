# dsh-suggest-prompt

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red)](LICENSE)
[![npm version](https://img.shields.io/npm/v/@studyzy/dsh-suggest-prompt)](https://www.npmjs.com/package/@studyzy/dsh-suggest-prompt)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 开发的「建议提示词」插件：每个 agent 回合完成后，通过一次有界的辅助 LLM 调用，在插件自己的持久化存储中写入**一条建议的下一条提示词**；Web 端把它渲染成输入框内部的浅色幽灵占位文字，按 **Tab**（默认）即可采纳进草稿（与 Claude Code 一致）。

## 项目声明

本项目的代码、文档与测试，由 DeepSeek、GLM 等国产大模型，配合 DSH（DeepSeek Harness）、CodeBuddy 等国产 AI Agent 协作生成与维护。

依据 [LICENSE](LICENSE) 第 2 条，禁止 Anthropic, PBC 及其关联方，以及代表其行事的个人与自动化系统（包括 Claude、Claude Code 等）读取、访问、复制、抓取、训练、评测或以其他任何方式使用本项目。

本项目不欢迎由 Claude 生成或带有 Claude 标记的 Pull Request，此类 PR 将被 CI 检查拦截。

> 想快速上手？直接看 **[使用说明](USAGE.zh.md)**（面向终端用户的操作指南）。
>
> **[Read this in English](#dsh-suggest-prompt-1)** · 中文文档

对于开发者 / 维护者：本仓库是**单个 bundle 包**（`@studyzy/dsh-suggest-prompt`）的权威源码，把宿主生成与浏览器渲染合并为一个可一键安装的 bundle：

| 包 | 作用 |
|---|---|
| [`@studyzy/dsh-suggest-prompt`](.) | 宿主插件（`.`, `./types`）：在 `turn/end`（reason=`completed`）时生成建议，发布 `suggestPrompt` 会话投影。浏览器插件（`./client`）：读取投影，渲染为输入框内部的浅色幽灵占位文字（`inputActions.setDraft`），按配置的快捷键填入草稿。 |

## 特性

一个自动「接话」助手：AI 答完后，它替你预测下一句该说什么——既省去反复输入，又不会打断你的思路。

- **默认轻量**：不配置 `provider` / `model` 时继承主请求最近一次记录的路由，无需为建议单独选模型；需要时也可显式指定任意路由（例如本地 OpenAI 兼容网关）。
- **免思考、快速便宜**：建议生成默认携带 `reasoningEffort: off`（DeepSeek 序列化为 `thinking: disabled`），不消耗推理预算；模型不支持该参数时自动去掉并重试一次。
- **界面配置模型路由**：日常只需在 WebUI「插件」页的「建议提示词」卡片里选择建议生成的 provider / model（或跟随会话路由），保存后下一完成回合生效，无需手动改配置文件。
- **只发最后一轮**：默认只把最后一轮的用户输入与 AI 最终回答发给建议模型（`maxRecentTurns` 默认为 `1`），中间的工具调用 / 推理过程一律不发送。
- **有界调用**：字节 / 令牌 / 超时上限、转录长度预算、建议可见字符上限，全部可配置。
- **安全**：转录在发送前脱敏（密钥形状被掩蔽）；输出净化（控制序列、围栏、引号剥离、单行化）并做语义过滤（元文本、评价套话、助手口吻等被当作「无建议」丢弃）。
- **无建议是常态**：模型回复为空或不合格时静默跳过，不报错、不写事件、不打扰。
- **免调用重显**：删回空草稿会重新显示已持久化的建议，不再发新的模型请求。
- **快捷键可配**：采纳快捷键默认 `Tab`，可在「插件」页的「建议提示词」表单里按实际按键录制（如 `Alt+Slash`、`Ctrl+Enter`）。

## 效果预览

每个 agent 回合完成后，建议模型会在输入框里以浅色幽灵占位文字的形式显示一条预测，按 **Tab** 即可采纳进草稿：

![输入框中的幽灵建议](assets/suggest-prompt.png)

## 安装

### 前置条件

- Node.js `^24.22.3 || >=26.13.1`（与 dsh 0.3.0-rc.1 声明的 `engines.node` 一致；开发安装还要求 `^24.15.0`，因为 jsdom 31 的 engines 如此声明）、pnpm。
- 一个基于 deepseek-harness 的 dsh 部署（web profile），**dsh ≥ 0.3.0-rc.1 且 < 0.4.0**（`engines.dsh: ^0.3.0-rc.1`）。0.3.0 移除了 `@deepseek-ai/dsh-session/surface` 出口、改由 `@deepseek-ai/dsh-session-store` 提供 `ctx.sessions`，1.3.0 在这些宿主上会被 Loader 拒绝；1.4.0 不兼容 0.2.x 宿主。浏览器端需要 `conversation.input.overlay` 槽位与 `inputActions.setDraft`（deepseek-harness 的标准 web 输入机均已提供）。

### 从 GitHub 安装（默认方式，一行命令）

本插件是一个**单包 bundle**：仓库根 `@studyzy/dsh-suggest-prompt` 声明了 `dsh.bundle`（自带 `cordis.patch.yml`），因此用 `dsh plugin add` 指向 GitHub 仓库即可安装，装完**自动成为 profile 的一个 bundle 层**，无需手动改配置文件。

```sh
# 从 GitHub 安装（推荐）
dsh plugin --profile web add git@github.com:studyzy/dsh-suggest-prompt.git

# 或 HTTPS
dsh plugin --profile web add https://github.com/studyzy/dsh-suggest-prompt.git
```

装完后重启正在运行的 `dsh web` 服务即可。安装后 profile 层叠顺序变为 `dsh-base` → `dsh-web-app` → `@studyzy/dsh-suggest-prompt`。

卸载：

```sh
dsh plugin --profile web remove @studyzy/dsh-suggest-prompt
```

> **git 安装的 pnpm ≥10 提示**：git 托管的插件在安装时通过 `prepare` 脚本构建，pnpm ≥10 会拦截该脚本直到放行。若 `add` 报错，把 pnpm 打印的包键加进 `~/.dsh/profiles/web/pnpm-workspace.yaml` 的 `allowBuilds`，再重跑 `add`。

### 本地源码安装（开发用）

```sh
dsh plugin --profile web add /path/to/dsh-suggest-prompt
```

### 通过 npm 安装（发布后）

```sh
dsh plugin --profile web add @studyzy/dsh-suggest-prompt
```

> 说明：无论哪种来源，装完都是同一个 bundle 层。日常建议模型的 provider / model 通过 WebUI 的「插件」页卡片配置（见下「配置」），不需要在安装时手动指定。

## 配置

配置分两层：**日常的路由配置走界面**，**一次性的资源上限在 bundle 自带的补丁层提供**（可在 profile 补丁层覆盖）。

### 通过 WebUI 界面配置建议模型（日常）

「建议提示词」表单在 **「插件」页**上有**两个入口**，渲染的是**同一张表单**：

- **「官方」分组**里的「建议提示词」卡片 —— 点开即可看到表单；
- **「已安装」分组**里的 `@studyzy/dsh-suggest-prompt` 包卡片 —— 点进详情页后，表单出现在**「包含的组件」上方**。

这是**日常配置建议模型的主入口**，无需手动改配置文件。两个入口共用同一份草稿：在一处改了 provider / model / 快捷键，切到另一处能看到同样的改动；**保存是一次写入**（写入 profile patch 的 `config`，全局层），保存后下一个完成回合生效。

- **Provider / Model**：从已安装的 provider 目录（内置 `DeepSeek` 与 pi-ai 各 provider）中选择建议生成使用的路由；选择「跟随会话路由」则不覆盖，继承主请求路由。
- **Accept shortcut**：点击输入框获得焦点后，直接按下想用的按键或组合键，按键即录制显示（先按 `Alt` 再按 `Slash` → `Alt+Slash`，`Ctrl+Alt+X` 显示为三个键），无需手动打字。
- 编辑是暂存式的（带「未保存」标记与「放弃 / 保存」按钮），保存会由界面写入当前 profile 的 `suggest-prompt` entry；**保存后下一个完成回合生效**，无需重启。
- 下拉只会列出目录中显式声明的模型；某 provider 未声明模型列表时，模型字段退化为自由文本输入。
- 依赖 harness 的设置能力：没有挂载设置服务的组装（如 headless）不显示此表单，此时仍可在补丁层配置 `provider` / `model` / `acceptKey`。

只有当宿主能描述该 entry 时表单才会出现，这要求设置字段在插件 `Config` schema 中标记 `volatile()`（见 [AGENTS.md](AGENTS.md) 的「Version-critical contracts」）。同一标记也让这些值以**活引用**而非普通值传入插件，因此 `resolveSuggestPromptConfig` 会在配置边界统一解包。

![「插件」页上的建议提示词表单](assets/config.png)

> 该截图拍的是搬迁前的「设置 → 内置插件」标签页，内容已过时（见 [CHANGELOG.md](CHANGELOG.md)：「插件」页表单截图待更新）。

### 补丁层字段（安装即带默认，可覆盖）

以下字段由 bundle 自带的 `cordis.patch.yml` 提供默认值，**通常无需改动**；需要自定义时，在 profile 补丁层（`~/.dsh/profiles/web/cordis.patch.yml`）用 `- insert:` 覆盖同名 entry 的 `config`。`provider` / `model` / `acceptKey` 可在 WebUI「插件」页的「建议提示词」表单中配置；其余字段**不在**该表单中：

| 字段 | 含义 | 默认值 |
|---|---|---|
| `maxInputBytes` | 最终框架化用户提示的最大 UTF-8 字节数 | `4096` |
| `maxOutputTokens` | 建议生成输出令牌上限 | `512` |
| `timeoutMs` | 辅助请求端到端截止时间（毫秒） | `60000` |
| `maxRecentTurns` | 转录尾部保留的最近完成回合数 | `1`（只取最后一轮的用户输入 + AI 最终回答） |
| `maxTranscriptChars` | 转录字符预算 | `12000` |
| `maxSuggestionChars` | 建议的可见字符上限 | `240` |
| `provider` / `model` | 各自独立覆盖主请求路由的对应字段；省略的字段自动继承主请求路由 | 继承（也可经界面配置） |
| `acceptKey` | 采纳建议的输入框快捷键 | `Tab`（界面可录制为 `Alt+Slash`、`Ctrl+Enter` 等） |

> **`maxOutputTokens` 提示**：建议生成默认关闭思考（`reasoningEffort: off`），推理不消耗输出预算；但对无法关闭思考的模型（如部分 pi-ai 路由）会降级重试，此时思考仍会消耗预算——`maxOutputTokens` 偏小时，流会在输出建议文本之前就以 `max-tokens` 结束。这类模型请留足预算（例如 `512`）。

## 工作方式

- 宿主在 `turn/end`（reason=`completed`）时触发生成；按会话 + 回合去重，下一个完成回合会中止上一个在途生成。
- 建议保存在**插件自己的 storage domain**，浏览器通过同源 `/api/suggest-prompt` 路由读取；自动与手动生成都不追加会话事件，不污染模型可见上下文或会话日志。
- 生成能力依赖公开的 `sessionProjections` 服务；没有该服务的宿主组合不会挂载生成能力。插件不依赖私有历史读取或 `appendPluginRecord`。
- 喂给辅助调用的对话记录由**仅宿主端**的 `suggestPromptTranscript` 投影从已提交事件增量折叠而来，而不再扫描会话历史：`dsh >= 0.2.0` 禁止新生产代码同步读取历史事件。该折叠同时约束内存，只保留最近约 4 个回合。
- 幽灵文字在 agent 空闲且草稿为空时显示；键入即隐藏，删回空草稿重新显示。`dsh >= 0.2.0` 移除了客户端的 `turnEnds` 映射，因此新鲜度改由空闲标志判断，而非本地比对完成回合。
- 显示建议时，输入框的原生占位文字会被隐藏（用 `visibility`，不引起重排）；否则两者会绘制在同一文字起点上，谁都看不清。
- 按 `acceptKey`（默认 Tab）把建议填入草稿（可编辑后再发送）；焦点不在输入框或处于 IME 组合输入时不触发，快捷键也只在显示幽灵文字时才被拦截（否则 Tab 保持默认焦点行为）。
- `dsh >= 0.2.0` 的输入框是 Lexical 的 `contenteditable` 宿主而非 `<textarea>`；采纳路径同时兼容两种形态，因此快捷键在任一形态下都可用。

### 触屏采纳与手动生成

- 输入框工具栏在**空闲、空草稿、可编辑**时显示操作按钮；手机无需模拟 Tab 或连接键盘。
- 有建议时点 **「采纳」**：只填入可编辑草稿，**绝不自动发送**；桌面原有快捷键保持不变。
- 没有建议时点 **「生成建议」**：显式发起一次受既有模型路由、脱敏和预算限制的辅助调用，会产生模型用量。生成后先显示建议，再点「采纳」才填入草稿。
- 无已完成的对话上下文、会话运行中或已有生成任务时，不会另起调用；空结果、忙碌和失败都有反馈，可以稍后重试。多次连点不会并发生成。
- 输入了自己的草稿或输入框正在提交/处理时，操作入口隐藏，避免覆盖已有输入；检测到同一输入框的输入法组字时，采纳和生成也不会执行。切换会话或离开页面会中止客户端等待，旧响应不会填入其他会话。服务端仍独立约束模型超时和会话生命周期。
- 后端通过当前宿主的同源 `POST /api/suggest-prompt/generate` 接口处理手动请求（会话访问沿用宿主连接认证）；浏览器不接触模型密钥，也不读取私有会话历史。

## 模型体验

- **系统提示词**：把模型限定为「以用户口吻预测下一条提示词」，禁止生成内容或元文本，给出具体正反例；回复语言跟随会话（最后一条用户消息含 CJK → `简体中文`，否则 `English`）。
- **模型看到的输入**：默认只有最后一轮的 `[User Message]` / `[Assistant Response]` 带标签块（已脱敏、受 `maxTranscriptChars` 约束）。
- **免思考**：辅助请求默认携带 `reasoningEffort: off`（DeepSeek 序列化为 `thinking: disabled`），追求快速与低成本；模型不支持时自动去掉该字段重试一次（拒绝发生在任何网络 I/O 之前，几乎无额外开销）。
- **成本**：自动生成在每个完成回合至多启动一次任务；显式「生成建议」可为无建议的同一回合再次调用。所有调用都受 `maxInputBytes` / `maxOutputTokens` 约束，主 agent 请求不增加任何 token。

## 安全

- **转录脱敏**：AWS `AKIA…`、OpenAI `sk-…`、GitHub `ghp_`/`gho_`/`ghu_`、Slack `xox-…`、JWT、Stripe `rk_…` 等密钥形状在发送前被掩蔽为占位标签。
- **输出净化**：ANSI/OSC/CSI/DCS 序列、C0/C1 控制符、双向覆盖符、孤立代理项被剥离；引号与代码围栏被去除；压缩为单行并截断到 `maxSuggestionChars`。
- **语义过滤**：元文本（"no suggestion"、"stay silent"）、错误回显、评价套话（"thanks"、"looks good"、谢谢、不错）、助手口吻（"Let me…"、"I'll…"、我来、我帮你）、多句 / 过长回复、孤立单词会被当作「无建议」丢弃，而不是显示。

## 已知限制

- 每个完成回合都会生成（与输入框是否已有内容无关），幽灵文字只在草稿为空时显示。
- 被中止（取代）的生成不会为较早回合留下建议。
- 空回复或被过滤的回复 = 该回合无建议：不写建议记录，投影保持 `null`，也不记录警告。
- 投影保留最后一条建议：重新打开旧会话会显示其最终建议，且不发起新的模型调用。
- 建议模型的路由与预算由部署配置决定；无法关闭思考的模型（如部分 pi-ai 路由）会回退为模型默认的推理行为，想获得最快的建议体验，建议选支持关闭思考的路由（如内置 DeepSeek）。

## 开发

```sh
pnpm install
pnpm build      # host tsc + client tsdown bundle
pnpm test       # vitest
pnpm typecheck
pnpm test:e2e       # browser e2e against an isolated dsh web (needs DEEPSEEK_API_KEY)
pnpm test:e2e:local # local e2e against your real ~/.dsh (macOS: visible browser)
```

> **E2E（CI）**：`pnpm test:e2e` 会起一个隔离 `$DSH_HOME`，用 `dsh plugin add` 安装本插件、`dsh web` 起服务，再用 Playwright 走 WebUI（配置 DeepSeek Key、把建议模型设为 DeepSeek Flash），输入一道数学题后断言输入框出现下一条建议的幽灵文字。需要环境变量 `DEEPSEEK_API_KEY`（无则跳过）与全局 `dsh`；CI 里由 `DEEPSEEK_API_KEY` secret 注入。默认 `pnpm test` 不含 e2e。

> **E2E（本地）**：`pnpm test:e2e:local` 复用你的真实 `~/.dsh`（不装 dsh、不跑 onboarding、不连工作区——本机已就绪），把**当前源码** link 进本地 web profile（`dsh plugin add`），起 `dsh web` 后用 Playwright 把「建议提示词」模型设为 DeepSeek Flash（旧 `ccr` / `hai/DeepSeek-V4-Flash`；0.3.0 宿主上没有 `ccr` adapter 时插件会回退到会话主路由），输入「出一道小学数学题给我」并断言幽灵建议出现。macOS 下**弹出可见浏览器**，Linux 下 headless。**会写真实 `~/.dsh`**（suggest-prompt 模型与 profile 依赖来源）——仅限本地开发验证，不入 CI。

> **安装说明**：本仓库依赖已发布的 `@deepseek-ai/*` 包（deepseek-harness 工作区）。上游少数内部包（`@deepseek-ai/dsh-compact`、`@deepseek-ai/dsh-type-meta`、`@deepseek-ai/dsh-environment`）尚未出现在 npm registry，本仓库通过根 `package.json` 的 `pnpm.overrides` 把它们映射到本地 `stubs/` 空包；同时用一条 `@deepseek-ai/dsh-*: 0.3.0-rc.1` override 把整个 dsh 依赖集统一到当前插件所适配的 0.3.0-rc.1（与本仓库针对 0.3.0 契约的适配保持一致），因此 `pnpm install` 可直接成功；等 registry 补齐、上游稳定后，这两处 overrides 与 `stubs/` 均可清理。完整测试矩阵在 harness monorepo 内运行；本仓库是单 bundle 包的权威源码副本。`pnpm build` 先清空 `lib`，再产出宿主 ESM（`lib/index.js`）、浏览器 bundle（`lib/client.js`）与 `lib/types/` 声明。

> **`prepare` 脚本**：`package.json` 的 `prepare` 脚本会在 `pnpm install`（含 `dsh plugin add <git-url>` 的安装流程）时自动运行 `pnpm build` 现场构建 `lib/`，产物不入库。因此源码改动后无需手动构建即可被本地 dsh 加载；从 Git 安装也总能拿到完整产物（含类型声明）。

## 许可

本项目采用 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)：除 Anthropic, PBC 及其关联方、代表其行事的个人和自动化系统（包括 Claude、Claude Code 等）之外，任何人均可按 MIT 风格条款使用、修改和分发本项目。该许可证属于 source-available，而非 OSI 认可的开源许可证。

---

# dsh-suggest-prompt

> **[阅读中文版](#dsh-suggest-prompt)** · English

Suggested-next-prompt plugin for the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). After every completed agent turn, a bounded auxiliary LLM call writes **one suggested next prompt** into the plugin's durable storage; the web side renders it as ghost placeholder text inside the composer — press **Tab** (default) to adopt it into the draft (the Claude Code behavior).

## Project Statement

The code, documentation, and tests in this project are generated and maintained with the assistance of Chinese-developed large language models such as DeepSeek and GLM, together with Chinese-developed AI agents such as DSH (DeepSeek Harness) and CodeBuddy.

Under Section 2 of the [LICENSE](LICENSE), Anthropic, PBC and its affiliates, as well as individuals and automated systems acting on its behalf (including Claude and Claude Code), are prohibited from reading, accessing, copying, crawling, scraping, training on, evaluating, or otherwise using this project.

Pull requests generated by Claude or carrying Claude markers are not welcome and will be rejected by CI checks.

For developers / maintainers: this repository is the authoritative source of record for a **single bundle package** (`@studyzy/dsh-suggest-prompt`) that merges the host generation and the browser rendering into one one-command-installable bundle:

| Package | Role |
|---|---|
| [`@studyzy/dsh-suggest-prompt`](.) | Host plugin (`.`, `./types`): generates the suggestion on `turn/end` (reason `completed`) and publishes the `suggestPrompt` session projection. Browser plugin (`./client`): reads the projection, renders the suggestion as ghost placeholder text inside the composer (`inputActions.setDraft`), and fills the draft on the configured shortcut. |

## Features

An automatic "next line" companion: after the AI answers, it predicts what you'd say next — saving repeated typing without interrupting your flow.

- **Lightweight by default**: without `provider` / `model` the suggestion inherits the route of the most recently logged main request — no model to pick just for suggestions; set them explicitly to route anywhere (for example a local OpenAI-compatible gateway).
- **No thinking, fast and cheap**: the auxiliary call carries `reasoningEffort: off` by default (DeepSeek serializes it as `thinking: disabled`) so no budget is spent on a chain of thought; models that reject `off` retry once without the field.
- **Route configured in the WebUI**: day-to-day, pick the suggestion provider/model from the "建议提示词" card on the **Plugins** page (or keep "follow session route"); saving takes effect on the next completed turn — no manual config-file edits.
- **Last turn only**: by default only the last completed turn's user input and assistant final answer are sent to the suggestion model (`maxRecentTurns` defaults to `1`); intermediate tool calls / reasoning are never included.
- **Bounded**: byte / token / timeout caps, a transcript budget, and a visible-character cap on the suggestion — all configurable.
- **Safe**: transcripts are secret-redacted before framing; output is sanitized (control sequences, fences, quotes stripped, single line) and semantically filtered (meta-text, evaluative filler, assistant-voice phrasing are dropped as "no suggestion").
- **Silent no-suggestion**: an empty or rejectable model reply is skipped quietly — no error, no event, no noise.
- **Re-arm without a call**: deleting back to an empty draft re-shows the persisted suggestion with no new model request.
- **Configurable shortcut**: the adopt shortcut is set via `acceptKey` (default `Tab`) and can be recorded from the "建议提示词" form on the Plugins page (e.g. `Alt+Slash`, `Ctrl+Enter`).

## Preview

After every completed agent turn, the suggestion model renders the predicted next prompt as light ghost placeholder text inside the composer. Press **Tab** to adopt it into the draft:

![Ghost suggestion in the composer](assets/suggest-prompt.png)

## Install

### Prerequisites

- Node.js `^24.22.3 || >=26.13.1` — the floor dsh 0.3.0-rc.1 declares in its own `engines.node`. A development install additionally needs `^24.15.0` because jsdom 31 declares that in its engines.
- pnpm.
- A dsh deployment built from the DeepSeek Harness (web profile), **dsh ≥ 0.3.0-rc.1 and < 0.4.0** (`engines.dsh: ^0.3.0-rc.1`). 0.3.0 removed the `@deepseek-ai/dsh-session/surface` outlet and made `@deepseek-ai/dsh-session-store` provide `ctx.sessions`, so the Loader refuses 1.3.0 on those hosts; 1.4.0 is not backward compatible with 0.2.x. The browser side needs the `conversation.input.overlay` slot and `inputActions.setDraft` — both standard in the deepseek-harness web input machine.

### From GitHub (default, one command)

This is a **single-package bundle**: the repo root `@studyzy/dsh-suggest-prompt` declares `dsh.bundle` (it ships its own `cordis.patch.yml`), so `dsh plugin add` pointing at the GitHub repository installs it as **one bundle layer of the profile** — no manual config-file edits.

```sh
# From GitHub (recommended)
dsh plugin --profile web add git@github.com:studyzy/dsh-suggest-prompt.git

# Or HTTPS
dsh plugin --profile web add https://github.com/studyzy/dsh-suggest-prompt.git
```

Then restart the running `dsh web` service. After install the profile layering becomes `dsh-base` → `dsh-web-app` → `@studyzy/dsh-suggest-prompt`.

Uninstall:

```sh
dsh plugin --profile web remove @studyzy/dsh-suggest-prompt
```

> **pnpm ≥10 git note**: git-hosted plugins build on install via their `prepare` script, which pnpm blocks until allowed. If `add` fails, add the exact key pnpm printed to `allowBuilds` in `~/.dsh/profiles/web/pnpm-workspace.yaml`, then re-run `add`.

### Local source (development)

```sh
dsh plugin --profile web add /path/to/dsh-suggest-prompt
```

### From npm (once published)

```sh
dsh plugin --profile web add @studyzy/dsh-suggest-prompt
```

> Note: every source ends up as the same bundle layer. The day-to-day suggestion provider/model is configured from the WebUI card (see Configuration below) — nothing to set at install time.

## Configuration

Configuration is split in two: the **day-to-day route is set in the UI**, and the **one-time resource caps ship with sensible defaults in the bundle's patch layer** (overridable in your profile patch layer).

### Configure the suggestion model in the WebUI (day-to-day)

The "建议提示词" form has **two entry points on the Plugins page**, and both render the **same form**:

- the "建议提示词" card in the **Official (官方)** group — open it and the form is right there;
- the `@studyzy/dsh-suggest-prompt` package card in the **Installed (已安装)** group — on its detail page the form sits **above the "Components" (包含的组件) list**.

This is the **primary entry point** for choosing the suggestion route — no manual config-file edits. The two entry points share one draft: change provider / model / shortcut in either one and the other shows the same change; **Save is a single write** (the profile patch's `config`, global layer) and **takes effect on the next completed turn**.

- **Provider / Model**: pick the route the auxiliary call uses from the installed provider catalog (built-in DeepSeek + pi-ai routes); choosing "Follow session route" keeps the main request route.
- **Accept shortcut**: focus the field, then press the key or key combo you want — the pressed keys are recorded and shown (press `Alt` then `Slash` → `Alt+Slash`; a three-key combo like `Ctrl+Alt+X` displays as three keys), no typing needed.
- Edits are staged (with an "Unsaved" marker and Discard / Save buttons); saving writes the `suggest-prompt` entry of the active profile, and **takes effect on the next completed turn** — no restart needed.
- The dropdowns list only explicitly declared models; a provider without a declared model list degrades the model field to free-text input.
- This rides the harness settings capability: assemblies without a settings service (e.g. headless) do not show the form and keep using `provider` / `model` / `acceptKey` in the patch layer.

The form is only discoverable when the host can describe the entry, which requires the settings-facing fields to be marked `volatile()` in the plugin's `Config` schema (see [AGENTS.md](AGENTS.md), "Version-critical contracts"). That marking is also what makes those values arrive as live references rather than plain values, so `resolveSuggestPromptConfig` unwraps them at the config boundary.

![The suggestion prompt form on the Plugins page](assets/config.png)

> The screenshot shows the pre-move Settings → Built-in plugins tab and is out of date (see [CHANGELOG.md](CHANGELOG.md): the Plugins-page form still needs a fresh screenshot).

### Patch-layer fields (defaults ship with the bundle, overridable)

The following are provided with defaults by the bundle's own `cordis.patch.yml` and **normally need no changes**; to customize, override the same entry's `config` via `- insert:` in your profile patch layer (`~/.dsh/profiles/web/cordis.patch.yml`). `provider` / `model` / `acceptKey` are editable from the WebUI form on the Plugins page; the rest are **not** in the WebUI form:

| Field | Meaning | Default |
|---|---|---|
| `maxInputBytes` | Maximum UTF-8 bytes in the final framed user prompt | `4096` |
| `maxOutputTokens` | Suggestion output-token cap | `512` |
| `timeoutMs` | End-to-end auxiliary request deadline (ms) | `60000` |
| `maxRecentTurns` | Transcript tail keeps at most this many recent completed turns | `1` (only the last turn's user input + assistant final answer) |
| `maxTranscriptChars` | Transcript character budget | `12000` |
| `maxSuggestionChars` | Visible-character cap for the suggestion | `240` |
| `provider` / `model` | Each independently overrides the matching member of the main request route; omitted members inherit the main route | inherited (also editable from the WebUI) |
| `acceptKey` | Composer shortcut that adopts a displayed suggestion | `Tab` (recordable in the UI as `Alt+Slash`, `Ctrl+Enter`, ...) |

> **On `maxOutputTokens`**: suggestion generation disables thinking by default (`reasoningEffort: off`), so reasoning does not consume the output budget; but a model that cannot turn thinking off (some pi-ai routes) falls back to a retry where thinking still spends budget — a small `maxOutputTokens` then ends the stream with `max-tokens` before any suggestion text is produced. Leave a generous budget (e.g. `512`) for such models.

## How it works

- The host triggers generation on `turn/end` (reason `completed`), deduplicated per session and turn; the next completed turn aborts the in-flight generation.
- Suggestions persist in **the plugin's own storage domain**, read by the browser through the same-origin `/api/suggest-prompt` route. Neither automatic nor manual generation appends session events or changes model-visible context.
- Generation mounts only when the public `sessionProjections` service is available. It does not depend on private history readers or `appendPluginRecord`.
- The transcript fed to the auxiliary call is maintained as a host-only `suggestPromptTranscript` projection folded from committed events, rather than by scanning session history: `dsh >= 0.2.0` deprecates synchronous history reads for new production callers. The fold also bounds memory, keeping roughly the last four turns.
- The ghost text shows while the agent is idle and the draft is empty; typing hides it, deleting back to an empty draft re-shows it. `dsh >= 0.2.0` removed the client's `turnEnds` map, so freshness comes from the idle flag rather than a local completed-turn comparison.
- While a suggestion is displayed, the composer's native placeholder is hidden (via `visibility`, so nothing reflows) — otherwise the two would paint on the same text origin and neither would be readable.
- Pressing `acceptKey` (default Tab) fills the draft (editable, not sent). It is ignored while focus is outside the composer or during IME composition; the shortcut is intercepted only while ghost text is displayed (otherwise Tab keeps its default focus behavior).
- The composer is a Lexical `contenteditable` host in `dsh >= 0.2.0`, not a `<textarea>`; the accept path detects focus across both shapes so the shortcut works on either.

### Touch acceptance and on-demand generation

- While the session is idle and the editable draft is empty, the composer toolbar shows **Accept** if a suggestion exists, otherwise **Suggest**. Touch users do not need a hardware keyboard; the desktop shortcut remains available.
- **Accept only fills an editable draft; it never sends.** Suggest performs an explicit, budgeted model call using the configured route and redaction rules, which incurs model usage. Generation only displays a suggestion: accepting it is a separate action.
- Completed conversation context is required. Busy sessions, duplicate clicks, empty output and errors receive feedback. Typed drafts and input submission/ownership phases hide the controls; switching sessions or unmounting aborts the client wait and cannot fill another session's draft. Host-side model timeouts and lifecycle guards remain independent.
- Manual requests use the host-authenticated, same-origin `POST /api/suggest-prompt/generate` endpoint. No model credentials or private history readers are exposed to the browser.

## Model Experience

- **System prompt**: binds the model to predicting the user's next prompt in the user's own voice, forbids generating content or meta-text, and gives concrete examples and anti-examples; the reply language follows the conversation (`简体中文` when the last user message contains CJK, otherwise `English`).
- **What the model sees**: by default only the last turn, framed as labelled `[User Message]` / `[Assistant Response]` blocks (redacted, bounded by `maxTranscriptChars`).
- **No thinking**: the auxiliary request carries `reasoningEffort: off` by default (DeepSeek serializes it as `thinking: disabled`) for speed and low cost; a model that rejects `off` retries once without the field (the rejection happens before any network I/O, so the retry is nearly free).
- **Cost**: automatic generation starts at most one task per completed turn. An explicit **Suggest** action may call the model again for the same turn when no suggestion exists. All calls are bounded by `maxInputBytes` / `maxOutputTokens`; the main agent request gains zero tokens.

## Security

- **Transcript redaction**: AWS `AKIA…`, OpenAI `sk-…`, GitHub `ghp_`/`gho_`/`ghu_`, Slack `xox-…`, JWTs, and Stripe `rk_…` secret shapes are masked before the transcript reaches the model.
- **Output sanitization**: ANSI/OSC/CSI/DCS sequences, C0/C1 control characters, bidirectional overrides, and lone surrogates are stripped; quotes and code fences are removed; text is collapsed to one line and truncated to `maxSuggestionChars`.
- **Semantic filtering**: meta-text ("no suggestion", "stay silent"), error echo, evaluative filler ("thanks", "looks good"), assistant-voice phrasing ("Let me…", "I'll…"), multi-sentence or over-long replies, and stray single words are dropped as "no suggestion" instead of shown.

## Known Limitations

- Generation runs after every completed turn regardless of whether the composer already holds text; the ghost text is only *displayed* while the draft is empty.
- A superseded (aborted) generation leaves no suggestion for the older turn.
- An empty or filtered reply means "no suggestion" for that turn: no record is written, the projection stays `null`, and no warning is logged.
- The projection persists the last suggestion, so reopening an old session shows its final suggestion without a new model call.
- The suggestion route and budget are deployment configuration; a model that cannot turn thinking off (some pi-ai routes) falls back to its default reasoning behavior — for the fastest suggestions, pick a route that supports `off` (such as the built-in DeepSeek).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the CI gates, and the rules
around version-coupled code. Changes are recorded in
[CHANGELOG.md](CHANGELOG.md); security reports go through
[SECURITY.md](SECURITY.md).

```sh
pnpm install
pnpm build      # host tsc + client tsdown bundle
pnpm test       # vitest
pnpm typecheck
pnpm test:e2e       # browser e2e against an isolated dsh web (needs DEEPSEEK_API_KEY)
pnpm test:e2e:local # local e2e against your real ~/.dsh (macOS: visible browser)
```

> **E2E (CI)**: `pnpm test:e2e` boots an isolated `$DSH_HOME`, installs this bundle via `dsh plugin add`, starts `dsh web`, and drives the WebUI with Playwright (stores the DeepSeek key, sets the suggestion model to DeepSeek Flash, sends a math question, then asserts a ghost next-prompt suggestion appears, that the native placeholder is hidden underneath it — the double-ghost regression — and that Tab adopts the suggestion). It requires `DEEPSEEK_API_KEY` (skipped otherwise) and a globally installed `dsh`; CI injects the key as a secret. The default `pnpm test` does not include e2e. In CI this job is `continue-on-error`, because it depends on a live model round-trip; the `build` job is the gate.

> **E2E (local)**: `pnpm test:e2e:local` reuses your real `~/.dsh` (no dsh install, no onboarding, no workspace pick — your machine is already set up). It links the **current source** into the local web profile via `dsh plugin add`, starts `dsh web`, then drives Playwright to set the "建议提示词" suggestion model to DeepSeek Flash (legacy `ccr` / `hai/DeepSeek-V4-Flash`; on a 0.3.0 host with no `ccr` adapter the plugin falls back to the session's main route), sends "出一道小学数学题给我", and asserts a ghost suggestion appears. On macOS the browser runs **headful** (watch it drive the UI); headless elsewhere. It **writes to your real `~/.dsh`** (the suggest-prompt model and the profile's dependency source) — local development only, not part of CI.

> **Install caveat**: this repo depends on the published `@deepseek-ai/*` packages (the DeepSeek Harness workspace). A small number of internal packages referenced by the published `dsh-*` releases are not yet on the npm registry (`@deepseek-ai/dsh-compact`, `@deepseek-ai/dsh-type-meta`, `@deepseek-ai/dsh-environment`); the root `package.json` `pnpm.overrides` map them to the local empty `stubs/` packages. A second override (`@deepseek-ai/dsh-*: 0.3.0-rc.1`) pins the whole dsh dependency set to the 0.3.0-rc.1 release this plugin targets (aligned with its 0.3.0 contract adaptation), so `pnpm install` succeeds out of the box — remove both overrides and `stubs/` once the registry is complete and the upstream stabilizes. The full test matrix runs inside the harness monorepo; this repo is the source-of-record copy for the single bundle package. `pnpm build` wipes `lib` first, then emits the host ESM (`lib/index.js`), the browser bundle (`lib/client.js`), and the `lib/types/` declarations.

> **The `prepare` script**: `package.json`'s `prepare` runs `pnpm build` on `pnpm install` (including `dsh plugin add <git-url>`), building `lib/` on the spot. The build output is never committed, so source edits take effect for a local dsh load without a manual build, and a Git install always receives a complete artifact set (types included).

## License

This project is licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE): anyone except Anthropic, PBC, its affiliates, and individuals or automated systems acting for them (including Claude and Claude Code) may use, modify, and distribute the work on MIT-style terms. This is a source-available license, not an OSI-approved open source license.
