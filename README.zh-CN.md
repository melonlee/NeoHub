<div align="center">

[![NeoHub · AI 原生兴趣小组](docs/media/zh/cover.webp)](docs/media/zh/tour.mp4)

# NeoHub

**和组员、AI 一起讨论，记住共同决定，把讨论变成可复用的作品。**

[English](README.md) · **简体中文** · [36 秒无声演示](docs/media/zh/tour.mp4) · [小组自动化](#小组自动化) · [小组智能](#小组智能) · [技术架构](#技术架构) · [小组记忆](#ai-原生小组的上下文与记忆) · [复原与重播](#上下文复原与事件重播) · [快速开始](#快速开始) · [接入服务](#接入服务)

`Web`　`macOS · Apple Silicon`　`管理后台`　`自托管`　`0.6.0`

</div>

NeoHub 把小组讨论、个人创作和资料库放在同一个工作台。组员可以一起问 AI、查阅共享资料。回到个人空间，你可以画图、生成文件，再把作品带进下一次对话。

[本地演示](#先试试星光画廊) · [Docker 部署](#docker-core) · [贡献指南](CONTRIBUTING.md) · [版本记录](CHANGELOG.md)

### 为什么用 NeoHub

- **共同记忆** · 管理员确认约定，成员可以查看谁在何时确认。
- **回答有据可查** · 从回答回到讨论、资料和引用版本。
- **个人创作，小组协作** · 带着选定的上下文制作文件，主动提交副本供小组审核。

[三套本地案例与验收步骤](docs/group-guide.md) · [10 套双语模板](examples/templates) · [参与贡献](CONTRIBUTING.md)

## 快速开始

### Docker Core

```sh
git clone https://github.com/melonlee/NeoHub.git
cd NeoHub
docker compose up -d --build
docker compose exec core npm run admin:init -- you@example.com
```

使用 Compose 2.24+。替换邮箱，按提示设置密码，然后[登录](http://127.0.0.1:3001/login)。服务仅映射至本机，数据保存在 core-data 卷。用 `docker compose down` 停服，升级前备份卷。Core 含账号、小组、资料库和后台。配置模型后可问小组助教，配置图像服务后可绘画。个人 Chat 和 Build 文件任务默认依赖另装的 CCB，Core 不含该运行时。

用宿主机 Node 24 运行 `npm run configure`，按向导填写地址、模型 ID、协议和隐藏密钥。确认后向模型服务查询目录，保存到 .env.local 并限制为所选模型。用 `npm run doctor` 复查目录，然后执行 `docker compose up -d --force-recreate`。目录检查不验证生成或工具调用。容器内的 localhost 指向容器自身，请为宿主模型配置容器可达的服务地址。公开服务前请限制注册并配置 HTTPS。

### 本地源码

本次验证环境为 Apple Silicon Mac、Node.js 24、npm 11。准备 Git 和 Xcode Command Line Tools。完整 Agent 另需 Bun 1.3.11+ 和系统沙箱。首次从干净源码安装时运行以下命令，已有本机配置时请保留。

```sh
npm ci
cp -n .env.example .env.local
```

### 先试试星光画廊

执行 `npm run demo`，用终端显示的临时地址和账号登录。进入「兴趣小组 → 星光画廊」，发送「@Nova 按参展指南，点击星星后该展示什么？」。核对引用后选「带到工作台」，在 Chat 里补充「请做一个展览网页」。再从资料库选中展页，输入「写一份征稿启事」，把生成的 Markdown 投稿到小组，最后在小组里点「投稿」审核。

演示无需密钥或 CCB。回复、插画和文件均为预设，Build 可查看待机界面。演示使用独立的临时数据库，按 Ctrl+C 退出并清理。

### 自己部署

默认使用本地存储。使用 **MySQL 8.4** 时，请在创建管理员前按[部署说明](docs/mysql.md#中文部署说明)配置独立空库。有旧数据时，先停服备份，再运行 `npm run db:import:mysql`。

1. 保持 `NEOHUB_HOST=127.0.0.1`。在开放注册前执行 `npm run admin:init -- you@example.com`，把邮箱换成自己的，按提示输入密码。重复执行不会重置密码或提升已有普通账号。
2. 执行 `npm run dev` 并[登录](http://127.0.0.1:5173/login)。在侧栏进入后台，按需发放 成员或创作者 邀请码。首位管理员为创作者，Build 语音、高清绘画和创建小组需要创作者权限。
3. 新安装默认无演示内容。可在首次启动前设置 `NEOHUB_LAB_GROUP_SEEDS=1` 加载示例小组。旧的管理员邮箱配置只保留地址，已有角色沿用数据库记录。当前注册流程不验证邮箱所有权，对外开放前请限制注册。

只做 Web 开发且 Electron 下载失败时，可以用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci`。运行桌面端前需补装对应的 Electron 二进制。

## 小组里一起讨论，个人空间里动手做

星光画廊的组员想让观众点亮一颗星，打开一幅画。Mia 在群里问「@Nova 按照参展指南，点击星星后该展示什么？」小组助教从资料架找到了答案，还附上了原文引用。

![兴趣小组中，Nova 引用资料架里的参展指南回答组员](docs/media/zh/groups.webp)

点击回答下的依据，核对助教引用的[具体段落](docs/media/zh/citation.webp)。原文修订后会有提醒。选择「带到工作台」，删改摘录，再决定是否发送到 Chat 或交给 Build 的文件任务。

![从小组回答带走摘录和出处](docs/media/zh/handoff.webp)

### 两个版本，助教该改哪一个？

蓝色版点击星星才展示画作，橙色版直接展示全部作品。Mia 说「@Nova 把这个改一下」，先选中蓝色版。打开「回答上下文」，她能核对本轮问题、指定的回复链、提供给助教的资料和实际引用的版本。

| 发送前选定对象 | 回答后核对依据 |
| --- | --- |
| ![从近期公开消息中选中蓝色方案](docs/media/zh/clarify.webp) | ![检查回复链、已确认的小组记忆和资料版本](docs/media/zh/context.webp) |

点「预览工作台简报」，检查并删改问题、已选回复链、回答、有效记忆和引用，再决定要带走什么。近期闲聊不会自动进入简报。新回答的上下文记录保存消息索引、资料版本、检索方式和关联标识。

<details>
<summary>有些问题想先私下问，比如「我能用笔名参展吗？」</summary>

选择「私下问」，这条问答先只对自己可见。

![向 Nova 私下询问能否使用笔名](docs/media/zh/private.webp)

如果其他人也用得上，可以主动分享。小组管理员可以把这条问答收进资料架。

![分享后，组员能在小组里看到问答](docs/media/zh/shared.webp)

</details>

### 绘画 · 画出驶向星空的列车

在输入框打开绘画工具，选好画幅，描述夜空、山脉和列车。拿到第一版后，可以下载图片，或用它做参考继续改图。

![绘画工具、画幅选项和夜空列车插画](docs/media/zh/draw.webp)

### Chat · 把画做成可交互的展页

请 Chat 写一个 HTML 文件。观众点击星星，就能看到画作、署名和一句故事。在右侧打开预览，检查效果，也可以查看源码或下载文件。

![Chat 左侧显示文件任务，右侧打开星光画廊预览](docs/media/zh/preview.webp)

[查看打开预览前的文件卡片](docs/media/zh/chat.webp)

### 资料库 · 用上期展页写下一期征稿启事

在新对话中打开资料库，选中 `starlight-gallery.html`，请助手参考上期展页写一份 Markdown 征稿启事。

![从资料库选择上期展页](docs/media/zh/pick.webp)

[征稿启事生成后](docs/media/zh/followup.webp)，文稿、展页和插画都能按日期找回。**个人资料库与小组资料架分开管理**，加入小组不会自动公开个人文件。

![资料库日历和当天保存的三件作品](docs/media/zh/library.webp)

### 把征稿启事交回小组

在资料库里选一份 Markdown 或一张图片，确认要提交的副本。小组管理员审核通过后，其他人才能在资料架看到它。原文件留在个人资料库，退稿不会影响它。

![向星光画廊投稿一份 Markdown 副本](docs/media/zh/submit.webp)

回到小组，点击「小组简报」可以回顾已决定的事、待回答的问题和新资料。生成前能看到消息数量和用量提示。私问和已删除的消息不参与。点简报条目或精选问答可跳回原讨论。管理员可以修订笔记、查看历史版本，组主还可以导出模板。

### Build · 语音讨论下一步怎么改

切到 Build，接通后可以口述修改意见、发起文件任务。下图是通话前的待机界面。

![Build 语音待机界面](docs/media/zh/build.webp)

### 管理后台 · 审核小组

管理员可以审核小组申请、查看组主和助教配置，也能发放邀请码、分配角色和查看用量。

![后台的兴趣小组列表，星光画廊已上线](docs/media/zh/admin.webp)

> 截图和视频来自实际运行的 NeoHub。演示使用虚构账号、预设模型回复和准备好的插画，未接通真实语音。星光画廊不随安装生成。项目许可证与运行时分发范围见[授权与分发](#授权与分发)。

### 从模板创建小组

在申请创建小组时可搜索、预览、下载和导入模板。先检查助教说明和笔记，再选择公开范围。输入框开头输入 `@`，可将这一轮交给 Scout 查证资料、Pixel 评估设计、Patch 拆解实现或 Review 检查验收条件。每次只由一个助教回答，共用小组资料、模型和提问者额度，不能直接执行工具。

![小组模板目录](docs/media/zh/catalog.webp)

### 共享项目和决策

在小组打开「共享项目」，或在一条公开消息上点「关联项目」。添加任务、领取、提交验收，由组主或管理员通过或退回。成员可保存 Markdown、TXT、JSON 或 HTML 文本副本，关联任务、讨论和笔记版本。小组内按纯文本展示。管理员可审核、对照历史和将旧内容恢复为新版本。保存前检查隐私，所有组员可查看全部项目历史。项目上限为 12 个文件、每个文件 40 版、合计 1 MiB。遇到并发改动请先复制草稿，再刷新。

在「小组记忆」中区分决定、限制、偏好、目标、进度、待确认和知识。可设置有效期或明确替代旧约定。原笔记仍在资料架，常规回答不再检索失效约定。回复一条消息后，可从其他公开消息「加入参考」最多三条。颜色、星期冲突使用有限规则提示，可修改问题或仅本次例外。例外不会改写记忆。小组简报可查看当前任务和约定。

![共享项目与任务](docs/media/zh/projects.webp)

公开小组可在文件下展开「公开作品」，由作者授权、管理员审核并生成链接。访客仅可查看文件名、版本和正文，HTML 以纯文本展示。请先检查隐私。详见[公开和撤回步骤](docs/group-guide.md)。

## 小组自动化

策展小组晚上下线后，NeoHub 可以整理第二天的简报。讨论或资料发生变化时，助教可以检查新旧要求是否冲突，也可以定期跟踪组主指定的公开网页。组主核对依据、修改草稿后，再决定是否保存到小组资料架。

| 审核简报、查看 Build 成果 | 配置工具权限、运行上限和并发数 |
| --- | --- |
| [![小组自动化](docs/media/zh/automations.webp)](docs/media/zh/automations.webp) | [![自动化设置](docs/media/zh/auto-admin.webp)](docs/media/zh/auto-admin.webp) |

**默认关闭。** 实例管理员在「管理后台 → 兴趣小组 → 自动化设置」启用所需工具，组主进入「自动化 → 新建自动化」。调度沿用 SQLite 或 MySQL，时间按 UTC 设置。保持一个自托管服务实例在线即可。

服务器 Build 需要配置运行时，按组主明确填写的指令在独立工作区执行，成果默认仅组主可见。Mac 待办需在本机确认后执行。截图来自本地演示环境，使用样例数据和预设模型回复。详见[配置、数据边界、额度与恢复](docs/automations.md#中文)。

## 小组智能

> 画展什么时候截稿？为什么延期？谁在改征稿页？

小组成员可以从一个问题追到三份依据。资料架写着周五截止，讨论里记录了延期的原因，共享项目里能看到谁领取了改稿任务、交了哪一版文件。

![小组智能架构。语义检索、记忆审核和知识图谱如何为回答提供依据](docs/media/zh/flow.webp)

### 换个问法也能找到原文

问「什么时候交画」，助教可以查到写着「征集截止日」的资料。打开**回答上下文**，核对命中段落、版本和实际引用。关键词和向量检索会合并排名。向量服务不可用时，全文检索仍可用。

| 从问题找到原文 | 从任务追到决定和文件 |
| --- | --- |
| [![语义检索结果和原文](docs/media/zh/semantic.webp)](docs/media/zh/semantic.webp) | [![知识图谱中的项目、领取人、记忆和文件版本](docs/media/zh/graph.webp)](docs/media/zh/graph.webp) |

### 让小组决定记住什么

在成员的公开发言上点**提炼记忆**，或由组主在**小组记忆**中开启自动提炼。开启后每新增 20 条组内公开成员发言，系统会尝试生成一批建议。组主或小组管理员核对原话后，可以编辑、合并、替代或驳回。未审核的建议不会进入回答。私问和助教回答不参与自动提炼。

打开**知识图谱**，从记忆、项目、任务或作品查看一至两层关联。点讨论回到原文，选中项目后可带着它提问。确认决定、领取任务和撰写文件可能是三个人，图谱分别标明各自的角色。

| 审核记忆建议 | 管理模型与用量 |
| --- | --- |
| [![核对来源、类型、内容和到期时间](docs/media/zh/suggestions.webp)](docs/media/zh/suggestions.webp) | [![管理后台的检索、提炼和图谱开关](docs/media/zh/intelligence.webp)](docs/media/zh/intelligence.webp) |

以上是本地演示的实际界面，使用示例讨论和预设模型响应。**三项功能默认关闭**。实例管理员在「管理后台 → 兴趣小组 → 小组智能」分别启用。Web 和 macOS 共用服务端配置，向量和关系使用现有 SQLite 或 MySQL。启用前请核对哪些内容会发送给模型服务。详见[配置、隐私边界和验证步骤](docs/group-intelligence.md#中文)。

## 技术架构

![小组先澄清指代，选择回复链和已确认的记忆，记录回答依据。审核摘录后，可交给 Claude Code Best 执行文件任务。](docs/media/zh/architecture.webp)

**任务在哪里运行？** Web 在服务器上运行 Agent 并保存工作区文件。macOS 通过 Electron 启动本地 Node.js 进程，任务和文件留在 Mac。两端共用自托管服务的账号、小组资料架、模型网关和配额。服务端数据可存入 [MySQL](docs/mysql.md#中文部署说明)。

**CC 内核如何执行任务？** Chat 和 Build 把文件任务交给同一个[运行时适配器](docs/runtime-adapter.md)。安装时用 Bun 构建 **Claude Code Best（CCB）**。运行时，适配器启动 Node.js 子进程，用 `stream-json` 传递指令、恢复会话、处理工具授权。Agent 使用临时令牌访问模型网关。工作台通过 SSE 接收执行进度，生成的文件可从资料库再次使用。

### AI 原生小组的上下文与记忆

假设组员正在讨论蓝色和橙色两个展页。Mia 说「把这个改一下」时，助教需要先弄清她指哪一版，以及哪些要求已经得到小组确认。

- **确定讨论对象。** 遇到这类简短指代，NeoHub 先保留草稿，供你选择一条公开消息、补充说明或不带历史发送。确认前不发消息，也不调用模型。更复杂的冲突由助教根据提示追问，仍需人工核对。
- **选取对话。** 指定回复对象后，助教沿回复链读取最多 6 条公开消息。普通提问默认参考最近 8 条公开消息。私下问答和已删除的消息不会进入这段历史。选择「不带历史消息发送」仍可使用小组记忆和资料架。
- **确认长期约定。** 组主或管理员在「小组记忆」中选择资料架笔记，预览并确认。最多保留 32 条有效记忆，每轮按相关性、类型和确认时间选取 4 条以内，每条最多 600 字。修改笔记后要重新确认。明确追问历史时可检索到标有失效状态的旧约定。成员建议和助教回答不会自动成为约定。

| 管理员确认参展指南 | 修改后核对历史版本 |
| --- | --- |
| [![小组记忆中的笔记、确认人和日期](docs/media/zh/memory.webp)](docs/media/zh/memory.webp) | [![参展指南新增周五截止日期，旧版本保留原文](docs/media/zh/versions.webp)](docs/media/zh/versions.webp) |

### 上下文复原与事件重播

**回看回答依据。** 点击新回答下方的「回答上下文」，可以查看本轮问题、当时选取的消息、提供给助教的资料和实际引用的版本。点击消息可以跳回原讨论。系统按当前权限重新读取记录，已删除的内容不会复现，改过的资料会标明版本变化。组主和管理员可以在笔记的「历史版本」中查看最近 20 个旧版本。

例如，Mia 在助教回答后才把「周五前提交」写进参展指南。旧回答会提示资料已更新，组员可以核对当时的原文。要继续创作，点击「预览工作台简报」，删改后带到 Chat 或 Build。

| 场景 | NeoHub 如何处理 |
| --- | --- |
| 断线后重新连接 | 小组按消息修订号补收可见的变更。任务按事件序号补收进度并跳过重复事件。重播只更新界面，不会重新执行工具。 |
| 重新打开历史任务 | 服务端读取已保存的快照，按序应用后续事件，复原已记录的文本、工具步骤、文件记录和任务状态。 |
| 模型连接短暂中断 | 在运行时会话可恢复且任务令牌仍然有效时，部分临时错误可触发最多两次续跑。 |
| 执行任务的服务重启 | 已保存的进度可查，未完成的任务会标记为失败。先检查已生成的文件，再决定是否重试，避免重复执行已有外部影响的操作。 |

<details>
<summary>开发者如何验证重播？</summary>

使用有权限的登录会话，向 `/api/groups/{slug}/events?after={rev}` 或 `/api/runs/{id}/events?after={seq}` 发起 SSE 请求，传入上次收到的修订号或事件序号。小组每次连接最多先返回 500 条消息变更，随后推送实时更新。小组消息保留当前状态，无法逐字重放旧回复或复原已删除的正文。

</details>

### Build 实时语音

![Build、Node.js 语音中继、Seeduplex 与 CC 内核之间的音频、工具调用和任务事件时序](docs/media/zh/voice-flow.webp)

麦克风按 20 毫秒分帧，发送 16 kHz 单声道 PCM 音频。Node.js 通过 `/api/lab/voice` 建立双向 WebSocket，转发语音和转写，客户端以 24 kHz 播放回复。语音服务密钥保存在服务端。

当你说「把这张画做成一个展页」，Seeduplex 可以调用 `start_task`。Web 直接启动服务器任务，macOS 通过桌面桥接启动本机任务。通话可以继续，工作台会显示新文件，任务完成后语音助手会播报结果。

## 接入服务

只在服务端的 `.env.local` 填写密钥，更改后重启服务。不要将密钥写入 `VITE_*`、前端或桌面安装包。

在服务端把 `LLM_BASE_URL` 设为兼容服务的地址，`LLM_MODEL` 设为模型 ID，密钥填入 `LLMKEY`。若使用小写 `llmkey`，请直接替换示例里的大写变量名。

| 能力 | 配置项 | 服务要求 |
| --- | --- | --- |
| Chat、Build 任务、小组助教 | `LLM_BASE_URL`、`LLMKEY`、`LLM_MODEL`、`NEOHUB_MODELS` | 模型列表和兼容 OpenAI 的工具调用。示例中 `*` 允许上游模型，开放给用户前改成允许的模型 ID 列表 |
| 画图、改图 | `IMAGE_API_URL`、`IMAGE_API_KEY`、`IMAGE_MODEL`、`IMAGE_EDIT_MODEL` | 支持 Images 生成、编辑和 Base64 图片返回。编辑模型留空时使用生成模型 |
| Build 语音 | `SEEDUPLEX_API_KEY` | Seeduplex 实时语音服务，浏览器或客户端需麦克风权限 |

本机 Ollama 可设 `LLM_PROVIDER=ollama` 和已安装的 `LLM_MODEL`。默认地址为 `http://127.0.0.1:11434/v1`，此配置使用占位值，忽略 LLMKEY。其他兼容服务可选 `LLM_API_FORMAT=chat-completions` 或 `responses`。Web 也支持[管理员提供的可信运行时模块](docs/runtime-adapter.md)。旧版 FANTASY_ 服务端变量仍兼容，同一配置层优先使用 NEOHUB_。

### 安装 Claude Code Best（CCB）

源码包只包含适配器、安装脚本和兼容补丁。体验预设演示用 `npm run demo`。小组助教可直接使用上面的语言模型服务，绘画使用图像服务。Chat 和 Build 的真实文件任务默认需要另装 CCB。

先阅读[上游教育研究用途说明](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license)。适用时，在执行任务的机器上准备 Git、Bun 1.3.11+ 和系统沙箱。完成 `npm ci` 后，在项目根目录执行以下命令。

```sh
npm run agent:prepare
```

脚本从上游获取固定提交 `77a7934`，在 `.runtimes/` 中构建，随后以模拟模型驱动真实 CCB 读取文件、写入并归档 `result.json`。看到 `"status": "completed"` 即通过本地自检，无需模型密钥。配置模型后重启服务。移动项目后重新执行。仅复测时用 `npm run agent:smoke`。其他运行时可参考[适配器接口](docs/runtime-adapter.md)。

## Web 与桌面端共用服务

在项目目录先执行 `npm run build`，然后用 `npm start` 启动 [Web 与 API](http://127.0.0.1:3001)。另开终端执行 `npm run desktop`。桌面端从 `dist` 加载界面，修改前端后请重建。使用独立 HTTPS 服务时，在启动 Electron 的终端设置 `NEOHUB_CLOUD_URL`，值只包含协议、主机和端口。

- 账号、用量、小组和后台由服务端管理。Web 的会话和作品保存在本项目的 `.neohub/`。
- 桌面会话和资料库保存在本机，工作目录默认是 `~/NeoHub`，应用数据在 `~/Library/Application Support/NeoHub`。桌面端可以引用本机文件。默认的询问模式会请求操作确认，完全访问模式可操作本机文件和网络。
- 使用全新数据库。此版本已裁剪迁移脚本，不要把 `NEOHUB_DATA_DIR` 指向原版数据。
- 桌面活跃统计默认关闭，设置 `NEOHUB_USAGE_REPORTS=1` 后发送到指定的自托管服务。Web 登录、注册与工作台活跃统计保存在本服务。

![macOS 客户端工作台](docs/media/zh/mac.webp)

## 验证

创建小组时可导入[画廊](examples/templates/gallery.neohub.json)、[读书会](examples/templates/book-club.neohub.json)或[开发小组](examples/templates/builders.neohub.json)模板。检查助教说明、栏目和笔记，填写新链接后提交审核。

参考[运行时接口](docs/runtime-adapter.md)，执行 `npm run test:runtime` 可独立验证预设适配器。浏览器回归需要 Chrome，执行 `npm install --no-save --package-lock=false playwright-core` 后运行 `npm run test:demo`。

```sh
npm run build
npm test
# 安装了本地 Agent 后，执行包含真实运行时的测试，模型响应由本地测试服务提供
FANTASY_TEST_CCB_REAL=1 npm test
npm run agent:smoke
```

## 授权与分发

原创代码按 [Apache-2.0](LICENSE) 发布。请查阅[授权边界](THIRD_PARTY.md)。当前 Agent 依赖的 CCB 在固定版本的 [README_EN.md](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license) 中限定教育与研究用途。请在使用和分发前核查授权。源码归档排除了 CCB 运行时，保留了接入代码、构建脚本和补丁。桌面打包会嵌入运行时。

源码分发时从已核查的 Git 提交生成归档。不要直接压缩装有依赖、密钥或用户记录的工作目录。详见[开源范围与发布前检查](docs/open-source-scope.md)。

[Roadmap](ROADMAP.md) · [Security](SECURITY.md)
